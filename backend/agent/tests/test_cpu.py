"""CPU collector: priming, per-core ordering, times folding, temp injection (case d)."""

from types import SimpleNamespace

from app.collectors.base import CollectorContext
from app.collectors.cpu import CpuCollector, _parse_cpu_model
from app.config import LimitsSection


def _times(user=10.0, nice=5.0, system=5.0, idle=78.0, iowait=2.0):
    return SimpleNamespace(user=user, nice=nice, system=system, idle=idle, iowait=iowait)


def _times_macos():
    # macOS exposes no iowait at all.
    return SimpleNamespace(user=12.0, nice=3.0, system=6.0, idle=79.0)


def make_collector(
    per_core=(10.0, 40.0, 20.0, 30.0),
    times=None,
    cpuinfo=None,
    load=(1.0, 0.5, 0.25),
):
    calls = {"percent": 0}

    def cpu_percent():
        calls["percent"] += 1
        return list(per_core)

    collector = CpuCollector(
        cpu_percent_percpu=cpu_percent,
        cpu_times_percent=lambda: times if times is not None else _times(),
        cpu_freq=lambda: SimpleNamespace(current=2500.0, min=1000.0, max=3200.0),
        cpu_count=lambda logical: 8 if logical else 4,
        load_average=lambda: list(load),
        read_cpuinfo=lambda: cpuinfo,
    )
    return collector, calls


async def test_startup_priming_consumes_one_reading():
    collector, calls = make_collector()
    assert calls["percent"] == 1  # primed at construction
    await collector.collect(CollectorContext())
    assert calls["percent"] == 2


async def test_per_core_ordering_preserved():
    collector, _ = make_collector(per_core=(10.0, 40.0, 20.0, 30.0))
    metrics = await collector.collect(CollectorContext())
    assert metrics.per_core == [10.0, 40.0, 20.0, 30.0]  # /proc/stat order
    assert metrics.usage_percent == 25.0  # mean of per-core


async def test_identity_fields():
    cpuinfo = "processor\t: 0\nmodel name\t: AMD Ryzen 3 3200G\nflags\t: avx\n"
    collector, _ = make_collector(cpuinfo=cpuinfo)
    metrics = await collector.collect(CollectorContext())
    assert metrics.model_name == "AMD Ryzen 3 3200G"
    assert metrics.architecture  # platform.machine(), e.g. arm64 / x86_64
    assert metrics.logical_cores == 8
    assert metrics.physical_cores == 4
    assert metrics.frequency_mhz == 2500.0
    assert metrics.frequency_min_mhz == 1000.0
    assert metrics.frequency_max_mhz == 3200.0
    assert metrics.load_average == [1.0, 0.5, 0.25]


async def test_cpuinfo_unreadable_is_none():
    collector, _ = make_collector(cpuinfo=None)
    metrics = await collector.collect(CollectorContext())
    assert metrics.model_name is None


async def test_times_folds_nice_into_user():
    collector, _ = make_collector(times=_times(user=10.0, nice=5.0, system=5.0, idle=78.0,
                                               iowait=2.0))
    metrics = await collector.collect(CollectorContext())
    assert metrics.times is not None
    assert metrics.times.user == 15.0  # user + nice per the contract
    assert metrics.times.system == 5.0
    assert metrics.times.idle == 78.0
    assert metrics.times.iowait == 2.0


async def test_times_iowait_none_when_platform_lacks_it():
    collector, _ = make_collector(times=_times_macos())
    metrics = await collector.collect(CollectorContext())
    assert metrics.times.iowait is None  # honest null, not zero


async def test_cpu_temperature_passed_by_scheduler():
    collector, _ = make_collector()
    ctx = CollectorContext(limits=LimitsSection())
    ctx.cpu_temperature = 46.5
    metrics = await collector.collect(ctx)
    assert metrics.temperature_celsius == 46.5


async def test_load_average_none_when_unavailable():
    def broken():
        raise NotImplementedError("no getloadavg")

    collector = CpuCollector(
        cpu_percent_percpu=lambda: [5.0],
        cpu_times_percent=_times,
        cpu_freq=lambda: None,
        cpu_count=lambda logical: 1,
        load_average=broken,
        read_cpuinfo=lambda: None,
    )
    metrics = await collector.collect(CollectorContext())
    assert metrics.load_average is None


def test_parse_cpu_model_arm_fallback():
    assert _parse_cpu_model("Model\t: Raspberry Pi 5\n") == "Raspberry Pi 5"
    assert _parse_cpu_model("") is None
    assert _parse_cpu_model("flags\t: avx\n") is None
