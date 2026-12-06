"""Memory metrics: field mapping and the available-memory pressure calculation."""

from collections import namedtuple

import pytest

from app.collectors import memory as memory_mod
from app.collectors.memory import MemoryCollector

VirtualMemory = namedtuple(
    "VirtualMemory", "total available percent used free active inactive buffers cached shared"
)
SwapMemory = namedtuple("SwapMemory", "total used free percent sin sout")


def test_memory_fields_and_pressure(monkeypatch):
    vm = VirtualMemory(
        total=17179869184, available=4831838208, percent=71.9, used=12348030976,
        free=1651919872, active=8000000000, inactive=3000000000, buffers=500000000,
        cached=3000000000, shared=100000000,
    )
    sw = SwapMemory(total=2147483648, used=1073741824, free=1073741824, percent=50.0, sin=1, sout=1)
    monkeypatch.setattr(memory_mod.psutil, "virtual_memory", lambda: vm)
    monkeypatch.setattr(memory_mod.psutil, "swap_memory", lambda: sw)

    metrics = MemoryCollector().collect()

    assert metrics.total_bytes == 17179869184
    assert metrics.available_bytes == 4831838208
    assert metrics.free_bytes == 1651919872
    assert metrics.cached_bytes == 3000000000
    assert metrics.buffers_bytes == 500000000
    # Primary pressure metric is (total - available) / total, not (total - free) / total.
    expected = (17179869184 - 4831838208) / 17179869184 * 100
    assert metrics.used_percent == pytest.approx(expected, abs=0.1)
    assert metrics.swap_total_bytes == 2147483648
    assert metrics.swap_used_bytes == 1073741824
    assert metrics.swap_percent == 50.0


def test_swap_percent_none_without_swap(monkeypatch):
    vm = VirtualMemory(
        total=1000, available=500, percent=50.0, used=500, free=100, active=1,
        inactive=1, buffers=0, cached=0, shared=0,
    )
    sw = SwapMemory(total=0, used=0, free=0, percent=0.0, sin=0, sout=0)
    monkeypatch.setattr(memory_mod.psutil, "virtual_memory", lambda: vm)
    monkeypatch.setattr(memory_mod.psutil, "swap_memory", lambda: sw)

    metrics = MemoryCollector().collect()
    assert metrics.swap_total_bytes is None
    assert metrics.swap_percent is None


def test_missing_platform_fields_are_none(monkeypatch):
    # macOS-style virtual_memory without cached/buffers attributes.
    vm = namedtuple("VirtualMemory", "total available percent used free")(1000, 400, 60.0, 600, 100)
    sw = SwapMemory(total=0, used=0, free=0, percent=0.0, sin=0, sout=0)
    monkeypatch.setattr(memory_mod.psutil, "virtual_memory", lambda: vm)
    monkeypatch.setattr(memory_mod.psutil, "swap_memory", lambda: sw)

    metrics = MemoryCollector().collect()
    assert metrics.cached_bytes is None
    assert metrics.buffers_bytes is None
    assert metrics.used_percent == pytest.approx(60.0, abs=0.1)
