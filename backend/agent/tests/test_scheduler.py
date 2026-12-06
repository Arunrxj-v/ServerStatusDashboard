"""Scheduler: payload assembly, isolation, drop-oldest, lazy optionals (cases g, h)."""

import sys
import types
import uuid

import pytest

from app.collectors.temperature import TemperatureSnapshot
from app.models.telemetry import (
    CpuMetrics,
    DockerInfo,
    MemoryMetrics,
    OllamaInfo,
    SystemInfo,
    TemperatureReading,
)
from app.scheduler import (
    LazyCollector,
    OptionalCollectorDisabled,
    OutboundQueue,
    Scheduler,
)
from app.timeutil import utc_now_iso
from conftest import FakeTransport


class OkMemory:
    async def collect(self, ctx):
        return MemoryMetrics(total_bytes=100, available_bytes=40, used_percent=60.0)


class OkSystem:
    async def collect(self, ctx):
        return SystemInfo(hostname="test-node", uptime_seconds=42)


class OkCpu:
    async def collect(self, ctx):
        return CpuMetrics(logical_cores=4, temperature_celsius=ctx.cpu_temperature)


class BrokenCollector:
    async def collect(self, ctx):
        raise RuntimeError("sensor exploded")


class EmptyGpu:
    async def collect(self, ctx):
        return []


class TempsStub:
    async def collect(self, ctx):
        return TemperatureSnapshot(
            temperatures=[
                TemperatureReading(label="coretemp Package id 0", celsius=46.5, source="hwmon")
            ],
            fans=[],
        )


def _scheduler(config, transport=None, collectors=None):
    return Scheduler(config, transport or FakeTransport(), collectors=collectors)


async def test_payload_envelope(base_config):
    scheduler = _scheduler(base_config, collectors={"system": OkSystem()})
    first = await scheduler._tick()
    second = await scheduler._tick()
    assert first.schema_version == 1
    assert first.node_id == "test-node"
    assert first.sequence == 1
    assert second.sequence == 2  # monotonic per boot
    assert first.boot_id == second.boot_id  # stable across ticks
    parsed = uuid.UUID(first.boot_id)
    assert parsed.version == 4  # UUID-shaped, uuid4 per process run
    assert first.uptime_seconds == 42


async def test_failing_collector_is_isolated(base_config):
    scheduler = _scheduler(
        base_config,
        collectors={"memory": BrokenCollector(), "system": OkSystem()},
    )
    payload = await scheduler._tick()
    assert payload.memory is None  # its section became None
    assert payload.system.hostname == "test-node"  # others still populated
    assert payload.health.collection_errors == 1
    assert "memory" in payload.health.collector_timings_ms
    assert payload.health.queue_depth == 1  # tick offered the payload


async def test_cpu_temperature_passed_from_temperature_snapshot(base_config):
    scheduler = _scheduler(
        base_config,
        collectors={"temperatures": TempsStub(), "cpu": OkCpu(), "system": OkSystem()},
    )
    payload = await scheduler._tick()
    assert payload.temperatures == [
        TemperatureReading(label="coretemp Package id 0", celsius=46.5, source="hwmon")
    ]
    assert payload.fans is None  # empty fan list -> null
    assert payload.cpu.temperature_celsius == 46.5  # injected by the scheduler


async def test_temperature_failure_keeps_last_known_cpu_temp(base_config):
    class FlakyTemps:
        def __init__(self):
            self.calls = 0

        async def collect(self, ctx):
            self.calls += 1
            if self.calls == 1:
                return await TempsStub().collect(ctx)
            raise RuntimeError("hwmon vanished")

    scheduler = _scheduler(
        base_config,
        collectors={"temperatures": FlakyTemps(), "cpu": OkCpu(), "system": OkSystem()},
    )
    first = await scheduler._tick()
    assert first.cpu.temperature_celsius == 46.5
    second = await scheduler._tick()
    assert second.temperatures is None  # the failure nulls the section
    assert second.health.collection_errors == 1
    assert second.cpu.temperature_celsius == 46.5  # last known honest reading


async def test_empty_gpu_list_becomes_null(base_config):
    scheduler = _scheduler(
        base_config, collectors={"gpu": EmptyGpu(), "system": OkSystem()}
    )
    payload = await scheduler._tick()
    assert payload.gpu is None


async def test_disabled_collector_sections_are_null(base_config):
    scheduler = _scheduler(base_config, collectors={"system": OkSystem()})
    payload = await scheduler._tick()
    assert payload.cpu is None
    assert payload.memory is None
    assert payload.docker is None
    assert payload.ollama is None
    assert payload.system is not None


# ------------------------------------------------------------------ queue (h)
async def test_queue_drop_oldest_under_burst(base_config):
    base_config.queue.max_pending = 3
    scheduler = _scheduler(base_config, collectors={"system": OkSystem()})
    for _ in range(6):
        await scheduler._tick()
    queue = scheduler._queue
    assert len(queue) == 3  # bounded, never unbounded buffering
    assert queue.dropped == 3  # three oldest payloads dropped
    sequences = []
    while len(queue):
        item = await queue.get()
        sequences.append(item.sequence)
    assert sequences == [4, 5, 6]  # the NEWEST survive


async def test_queue_never_grows_unbounded():
    queue = OutboundQueue(maxsize=10)
    payload = object()
    for _ in range(10_000):
        queue.put(payload)
    assert len(queue) == 10
    assert queue.dropped == 9_990


# ----------------------------------------------------------- lazy optionals
async def test_lazy_import_failure_warns_once_and_stays_disabled(base_config, caplog):
    scheduler = _scheduler(
        base_config,
        collectors={
            "docker": LazyCollector("app.collectors.definitely_missing", "DockerCollector"),
            "system": OkSystem(),
        },
    )
    with caplog.at_level("WARNING"):
        first = await scheduler._tick()
        second = await scheduler._tick()
    warnings = [record for record in caplog.records if "definitely_missing" in record.message]
    assert len(warnings) == 1  # ONE warning, not one per tick
    assert first.docker is None
    assert second.docker is None
    assert first.health.collection_errors == 0  # disabled != broken sensor


async def test_lazy_module_contract_shape_module_level_collect(base_config):
    module = types.ModuleType("homelab_fake_docker")
    captured = {}

    async def collect(ctx):
        captured["ctx"] = ctx
        return DockerInfo(available=False)

    module.collect = collect
    sys.modules["homelab_fake_docker"] = module
    try:
        scheduler = _scheduler(
            base_config, collectors={"docker": LazyCollector("homelab_fake_docker", "Whatever")}
        )
        payload = await scheduler._tick()
    finally:
        del sys.modules["homelab_fake_docker"]
    assert payload.docker is not None
    assert payload.docker.available is False
    assert captured["ctx"] is scheduler._ctx  # ctx passed through


async def test_lazy_module_class_shape_fallback(base_config):
    class FakeOllamaCollector:
        def __init__(self):
            self.calls = 0

        def collect(self):
            self.calls += 1
            return OllamaInfo(available=True, version="0.5.7")

    module = types.ModuleType("homelab_fake_ollama")
    module.OllamaCollector = FakeOllamaCollector
    sys.modules["homelab_fake_ollama"] = module
    try:
        lazy = LazyCollector("homelab_fake_ollama", "OllamaCollector")
        scheduler = _scheduler(base_config, collectors={"ollama": lazy})
        first = await scheduler._tick()
        await scheduler._tick()
    finally:
        del sys.modules["homelab_fake_ollama"]
    assert first.ollama.available is True
    assert first.ollama.version == "0.5.7"
    # ONE instance persists across ticks (their internal caches stay effective).
    instance = lazy._instance
    assert instance is not None and instance.calls == 2


def test_disabled_lazy_collector_raises_marker():
    lazy = LazyCollector("app.collectors.definitely_missing", "DockerCollector")
    lazy._disabled = True
    import asyncio

    with pytest.raises(OptionalCollectorDisabled):
        asyncio.run(lazy.collect(None))


# ------------------------------------------------------------------ heartbeat
async def test_heartbeat_state_running_then_degraded(base_config):
    transport = FakeTransport()
    scheduler = _scheduler(base_config, transport, collectors={"system": OkSystem()})
    await scheduler._send_heartbeat()
    assert transport.heartbeats[0].state == "running"
    assert transport.heartbeats[0].node_id == "test-node"
    scheduler._error_since_beat = True  # a collector failed since the last beat
    await scheduler._send_heartbeat()
    assert transport.heartbeats[1].state == "degraded"


async def test_health_section_mirrors_transport_stats(base_config):
    transport = FakeTransport()
    transport.stats.send_failures = 3
    transport.stats.last_send_ok = utc_now_iso()
    scheduler = _scheduler(base_config, transport, collectors={"system": OkSystem()})
    payload = await scheduler._tick()
    assert payload.health.send_failures == 3
    assert payload.health.last_send_ok == transport.stats.last_send_ok
    assert payload.health.agent_version
    assert payload.health.clock_synchronized is not None  # the first check() ran


def test_build_collectors_respects_flags(base_config):
    base_config.collection.docker = False
    base_config.collection.ollama = False
    from app.scheduler import build_collectors

    registry = build_collectors(base_config)
    assert set(registry) == {
        "temperatures", "cpu", "memory", "network", "storage", "process_summary", "system", "gpu"
    }
    assert list(registry)[0] == "temperatures"  # temps run first to seed ctx.cpu_temperature
    base_config.collection.docker = True
    registry = build_collectors(base_config)
    assert isinstance(registry["docker"], LazyCollector)
