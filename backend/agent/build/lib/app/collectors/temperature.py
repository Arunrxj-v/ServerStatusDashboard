"""Temperature and fan collector with a three-tier source priority.

1. ``psutil.sensors_temperatures()`` / ``sensors_fans()`` — read via guarded
   getattr; NotImplementedError/AttributeError (macOS, some containers)
   degrades to tier 2. Readings here carry the richly-labeled "lm-sensors"
   source tag from the contract.
2. /sys/class/hwmon directly (tempN_input with tempN_label label files).
3. /sys/class/thermal thermal zones.

Driver placeholder zeros and absurd values are dropped rather than reported —
an unreadable sensor is never represented as 0°C.

The best CPU temperature heuristic (labels containing 'Package id', 'Tctl',
'k10temp', 'coretemp', 'cpu', in that order) lives in :func:`pick_cpu_temperature`
and is applied by the scheduler, which injects the result into the CPU
collector's context.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import psutil

from app.collectors.base import CollectorContext
from app.models.telemetry import FanReading, TemperatureReading

_log = logging.getLogger("homelab.agent.temperature")

_MIN_CELSIUS = -20.0
_MAX_CELSIUS = 130.0

# Label fragments that identify a CPU temperature reading, best first.
_CPU_TEMPERATURE_HINTS = ("package id", "tctl", "k10temp", "coretemp", "cpu")


@dataclass
class TemperatureSnapshot:
    """One collection pass: temperature and fan readings."""

    temperatures: list[TemperatureReading] = field(default_factory=list)
    fans: list[FanReading] = field(default_factory=list)


def _default_sensors_temperatures() -> dict[str, list[Any]] | None:
    getter = getattr(psutil, "sensors_temperatures", None)
    if getter is None:
        return None
    try:
        return getter()
    except (NotImplementedError, AttributeError, OSError):
        return None


def _default_sensors_fans() -> dict[str, list[Any]] | None:
    getter = getattr(psutil, "sensors_fans", None)
    if getter is None:
        return None
    try:
        return getter()
    except (NotImplementedError, AttributeError, OSError):
        return None


def _default_read_text(path: Path) -> str | None:
    try:
        return path.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return None


def pick_cpu_temperature(readings: list[TemperatureReading]) -> float | None:
    """Best single CPU temperature from the collected readings, if any."""
    for hint in _CPU_TEMPERATURE_HINTS:
        for reading in readings:
            if hint in reading.label.lower():
                return reading.celsius
    return None


class TemperatureCollector:
    """Collects a TemperatureSnapshot. Filesystem access is injectable."""

    def __init__(
        self,
        *,
        sensors_temperatures: Callable[[], dict[str, list[Any]] | None] = (
            _default_sensors_temperatures
        ),
        sensors_fans: Callable[[], dict[str, list[Any]] | None] = _default_sensors_fans,
        hwmon_base: str | Path = "/sys/class/hwmon",
        thermal_base: str | Path = "/sys/class/thermal",
        read_text: Callable[[Path], str | None] = _default_read_text,
    ) -> None:
        self._sensors_temperatures = sensors_temperatures
        self._sensors_fans = sensors_fans
        self._hwmon_base = Path(hwmon_base)
        self._thermal_base = Path(thermal_base)
        self._read_text = read_text

    async def collect(self, ctx: CollectorContext) -> TemperatureSnapshot:
        snapshot = self._from_psutil()
        if snapshot is None or not snapshot.temperatures:
            snapshot = self._from_hwmon()
        if not snapshot.temperatures:
            thermal = self._from_thermal()
            if thermal.temperatures:
                snapshot = thermal
        return snapshot

    # ------------------------------------------------------------------ tier 1
    def _from_psutil(self) -> TemperatureSnapshot | None:
        temperatures: list[TemperatureReading] = []
        fans: list[FanReading] = []
        chips = self._sensors_temperatures()
        if chips:
            for chip, entries in chips.items():
                for entry in entries or []:
                    label = getattr(entry, "label", None) or chip
                    celsius = _valid_celsius(getattr(entry, "current", None))
                    if celsius is not None:
                        temperatures.append(
                            TemperatureReading(
                                label=f"{chip} {label}" if label != chip else chip,
                                celsius=celsius,
                                source="lm-sensors",
                            )
                        )
        fan_chips = self._sensors_fans()
        if fan_chips:
            for chip, entries in fan_chips.items():
                for entry in entries or []:
                    label = getattr(entry, "label", None) or chip
                    rpm = _valid_rpm(getattr(entry, "current", None))
                    if rpm is not None:
                        fans.append(
                            FanReading(label=f"{chip} {label}" if label != chip else chip, rpm=rpm)
                        )
        return TemperatureSnapshot(temperatures, fans)

    # ------------------------------------------------------------------ tier 2
    def _from_hwmon(self) -> TemperatureSnapshot:
        temperatures: list[TemperatureReading] = []
        fans: list[FanReading] = []
        if not self._hwmon_base.is_dir():
            return TemperatureSnapshot(temperatures, fans)
        for hwmon_dir in sorted(self._hwmon_base.glob("hwmon*")):
            chip = self._read_text(hwmon_dir / "name") or hwmon_dir.name
            for entry in sorted(hwmon_dir.glob("temp*_input")):
                celsius = _valid_celsius(_milli(self._read_text(entry)))
                if celsius is None:
                    continue
                index = entry.name.split("_", 1)[0]
                label = self._read_text(hwmon_dir / f"{index}_label")
                temperatures.append(
                    TemperatureReading(
                        label=f"{chip} {label}" if label else f"{chip} {index}",
                        celsius=celsius,
                        source="hwmon",
                    )
                )
            for entry in sorted(hwmon_dir.glob("fan*_input")):
                rpm = _valid_rpm(_read_int(self._read_text(entry)))
                if rpm is None:
                    continue
                index = entry.name.split("_", 1)[0]
                label = self._read_text(hwmon_dir / f"{index}_label")
                fans.append(
                    FanReading(label=f"{chip} {label}" if label else f"{chip} {index}", rpm=rpm)
                )
        return TemperatureSnapshot(temperatures, fans)

    # ------------------------------------------------------------------ tier 3
    def _from_thermal(self) -> TemperatureSnapshot:
        temperatures: list[TemperatureReading] = []
        if not self._thermal_base.is_dir():
            return TemperatureSnapshot(temperatures, [])
        for zone in sorted(self._thermal_base.glob("thermal_zone*")):
            zone_type = self._read_text(zone / "type")
            if not zone_type:
                continue
            celsius = _valid_celsius(_milli(self._read_text(zone / "temp")))
            if celsius is None:
                continue
            temperatures.append(
                TemperatureReading(label=zone_type, celsius=celsius, source="thermal")
            )
        return TemperatureSnapshot(temperatures, [])


def _milli(raw: str | None) -> float | None:
    """hwmon values are milli-degrees; parse defensively."""
    if raw is None:
        return None
    try:
        return int(raw) / 1000.0
    except ValueError:
        return None


def _read_int(raw: str | None) -> float | None:
    if raw is None:
        return None
    try:
        return int(raw)
    except ValueError:
        return None


def _valid_celsius(value: object) -> float | None:
    """Reject driver placeholder zeros and impossible values."""
    if not isinstance(value, (int, float)):
        return None
    celsius = float(value)
    if celsius == 0.0 or celsius < _MIN_CELSIUS or celsius > _MAX_CELSIUS:
        return None
    return round(celsius, 1)


def _valid_rpm(value: object) -> float | None:
    if not isinstance(value, (int, float)):
        return None
    rpm = float(value)
    if rpm <= 0.0 or rpm > 100_000.0:
        return None
    return round(rpm)
