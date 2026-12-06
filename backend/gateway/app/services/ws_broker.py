"""WebSocket fan-out (ADR-007).

Bounded per-client outbound queues (default 32). ``broadcast`` is fully
synchronous — it enqueues with ``put_nowait`` and never blocks on slow clients.
When a client's queue is full the client is flagged and its connection sender
closes the socket with ``1013 Try Again Later`` (the client re-connects and
fetches ``GET /nodes`` for the full picture; there is no replay by design).

Single-process fan-out per ADR-004: the broker lives in gateway memory.
"""

from __future__ import annotations

import asyncio
from typing import Any

from app.core.clock import iso_z


class WSClient:
    __slots__ = ("id", "queue", "overflow")

    def __init__(self, client_id: str, queue_bound: int) -> None:
        self.id = client_id
        self.queue: asyncio.Queue[Any] = asyncio.Queue(maxsize=queue_bound)
        self.overflow = False


class WSBroker:
    def __init__(self, queue_bound: int = 32) -> None:
        self._queue_bound = queue_bound
        self._clients: dict[str, WSClient] = {}

    def register(self) -> WSClient:
        from uuid import uuid4

        client = WSClient(uuid4().hex, self._queue_bound)
        self._clients[client.id] = client
        return client

    def unregister(self, client: WSClient) -> None:
        self._clients.pop(client.id, None)

    @property
    def client_count(self) -> int:
        return len(self._clients)

    def broadcast(self, frame: dict[str, Any]) -> None:
        """Enqueue a frame on every client; flag overflow instead of blocking."""
        for client in list(self._clients.values()):
            try:
                client.queue.put_nowait(frame)
            except asyncio.QueueFull:
                client.overflow = True

    # Frame builders -----------------------------------------------------
    @staticmethod
    def hello_frame(gateway_time, nodes: list[dict[str, Any]]) -> dict[str, Any]:
        return {"type": "hello", "gateway_time": iso_z(gateway_time), "nodes": nodes}

    @staticmethod
    def snapshot_frame(
        received_at, node_id: str, status: str, snapshot: dict[str, Any]
    ) -> dict[str, Any]:
        return {
            "type": "snapshot",
            "received_at": iso_z(received_at),
            "node_id": node_id,
            "status": status,
            "snapshot": snapshot,
        }

    @staticmethod
    def status_frame(nodes: list[dict[str, Any]]) -> dict[str, Any]:
        return {"type": "status", "nodes": nodes}

    @staticmethod
    def alert_frame(alert: dict[str, Any]) -> dict[str, Any]:
        return {"type": "alert", "alert": alert}
