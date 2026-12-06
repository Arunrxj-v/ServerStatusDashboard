"""CPU collector: utilization (overall + per-core), frequency, load, identity.

``psutil.cpu_percent(percpu=True, interval=None)`` measures against the last
call, so the collector primes it once at startup (construction); the first
collected sample is then measured over a real window. ``cpu_times_percent``
is primed the same way. ``nice`` is folded into ``user`` per the telemetry
contract; ``iowait`` is absent on some platforms (macOS) and reported as
None there.

The CPU temperature is NOT re-read here: the scheduler passes the temperature
collector's best CPU reading in via ``ctx.cpu_temperature``.
"""

from __future__ import annotations

import logging
import os
import platform
from collections.abc import Callable, Sequence
from typing import Any

import psutil

from app.collectors.base import CollectorContext
from app.models.telemetry import CpuMetrics, CpuTimesPercent

_log = logging.getLogger("homelab.agent.cpu")


def _default_cpu_percent_percpu() -> list[float]:
    return psutil.cpu_percent(percpu=True, interval=None)


def _default_cpu_times_percent() -> Any:
    return psutil.cpu_times_percent(interval=None)


def _default_cpu_freq() -> Any:
    return psutil.cpu_freq()


def _default_cpu_count(logical: bool) -> int | None:
    return psutil.cpu_count(logical=logical)


def _default_load_average() -> list[float]:
    # Guarded getattr: some platforms (Windows) have no os.getloadavg at all.
    getter = getattr(os, "getloadavg", None)
    if getter is None:
        raise NotImplementedError("os.getloadavg unavailable on this platform")
    return [float(value) for value in getter()]


def _default_read_cpuinfo() -> str | None:
    """/proc/cpuinfo contents, or None where unreadable (macOS, containers)."""
    try:
        with open("/proc/cpuinfo", encoding="utf-8", errors="replace") as handle:
            return handle.read()
    except OSError:
        return None


def _parse_cpu_model(cpuinfo: str | None) -> str | None:
    """CPU model string from /proc/cpuinfo; discovered, never assumed."""
    if not cpuinfo:
        return None
    for line in cpuinfo.splitlines():
        if line.startswith("model name") and ":" in line:
            value = line.split(":", 1)[1].strip()
            if value:
                return value
        elif line.startswith("Model") and ":" in line:
            # ARM (e.g. Raspberry Pi) exposes "Model" instead.
            value = line.split(":", 1)[1].strip()
            if value:
                return value
    return None


class CpuCollector:
    """Collects CpuMetrics. All system access is injectable for tests."""

    def __init__(
        self,
        *,
        cpu_percent_percpu: Callable[[], Sequence[float]] = _default_cpu_percent_percpu,
        cpu_times_percent: Callable[[], Any] = _default_cpu_times_percent,
        cpu_freq: Callable[[], Any] = _default_cpu_freq,
        cpu_count: Callable[[bool], int | None] = _default_cpu_count,
        load_average: Callable[[], list[float]] = _default_load_average,
        read_cpuinfo: Callable[[], str | None] = _default_read_cpuinfo,
    ) -> None:
        self._cpu_percent_percpu = cpu_percent_percpu
        self._cpu_times_percent = cpu_times_percent
        self._cpu_freq = cpu_freq
        self._cpu_count = cpu_count
        self._load_average = load_average
        self._model_name = _parse_cpu_model(read_cpuinfo())
        self._architecture = platform.machine() or None
        self._logical = _guarded(cpu_count, logical=True)
        self._physical = _guarded(cpu_count, logical=False)
        # Priming: both percent APIs measure since their previous call, so
        # the first collected sample must not be a since-startup artifact.
        _guarded(cpu_percent_percpu)
        _guarded(cpu_times_percent)

    async def collect(self, ctx: CollectorContext) -> CpuMetrics:
        per_core = self._per_core()
        usage = _mean(per_core)
        return CpuMetrics(
            model_name=self._model_name,
            architecture=self._architecture,
            logical_cores=self._logical,
            physical_cores=self._physical,
            usage_percent=usage,
            per_core=per_core,
            frequency_mhz=self._frequency("current"),
            frequency_min_mhz=self._frequency("min"),
            frequency_max_mhz=self._frequency("max"),
            load_average=self._load(),
            temperature_celsius=ctx.cpu_temperature,
            times=self._times(),
        )

    def _per_core(self) -> list[float] | None:
        """Per-core percentages in /proc/stat order (psutil preserves it)."""
        try:
            values = list(self._cpu_percent_percpu())
        except Exception as exc:  # noqa: BLE001 - field-level honesty, scheduler guards the rest
            _log.warning("cpu_percent failed: %s", exc)
            return None
        if not values:
            return None
        return [round(float(value), 1) for value in values]

    def _times(self) -> CpuTimesPercent | None:
        """Percent of measured ticks, nice folded into user (contract)."""
        try:
            times = self._cpu_times_percent()
        except Exception as exc:  # noqa: BLE001
            _log.warning("cpu_times_percent failed: %s", exc)
            return None
        if times is None:
            return None
        user = _field(times, "user")
        nice = _field(times, "nice")
        system = _field(times, "system")
        idle = _field(times, "idle")
        iowait = _field(times, "iowait")  # absent on macOS -> None
        if user is None and system is None and idle is None:
            return None
        folded = user + nice if user is not None and nice is not None else user
        return CpuTimesPercent(
            user=round(folded, 1) if folded is not None else None,
            system=round(system, 1) if system is not None else None,
            idle=round(idle, 1) if idle is not None else None,
            iowait=round(iowait, 1) if iowait is not None else None,
        )

    def _frequency(self, attribute: str) -> float | None:
        try:
            freq = self._cpu_freq()
        except Exception as exc:  # noqa: BLE001 - not supported on all platforms
            _log.debug("cpu_freq failed: %s", exc)
            return None
        value = getattr(freq, attribute, None)
        # Some platforms report 0.0 for min/max, which means "unknown".
        return round(float(value), 1) if value else None

    def _load(self) -> list[float] | None:
        try:
            return [round(value, 2) for value in self._load_average()]
        except (NotImplementedError, OSError, AttributeError):
            return None


def _mean(values: list[float] | None) -> float | None:
    if not values:
        return None
    return round(sum(values) / len(values), 1)


def _field(times: Any, name: str) -> float | None:
    value = getattr(times, name, None)
    return float(value) if value is not None else None


def _guarded(function: Callable, *args: Any, **kwargs: Any) -> Any | None:
    try:
        return function(*args, **kwargs)
    except Exception as exc:  # noqa: BLE001 - never fail agent startup on hardware
        _log.debug("%s failed: %s", getattr(function, "__name__", function), exc)
        return None
