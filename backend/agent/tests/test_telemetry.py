"""Telemetry contract: validation, honesty-nulls, sequence semantics."""

import pytest
from pydantic import ValidationError

from app import TELEMETRY_SCHEMA_VERSION
from app.models.telemetry import (
    AgentHealth,
    CpuMetrics,
    ProcessRecord,
    ProcessSummary,
    TelemetryPayload,
)
from app.timeutil import utc_now_iso


def minimal_payload(**overrides) -> TelemetryPayload:
    values = dict(
        node_id="hp-laptop",
        sequence=1,
        timestamp=utc_now_iso(),
        health=AgentHealth(agent_version="0.1.0"),
    )
    values.update(overrides)
    return TelemetryPayload(**values)


def test_schema_version_is_1():
    assert TELEMETRY_SCHEMA_VERSION == 1
    assert minimal_payload().schema_version == 1


def test_unsupported_metrics_are_null_not_zero():
    payload = minimal_payload()
    dumped = payload.model_dump()
    assert dumped["cpu"] is None
    assert dumped["gpu"] is None
    assert dumped["temperatures"] is None
    assert "cpu" in dumped  # explicit null, not omitted


def test_invalid_node_id_rejected():
    with pytest.raises(ValidationError):
        minimal_payload(node_id="HP LAPTOP")


def test_boot_id_validated_as_uuid():
    with pytest.raises(ValidationError):
        minimal_payload(boot_id="not-a-uuid")
    payload = minimal_payload(boot_id="123e4567-e89b-12d3-a456-426614174000")
    assert payload.boot_id == "123e4567-e89b-12d3-a456-426614174000"


def test_negative_sequence_rejected():
    with pytest.raises(ValidationError):
        minimal_payload(sequence=-1)


def test_process_record_bounds():
    with pytest.raises(ValidationError):
        ProcessRecord(pid=-5)


def test_roundtrip_preserves_values():
    payload = minimal_payload(
        cpu=CpuMetrics(usage_percent=34.2, per_core=[28.0, 41.0], logical_cores=4),
        process_summary=ProcessSummary(
            total_processes=145,
            collected_at=utc_now_iso(),
            top_cpu=[ProcessRecord(pid=1234, name="python", username="ubuntu", cpu_percent=22.5)],
        ),
    )
    parsed = TelemetryPayload.model_validate_json(payload.model_dump_json())
    assert parsed.cpu.usage_percent == 34.2
    assert parsed.process_summary.top_cpu[0].pid == 1234


def test_unknown_fields_rejected():
    with pytest.raises(ValidationError):
        minimal_payload(bogus_field=1)
