"""Shared test fixtures. No root, no real Linux hardware required: every test
drives collectors through injected fakes and drives time through FakeClock."""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import pytest

from app.config import (
    AgentConfig,
    AgentSection,
    GatewaySection,
    LimitsSection,
    SecuritySection,
)
from app.models.telemetry import HeartbeatPayload, TelemetryPayload
from app.transport import TransportStats


class FakeClock:
    """Deterministic monotonic clock: each call advances by ``step``."""

    def __init__(self, start: float = 1000.0, step: float = 1.0) -> None:
        self.now = start
        self.step = step

    def __call__(self) -> float:
        current = self.now
        self.now += self.step
        return current


class FakeTransport:
    """Transport double recording everything the scheduler sends."""

    def __init__(self) -> None:
        self.stats = TransportStats()
        self.telemetry: list[TelemetryPayload] = []
        self.heartbeats: list[HeartbeatPayload] = []

    async def send_telemetry(self, payload: TelemetryPayload, **kwargs: object) -> bool:
        self.telemetry.append(payload)
        return True

    async def heartbeat(self, payload: HeartbeatPayload) -> bool:
        self.heartbeats.append(payload)
        return True

    async def register(self, payload: object, **kwargs: object) -> bool:
        return True


@pytest.fixture()
def base_config() -> AgentConfig:
    """A complete, valid configuration for tests (client credential supplied)."""
    return AgentConfig(
        agent=AgentSection(node_id="test-node", collection_interval_seconds=2.0),
        gateway=GatewaySection(url="https://gw.tailnet.example"),
        security=SecuritySection(
            credentials_file=None,
            token_state_file=None,
        ),
        limits=LimitsSection(),
        client_id="agent-test",
        client_secret="unit-test-secret",
    )
