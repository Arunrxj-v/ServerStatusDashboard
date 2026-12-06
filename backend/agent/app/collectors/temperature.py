"""Temperature and fan collector.

Source priority:
1. `sensors -j` (lm-sensors) — best labels,
2. /sys/class/hwmon (kernel hwmon),
3. /sys/class/thermal (thermal zones).

Readings that drivers report as 0, or absurd values, are dropped rather than
reported — unsupported sensors are never represented as zero.
"""

from __future__ import annotations

import json
import logging
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

from app.models.telemetry import FanReading, TemperatureReading

_log = logging.getLogger("homelab.agent.temperature")

_MIN_CELSIUS = -20.0
_MAX_CELSIUS = 130.0
_SENSORS_TIMEOUT_SECONDS = 3.0

# Label fragments that identify a CPU temperature, best first.
_CPU_TEMPERATURE_HINTS = ("package id", "tdie", "tctl", "package", "k10temp", "cpu")


@dataclass
class TemperatureSnapshot:
    temperatures: list[TemperatureReading] = field(default_factory=list)
    fans: list[FanReading] = field(default_factory=list)


def pick_cpu_temperature(readings: list[TemperatureReading]) -> float | None:
    for hint in _CPU_TEMPERATURE_HINTS:
        for reading in readings:
            if hint in reading.label.lower():
                return reading.celsius
    return None


class TemperatureCollector:
    def __init__(
        self,
        hwmon_base: str = "/sys/class/hwmon",
        thermal_base: str = "/sys/class/thermal",
    ) -> None:
        self._hwmon_base = Path(hwmon_base)
        self._thermal_base = Path(thermal_base)
        self._sensors_missing = False

    def collect(self) -> TemperatureSnapshot:
        snapshot = self._from_sensors_command()
        if snapshot is None or not snapshot.temperatures:
            snapshot = self._from_hwmon()
        if not snapshot.temperatures:
            thermal = self._from_thermal()
            if thermal:
                snapshot = thermal
        return snapshot

    def _from_sensors_command(self) -> TemperatureSnapshot | None:
        if self._sensors_missing:
            return None
        try:
            proc = subprocess.run(
                ["sensors", "-j"],
                capture_output=True,
                text=True,
                timeout=_SENSORS_TIMEOUT_SECONDS,
            )
        except (FileNotFoundError, subprocess.TimeoutExpired, OSError):
            self._sensors_missing = True
            return None
        if proc.returncode != 0:
            return None
        try:
            data = json.loads(proc.stdout)
        except ValueError:
            return None

        temperatures: list[TemperatureReading] = []
        fans: list[FanReading] = []
        if not isinstance(data, dict):
            return TemperatureSnapshot(temperatures, fans)

        for _chip, features in data.items():
            if not isinstance(features, dict):
                continue
            for label, readings in features.items():
                if label == "Adapter" or not isinstance(readings, dict):
                    continue
                for key, value in readings.items():
                    if not key.endswith("_input"):
                        continue
                    if key.startswith("temp"):
                        celsius = _valid_celsius(value)
                        if celsius is not None:
                            temperatures.append(
                                TemperatureReading(label=label, celsius=celsius, source="lm-sensors")
                            )
                    elif key.startswith("fan"):
                        rpm = _valid_rpm(value)
                        if rpm is not None:
                            fans.append(FanReading(label=label, rpm=rpm))
        return TemperatureSnapshot(temperatures, fans)

    def _from_hwmon(self) -> TemperatureSnapshot:
        temperatures: list[TemperatureReading] = []
        fans: list[FanReading] = []
        if not self._hwmon_base.is_dir():
            return TemperatureSnapshot(temperatures, fans)

        for hwmon_dir in sorted(self._hwmon_base.glob("hwmon*")):
            chip = _read_text(hwmon_dir / "name") or hwmon_dir.name
            for entry in sorted(hwmon_dir.glob("temp*_input")):
                raw = _read_text(entry)
                if raw is None:
                    continue
                try:
                    celsius = int(raw.strip()) / 1000.0
                except ValueError:
                    continue
                celsius = _valid_celsius(celsius)
                if celsius is None:
                    continue
                index = entry.name.split("_", 1)[0]
                label = _read_text(hwmon_dir / f"{index}_label") or f"{chip} {index}"
                temperatures.append(TemperatureReading(label=label, celsius=celsius, source="hwmon"))
            for entry in sorted(hwmon_dir.glob("fan*_input")):
                raw = _read_text(entry)
                if raw is None:
                    continue
                try:
                    rpm = _valid_rpm(int(raw.strip()))
                except ValueError:
                    continue
                if rpm is None:
                    continue
                index = entry.name.split("_", 1)[0]
                label = _read_text(hwmon_dir / f"{index}_label") or f"{chip} {index}"
                fans.append(FanReading(label=label, rpm=rpm))
        return TemperatureSnapshot(temperatures, fans)

    def _from_thermal(self) -> TemperatureSnapshot:
        temperatures: list[TemperatureReading] = []
        if not self._thermal_base.is_dir():
            return TemperatureSnapshot(temperatures, [])

        for zone in sorted(self._thermal_base.glob("thermal_zone*")):
            zone_type = _read_text(zone / "type")
            raw = _read_text(zone / "temp")
            if zone_type is None or raw is None:
                continue
            try:
                celsius = int(raw.strip()) / 1000.0
            except ValueError:
                continue
            celsius = _valid_celsius(celsius)
            if celsius is None:
                continue
            temperatures.append(TemperatureReading(label=zone_type, celsius=celsius, source="thermal"))
        return TemperatureSnapshot(temperatures, [])


def _read_text(path: Path) -> str | None:
    try:
        return path.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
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
    return round(rpm, 0)
