"""GPU collector — dynamic discovery, best effort, never fabricated.

(a) amdgpu via sysfs /sys/class/drm/card*/device: gpu_busy_percent, hwmon
    temperature, VRAM used/total, average power, product name.
(b) NVIDIA via nvidia-smi — the single sanctioned external binary — called
    with argv lists (never shell=True) and FIXED query arguments, and only
    when shutil.which finds it.
(c) Intel integrated graphics via sysfs (vendor 0x8086), model from a small
    PCI-ID map; metrics stay null unless sysfs actually exposes them.
(d) Optional NVML enrichment (PCIE throughput and per-process SM utilization)
    via nvidia-ml-py. Every call is best effort; failures leave fields null.

Results are cached for a few seconds (default 5) so the 2 s tick does not
hammer sysfs or spawn nvidia-smi on every sample.
"""

from __future__ import annotations

import asyncio
import importlib
import logging
import shutil
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

import psutil

from app.collectors.base import CollectorContext
from app.models.telemetry import GpuMetrics, GpuProcess

_log = logging.getLogger("homelab.agent.gpu")

AMD_VENDOR_ID = "0x1002"
INTEL_VENDOR_ID = "0x8086"
_MIB = 1048576
_NVIDIA_TIMEOUT_SECONDS = 3.0

_INTEL_MODELS = {
    "0x3e9b": "Intel UHD Graphics 630",
    "0x3ea0": "Intel UHD Graphics 620",
    "0x46a6": "Intel Iris Xe Graphics",
    "0x9a49": "Intel Iris Xe Graphics",
}

# Fixed nvidia-smi query arguments (single sanctioned external binary). The
# field order is also the parser contract below; keep the two in sync.
_NVIDIA_ARGS = [
    "--query-gpu=index,uuid,name,pci.bus_id,pcie.link.gen.current,"
    "pcie.link.width.current,clocks.current.graphics,clocks.current.memory,"
    "utilization.gpu,utilization.memory,temperature.gpu,fan.speed,power.draw,"
    "power.limit,memory.total,memory.used",
    "--format=csv,noheader,nounits",
]

_NVIDIA_PROCESS_ARGS = [
    "--query-compute-apps=pid,gpu_uuid,process_name,used_memory",
    "--format=csv,noheader,nounits",
]

# A broken driver (e.g. nouveau bound instead of nvidia) makes nvidia-smi exit
# non-zero on every sample. Log that failure once per failure streak so the
# journal explains why gpu[] is empty, without spamming every collection tick.
_nvidia_failure_reported = False


def _default_which(binary: str) -> str | None:
    return shutil.which(binary)


def _default_read_text(path: Path) -> str | None:
    try:
        return path.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return None


def _report_nvidia_failure(message: str) -> None:
    """Log one warning per consecutive failure streak."""
    global _nvidia_failure_reported
    if not _nvidia_failure_reported:
        _nvidia_failure_reported = True
        _log.warning("nvidia-smi unavailable: %s", message)


async def _run_fixed(
    binary: str, args: list[str], timeout: float = _NVIDIA_TIMEOUT_SECONDS
) -> tuple[str | None, str | None]:
    """Run argv without a shell; return (stdout, failure detail)."""
    try:
        process = await asyncio.create_subprocess_exec(
            binary,
            *args,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except OSError as exc:
        return None, f"could not execute {binary}: {exc}"
    try:
        stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        try:
            process.kill()
        except ProcessLookupError:  # exited between the timeout and the kill
            pass
        await process.wait()
        return None, f"timed out after {timeout:g}s"
    if process.returncode != 0:
        detail = stderr.decode("utf-8", errors="replace").strip()
        return None, f"exit {process.returncode}" + (f": {detail[:300]}" if detail else "")
    return stdout.decode("utf-8", errors="replace"), None


async def _default_nvidia_query(binary: str) -> str | None:
    """Run the fixed GPU query; stdout text, or None."""
    global _nvidia_failure_reported
    stdout, failure = await _run_fixed(binary, _NVIDIA_ARGS)
    if failure is not None:
        _report_nvidia_failure(failure)
        return None
    _nvidia_failure_reported = False
    return stdout


async def _default_nvidia_process_query(binary: str) -> str | None:
    """Run the fixed compute-process query; best effort."""
    stdout, failure = await _run_fixed(binary, _NVIDIA_PROCESS_ARGS)
    if failure is not None:
        _log.debug("nvidia-smi compute-apps unavailable: %s", failure)
        return None
    return stdout


class GpuCollector:
    """Collects list[GpuMetrics]. Discovery is injectable for tests."""

    def __init__(
        self,
        *,
        drm_base: str | Path = "/sys/class/drm",
        which: Callable[[str], str | None] = _default_which,
        read_text: Callable[[Path], str | None] = _default_read_text,
        nvidia_query: Callable[[str], Any] | None = None,
        nvidia_process_query: Callable[[str], Any] | None = None,
        process_reader: Callable[[int], Mapping[str, Any] | None] | None = None,
        nvml: Any = None,
        refresh_seconds: float = 5.0,
    ) -> None:
        self._drm_base = Path(drm_base)
        self._which = which
        self._read_text = read_text
        self._nvidia_query = nvidia_query or _default_nvidia_query
        self._nvidia_process_query = nvidia_process_query or _default_nvidia_process_query
        self._process_reader = process_reader or self._read_process
        self._psutil_processes: dict[int, psutil.Process] = {}
        self._nvml = nvml
        self._nvml_ready: bool | None = None
        self._refresh = max(1.0, float(refresh_seconds))
        self._cache: list[GpuMetrics] | None = None
        self._cached_at: float | None = None

    def _read_process(self, pid: int) -> Mapping[str, Any] | None:
        """psutil details with a persistent Process object for real CPU%.

        The first cpu_percent() on a new psutil.Process is necessarily 0.0;
        keeping the object lets later collections measure the previous window.
        """
        process = self._psutil_processes.get(pid)
        if process is None:
            process = psutil.Process(pid)
            self._psutil_processes[pid] = process
        try:
            with process.oneshot():
                return {
                    "name": process.name(),
                    "username": process.username(),
                    "cpu_percent": process.cpu_percent(interval=None),
                    "memory_percent": process.memory_percent(),
                }
        except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
            self._psutil_processes.pop(pid, None)
            return None

    async def collect(self, ctx: CollectorContext) -> list[GpuMetrics]:
        now = ctx.monotonic()
        if self._cache is not None and self._cached_at is not None:
            if now - self._cached_at < self._refresh:
                return self._cache
        gpus: list[GpuMetrics] = []
        for vendor in (self._collect_amd, self._collect_nvidia, self._collect_intel):
            try:
                result = vendor()
                if asyncio.iscoroutine(result):
                    result = await result
                gpus.extend(result)
            except Exception as exc:  # noqa: BLE001 - a GPU must never break the agent
                _log.warning("gpu collector %s failed: %s", vendor.__name__, exc)
        self._cache = gpus
        self._cached_at = now
        return gpus

    def _collect_amd(self) -> list[GpuMetrics]:
        """amdgpu cards via sysfs; entries with honest-null metrics only."""
        gpus: list[GpuMetrics] = []
        if not self._drm_base.is_dir():
            return gpus
        for card_dir in sorted(self._drm_base.glob("card[0-9]*")):
            device_dir = card_dir / "device"
            if self._read_text(device_dir / "vendor") != AMD_VENDOR_ID:
                continue
            gpus.append(
                GpuMetrics(
                    vendor="amd",
                    model=self._read_text(device_dir / "product_name") or None,
                    utilization_percent=_to_float(self._read_text(device_dir / "gpu_busy_percent")),
                    temperature_celsius=self._amd_temperature(device_dir),
                    memory_used_bytes=_to_int(self._read_text(device_dir / "mem_info_vram_used")),
                    memory_total_bytes=_to_int(self._read_text(device_dir / "mem_info_vram_total")),
                    power_watts=self._amd_power(device_dir),
                )
            )
        return gpus

    def _collect_intel(self) -> list[GpuMetrics]:
        """Intel integrated graphics via sysfs; model mapped, metrics null."""
        gpus: list[GpuMetrics] = []
        if not self._drm_base.is_dir():
            return gpus
        for card_dir in sorted(self._drm_base.glob("card[0-9]*")):
            device_dir = card_dir / "device"
            if self._read_text(device_dir / "vendor") != INTEL_VENDOR_ID:
                continue
            pci_id = (self._read_text(device_dir / "device") or "").lower()
            gpus.append(
                GpuMetrics(
                    vendor="intel",
                    model=_INTEL_MODELS.get(pci_id, "Intel integrated graphics"),
                    integrated=True,
                )
            )
        return gpus

    def _amd_temperature(self, device_dir: Path) -> float | None:
        for hwmon_dir in sorted(device_dir.glob("hwmon/hwmon*")):
            raw = self._read_text(hwmon_dir / "temp1_input")
            if raw is None:
                continue
            try:
                celsius = int(raw) / 1000.0
            except ValueError:
                continue
            if -20.0 < celsius <= 130.0:
                return round(celsius, 1)
        return None

    def _amd_power(self, device_dir: Path) -> float | None:
        for hwmon_dir in sorted(device_dir.glob("hwmon/hwmon*")):
            for name in ("power1_average", "power1_input"):
                raw = self._read_text(hwmon_dir / name)
                if raw is None:
                    continue
                try:
                    return round(int(raw) / 1_000_000.0, 2)  # microwatts -> watts
                except ValueError:
                    continue
        return None

    async def _collect_nvidia(self) -> list[GpuMetrics]:
        binary = self._which("nvidia-smi")
        if not binary:
            return []
        stdout = await self._nvidia_query(binary)
        if not stdout:
            return []
        process_stdout = ""
        try:
            process_stdout = await self._nvidia_process_query(binary) or ""
        except Exception as exc:  # noqa: BLE001 - process list is optional
            _log.debug("nvidia process query failed: %s", exc)
        processes_by_uuid = _parse_nvidia_processes(process_stdout)
        for processes in processes_by_uuid.values():
            _enrich_processes(processes, self._process_reader)
        gpus = _parse_nvidia_output(stdout, processes_by_uuid)
        self._enrich_nvml(gpus)
        return gpus

    def _ensure_nvml(self) -> Any | None:
        if self._nvml is False:
            return None
        if self._nvml is None:
            try:
                self._nvml = importlib.import_module("pynvml")
            except ImportError:
                _log.debug("NVML unavailable (pynvml not installed)")
                self._nvml = False
                return None
        if self._nvml_ready is None:
            try:
                self._nvml.nvmlInit()
                self._nvml_ready = True
            except Exception as exc:  # noqa: BLE001 - optional enrichment only
                _log.debug("NVML unavailable: %s", exc)
                self._nvml_ready = False
        return self._nvml if self._nvml_ready else None

    def _enrich_nvml(self, gpus: list[GpuMetrics]) -> None:
        """PCIE counters and per-process SM utilization; null on failure."""
        module = self._ensure_nvml()
        if module is None:
            return
        for gpu in gpus:
            if gpu.integrated or not gpu.uuid:
                continue
            try:
                handle = _nvml_handle(module, gpu.uuid)
            except Exception:  # noqa: BLE001 - optional
                continue
            for counter, field_name in (
                ("NVML_PCIE_UTIL_RX_BYTES", "pcie_rx_bytes_per_second"),
                ("NVML_PCIE_UTIL_TX_BYTES", "pcie_tx_bytes_per_second"),
            ):
                try:
                    counter_type = getattr(module, counter)
                    # NVML reports KB/s; bytes/s = KB/s * 1024.
                    kbs = module.nvmlDeviceGetPcieThroughput(handle, counter_type)
                    setattr(gpu, field_name, round(float(kbs) * 1024.0, 1))
                except Exception:  # noqa: BLE001 - optional metric
                    continue
            if not gpu.processes:
                continue
            try:
                utils = module.nvmlDeviceGetProcessUtilization(handle, 0)
            except Exception:  # noqa: BLE001 - optional metric
                continue
            by_pid: dict[int, float] = {}
            for item in utils or []:
                pid = _nvml_attr(item, "pid")
                sm = _nvml_attr(item, "smUtil")
                if isinstance(pid, int) and isinstance(sm, (int, float)):
                    by_pid[pid] = float(sm)
            for process in gpu.processes:
                if process.pid in by_pid:
                    process.gpu_utilization_percent = round(by_pid[process.pid], 1)


def _parse_nvidia_output(
    stdout: str, processes_by_uuid: Mapping[str, list[GpuProcess]] | None = None
) -> list[GpuMetrics]:
    """Parse the fixed nvidia-smi GPU CSV (nounits) into one entry per GPU.

    Empty or malformed lines are ignored. ``[N/A]`` and ``[Not Supported]``
    become null fields; a present GPU is never dropped just because a metric
    is unsupported.
    """
    by_uuid = processes_by_uuid or {}
    gpus: list[GpuMetrics] = []
    for line in stdout.splitlines():
        fields = [part.strip() for part in line.split(",")]
        if len(fields) < 16:
            continue
        uuid = _to_text(fields[1])
        memory_total = _to_int(fields[14])
        memory_used = _to_int(fields[15])
        gpus.append(
            GpuMetrics(
                vendor="nvidia",
                index=_to_int(fields[0]),
                uuid=uuid,
                model=_to_text(fields[2]),
                pci_bus_id=_to_text(fields[3]),
                integrated=False,
                pcie_generation=_to_int(fields[4]),
                pcie_width=_to_int(fields[5]),
                graphics_clock_mhz=_to_float(fields[6]),
                memory_clock_mhz=_to_float(fields[7]),
                utilization_percent=_to_float(fields[8]),
                memory_utilization_percent=_to_float(fields[9]),
                temperature_celsius=_to_float(fields[10]),
                fan_speed_percent=_to_float(fields[11]),
                power_watts=_to_float(fields[12]),
                power_limit_watts=_to_float(fields[13]),
                memory_total_bytes=memory_total * _MIB if memory_total is not None else None,
                memory_used_bytes=memory_used * _MIB if memory_used is not None else None,
                processes=by_uuid.get(uuid or "", []),
            )
        )
    return gpus


def _parse_nvidia_processes(stdout: str) -> dict[str, list[GpuProcess]]:
    """Map fixed nvidia-smi compute-apps CSV rows to their GPU UUID."""
    processes: dict[str, list[GpuProcess]] = {}
    for line in stdout.splitlines():
        fields = [part.strip() for part in line.split(",")]
        if len(fields) < 4:
            continue
        pid = _to_int(fields[0])
        uuid = _to_text(fields[1])
        if pid is None or not uuid:
            continue
        used_mib = _to_int(fields[3])
        processes.setdefault(uuid, []).append(
            GpuProcess(
                pid=pid,
                name=_to_text(fields[2]),
                type="C",
                memory_used_bytes=used_mib * _MIB if used_mib is not None else None,
            )
        )
    return processes


def _enrich_processes(
    processes: list[GpuProcess], reader: Callable[[int], Mapping[str, Any] | None]
) -> None:
    for process in processes:
        try:
            info = reader(process.pid)
        except Exception:  # noqa: BLE001 - a vanished process must not drop the GPU
            info = None
        if not info:
            continue
        if info.get("name"):
            process.name = str(info["name"])
        if info.get("username"):
            process.username = str(info["username"])
        for field_name in ("cpu_percent", "memory_percent"):
            value = info.get(field_name)
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                setattr(process, field_name, round(float(value), 2))


def _nvml_handle(module: Any, uuid: str) -> Any:
    try:
        return module.nvmlDeviceGetHandleByUUID(uuid)
    except TypeError:  # some bindings require bytes
        return module.nvmlDeviceGetHandleByUUID(uuid.encode())


def _nvml_attr(item: Any, name: str) -> Any:
    if isinstance(item, dict):
        return item.get(name)
    return getattr(item, name, None)


def _to_text(value: str | None) -> str | None:
    if value is None:
        return None
    text = value.strip()
    if not text or text.upper() in {"[N/A]", "[NOT SUPPORTED]", "N/A"}:
        return None
    return text


def _to_float(value: str | None) -> float | None:
    if value is None:
        return None
    try:
        result = float(value)
    except ValueError:
        return None  # e.g. "[Not Supported]"
    return result


def _to_int(value: str | None) -> int | None:
    if value is None:
        return None
    try:
        return int(float(value))
    except ValueError:
        return None
