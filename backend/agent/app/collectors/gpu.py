"""GPU collector — dynamic discovery, best effort, never fatal.

NVIDIA  : nvidia-smi CSV query.
AMD     : amdgpu sysfs (/sys/class/drm/card*/device).
Intel   : i915 sysfs; only reported when at least one real metric is readable,
          otherwise omitted rather than emitting an empty shell entry.

No GPU interfaces available -> empty list -> payload reports gpu: null.
"""

from __future__ import annotations

import logging
import shutil
import subprocess
from pathlib import Path

from app.models.telemetry import GpuMetrics

_log = logging.getLogger("homelab.agent.gpu")

_NVIDIA_QUERY = (
    "index,name,utilization.gpu,temperature.gpu,memory.used,memory.total,power.draw"
)
_NVIDIA_TIMEOUT_SECONDS = 5.0
_MIB = 1048576


def _to_float(value: str) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _to_int(value: str) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _read_sys(path: Path) -> str | None:
    try:
        return path.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return None


class GpuCollector:
    def __init__(self, drm_base: str = "/sys/class/drm", refresh_seconds: float = 5.0) -> None:
        self._drm_base = Path(drm_base)
        self._refresh = max(1.0, float(refresh_seconds))
        self._nvidia_path = shutil.which("nvidia-smi")
        self._cached: list[GpuMetrics] | None = None
        self._cached_at: float = 0.0

    def collect(self) -> list[GpuMetrics]:
        import time

        now = time.monotonic()
        if self._cached is not None and (now - self._cached_at) < self._refresh:
            return self._cached
        gpus: list[GpuMetrics] = []
        for vendor in (self._collect_nvidia, self._collect_amd, self._collect_intel):
            try:
                gpus.extend(vendor())
            except Exception as exc:  # noqa: BLE001 - GPU must never break the agent
                _log.warning("gpu collector %s failed: %s", vendor.__name__, exc)
        self._cached = gpus
        self._cached_at = now
        return gpus

    def _collect_nvidia(self) -> list[GpuMetrics]:
        if not self._nvidia_path:
            return []
        try:
            proc = subprocess.run(
                [self._nvidia_path, f"--query-gpu={_NVIDIA_QUERY}", "--format=csv,noheader,nounits"],
                capture_output=True,
                text=True,
                timeout=_NVIDIA_TIMEOUT_SECONDS,
            )
        except (subprocess.TimeoutExpired, OSError) as exc:
            _log.debug("nvidia-smi failed: %s", exc)
            return []
        if proc.returncode != 0:
            return []

        gpus: list[GpuMetrics] = []
        for line in proc.stdout.splitlines():
            fields = [part.strip() for part in line.split(",")]
            if len(fields) < 7:
                continue
            model = fields[1] or None
            memory_used = _to_int(fields[4])
            memory_total = _to_int(fields[5])
            gpus.append(
                GpuMetrics(
                    vendor="nvidia",
                    model=model,
                    utilization_percent=_to_float(fields[2]),
                    temperature_celsius=_to_float(fields[3]),
                    memory_used_bytes=memory_used * _MIB if memory_used is not None else None,
                    memory_total_bytes=memory_total * _MIB if memory_total is not None else None,
                    power_watts=_to_float(fields[6]),
                )
            )
        return gpus

    def _collect_amd(self) -> list[GpuMetrics]:
        return self._collect_drm_by_vendor("0x1002", "amd")

    def _collect_intel(self) -> list[GpuMetrics]:
        return self._collect_drm_by_vendor("0x8086", "intel")

    def _collect_drm_by_vendor(self, vendor_id: str, vendor: str) -> list[GpuMetrics]:
        gpus: list[GpuMetrics] = []
        if not self._drm_base.is_dir():
            return gpus
        for card_dir in sorted(self._drm_base.glob("card[0-9]*")):
            device_dir = card_dir / "device"
            if _read_sys(device_dir / "vendor") != vendor_id:
                continue

            utilization: float | None = None
            if vendor == "amd":
                busy = _to_int(_read_sys(device_dir / "gpu_busy_percent") or "")
                if busy is not None:
                    utilization = float(busy)
            else:
                # Intel i915 has no stable busy-percent sysfs interface.
                utilization = None

            vram_used = _to_int(_read_sys(device_dir / "mem_info_vram_used") or "")
            vram_total = _to_int(_read_sys(device_dir / "mem_info_vram_total") or "")

            temperature = self._drm_temperature(device_dir)
            power = self._drm_power(device_dir)

            # Omit cards where nothing at all is measurable (honesty over noise).
            measurable = any(
                value is not None for value in (utilization, temperature, vram_used, power)
            )
            if not measurable:
                continue

            gpus.append(
                GpuMetrics(
                    vendor=vendor,
                    model=_read_sys(device_dir / "product_name") or None,
                    utilization_percent=utilization,
                    temperature_celsius=temperature,
                    memory_used_bytes=vram_used if vram_used is not None else None,
                    memory_total_bytes=vram_total if vram_total is not None else None,
                    power_watts=power,
                )
            )
        return gpus

    @staticmethod
    def _drm_temperature(device_dir: Path) -> float | None:
        for hwmon_dir in sorted(device_dir.glob("hwmon/hwmon*")):
            raw = _read_sys(hwmon_dir / "temp1_input")
            if raw is None:
                continue
            try:
                celsius = int(raw) / 1000.0
            except ValueError:
                continue
            if -20.0 < celsius <= 130.0:
                return round(celsius, 1)
        return None

    @staticmethod
    def _drm_power(device_dir: Path) -> float | None:
        for hwmon_dir in sorted(device_dir.glob("hwmon/hwmon*")):
            for name in ("power1_average", "power1_input"):
                raw = _read_sys(hwmon_dir / name)
                if raw is None:
                    continue
                try:
                    return round(int(raw) / 1_000_000.0, 2)  # microwatts -> watts
                except ValueError:
                    continue
        return None
