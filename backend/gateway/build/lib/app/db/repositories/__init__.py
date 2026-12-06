"""Repositories: the only layer that touches SQLAlchemy queries.

Services depend on these; routes never import them directly (dependency rule:
api -> services -> domain + db-repositories).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import delete, desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import (
    AlertRow,
    CredentialRow,
    HistorySampleRow,
    NodeRow,
    NodeSnapshotRow,
    SecurityEventRow,
    TokenRow,
)


class CredentialRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def create(self, row: CredentialRow) -> CredentialRow:
        self._session.add(row)
        await self._session.flush()
        return row

    async def get(self, credential_id: str) -> CredentialRow | None:
        return await self._session.get(CredentialRow, credential_id)

    async def get_by_client_id(self, client_id: str) -> CredentialRow | None:
        result = await self._session.execute(
            select(CredentialRow).where(CredentialRow.client_id == client_id)
        )
        return result.scalar_one_or_none()

    async def list_all(self) -> list[CredentialRow]:
        result = await self._session.execute(
            select(CredentialRow).order_by(CredentialRow.created_at, CredentialRow.id)
        )
        return list(result.scalars())

    async def set_revoked(self, credential_id: str, revoked_at: Any) -> None:
        row = await self.get(credential_id)
        if row is not None:
            row.revoked_at = revoked_at


class TokenRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def create(self, row: TokenRow) -> TokenRow:
        self._session.add(row)
        await self._session.flush()
        return row

    async def get_by_hash(self, token_hash: str, kind: str) -> TokenRow | None:
        result = await self._session.execute(
            select(TokenRow).where(TokenRow.token_hash == token_hash, TokenRow.kind == kind)
        )
        return result.scalar_one_or_none()

    async def mark_used(self, token_id: str, used_at: Any) -> None:
        row = await self._session.get(TokenRow, token_id)
        if row is not None:
            row.used_at = used_at

    async def revoke_all_for_credential(self, credential_id: str) -> int:
        result = await self._session.execute(
            delete(TokenRow).where(TokenRow.credential_id == credential_id)
        )
        return int(result.rowcount or 0)

    async def prune_expired(self, older_than: Any) -> int:
        result = await self._session.execute(delete(TokenRow).where(TokenRow.expires_at < older_than))
        return int(result.rowcount or 0)


class NodeRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def get(self, node_id: str) -> NodeRow | None:
        return await self._session.get(NodeRow, node_id)

    async def list_all(self) -> list[NodeRow]:
        result = await self._session.execute(select(NodeRow).order_by(NodeRow.node_id))
        return list(result.scalars())

    async def ensure(self, node_id: str, now: Any) -> NodeRow:
        """Get-or-create the node row (agents may POST telemetry before registering)."""
        row = await self.get(node_id)
        if row is None:
            row = NodeRow(node_id=node_id, registered_at=now)
            self._session.add(row)
            await self._session.flush()
        return row

    async def upsert_from_registration(
        self,
        *,
        node_id: str,
        now: Any,
        hostname: str | None,
        agent_version: str | None,
        capabilities: list[str],
    ) -> NodeRow:
        row = await self.ensure(node_id, now)
        if hostname is not None:
            row.hostname = hostname
        if agent_version is not None:
            row.agent_version = agent_version
        if capabilities:
            row.capabilities = list(capabilities)
        return row

    async def stamp_telemetry(
        self,
        *,
        node_id: str,
        now: Any,
        sequence: int,
        boot_id: str | None,
        hostname: str | None = None,
        agent_version: str | None = None,
    ) -> NodeRow:
        row = await self.ensure(node_id, now)
        row.last_telemetry_at = now
        row.last_sequence = sequence
        row.last_boot_id = boot_id
        if hostname is not None:
            row.hostname = hostname
        if agent_version is not None:
            row.agent_version = agent_version
        return row

    async def record_mismatch(self, node_id: str, now: Any, window_s: float) -> NodeRow:
        """Increment the mismatch counter within a rolling window; returns the row."""
        row = await self.ensure(node_id, now)
        if row.mismatch_window_start is None or (now - row.mismatch_window_start).total_seconds() > window_s:
            row.mismatch_window_start = now
            row.mismatch_count = 1
        else:
            row.mismatch_count += 1
        return row


class SnapshotRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def upsert(self, node_id: str, payload: dict[str, Any], received_at: Any) -> NodeSnapshotRow:
        row = await self._session.get(NodeSnapshotRow, node_id)
        if row is None:
            row = NodeSnapshotRow(node_id=node_id, payload=payload, received_at=received_at)
            self._session.add(row)
            await self._session.flush()
        else:
            row.payload = payload
            row.received_at = received_at
        return row

    async def get(self, node_id: str) -> NodeSnapshotRow | None:
        return await self._session.get(NodeSnapshotRow, node_id)

    async def list_all(self) -> list[NodeSnapshotRow]:
        result = await self._session.execute(select(NodeSnapshotRow))
        return list(result.scalars())


class HistoryRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def upsert_sample(
        self,
        *,
        node_id: str,
        ts: Any,
        cpu_percent: float | None,
        mem_used_percent: float | None,
        rx_bps: float | None,
        tx_bps: float | None,
    ) -> None:
        """Append at 10 s resolution; within a bucket newer non-null values win."""
        from sqlalchemy.dialects.sqlite import insert as sqlite_insert

        values = {
            "node_id": node_id,
            "ts": ts,
            "cpu_percent": cpu_percent,
            "mem_used_percent": mem_used_percent,
            "rx_bps": rx_bps,
            "tx_bps": tx_bps,
        }
        stmt = sqlite_insert(HistorySampleRow).values(**values)
        updates = {
            key: getattr(stmt.excluded, key)
            for key, value in values.items()
            if key not in ("node_id", "ts") and value is not None
        }
        if updates:
            stmt = stmt.on_conflict_do_update(index_elements=["node_id", "ts"], set_=updates)
        else:
            stmt = stmt.on_conflict_do_nothing(index_elements=["node_id", "ts"])
        await self._session.execute(stmt)

    async def query_range(self, node_id: str, since: Any, until: Any) -> list[HistorySampleRow]:
        result = await self._session.execute(
            select(HistorySampleRow)
            .where(HistorySampleRow.node_id == node_id)
            .where(HistorySampleRow.ts >= since)
            .where(HistorySampleRow.ts <= until)
            .order_by(HistorySampleRow.ts)
        )
        return list(result.scalars())

    async def prune_before(self, before: Any) -> int:
        result = await self._session.execute(
            delete(HistorySampleRow).where(HistorySampleRow.ts < before)
        )
        return int(result.rowcount or 0)


class AlertRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def open(
        self, *, node_id: str, rule: str, severity: str, details: dict[str, Any] | None, now: Any
    ) -> AlertRow:
        row = AlertRow(
            node_id=node_id,
            rule=rule,
            severity=severity,
            state="open",
            opened_at=now,
            details=details,
        )
        self._session.add(row)
        await self._session.flush()
        return row

    async def find_open(self, node_id: str, rule: str) -> AlertRow | None:
        result = await self._session.execute(
            select(AlertRow).where(
                AlertRow.node_id == node_id, AlertRow.rule == rule, AlertRow.state == "open"
            )
        )
        return result.scalar_one_or_none()

    async def resolve(
        self, alert_id: int, now: Any, details: dict[str, Any] | None = None
    ) -> AlertRow | None:
        row = await self._session.get(AlertRow, alert_id)
        if row is None:
            return None
        row.state = "resolved"
        row.resolved_at = now
        if details:
            merged = dict(row.details or {})
            merged.update(details)
            row.details = merged
        return row

    async def list(self, state: str | None = None, node_id: str | None = None) -> list[AlertRow]:
        stmt = select(AlertRow).order_by(AlertRow.opened_at, AlertRow.id)
        if state is not None:
            stmt = stmt.where(AlertRow.state == state)
        if node_id is not None:
            stmt = stmt.where(AlertRow.node_id == node_id)
        result = await self._session.execute(stmt)
        return list(result.scalars())


class SecurityEventRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def add(self, kind: str, detail: dict[str, Any] | None, now: Any) -> SecurityEventRow:
        row = SecurityEventRow(kind=kind, detail=detail, ts=now)
        self._session.add(row)
        await self._session.flush()
        return row

    async def list_recent(self, limit: int = 100) -> list[SecurityEventRow]:
        stmt = (
            select(SecurityEventRow)
            .order_by(desc(SecurityEventRow.ts), desc(SecurityEventRow.id))
            .limit(limit)
        )
        result = await self._session.execute(stmt)
        return list(result.scalars())

    async def prune_before(self, before: Any) -> int:
        result = await self._session.execute(
            delete(SecurityEventRow).where(SecurityEventRow.ts < before)
        )
        return int(result.rowcount or 0)


@dataclass
class Repositories:
    """All repositories sharing one session (one unit of work)."""

    session: AsyncSession
    credentials: CredentialRepository = field(init=False)
    tokens: TokenRepository = field(init=False)
    nodes: NodeRepository = field(init=False)
    snapshots: SnapshotRepository = field(init=False)
    history: HistoryRepository = field(init=False)
    alerts: AlertRepository = field(init=False)
    security_events: SecurityEventRepository = field(init=False)

    def __post_init__(self) -> None:
        self.credentials = CredentialRepository(self.session)
        self.tokens = TokenRepository(self.session)
        self.nodes = NodeRepository(self.session)
        self.snapshots = SnapshotRepository(self.session)
        self.history = HistoryRepository(self.session)
        self.alerts = AlertRepository(self.session)
        self.security_events = SecurityEventRepository(self.session)

    @classmethod
    def for_session(cls, session: AsyncSession) -> Repositories:
        return cls(session=session)
