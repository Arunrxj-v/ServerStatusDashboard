"""History queries: 10 s resolution, minutes clamped to [5, 4320] (ADR-014)."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from app.core.clock import iso_z
from app.core.config import Settings
from app.core.errors import ApiError
from app.db.repositories import Repositories


class HistoryService:
    def __init__(self, repos: Repositories, settings: Settings) -> None:
        self._repos = repos
        self._s = settings

    def clamp_minutes(self, minutes: int) -> int:
        return min(max(minutes, self._s.history_minutes_min), self._s.history_minutes_max)

    async def cpu(self, node_id: str, minutes: int, now: datetime) -> dict[str, Any]:
        return await self._series(node_id, minutes, now, ("cpu",))

    async def memory(self, node_id: str, minutes: int, now: datetime) -> dict[str, Any]:
        return await self._series(node_id, minutes, now, ("mem",))

    async def network(self, node_id: str, minutes: int, now: datetime) -> dict[str, Any]:
        return await self._series(node_id, minutes, now, ("rx", "tx"))

    async def _series(
        self, node_id: str, minutes: int, now: datetime, fields: tuple[str, ...]
    ) -> dict[str, Any]:
        node = await self._repos.nodes.get(node_id)
        if node is None:
            raise ApiError(404, "NODE_NOT_FOUND", f"Unknown node_id {node_id!r}")
        window = self.clamp_minutes(minutes)
        since = now - timedelta(minutes=window)
        rows = await self._repos.history.query_range(node_id, since, now)
        samples: list[dict[str, Any]] = []
        for row in rows:
            base = {"t": iso_z(row.ts)}
            if fields == ("cpu",):
                base["v"] = row.cpu_percent
            elif fields == ("mem",):
                base["v"] = row.mem_used_percent
            else:
                base["rx"] = row.rx_bps
                base["tx"] = row.tx_bps
            samples.append(base)
        return {"node_id": node_id, "minutes": window, "samples": samples}

    async def prune(self, now: datetime) -> int:
        before = now - timedelta(days=self._s.retention_days)
        return await self._repos.history.prune_before(before)
