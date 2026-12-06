"""The localhost /healthz server: agent self-stats only, loopback-bound."""

import asyncio
import json

from app.main import HealthServer


async def test_healthz_serves_self_stats():
    server = HealthServer("127.0.0.1", 0, lambda: {"status": "running", "queue_depth": 2})
    await server.start()
    port = server._server.sockets[0].getsockname()[1]  # type: ignore[union-attr]
    try:
        reader, writer = await asyncio.open_connection("127.0.0.1", port)
        writer.write(b"GET /healthz HTTP/1.1\r\nHost: localhost\r\n\r\n")
        await writer.drain()
        data = await reader.read()
        writer.close()
        assert b"200 OK" in data.split(b"\r\n", 1)[0]
        body = data.split(b"\r\n\r\n", 1)[1]
        stats = json.loads(body)
        assert stats["status"] == "running"
        assert stats["queue_depth"] == 2
    finally:
        await server.close()


async def test_other_paths_are_404():
    server = HealthServer("127.0.0.1", 0, lambda: {})
    await server.start()
    port = server._server.sockets[0].getsockname()[1]  # type: ignore[union-attr]
    try:
        reader, writer = await asyncio.open_connection("127.0.0.1", port)
        writer.write(b"GET /metrics HTTP/1.1\r\nHost: localhost\r\n\r\n")
        await writer.drain()
        data = await reader.read()
        writer.close()
        assert b"404" in data.split(b"\r\n", 1)[0]
    finally:
        await server.close()


async def test_scheduler_snapshot_shape(base_config):
    from app.scheduler import Scheduler
    from conftest import FakeTransport

    scheduler = Scheduler(base_config, FakeTransport())
    snapshot = scheduler.snapshot()
    for key in (
        "status",
        "node_id",
        "agent_version",
        "uptime_seconds",
        "queue_depth",
        "dropped_payloads",
        "collection_errors",
        "send_failures",
        "last_send_ok",
        "last_send_error",
        "clock_synchronized",
    ):
        assert key in snapshot
