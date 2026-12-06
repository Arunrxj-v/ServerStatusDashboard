import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import pytest

from app.config import (
    AgentConfig,
    AgentSection,
    CollectionSection,
    GatewaySection,
    HealthSection,
    LimitsSection,
    QueueSection,
    RetrySection,
    SecuritySection,
)


@pytest.fixture()
def base_config() -> AgentConfig:
    """A complete, valid configuration for tests (token provided directly)."""
    return AgentConfig(
        agent=AgentSection(node_id="test-node", collection_interval_seconds=2.0),
        gateway=GatewaySection(url="https://gw.tailnet.example"),
        collection=CollectionSection(),
        limits=LimitsSection(),
        security=SecuritySection(token="unit-test-secret"),
        queue=QueueSection(),
        retry=RetrySection(),
        health=HealthSection(),
    )
