"""Test helpers: credential seeding, token fetch, telemetry payload builders."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from httpx import AsyncClient

from app.db.repositories import Repositories
from app.services.auth_service import AuthService

BOOT_A = "b6f7f5c2-1d4e-4f6a-9a2b-3c4d5e6f7a8b"
BOOT_B = "c8a1d2e3-4f5a-6b7c-8d9e-0f1a2b3c4d5e"
BOOT_C = "d9b2c3d4-e5f6-a7b8-c9d0-e1f2a3b4c5d6"

TEST_BASE_TIME = datetime(2026, 12, 6, 17, 0, 0, tzinfo=UTC)


async def seed(
    app: Any, kind: str, node_id: str | None = None, name: str | None = None
) -> tuple[str, str]:
    """Create a credential through the real AuthService; returns (client_id, secret)."""
    async with app.state.session_factory() as session:
        repos = Repositories.for_session(session)
        service = AuthService(repos, app.state.settings)
        row, secret = await service.create_credential(
            kind=kind, now=TEST_BASE_TIME, node_id=node_id, name=name
        )
    return row.client_id, secret


async def get_token(client: AsyncClient, client_id: str, client_secret: str) -> dict[str, Any]:
    response = await client.post(
        "/api/v1/auth/token", json={"client_id": client_id, "client_secret": client_secret}
    )
    assert response.status_code == 200, response.text
    return response.json()


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def telemetry(
    node_id: str = "home-server",
    sequence: int = 1001,
    boot_id: str | None = BOOT_A,
    *,
    cpu: dict[str, Any] | None = None,
    **overrides: Any,
) -> dict[str, Any]:
    """A valid TelemetryPayload; sections are honest-null friendly."""
    payload: dict[str, Any] = {
        "schema_version": 1,
        "node_id": node_id,
        "sequence": sequence,
        "boot_id": boot_id,
        "timestamp": "2026-12-06T16:30:00Z",
        "uptime_seconds": 86400,
        "cpu": cpu
        if cpu is not None
        else {
            "usage_percent": 12.5,
            "per_core": [10.0, 15.0],
            "temperature_celsius": 45.0,
            "model_name": "Test CPU",
        },
        "memory": {"used_percent": 42.0, "total_bytes": 16 * 1024**3},
        "network": {"rx_bytes_per_second": 1024.0, "tx_bytes_per_second": 512.0, "interfaces": []},
        "storage": [],
        "temperatures": [],
        "fans": [],
        "gpu": [],
        "health": {"agent_version": "0.1.0", "collection_errors": 0},
        "system": {"hostname": "home-server.local"},
    }
    payload.update(overrides)
    return payload


def register_payload(node_id: str = "home-server", **overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "node_id": node_id,
        "hostname": f"{node_id}.local",
        "agent_version": "0.1.0",
        "schema_version": 1,
        "capabilities": ["cpu", "memory", "network"],
    }
    payload.update(overrides)
    return payload


def heartbeat_payload(node_id: str = "home-server", **overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "node_id": node_id,
        "timestamp": "2026-12-06T16:30:00Z",
        "sequence": 1,
        "state": "running",
    }
    payload.update(overrides)
    return payload
