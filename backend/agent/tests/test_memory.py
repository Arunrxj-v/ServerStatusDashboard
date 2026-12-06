"""Memory collector: used = total - available, used_percent, swap honesty (case b)."""

from types import SimpleNamespace

from app.collectors.base import CollectorContext
from app.collectors.memory import MemoryCollector


def _vm(total=100, available=25, free=10, cached=5, buffers=3, used=999):
    # `used` is deliberately wrong to prove we compute used = total - available.
    return SimpleNamespace(
        total=total, available=available, free=free, cached=cached, buffers=buffers, used=used
    )


def _swap(total=0, used=0, free=0, percent=0.0):
    return SimpleNamespace(total=total, used=used, free=free, percent=percent)


async def test_used_is_total_minus_available():
    collector = MemoryCollector(
        virtual_memory=lambda: _vm(total=100, available=25), swap_memory=lambda: _swap()
    )
    metrics = await collector.collect(CollectorContext())
    assert metrics.total_bytes == 100
    assert metrics.available_bytes == 25
    assert metrics.used_bytes == 75  # NOT the kernel's "used" (999 above)
    assert metrics.free_bytes == 10
    assert metrics.cached_bytes == 5
    assert metrics.buffers_bytes == 3


async def test_used_percent_is_primary_pressure_metric():
    collector = MemoryCollector(
        virtual_memory=lambda: _vm(total=200, available=50), swap_memory=lambda: _swap()
    )
    metrics = await collector.collect(CollectorContext())
    assert metrics.used_bytes == 150
    assert metrics.used_percent == 75.0


async def test_swap_percent_none_without_swap():
    collector = MemoryCollector(
        virtual_memory=lambda: _vm(), swap_memory=lambda: _swap(total=0, percent=0.0)
    )
    metrics = await collector.collect(CollectorContext())
    assert metrics.swap_total_bytes is None
    assert metrics.swap_percent is None  # no swap: null, never 0.0


async def test_swap_present():
    collector = MemoryCollector(
        virtual_memory=lambda: _vm(),
        swap_memory=lambda: _swap(total=100, used=50, percent=50.0),
    )
    metrics = await collector.collect(CollectorContext())
    assert metrics.swap_total_bytes == 100
    assert metrics.swap_used_bytes == 50
    assert metrics.swap_percent == 50.0


async def test_macos_lacks_cached_and_buffers():
    mac_vm = SimpleNamespace(total=100, available=25, free=10, used=75)
    collector = MemoryCollector(virtual_memory=lambda: mac_vm, swap_memory=lambda: _swap())
    metrics = await collector.collect(CollectorContext())
    assert metrics.cached_bytes is None
    assert metrics.buffers_bytes is None
    assert metrics.used_percent == 75.0


async def test_reader_failure_degrades_to_nulls():
    def broken():
        raise RuntimeError("vm unreadable")

    collector = MemoryCollector(
        virtual_memory=broken,
        swap_memory=lambda: _swap(total=100, used=50, percent=50.0),
    )
    metrics = await collector.collect(CollectorContext())
    assert metrics.total_bytes is None
    assert metrics.used_percent is None
    assert metrics.swap_percent == 50.0  # swap still honest


async def test_zero_total_is_all_null():
    collector = MemoryCollector(
        virtual_memory=lambda: _vm(total=0, available=0, free=0, cached=0, buffers=0),
        swap_memory=lambda: _swap(),
    )
    metrics = await collector.collect(CollectorContext())
    assert metrics.total_bytes is None
    assert metrics.used_bytes is None
    assert metrics.used_percent is None
