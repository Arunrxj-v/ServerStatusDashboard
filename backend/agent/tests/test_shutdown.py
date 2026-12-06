"""Graceful shutdown: the run loop stops, the queue drains, nothing hangs (case k)."""

import asyncio

from app.scheduler import Scheduler
from conftest import FakeTransport


async def test_graceful_shutdown_completes(base_config):
    base_config.agent.collection_interval_seconds = 0.01  # fast ticks
    transport = FakeTransport()
    scheduler = Scheduler(base_config, transport)

    task = asyncio.create_task(scheduler.run())
    await asyncio.sleep(0.25)  # let a few ticks flow through the queue
    scheduler.request_stop()
    await asyncio.wait_for(task, timeout=5.0)  # shutdown must not hang

    assert scheduler.snapshot()["status"] == "stopped"
    assert transport.telemetry  # payloads actually sent while running
    assert transport.heartbeats  # the heartbeat task fired at startup
    assert len(scheduler._queue) == 0  # queue flushed
    assert scheduler._sender_task is None  # sender wound down


async def test_watchdog_pings_flow_each_tick(base_config, monkeypatch):
    pings: list[int] = []
    monkeypatch.setattr("app.scheduler.watchdog_ping", lambda: pings.append(1))
    base_config.agent.collection_interval_seconds = 0.01
    scheduler = Scheduler(base_config, FakeTransport())

    task = asyncio.create_task(scheduler.run())
    # Wait until at least two ticks happened (deadline-bounded) instead of a
    # fixed sleep: real sleeps are flaky under full-suite load.
    deadline = asyncio.get_running_loop().time() + 5.0
    while len(pings) < 2 and asyncio.get_running_loop().time() < deadline:
        await asyncio.sleep(0.01)
    scheduler.request_stop()
    await asyncio.wait_for(task, timeout=5.0)
    assert len(pings) >= 2  # systemd watchdog kept alive on every tick


async def test_shutdown_flushes_backlog(base_config):
    base_config.agent.collection_interval_seconds = 0.01
    transport = FakeTransport()

    async def slow_send(payload, **kwargs):
        await asyncio.sleep(0.02)  # sender slower than the tick: backlog builds
        transport.telemetry.append(payload)
        return True

    transport.send_telemetry = slow_send  # type: ignore[method-assign]
    scheduler = Scheduler(base_config, transport)

    task = asyncio.create_task(scheduler.run())
    await asyncio.sleep(0.2)
    scheduler.request_stop()
    await asyncio.wait_for(task, timeout=10.0)

    assert len(scheduler._queue) == 0  # everything buffered got flushed on stop
    assert len(transport.telemetry) >= 1


async def test_run_without_transport_is_collection_only(base_config):
    # --once style: no sender/heartbeat tasks; ticks still work.
    base_config.agent.collection_interval_seconds = 0.01
    scheduler = Scheduler(base_config, None)
    payload = await scheduler.collect_once()
    assert payload.schema_version == 1
    assert len(scheduler._queue) == 0  # nothing offered to any queue
