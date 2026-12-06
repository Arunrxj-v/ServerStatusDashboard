"""WebSocket monitor endpoint (ADR-007: single-use tickets, bounded queues).

    WS /api/v1/ws/monitor?ticket=<one-time ticket>

On accept the server sends ``{"type":"hello", ...}`` with all NodeStatus entries,
then pushes snapshot/status/alert frames. The per-client outbound queue is
bounded (32); overflow closes the socket with 1013. No history replay —
clients fetch GET /api/v1/nodes on connect.
"""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.db.repositories import Repositories
from app.services.node_status_service import NodeStatusService
from app.services.ws_broker import WSBroker, WSClient

router = APIRouter(prefix="/api/v1/ws")

_CLOSE: dict[str, Any] = {"__close__": True}


async def connection_sender(websocket: WebSocket, client: WSClient) -> None:
    """Drain the client's bounded queue; close 1013 when it overflowed.

    ``QueueFull`` can only be raised while the queue is full, so the sender
    always reaches the overflow check: it never blocks on an empty queue
    before noticing the flag.
    """
    while True:
        frame = await client.queue.get()
        if frame is _CLOSE:
            break
        if client.overflow:
            await websocket.close(code=1013)
            break
        try:
            await websocket.send_json(frame)
        except Exception:
            break


@router.websocket("/monitor")
async def monitor(websocket: WebSocket, ticket: str | None = None) -> None:
    app = websocket.app
    broker: WSBroker = app.state.ws_broker
    registry = app.state.tickets
    clock = app.state.clock

    credential_id = registry.consume(ticket, clock())
    if credential_id is None:
        # Closing before accept rejects the handshake (HTTP 403 in real servers).
        await websocket.close(code=4401)
        return

    await websocket.accept()
    client = broker.register()

    # Short-lived session for the hello snapshot; the live connection holds none.
    async with app.state.session_factory() as session:
        repos = Repositories.for_session(session)
        now = clock()
        statuses = await NodeStatusService(repos, app.state.settings).statuses(now)
    await websocket.send_json(WSBroker.hello_frame(now, statuses))

    sender = asyncio.create_task(connection_sender(websocket, client))
    try:
        # Reader half: detect disconnects; ignore any client traffic.
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        broker.unregister(client)
        sender.cancel()
        try:
            await sender
        except asyncio.CancelledError:
            pass
