"""CPU collector: utilization (overall + per-core), frequency, load, model info.

Utilization is computed from cpu_times deltas against a stored baseline.
The first sample after startup is never reported as a utilization reading:
a delta window shorter than _MIN_VALID_ELAPSED_SECONDS yields None instead
of a fabricated 0%.
"""

from __future__ import annotations

import logging
import platform
import time
from collections.abc import Sequence
from typing import Any

import psutil

from app.models.telemetry import CpuMetrics, CpuTimesPercent

_log = logging.getLogger("homelab.agent.cpu")

_MIN_VALID_ELAPSED_SECONDS = 0.5


def _read_cpu_model() -> str | None:
    """CPU model string from /proc/cpuinfo (Linux). None when not available."""
    try:
        with open("/proc/cpuinfo", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if line.startswith("model name") and ":" in line:
                    value = line.split(":", 1)[1].strip()
                    if value:
                        return value
                elif line.startswith("Model") and ":" in line:
                    # ARM (e.g. Raspberry Pi) exposes "Model" instead.
                    value = line.split(":", 1)[1].strip()
                    if value:
                        return value
    except OSError:
        return None
    return None


def _delta(old: Any, new: Any, field: str) -> float:
    return max(0.0, float(getattr(new, field, 0.0) or 0.0) - float(getattr(old, field, 0.0) or 0.0))


class CpuCollector:
    def __init__(self) -> None:
        self._model_name = _read_cpu_model()
        self._arch = platform.machine() or None
        try:
            self._logical = psutil.cpu_count(logical=True)
        except Exception:  # noqa: BLE001 - defensive: never fail agent startup
            self._logical = None
        try:
            self._physical = psutil.cpu_count(logical=False)
        except Exception:  # noqa: BLE001
            self._physical = None
        try:
            self._baseline: Sequence[Any] | None = psutil.cpu_times(percpu=True)
            self._baseline_at = time.monotonic()
        except Exception:  # noqa: BLE001
            self._baseline = None
            self._baseline_at = 0.0

    def collect(self) -> CpuMetrics:
        current: Sequence[Any] | None = None
        try:
            current = psutil.cpu_times(percpu=True)
        except Exception as exc:  # noqa: BLE001
            _log.warning("cpu_times failed: %s", exc)

        usage: float | None = None
        per_core: list[float] | None = None
        times: CpuTimesPercent | None = None
        if current is not None and self._baseline:
            elapsed = time.monotonic() - self._baseline_at
            usage, per_core, times = self._compute(self._baseline, current, elapsed)
            self._baseline = current
            self._baseline_at = time.monotonic()

        return CpuMetrics(
            model_name=self._model_name,
            architecture=self._arch,
            logical_cores=self._logical,
            physical_cores=self._physical,
            usage_percent=usage,
            per_core=per_core,
            frequency_mhz=self._frequency("current"),
            frequency_min_mhz=self._frequency("min"),
            frequency_max_mhz=self._frequency("max"),
            load_average=self._load_average(),
            temperature_celsius=None,  # injected by TelemetryCollector from temperature readings
            times=times,
        )

    def _compute(
        self, old: Sequence[Any], new: Sequence[Any], elapsed: float
    ) -> tuple[float | None, list[float] | None, CpuTimesPercent | None]:
        if elapsed < _MIN_VALID_ELAPSED_SECONDS or not old or not new or len(old) != len(new):
            return None, None, None

        fields = [f for f in old[0]._fields if f in new[0]._fields]
        per_core_usage: list[float] = []
        agg = {f: 0.0 for f in fields}
        total_all = 0.0

        for o, n in zip(old, new, strict=False):
            deltas = {f: _delta(o, n, f) for f in fields}
            total = sum(deltas.values())
            total_all += total
            for f in fields:
                agg[f] += deltas[f]
            # A core that produced no ticks in the window measured zero activity.
            if total > 0:
                busy = total - deltas.get("idle", 0.0) - deltas.get("iowait", 0.0)
                per_core_usage.append(round(busy / total * 100.0, 1))
            else:
                per_core_usage.append(0.0)

        if total_all <= 0.0:
            return None, None, None

        idle = agg.get("idle", 0.0)
        iowait = agg.get("iowait", 0.0)
        usage = round((total_all - idle - iowait) / total_all * 100.0, 1)
        times = CpuTimesPercent(
            user=round((agg.get("user", 0.0) + agg.get("nice", 0.0)) / total_all * 100.0, 1),
            system=round(agg.get("system", 0.0) / total_all * 100.0, 1),
            idle=round(idle / total_all * 100.0, 1),
            iowait=round(iowait / total_all * 100.0, 1),
        )
        return usage, per_core_usage, times

    def _frequency(self, attribute: str) -> float | None:
        try:
            freq = psutil.cpu_freq()
        except Exception:  # noqa: BLE001 - not supported on all platforms
            return None
        if freq is None:
            return None
        value = getattr(freq, attribute, None)
        if not value:
            return None
        return round(float(value), 1)

    def _load_average(self) -> list[float] | None:
        try:
            return [round(float(x), 2) for x in psutil.getloadavg()]
        except (NotImplementedError, OSError, AttributeError):
            return None
