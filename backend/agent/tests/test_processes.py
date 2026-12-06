"""Process collector: priming per pid, top-N sorting, caps, AccessDenied (case e)."""

from types import SimpleNamespace

import psutil

from app.collectors.base import CollectorContext
from app.collectors.processes import ProcessCollector
from app.config import LimitsSection
from conftest import FakeClock


class FakeProcess:
    def __init__(self, pid, name, cpu_times=None, rss=100, memory_percent=1.0, deny=False):
        self._deny = deny
        self.info = {
            "pid": pid,
            "name": name,
            "username": "ubuntu",
            "memory_percent": memory_percent,
            "memory_info": SimpleNamespace(rss=rss),
            "cpu_percent": 0.0,  # present per spec; ignored (cannot distinguish prime-0)
            "status": "running",
            "num_threads": 3,
            "create_time": 1700000000.0,
            "cpu_times": cpu_times,
        }

    @property
    def info(self):
        if self._deny:
            raise psutil.AccessDenied(pid=1, name="protected")
        return self._info

    @info.setter
    def info(self, value):
        self._info = value


def make_collector(processes, limits=None):
    calls = {"scans": 0}

    def process_iter():
        calls["scans"] += 1
        return list(processes)

    return ProcessCollector(process_iter=process_iter), calls


def _ctx(limits, clock):
    return CollectorContext(limits=limits, monotonic=clock, utc_now=lambda: "2026-12-06T00:00:00Z")


async def test_first_scan_primes_cpu_percent_to_none():
    processes = [FakeProcess(1, "init", cpu_times=(10.0, 2.0))]
    collector, _ = make_collector(processes)
    limits = LimitsSection(max_processes=30, process_refresh_seconds=5)
    summary = await collector.collect(_ctx(limits, FakeClock(start=1000.0, step=5.0)))
    assert summary.total_processes == 1
    assert summary.top_cpu[0].cpu_percent is None  # priming: never a fabricated 0.0


async def test_second_scan_computes_cpu_percent():
    processes = [FakeProcess(1, "busy", cpu_times=(10.0, 2.0))]
    collector, _ = make_collector(processes)
    limits = LimitsSection(max_processes=30, process_refresh_seconds=5)
    ctx = _ctx(limits, FakeClock(start=1000.0, step=5.0))
    await collector.collect(ctx)
    processes[0]._info["cpu_times"] = (15.0, 2.0)  # +5s of cpu over a 5s window
    summary = await collector.collect(ctx)
    assert summary.top_cpu[0].cpu_percent == 100.0


async def test_top_cpu_sorted_desc_and_capped():
    processes = [
        FakeProcess(1, "idle", cpu_times=(1.0, 0.0), rss=10),
        FakeProcess(2, "busy", cpu_times=(2.0, 0.0), rss=20),
        FakeProcess(3, "medium", cpu_times=(1.5, 0.0), rss=30),
        FakeProcess(4, "quiet", cpu_times=(1.1, 0.0), rss=40),
    ]
    collector, _ = make_collector(processes)
    limits = LimitsSection(max_processes=2, process_refresh_seconds=5)
    ctx = _ctx(limits, FakeClock(start=1000.0, step=5.0))
    await collector.collect(ctx)  # primes every pid
    deltas = {1: 0.25, 2: 5.0, 3: 3.5, 4: 2.5}  # cpu seconds over a 5s window
    for process in processes:
        base = {1: 1.0, 2: 2.0, 3: 1.5, 4: 1.1}[process.info["pid"]]
        process._info["cpu_times"] = (base + deltas[process.info["pid"]], 0.0)
    summary = await collector.collect(ctx)
    # busy=100%, medium=70% (capped at max_processes=2; idle/quiet dropped)
    assert [record.pid for record in summary.top_cpu] == [2, 3]
    assert len(summary.top_memory) == 2


async def test_top_memory_sorted_by_rss():
    processes = [
        FakeProcess(1, "small", cpu_times=(1.0, 0.0), rss=100),
        FakeProcess(2, "large", cpu_times=(1.0, 0.0), rss=900),
        FakeProcess(3, "middle", cpu_times=(1.0, 0.0), rss=500),
    ]
    collector, _ = make_collector(processes)
    limits = LimitsSection(max_processes=3, process_refresh_seconds=5)
    ctx = _ctx(limits, FakeClock(start=1000.0, step=5.0))
    await collector.collect(ctx)
    summary = await collector.collect(ctx)
    assert [record.memory_rss_bytes for record in summary.top_memory] == [900, 500, 100]


async def test_access_denied_skipped_but_counted():
    processes = [
        FakeProcess(1, "ok", cpu_times=(1.0, 0.0)),
        FakeProcess(2, "secret", deny=True),
        FakeProcess(3, "also-ok", cpu_times=(1.0, 0.0)),
    ]
    collector, calls = make_collector(processes)
    limits = LimitsSection(max_processes=30, process_refresh_seconds=5)
    summary = await collector.collect(_ctx(limits, FakeClock(start=1000.0, step=5.0)))
    assert summary.total_processes == 2  # denied process skipped silently
    assert summary.top_cpu[0].name != "secret"


async def test_full_scan_refreshes_on_cadence_and_caches_between():
    processes = [FakeProcess(1, "init", cpu_times=(10.0, 2.0))]
    collector, calls = make_collector(processes)
    limits = LimitsSection(max_processes=30, process_refresh_seconds=5)
    ctx = _ctx(limits, FakeClock(start=1000.0, step=1.0))

    first = await collector.collect(ctx)  # t=1000: full scan
    assert calls["scans"] == 1
    cached = await collector.collect(ctx)  # t=1001..1004: fast tick, cached
    assert calls["scans"] == 1
    assert cached is first  # identical cached object, same collected_at
    await collector.collect(ctx)  # t=1002
    await collector.collect(ctx)  # t=1003
    await collector.collect(ctx)  # t=1004
    assert calls["scans"] == 1
    await collector.collect(ctx)  # t=1005: refresh window elapsed
    assert calls["scans"] == 2


async def test_collected_at_is_wall_clock():
    processes = [FakeProcess(1, "init", cpu_times=(10.0, 2.0))]
    collector, _ = make_collector(processes)
    limits = LimitsSection(max_processes=30, process_refresh_seconds=5)
    ctx = _ctx(limits, FakeClock(start=1000.0, step=1.0))
    ctx.utc_now = lambda: "2026-12-06T12:00:00Z"
    summary = await collector.collect(ctx)
    assert summary.collected_at == "2026-12-06T12:00:00Z"
