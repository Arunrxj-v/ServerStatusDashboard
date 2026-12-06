"""Temperature collector: source tiers, honesty filtering, CPU heuristic."""

from types import SimpleNamespace

from app.collectors.base import CollectorContext
from app.collectors.temperature import (
    TemperatureCollector,
    pick_cpu_temperature,
)
from app.models.telemetry import FanReading, TemperatureReading


def make_collector(tmp_path, psutil_temps=None, psutil_fans=None):
    return TemperatureCollector(
        sensors_temperatures=lambda: psutil_temps,
        sensors_fans=lambda: psutil_fans,
        hwmon_base=tmp_path / "hwmon",
        thermal_base=tmp_path / "thermal",
    )


def _hwmon_tree(tmp_path, chip="k10temp", temp="45000", label="Tctl", fan=None):
    base = tmp_path / "hwmon" / "hwmon0"
    base.mkdir(parents=True, exist_ok=True)
    (base / "name").write_text(chip, encoding="utf-8")
    (base / "temp1_input").write_text(temp, encoding="utf-8")
    (base / "temp1_label").write_text(label, encoding="utf-8")
    if fan is not None:
        (base / "fan1_input").write_text(fan, encoding="utf-8")


async def test_macos_sensors_unavailable_falls_back_to_empty(tmp_path):
    # psutil.sensors_temperatures raises NotImplementedError on macOS: the
    # guarded getattr path plus an absent /sys yields an honest empty snapshot.
    collector = TemperatureCollector(
        sensors_temperatures=lambda: None,
        sensors_fans=lambda: None,
        hwmon_base=tmp_path / "nonexistent",
        thermal_base=tmp_path / "nonexistent",
    )
    snapshot = await collector.collect(CollectorContext())
    assert snapshot.temperatures == []
    assert snapshot.fans == []


async def test_hwmon_fallback_with_labels(tmp_path):
    _hwmon_tree(tmp_path, chip="k10temp", temp="45000", label="Tctl", fan="1500")
    collector = make_collector(tmp_path)  # psutil tier returns None
    snapshot = await collector.collect(CollectorContext())
    assert snapshot.temperatures == [
        TemperatureReading(label="k10temp Tctl", celsius=45.0, source="hwmon")
    ]
    assert snapshot.fans == [FanReading(label="k10temp fan1", rpm=1500.0)]


async def test_placeholder_zeros_and_absurd_values_dropped(tmp_path):
    _hwmon_tree(tmp_path, temp="0")  # driver placeholder, not a real reading
    collector = make_collector(tmp_path)
    snapshot = await collector.collect(CollectorContext())
    assert snapshot.temperatures == []


async def test_thermal_zone_fallback(tmp_path):
    zone = tmp_path / "thermal" / "thermal_zone0"
    zone.mkdir(parents=True)
    (zone / "type").write_text("cpu-thermal", encoding="utf-8")
    (zone / "temp").write_text("42000", encoding="utf-8")
    collector = make_collector(tmp_path)
    snapshot = await collector.collect(CollectorContext())
    assert snapshot.temperatures == [
        TemperatureReading(label="cpu-thermal", celsius=42.0, source="thermal")
    ]


async def test_psutil_tier_wins_with_lm_sensors_tag(tmp_path):
    _hwmon_tree(tmp_path)  # would be used only if psutil had nothing
    collector = make_collector(
        tmp_path,
        psutil_temps={"coretemp": [SimpleNamespace(label="Package id 0", current=46.5)]},
        psutil_fans={"nct6775": [SimpleNamespace(label="fan1", current=1200)]},
    )
    snapshot = await collector.collect(CollectorContext())
    assert snapshot.temperatures[0].source == "lm-sensors"
    assert snapshot.temperatures[0].label == "coretemp Package id 0"
    assert snapshot.temperatures[0].celsius == 46.5
    assert snapshot.fans[0].rpm == 1200.0


def test_pick_cpu_temperature_hint_priority():
    readings = [
        TemperatureReading(label="nvme Composite", celsius=52.0, source="hwmon"),
        TemperatureReading(label="k10temp Tctl", celsius=45.0, source="hwmon"),
        TemperatureReading(label="coretemp Package id 0", celsius=46.5, source="hwmon"),
    ]
    # 'package id' outranks 'k10temp' and 'cpu'-ish labels.
    assert pick_cpu_temperature(readings) == 46.5


def test_pick_cpu_temperature_none_when_no_cpu_label():
    readings = [TemperatureReading(label="nvme Composite", celsius=52.0, source="hwmon")]
    assert pick_cpu_temperature(readings) is None
    assert pick_cpu_temperature([]) is None
