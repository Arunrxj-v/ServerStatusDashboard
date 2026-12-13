"""GPU collector — dynamic discovery, best effort, never fabricated.

(a) amdgpu via sysfs /sys/class/drm/card*/device: gpu_busy_percent, hwmon
    temperature, VRAM used/total, average power, product name.
(b) NVIDIA via nvidia-smi — the single sanctioned external binary — called
    with an argv list (never shell=True) and FIXED query arguments, and only
    when shutil.which finds it.
(c) Neither discoverable (e.g. a macOS dev machine) -> empty list.

Results are cached for a few seconds (default 5) so the 2 s tick does not
hammer sysfs or spawn nvidia-smi on every sample.
"""

from __future__ import annotations

import asyncio
import logging
import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any

from app.collectors.base import CollectorContext
from app.models.telemetry import GpuMetrics

_log = logging.getLogger("homelab.agent.gpu")

AMD_VENDOR_ID = "0x1002"
_MIB = 1048576
_NVIDIA_TIMEOUT_SECONDS = 3.0

# Fixed nvidia-smi query arguments (single sanctioned external binary). The
# field order is also the parser contract below; keep the two in sync.
_NVIDIA_ARGS = [
    "--query-gpu=name,utilization.gpu,temperature.gpu,memory.total,memory.used,power.draw",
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


async def _default_nvidia_query(binary: str) -> str | None:
    """Run nvidia-smi with a fixed argv list; stdout text, or None."""
    global _nvidia_failure_reported
    try:
        process = await asyncio.create_subprocess_exec(
            binary,
            *_NVIDIA_ARGS,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except OSError as exc:
        _report_nvidia_failure(f"could not execute {binary}: {exc}")
        return None
    try:
        stdout, stderr = await asyncio.wait_for(
            process.communicate(), timeout=_NVIDIA_TIMEOUT_SECONDS
        )
    except asyncio.TimeoutError:
        try:
            process.kill()
        except ProcessLookupError:  # exited between the timeout and the kill
            pass
        await process.wait()
        _report_nvidia_failure(f"timed out after {_NVIDIA_TIMEOUT_SECONDS:g}s")
        return None
    if process.returncode != 0:
        detail = stderr.decode("utf-8", errors="replace").strip()
        _report_nvidia_failure(
            f"exit {process.returncode}" + (f": {detail[:300]}" if detail else "")
        )
        return None
    _nvidia_failure_reported = False
    return stdout.decode("utf-8", errors="replace")


class GpuCollector:
    """Collects list[GpuMetrics]. Discovery is injectable for tests."""

    def __init__(
        self,
        *,
        drm_base: str | Path = "/sys/class/drm",
        which: Callable[[str], str | None] = _default_which,
        read_text: Callable[[Path], str | None] = _default_read_text,
        nvidia_query: Callable[[str], Any] | None = None,
        refresh_seconds: float = 5.0,
    ) -> None:
        self._drm_base = Path(drm_base)
        self._which = which
        self._read_text = read_text
        self._nvidia_query = nvidia_query or _default_nvidia_query
        self._refresh = max(1.0, float(refresh_seconds))
        self._cache: list[GpuMetrics] | None = None
        self._cached_at: float | None = None

    async def collect(self, ctx: CollectorContext) -> list[GpuMetrics]:
        now = ctx.monotonic()
        if self._cache is not None and self._cached_at is not None:
            if now - self._cached_at < self._refresh:
                return self._cache
        gpus: list[GpuMetrics] = []
        for vendor in (self._collect_amd, self._collect_nvidia):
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
        return _parse_nvidia_output(stdout)


def _parse_nvidia_output(stdout: str) -> list[GpuMetrics]:
    """Parse fixed nvidia-smi CSV output (nounits) into one entry per GPU.

    Empty or malformed lines are ignored. ``[N/A]`` and ``[Not Supported]``
    become null fields; a present GPU is never dropped just because a metric
    is unsupported.
    """
    gpus: list[GpuMetrics] = []
    for line in stdout.splitlines():
        fields = [part.strip() for part in line.split(",")]
        if len(fields) < 6:
            continue
        memory_total = _to_int(fields[3])
        memory_used = _to_int(fields[4])
        gpus.append(
            GpuMetrics(
                vendor="nvidia",
                model=fields[0] or None,
                utilization_percent=_to_float(fields[1]),
                temperature_celsius=_to_float(fields[2]),
                memory_used_bytes=memory_used * _MIB if memory_used is not None else None,
                memory_total_bytes=memory_total * _MIB if memory_total is not None else None,
                power_watts=_to_float(fields[5]),
            )
        )
    return gpus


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
