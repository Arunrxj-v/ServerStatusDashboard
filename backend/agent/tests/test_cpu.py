"""CPU sampling: delta math, first-sample honesty, per-core and time breakdown."""

import time
from collections import namedtuple

import pytest

from app.collectors import cpu as cpu_mod
from app.collectors.cpu import CpuCollector

CoreTimes = namedtuple(
    "CoreTimes", "user nice system idle iowait irq softirq steal"
)


def _core(user, nice, system, idle, iowait):
    return CoreTimes(user, nice, system, idle, iowait, 0, 0, 0)


OLD = [_core(100, 0, 50, 800, 50)] * 2
# Per-core deltas: user +50, system +10, idle +80, iowait +10 -> total 150
# busy delta = 60 -> 40% busy, idle 53.3%, user(with nice) 33.3%
NEW = [_core(150, 0, 60, 880, 60)] * 2


def test_first_sample_is_not_a_valid_reading(monkeypatch):
    collector = CpuCollector()
    # Baseline was captured milliseconds ago inside __init__.
    monkeypatch.setattr(cpu_mod.psutil, "cpu_times", lambda percpu=False: NEW)
    metrics = collector.collect()
    assert metrics.usage_percent is None
    assert metrics.per_core is None
    assert metrics.times is None


def test_utilization_from_deltas(monkeypatch):
    collector = CpuCollector()
    collector._baseline = OLD
    collector._baseline_at = time.monotonic() - 2.0
    monkeypatch.setattr(cpu_mod.psutil, "cpu_times", lambda percpu=False: NEW)
    metrics = collector.collect()
    assert metrics.usage_percent == pytest.approx(40.0)
    assert metrics.per_core == [pytest.approx(40.0)] * 2
    assert metrics.times.user == pytest.approx(33.3, abs=0.15)
    assert metrics.times.system == pytest.approx(6.7, abs=0.15)
    assert metrics.times.idle == pytest.approx(53.3, abs=0.15)
    assert metrics.times.iowait == pytest.approx(6.7, abs=0.15)
    # Percentages of the measured window sum to 100.
    total = metrics.times.user + metrics.times.system + metrics.times.idle + metrics.times.iowait
    assert total == pytest.approx(100.0, abs=0.2)


def test_zero_delta_window_is_invalid(monkeypatch):
    collector = CpuCollector()
    collector._baseline = OLD
    collector._baseline_at = time.monotonic() - 2.0
    monkeypatch.setattr(cpu_mod.psutil, "cpu_times", lambda percpu=False: OLD)
    metrics = collector.collect()
    assert metrics.usage_percent is None


def test_baseline_advances(monkeypatch):
    collector = CpuCollector()
    collector._baseline = OLD
    collector._baseline_at = time.monotonic() - 2.0
    monkeypatch.setattr(cpu_mod.psutil, "cpu_times", lambda percpu=False: NEW)
    collector.collect()
    assert collector._baseline is NEW


def test_static_fields_present():
    collector = CpuCollector()
    metrics = collector.collect()
    assert metrics.logical_cores is None or metrics.logical_cores >= 1
    assert metrics.load_average is None or len(metrics.load_average) == 3
