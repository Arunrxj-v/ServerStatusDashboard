"""UTC clock helpers.

The gateway trusts only its own clock (ADR-005): every timestamp it stores or
emits is UTC. All serialization uses ISO-8601 with an explicit ``Z`` suffix as
mandated by the telemetry contract.
"""

from __future__ import annotations

from datetime import UTC, datetime


def utcnow() -> datetime:
    """Timezone-aware current UTC time."""
    return datetime.now(UTC)


def iso_z(dt: datetime) -> str:
    """ISO-8601 UTC string with millisecond precision and a ``Z`` suffix."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
