"""Temperature sources: lm-sensors JSON, hwmon sysfs, thermal zones, filtering."""

import json
import subprocess

from app.collectors import temperature as temperature_mod
from app.collectors.temperature import TemperatureCollector, pick_cpu_temperature

SENSORS_JSON = {
    "k10temp-pci-00c3": {
        "Adapter": "PCI adapter",
        "Tctl": {"temp1_input": 41.875},
    },
    "coretemp-isa-0000": {
        "Adapter": "ISA adapter",
        "Package id 0": {"temp1_input": 45.0, "temp1_max": 84.0},
        "Core 0": {"temp2_input": 44.0},
    },
    "nct6775-*": {
        "Adapter": "ISA adapter",
        "fan1": {"fan1_input": 1734.0},
    },
}


def test_sensors_json_parsed(monkeypatch):
    def fake_run(args, **kwargs):
        return subprocess.CompletedProcess(args, 0, stdout=json.dumps(SENSORS_JSON))

    monkeypatch.setattr(temperature_mod.subprocess, "run", fake_run)
    snapshot = TemperatureCollector().collect()
    labels = {r.label for r in snapshot.temperatures}
    assert labels == {"Tctl", "Package id 0", "Core 0"}
    assert all(r.source == "lm-sensors" for r in snapshot.temperatures)
    assert snapshot.fans[0].rpm == 1734.0


def test_sensors_missing_falls_back_to_hwmon(monkeypatch, tmp_path):
    def missing_run(args, **kwargs):
        raise FileNotFoundError("no sensors binary")

    monkeypatch.setattr(temperature_mod.subprocess, "run", missing_run)

    hwmon = tmp_path / "hwmon0"
    hwmon.mkdir()
    (hwmon / "name").write_text("coretemp")
    (hwmon / "temp1_input").write_text("45000")
    (hwmon / "temp1_label").write_text("Package id 0")
    (hwmon / "temp2_input").write_text("0")  # driver placeholder -> dropped
    (hwmon / "fan1_input").write_text("1800")

    collector = TemperatureCollector(hwmon_base=str(tmp_path), thermal_base=str(tmp_path / "missing"))
    snapshot = collector.collect()

    assert [r.celsius for r in snapshot.temperatures] == [45.0]
    assert snapshot.temperatures[0].source == "hwmon"
    assert snapshot.temperatures[0].label == "Package id 0"
    assert snapshot.fans[0].rpm == 1800


def test_absurd_values_dropped(monkeypatch, tmp_path):
    monkeypatch.setattr(
        temperature_mod.subprocess, "run", lambda a, **k: (_ for _ in ()).throw(FileNotFoundError())
    )
    hwmon = tmp_path / "hwmon0"
    hwmon.mkdir()
    (hwmon / "name").write_text("acpitz")
    (hwmon / "temp1_input").write_text("130500")  # 130.5 C -> impossible, dropped
    (hwmon / "temp2_input").write_text("-2500")  # -2.5 C -> allowed
    collector = TemperatureCollector(hwmon_base=str(tmp_path), thermal_base=str(tmp_path / "nope"))
    snapshot = collector.collect()
    assert [r.celsius for r in snapshot.temperatures] == [-2.5]


def test_thermal_zone_fallback(monkeypatch, tmp_path):
    monkeypatch.setattr(
        temperature_mod.subprocess, "run", lambda a, **k: (_ for _ in ()).throw(FileNotFoundError())
    )
    zone = tmp_path / "thermal_zone0"
    zone.mkdir()
    (zone / "type").write_text("x86_pkg_temp")
    (zone / "temp").write_text("44000")
    collector = TemperatureCollector(
        hwmon_base=str(tmp_path / "no-hwmon"), thermal_base=str(tmp_path)
    )
    snapshot = collector.collect()
    assert snapshot.temperatures[0].label == "x86_pkg_temp"
    assert snapshot.temperatures[0].source == "thermal"
    assert snapshot.temperatures[0].celsius == 44.0


def test_sensors_binary_missing_is_cached(monkeypatch, tmp_path):
    calls = {"count": 0}

    def missing_run(args, **kwargs):
        calls["count"] += 1
        raise FileNotFoundError("no sensors binary")

    monkeypatch.setattr(temperature_mod.subprocess, "run", missing_run)
    collector = TemperatureCollector(
        hwmon_base=str(tmp_path / "no"), thermal_base=str(tmp_path / "no")
    )
    collector.collect()
    collector.collect()
    assert calls["count"] == 1  # not retried every cycle


def test_pick_cpu_temperature():
    from app.models.telemetry import TemperatureReading

    readings = [
        TemperatureReading(label="Core 0", celsius=44.0, source="hwmon"),
        TemperatureReading(label="Package id 0", celsius=46.5, source="hwmon"),
        TemperatureReading(label="NVMe Composite", celsius=50.0, source="hwmon"),
    ]
    assert pick_cpu_temperature(readings) == 46.5
    assert pick_cpu_temperature(readings[:1]) is None
