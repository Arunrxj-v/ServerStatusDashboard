"""Initial gateway schema.

Hand-written to match ``app.db.models`` metadata exactly (column names, types,
nullability, PK/unique/check/FK constraint names, index names). The test suite
asserts structural equality between this revision and ``Base.metadata``.

Revision ID: 0001
Revises:
Create Date: 2026-12-06
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    # --- credentials -------------------------------------------------------
    op.create_table(
        "credentials",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("client_id", sa.String(64), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("node_id", sa.String(64), nullable=True),
        sa.Column("name", sa.String(128), nullable=True),
        sa.Column("secret_salt", sa.String(64), nullable=False),
        sa.Column("secret_hash", sa.String(128), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("revoked_at", sa.DateTime(), nullable=True),
        sa.CheckConstraint("kind IN ('agent', 'client')", name="kind"),
        sa.PrimaryKeyConstraint("id", name="pk_credentials"),
        sa.UniqueConstraint("client_id", name="uq_credentials_client_id"),
    )

    # --- tokens -------------------------------------------------------------
    op.create_table(
        "tokens",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("credential_id", sa.String(36), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("token_hash", sa.String(64), nullable=False),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
        sa.Column("used_at", sa.DateTime(), nullable=True),
        sa.CheckConstraint("kind IN ('access', 'refresh')", name="kind"),
        sa.ForeignKeyConstraint(
            ["credential_id"], ["credentials.id"],
            ondelete="CASCADE", name="fk_tokens_credential_id_credentials",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_tokens"),
        sa.UniqueConstraint("token_hash", name="uq_tokens_token_hash"),
    )
    op.create_index("ix_tokens_credential_id", "tokens", ["credential_id"], unique=False)
    op.create_index("ix_tokens_expires_at", "tokens", ["expires_at"], unique=False)

    # --- nodes ---------------------------------------------------------------
    op.create_table(
        "nodes",
        sa.Column("node_id", sa.String(64), nullable=False),
        sa.Column("hostname", sa.String(255), nullable=True),
        sa.Column("agent_version", sa.String(64), nullable=True),
        sa.Column("capabilities", sa.JSON(), nullable=False),
        sa.Column("registered_at", sa.DateTime(), nullable=False),
        sa.Column("last_telemetry_at", sa.DateTime(), nullable=True),
        sa.Column("last_boot_id", sa.String(64), nullable=True),
        sa.Column("last_sequence", sa.Integer(), nullable=True),
        sa.Column("mismatch_count", sa.Integer(), nullable=False),
        sa.Column("mismatch_window_start", sa.DateTime(), nullable=True),
        sa.PrimaryKeyConstraint("node_id", name="pk_nodes"),
    )
    op.create_index("ix_nodes_last_telemetry_at", "nodes", ["last_telemetry_at"], unique=False)

    # --- node_snapshots --------------------------------------------------------
    op.create_table(
        "node_snapshots",
        sa.Column("node_id", sa.String(64), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False),
        sa.Column("received_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["node_id"], ["nodes.node_id"], ondelete="CASCADE", name="fk_node_snapshots_node_id_nodes"
        ),
        sa.PrimaryKeyConstraint("node_id", name="pk_node_snapshots"),
    )

    # --- history_samples --------------------------------------------------------
    op.create_table(
        "history_samples",
        sa.Column("node_id", sa.String(64), nullable=False),
        sa.Column("ts", sa.DateTime(), nullable=False),
        sa.Column("cpu_percent", sa.Float(), nullable=True),
        sa.Column("mem_used_percent", sa.Float(), nullable=True),
        sa.Column("rx_bps", sa.Float(), nullable=True),
        sa.Column("tx_bps", sa.Float(), nullable=True),
        sa.ForeignKeyConstraint(
            ["node_id"], ["nodes.node_id"],
            ondelete="CASCADE", name="fk_history_samples_node_id_nodes",
        ),
        sa.PrimaryKeyConstraint("node_id", "ts", name="pk_history_samples"),
    )
    op.create_index("ix_history_samples_ts", "history_samples", ["ts"], unique=False)

    # --- alerts -----------------------------------------------------------------
    op.create_table(
        "alerts",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("node_id", sa.String(64), nullable=False),
        sa.Column("rule", sa.String(32), nullable=False),
        sa.Column("severity", sa.String(16), nullable=False),
        sa.Column("state", sa.String(16), nullable=False),
        sa.Column("opened_at", sa.DateTime(), nullable=False),
        sa.Column("resolved_at", sa.DateTime(), nullable=True),
        sa.Column("details", sa.JSON(), nullable=True),
        sa.CheckConstraint("state IN ('open', 'resolved')", name="state"),
        sa.ForeignKeyConstraint(
            ["node_id"], ["nodes.node_id"], ondelete="CASCADE", name="fk_alerts_node_id_nodes"
        ),
        sa.PrimaryKeyConstraint("id", name="pk_alerts"),
    )
    op.create_index("ix_alerts_node_id", "alerts", ["node_id"], unique=False)
    op.create_index("ix_alerts_state", "alerts", ["state"], unique=False)

    # --- security_events ----------------------------------------------------------
    op.create_table(
        "security_events",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("ts", sa.DateTime(), nullable=False),
        sa.Column("kind", sa.String(64), nullable=False),
        sa.Column("detail", sa.JSON(), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_security_events"),
    )
    op.create_index("ix_security_events_ts", "security_events", ["ts"], unique=False)


def downgrade() -> None:
    op.drop_table("security_events")
    op.drop_table("alerts")
    op.drop_table("history_samples")
    op.drop_table("node_snapshots")
    op.drop_table("nodes")
    op.drop_table("tokens")
    op.drop_table("credentials")
