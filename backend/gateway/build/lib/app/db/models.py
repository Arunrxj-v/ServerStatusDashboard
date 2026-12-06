"""SQLAlchemy 2.0 models for the gateway (ADR-004: SQLite, WAL, single process).

All timestamps are UTC (see ``UTCDateTime``); all defaults are client-side so
the handwritten Alembic migration stays byte-identical to this metadata.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import (
    JSON,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    MetaData,
    PrimaryKeyConstraint,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from app.db.base import NAMING_CONVENTION, UTCDateTime


class Base(DeclarativeBase):
    metadata = MetaData(naming_convention=NAMING_CONVENTION)


class CredentialRow(Base):
    """An operator-created credential (CLI). Secrets are stored scrypt-hashed only."""

    __tablename__ = "credentials"
    __table_args__ = (
        CheckConstraint("kind IN ('agent', 'client')", name="kind"),
        UniqueConstraint("client_id", name="uq_credentials_client_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    client_id: Mapped[str] = mapped_column(String(64), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    node_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    name: Mapped[str | None] = mapped_column(String(128), nullable=True)
    secret_salt: Mapped[str] = mapped_column(String(64), nullable=False)
    secret_hash: Mapped[str] = mapped_column(String(128), nullable=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False)
    revoked_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


class TokenRow(Base):
    """An opaque access or refresh token; persisted as SHA-256 hash only (ADR-003)."""

    __tablename__ = "tokens"
    __table_args__ = (
        CheckConstraint("kind IN ('access', 'refresh')", name="kind"),
        UniqueConstraint("token_hash", name="uq_tokens_token_hash"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    credential_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("credentials.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


Index("ix_tokens_credential_id", TokenRow.credential_id)
Index("ix_tokens_expires_at", TokenRow.expires_at)


class NodeRow(Base):
    """Per-node registry + dedupe counters (ADR-006)."""

    __tablename__ = "nodes"

    node_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    hostname: Mapped[str | None] = mapped_column(String(255), nullable=True)
    agent_version: Mapped[str | None] = mapped_column(String(64), nullable=True)
    capabilities: Mapped[list[Any]] = mapped_column(JSON, nullable=False, default=list)
    registered_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False)
    last_telemetry_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_boot_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    last_sequence: Mapped[int | None] = mapped_column(Integer, nullable=True)
    mismatch_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    mismatch_window_start: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


Index("ix_nodes_last_telemetry_at", NodeRow.last_telemetry_at)


class NodeSnapshotRow(Base):
    """Latest full telemetry payload per node (ADR-014: one row per node)."""

    __tablename__ = "node_snapshots"

    node_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("nodes.node_id", ondelete="CASCADE"), primary_key=True
    )
    payload: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    received_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False)


class HistorySampleRow(Base):
    """10 s downsampled history (ADR-014). Composite PK (node_id, ts)."""

    __tablename__ = "history_samples"
    __table_args__ = (PrimaryKeyConstraint("node_id", "ts"),)

    node_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("nodes.node_id", ondelete="CASCADE"), primary_key=True
    )
    ts: Mapped[datetime] = mapped_column(UTCDateTime, primary_key=True)
    cpu_percent: Mapped[float | None] = mapped_column(nullable=True)
    mem_used_percent: Mapped[float | None] = mapped_column(nullable=True)
    rx_bps: Mapped[float | None] = mapped_column(nullable=True)
    tx_bps: Mapped[float | None] = mapped_column(nullable=True)


Index("ix_history_samples_ts", HistorySampleRow.ts)


class AlertRow(Base):
    """A rule evaluation result; opened once, resolved when the condition clears."""

    __tablename__ = "alerts"
    __table_args__ = (CheckConstraint("state IN ('open', 'resolved')", name="state"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    node_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("nodes.node_id", ondelete="CASCADE"), nullable=False
    )
    rule: Mapped[str] = mapped_column(String(32), nullable=False)
    severity: Mapped[str] = mapped_column(String(16), nullable=False)
    state: Mapped[str] = mapped_column(String(16), nullable=False, default="open")
    opened_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False)
    resolved_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    details: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)


Index("ix_alerts_node_id", AlertRow.node_id)
Index("ix_alerts_state", AlertRow.state)


class SecurityEventRow(Base):
    """Security-relevant audit trail (token reuse, auto-revocations, lifecycle)."""

    __tablename__ = "security_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    ts: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False)
    kind: Mapped[str] = mapped_column(String(64), nullable=False)
    detail: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)


Index("ix_security_events_ts", SecurityEventRow.ts)
