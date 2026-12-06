"""Pure domain logic: node status & freshness from gateway receipt time (ADR-005).

This module imports NOTHING from FastAPI, SQLAlchemy, Starlette or any other
framework — only the standard library. It is fully deterministic: every
function takes ``now`` (and thresholds) as explicit arguments so callers (and
tests) can inject any clock.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

Status = str  # "online" | "delayed" | "offline" | "degraded" | "unknown"
Freshness = str  # "live" | "delayed" | "stale"


@dataclass(frozen=True)
class NodeVitals:
    """The minimal facts needed to compute a node's status.

    Adapted from persistence by the service layer; the domain never sees
    SQLAlchemy rows or telemetry payloads.
    """

    node_id: str
    hostname: str | None = None
    agent_version: str | None = None
    registered_at: datetime | None = None
    last_telemetry_at: datetime | None = None
    collection_errors: int = 0


@dataclass(frozen=True)
class NodeStatusResult:
    status: Status
    freshness: Freshness
    age_seconds: float | None


def age_seconds(vitals: NodeVitals, now: datetime) -> float | None:
    """Seconds since the last *gateway receipt* of telemetry, else None."""
    if vitals.last_telemetry_at is None:
        return None
    return (now - vitals.last_telemetry_at).total_seconds()


def compute_status(
    vitals: NodeVitals,
    now: datetime,
    online_threshold_s: float,
    delayed_threshold_s: float,
) -> NodeStatusResult:
    """Status + freshness buckets per the telemetry contract:

    - never received telemetry          -> unknown / stale
    - age >  delayed_threshold (60 s)   -> offline / stale
    - age >  online_threshold (15 s)    -> delayed / delayed
    - fresh and health reports errors    -> degraded / live
    - fresh and healthy                  -> online / live

    Staleness always outranks degradation: a degraded node that goes quiet
    is *offline*, never a stale "degraded".
    """
    age = age_seconds(vitals, now)
    if age is None:
        return NodeStatusResult(status="unknown", freshness="stale", age_seconds=None)
    if age > delayed_threshold_s:
        return NodeStatusResult(status="offline", freshness="stale", age_seconds=age)
    if age > online_threshold_s:
        return NodeStatusResult(status="delayed", freshness="delayed", age_seconds=age)
    if vitals.collection_errors > 0:
        return NodeStatusResult(status="degraded", freshness="live", age_seconds=age)
    return NodeStatusResult(status="online", freshness="live", age_seconds=age)
