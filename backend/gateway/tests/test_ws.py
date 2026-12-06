"""WebSocket: hello, single-use tickets, broadcasts, bounded-queue overflow."""

from __future__ import annotations

import asyncio

import pytest
from helpers import BOOT_A, BOOT_B, telemetry
from starlette.websockets import WebSocketDisconnect

WS_URL = "/api/v1/ws/monitor?ticket={ticket}"


def _ticket(ws_env) -> str:
    headers = {"Authorization": f"Bearer {ws_env.client_token}"}
    r = ws_env.client.post("/api/v1/auth/ws-ticket", headers=headers)
    assert r.status_code == 200, r.text
    return r.json()["ticket"]


class TestTicketAuth:
    def test_hello_frame(self, ws_env):
        with ws_env.client.websocket_connect(WS_URL.format(ticket=_ticket(ws_env))) as ws:
            hello = ws.receive_json()
        assert hello["type"] == "hello"
        assert hello["gateway_time"].endswith("Z")
        assert isinstance(hello["nodes"], list)
        assert all("status" in n and "freshness" in n for n in hello["nodes"])

    def test_ticket_is_single_use(self, ws_env):
        ticket = _ticket(ws_env)
        with ws_env.client.websocket_connect(WS_URL.format(ticket=ticket)) as ws:
            assert ws.receive_json()["type"] == "hello"
        # the burned ticket must not open a second connection
        with pytest.raises(WebSocketDisconnect):
            with ws_env.client.websocket_connect(WS_URL.format(ticket=ticket)) as ws:
                ws.receive_json()

    def test_bad_ticket_rejected(self, ws_env):
        with pytest.raises(WebSocketDisconnect):
            with ws_env.client.websocket_connect(WS_URL.format(ticket="bogus-ticket")) as ws:
                ws.receive_json()

    def test_missing_ticket_rejected(self, ws_env):
        with pytest.raises(WebSocketDisconnect):
            with ws_env.client.websocket_connect("/api/v1/ws/monitor") as ws:
                ws.receive_json()

    def test_expired_ticket_rejected(self, ws_env):
        from datetime import timedelta

        ticket = _ticket(ws_env)
        base = ws_env.app.state.clock()
        # age past the 30 s TTL before connecting
        ws_env.app.state.clock = lambda: base + timedelta(seconds=31)
        with pytest.raises(WebSocketDisconnect):
            with ws_env.client.websocket_connect(WS_URL.format(ticket=ticket)) as ws:
                ws.receive_json()


class TestBroadcasts:
    def test_snapshot_and_status_frames_reach_client(self, ws_env):
        agent_headers = {"Authorization": f"Bearer {ws_env.agent_token}"}
        with ws_env.client.websocket_connect(WS_URL.format(ticket=_ticket(ws_env))) as ws:
            assert ws.receive_json()["type"] == "hello"
            r = ws_env.client.post(
                "/api/v1/telemetry", json=telemetry(sequence=1001), headers=agent_headers
            )
            assert r.status_code == 200
            snapshot = ws.receive_json()
            assert snapshot["type"] == "snapshot"
            assert snapshot["node_id"] == "home-server"
            assert snapshot["status"] == "online"
            assert snapshot["snapshot"]["cpu"]["usage_percent"] == 12.5
            assert snapshot["received_at"].endswith("Z")
            # unknown -> online is a status transition -> a status frame follows
            status = ws.receive_json()
            assert status["type"] == "status"
            assert [n["status"] for n in status["nodes"]] == ["online"]

    def test_no_duplicate_status_frame_without_transition(self, ws_env):
        agent_headers = {"Authorization": f"Bearer {ws_env.agent_token}"}
        # first telemetry brings the node online
        ws_env.client.post("/api/v1/telemetry", json=telemetry(sequence=1), headers=agent_headers)
        with ws_env.client.websocket_connect(WS_URL.format(ticket=_ticket(ws_env))) as ws:
            hello = ws.receive_json()
            assert [n["status"] for n in hello["nodes"]] == ["online"]
            ws_env.client.post(
                "/api/v1/telemetry", json=telemetry(sequence=2), headers=agent_headers
            )
            snapshot = ws.receive_json()
            assert snapshot["type"] == "snapshot"
            # no transition -> nothing else pending; the next frame is another snapshot
            ws_env.client.post(
                "/api/v1/telemetry", json=telemetry(sequence=3), headers=agent_headers
            )
            nxt = ws.receive_json()
            assert nxt["type"] == "snapshot"

    def test_alert_frame_on_open_and_resolve(self, ws_env):
        agent_headers = {"Authorization": f"Bearer {ws_env.agent_token}"}

        def read_until(ws, type_: str, limit: int = 10):
            for _ in range(limit):
                frame = ws.receive_json()
                if frame["type"] == type_:
                    return frame
            raise AssertionError(f"no {type_} frame within {limit} frames")

        with ws_env.client.websocket_connect(WS_URL.format(ticket=_ticket(ws_env))) as ws:
            ws.receive_json()  # hello
            for seq in (1, 2, 3):
                payload = telemetry(sequence=seq, boot_id=BOOT_A)
                payload["cpu"] = {"usage_percent": 95.0}
                ws_env.client.post("/api/v1/telemetry", json=payload, headers=agent_headers)
            alert = read_until(ws, "alert")
            assert alert["alert"]["rule"] == "cpu_high"
            assert alert["alert"]["state"] == "open"

            payload = telemetry(sequence=4, boot_id=BOOT_A, cpu={"usage_percent": 10.0})
            ws_env.client.post("/api/v1/telemetry", json=payload, headers=agent_headers)
            resolved = read_until(ws, "alert")
            assert resolved["alert"]["state"] == "resolved"

    def test_new_boot_ids_stream_independently(self, ws_env):
        agent_headers = {"Authorization": f"Bearer {ws_env.agent_token}"}
        with ws_env.client.websocket_connect(WS_URL.format(ticket=_ticket(ws_env))) as ws:
            ws.receive_json()
            ws_env.client.post(
                "/api/v1/telemetry", json=telemetry(sequence=5000, boot_id=BOOT_B), headers=agent_headers
            )
            snapshot = ws.receive_json()
            assert snapshot["snapshot"]["boot_id"] == BOOT_B


class TestQueueOverflow:
    async def test_overflow_closes_1013(self):
        """Broker-level overflow semantics: full queue -> close 1013, drop frames."""
        from app.api.routes.ws import connection_sender
        from app.services.ws_broker import WSBroker

        class FakeWebSocket:
            def __init__(self) -> None:
                self.closed_with: int | None = None
                self.sent = 0

            async def send_json(self, frame) -> None:
                self.sent += 1

            async def close(self, code: int = 1000) -> None:
                self.closed_with = code

        broker = WSBroker(queue_bound=32)
        client = broker.register()
        fake = FakeWebSocket()
        sender = asyncio.create_task(connection_sender(fake, client))

        # flood without yielding: the sender task cannot drain concurrently
        for i in range(40):
            broker.broadcast({"i": i})

        await asyncio.sleep(0.05)
        assert fake.closed_with == 1013
        assert fake.sent == 0  # nothing drained past the overflow flag
        assert sender.done()  # the sender exits after closing
        sender.cancel()

    async def test_slow_client_without_overflow_still_receives(self):
        from app.api.routes.ws import connection_sender
        from app.services.ws_broker import WSBroker

        class FakeWebSocket:
            def __init__(self) -> None:
                self.received: list[int] = []

            async def send_json(self, frame) -> None:
                self.received.append(frame["i"])

            async def close(self, code: int = 1000) -> None:
                raise AssertionError("should not close")

        broker = WSBroker(queue_bound=32)
        client = broker.register()
        fake = FakeWebSocket()
        sender = asyncio.create_task(connection_sender(fake, client))
        for i in range(10):
            broker.broadcast({"i": i})
        for _ in range(50):
            await asyncio.sleep(0)
        assert fake.received == list(range(10))
        assert client.overflow is False
        sender.cancel()
