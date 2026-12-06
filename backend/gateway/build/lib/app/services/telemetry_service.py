"""Telemetry ingest pipeline (the gateway's core use case).

Pipeline per the architecture contract:
enforce node binding -> dedupe by (boot_id, sequence) -> stamp receipt time ->
upsert latest snapshot -> append 10 s history -> evaluate alerts -> broadcast.

Also hosts agent registration and heartbeat (same node-binding enforcement).
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from app.core.clock import iso_z
from app.core.config import Settings
from app.core.errors import ApiError
from app.db.models import CredentialRow, NodeRow
from app.db.repositories import Repositories
from app.domain.status import NodeVitals, compute_status
from app.models import HeartbeatPayload, RegistrationPayload, TelemetryPayload
from app.services.alert_engine import AlertEngine
from app.services.node_status_service import NodeStatusService
from app.services.ws_broker import WSBroker


class TelemetryService:
    def __init__(
        self,
        repos: Repositories,
        settings: Settings,
        alert_engine: AlertEngine,
        broker: WSBroker,
    ) -> None:
        self._repos = repos
        self._s = settings
        self._alerts = alert_engine
        self._broker = broker

    # ------------------------------------------------------------- binding
    async def _enforce_binding(self, credential: CredentialRow, node_id: str, now: datetime) -> None:
        """Agent credentials are permanently bound to one node_id (api-v1 contract).

        A mismatch raises 403 NODE_MISMATCH and bumps the mismatch counter on the
        credential's *bound* node row; reaching the threshold within the window
        auto-revokes the credential and writes ``node_mismatch_auto_revoke``.
        """
        bound = credential.node_id
        if bound is None or bound == node_id:
            return
        node = await self._repos.nodes.record_mismatch(
            bound, now, self._s.mismatch_window_s
        )
        revoked = False
        if node.mismatch_count >= self._s.mismatch_revoke_threshold:
            await self._repos.credentials.set_revoked(credential.id, now)
            await self._repos.tokens.revoke_all_for_credential(credential.id)
            await self._repos.security_events.add(
                "node_mismatch_auto_revoke",
                {
                    "client_id": credential.client_id,
                    "bound_node_id": bound,
                    "attempted_node_id": node_id,
                    "mismatch_count": node.mismatch_count,
                },
                now,
            )
            revoked = True
        # Persist the counter (and possible revocation) even though we reject.
        await self._repos.session.commit()
        raise ApiError(
            403,
            "NODE_MISMATCH",
            "node_id does not match the credential's bound node",
            {
                "bound_node_id": bound,
                "payload_node_id": node_id,
                "credential_autorevoked": revoked,
            },
        )

    # ------------------------------------------------------------- dedupe
    def _is_duplicate(self, node: NodeRow | None, payload: TelemetryPayload) -> bool:
        """ADR-006: sequence must increase within a boot_id; a new boot resets it."""
        if node is None or node.last_sequence is None:
            return False
        new_boot = payload.boot_id is not None and payload.boot_id != node.last_boot_id
        if new_boot:
            return False
        return payload.sequence <= node.last_sequence

    # ------------------------------------------------------------- register
    async def register(
        self, credential: CredentialRow, payload: RegistrationPayload, now: datetime
    ) -> dict[str, Any]:
        await self._enforce_binding(credential, payload.node_id, now)
        await self._repos.nodes.upsert_from_registration(
            node_id=payload.node_id,
            now=now,
            hostname=payload.hostname,
            agent_version=payload.agent_version,
            capabilities=list(payload.capabilities or []),
        )
        await self._repos.session.commit()
        return {"received_at": iso_z(now), "node_id": payload.node_id}

    # ------------------------------------------------------------- heartbeat
    async def heartbeat(
        self, credential: CredentialRow, payload: HeartbeatPayload, now: datetime
    ) -> dict[str, Any]:
        await self._enforce_binding(credential, payload.node_id, now)
        # Heartbeats prove liveness but do NOT refresh last_telemetry_at: only
        # real telemetry does (freshness is about data, not about the agent's
        # ability to say hello).
        await self._repos.session.commit()
        return {"received_at": iso_z(now)}

    # ------------------------------------------------------------- ingest
    async def ingest(
        self, credential: CredentialRow, payload: TelemetryPayload, now: datetime
    ) -> dict[str, Any]:
        await self._enforce_binding(credential, payload.node_id, now)

        node = await self._repos.nodes.get(payload.node_id)
        if self._is_duplicate(node, payload):
            raise ApiError(
                409,
                "TELEMETRY_DUPLICATE",
                "sequence was already accepted for this boot_id",
                {
                    "boot_id": payload.boot_id,
                    "sequence": payload.sequence,
                    "last_sequence": node.last_sequence if node else None,
                },
            )

        snapshot_before = await self._repos.snapshots.get(payload.node_id)
        status_before = self._status_tuple(node, snapshot_before, now)

        # 1) registry + receipt stamp (gateway receipt time is the only clock)
        await self._repos.nodes.stamp_telemetry(
            node_id=payload.node_id,
            now=now,
            sequence=payload.sequence,
            boot_id=payload.boot_id,
            hostname=payload.system.hostname if payload.system else None,
            agent_version=payload.health.agent_version if payload.health else None,
        )
        node_after = await self._repos.nodes.get(payload.node_id)

        # 2) latest snapshot (one row per node, ADR-014)
        payload_dict = payload.model_dump(mode="json")
        await self._repos.snapshots.upsert(payload.node_id, payload_dict, now)

        # 3) 10 s-resolution history append
        bucket = self._bucket(now)
        cpu = payload.cpu
        memory = payload.memory
        network = payload.network
        await self._repos.history.upsert_sample(
            node_id=payload.node_id,
            ts=bucket,
            cpu_percent=cpu.usage_percent if cpu else None,
            mem_used_percent=memory.used_percent if memory else None,
            rx_bps=network.rx_bytes_per_second if network else None,
            tx_bps=network.tx_bytes_per_second if network else None,
        )

        # 4) alert rules
        alert_events = await self._alerts.evaluate_ingest(
            self._repos, payload.node_id, payload_dict, now
        )

        await self._repos.session.commit()

        # 5) broadcast (after commit; frames carry everything they need)
        snapshot_after = await self._repos.snapshots.get(payload.node_id)
        status_after = self._status_tuple(node_after, snapshot_after, now)
        self._broker.broadcast(
            WSBroker.snapshot_frame(now, payload.node_id, status_after[0], payload_dict)
        )
        if status_after != status_before:
            statuses = await NodeStatusService(self._repos, self._s).statuses(now)
            self._broker.broadcast(WSBroker.status_frame(statuses))
        for event in alert_events:
            self._broker.broadcast(WSBroker.alert_frame(event["alert"]))

        return {"received_at": iso_z(now), "node_id": payload.node_id, "sequence": payload.sequence}

    # ------------------------------------------------------------- internals
    def _status_tuple(
        self, node: NodeRow | None, snapshot: Any, now: datetime
    ) -> tuple[str, str]:
        if node is None:
            return ("unknown", "stale")
        collection_errors = 0
        if snapshot is not None:
            health = (snapshot.payload or {}).get("health") or {}
            collection_errors = int(health.get("collection_errors") or 0)
        result = compute_status(
            NodeVitals(
                node_id=node.node_id,
                last_telemetry_at=node.last_telemetry_at,
                collection_errors=collection_errors,
            ),
            now,
            self._s.online_threshold_s,
            self._s.delayed_threshold_s,
        )
        return (result.status, result.freshness)

    def _bucket(self, now: datetime) -> datetime:
        """Floor the receipt time to the history resolution (default 10 s)."""
        resolution = self._s.history_resolution_s
        floored = now.replace(microsecond=0)
        return floored - timedelta(seconds=floored.timestamp() % resolution)
