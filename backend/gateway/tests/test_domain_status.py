"""Domain-layer status computation, pure and clock-injected (ADR-005)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.domain.status import NodeVitals, compute_status

NOW = datetime(2026, 12, 6, 17, 0, 0, tzinfo=UTC)
ONLINE_S = 15.0
DELAYED_S = 60.0


def vitals(**overrides) -> NodeVitals:
    base = {"node_id": "home-server"}
    base.update(overrides)
    return NodeVitals(**base)


def test_never_received_is_unknown_stale():
    result = compute_status(vitals(), NOW, ONLINE_S, DELAYED_S)
    assert (result.status, result.freshness) == ("unknown", "stale")
    assert result.age_seconds is None


def test_fresh_telemetry_is_online_live():
    node = vitals(last_telemetry_at=NOW - timedelta(seconds=5))
    result = compute_status(node, NOW, ONLINE_S, DELAYED_S)
    assert (result.status, result.freshness) == ("online", "live")
    assert result.age_seconds == 5.0


def test_age_at_online_threshold_boundary_is_live():
    node = vitals(last_telemetry_at=NOW - timedelta(seconds=15))
    result = compute_status(node, NOW, ONLINE_S, DELAYED_S)
    assert (result.status, result.freshness) == ("online", "live")


def test_delayed_window_is_delayed():
    node = vitals(last_telemetry_at=NOW - timedelta(seconds=30))
    result = compute_status(node, NOW, ONLINE_S, DELAYED_S)
    assert (result.status, result.freshness) == ("delayed", "delayed")
    assert result.age_seconds == 30.0


def test_age_at_delayed_threshold_boundary_is_delayed():
    node = vitals(last_telemetry_at=NOW - timedelta(seconds=60))
    result = compute_status(node, NOW, ONLINE_S, DELAYED_S)
    assert (result.status, result.freshness) == ("delayed", "delayed")


def test_beyond_delayed_is_offline_stale():
    node = vitals(last_telemetry_at=NOW - timedelta(seconds=61))
    result = compute_status(node, NOW, ONLINE_S, DELAYED_S)
    assert (result.status, result.freshness) == ("offline", "stale")


def test_fresh_with_collection_errors_is_degraded():
    node = vitals(last_telemetry_at=NOW - timedelta(seconds=3), collection_errors=7)
    result = compute_status(node, NOW, ONLINE_S, DELAYED_S)
    assert (result.status, result.freshness) == ("degraded", "live")


def test_staleness_outranks_degraded():
    """A degraded node that goes quiet is offline, never a stale 'degraded'."""
    node = vitals(last_telemetry_at=NOW - timedelta(seconds=120), collection_errors=9)
    result = compute_status(node, NOW, ONLINE_S, DELAYED_S)
    assert (result.status, result.freshness) == ("offline", "stale")


def test_custom_thresholds_are_respected():
    node = vitals(last_telemetry_at=NOW - timedelta(seconds=45))
    tight = compute_status(node, NOW, 10.0, 40.0)
    loose = compute_status(node, NOW, 50.0, 100.0)
    assert (tight.status, tight.freshness) == ("offline", "stale")
    assert (loose.status, loose.freshness) == ("online", "live")
