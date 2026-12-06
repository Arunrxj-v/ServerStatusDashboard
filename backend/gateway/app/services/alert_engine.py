"""Alert rules engine.

Rules (per the architecture contract):
- ``cpu_high``         usage_percent  > 90 sustained 3 samples
- ``memory_high``      used_percent   > 90 sustained 3 samples
- ``disk_high``        any mount used_percent > 90 sustained 5 samples
- ``temperature_high``any reading celsius > 85 (immediate)
- ``node_offline``     last telemetry receipt older than the delayed threshold

An alert opens once per (node, rule) while the condition holds and resolves
when it clears. Sustain counters are consecutive-ingest counters kept in
gateway memory (acceptable for a single-process gateway per ADR-004; a restart
re-arms them after ``sustain`` further samples).
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from app.core.clock import iso_z
from app.core.config import Settings
from app.db.models import NodeRow
from app.db.repositories import Repositories

_SEVERITY = {
    "cpu_high": "warning",
    "memory_high": "warning",
    "disk_high": "warning",
    "temperature_high": "warning",
    "node_offline": "critical",
}


class AlertEngine:
    def __init__(self, settings: Settings) -> None:
        self._s = settings
        self._streaks: dict[str, dict[str, int]] = {}  # node_id -> rule -> consecutive count

    # ------------------------------------------------------------------ helpers
    def _bump(self, node_id: str, rule: str, violated: bool) -> int:
        node_streaks = self._streaks.setdefault(node_id, {})
        if violated:
            node_streaks[rule] = node_streaks.get(rule, 0) + 1
        else:
            node_streaks[rule] = 0
        return node_streaks[rule]

    def _sample_conditions(self, payload: dict[str, Any]) -> dict[str, dict[str, Any] | None]:
        """Evaluate per-sample rule violations against a telemetry payload dict."""
        conditions: dict[str, dict[str, Any] | None] = {}

        cpu = payload.get("cpu") or {}
        usage = cpu.get("usage_percent")
        conditions["cpu_high"] = (
            {"value": usage, "threshold": self._s.alert_cpu_percent}
            if usage is not None and usage > self._s.alert_cpu_percent
            else None
        )

        memory = payload.get("memory") or {}
        used_pct = memory.get("used_percent")
        conditions["memory_high"] = (
            {"value": used_pct, "threshold": self._s.alert_memory_percent}
            if used_pct is not None and used_pct > self._s.alert_memory_percent
            else None
        )

        worst_mount, worst_pct = None, None
        for device in payload.get("storage") or []:
            pct = device.get("used_percent")
            over = pct is not None and pct > self._s.alert_disk_percent
            if over and (worst_pct is None or pct > worst_pct):
                worst_mount, worst_pct = device.get("mount_point") or device.get("device"), pct
        conditions["disk_high"] = (
            {"value": worst_pct, "threshold": self._s.alert_disk_percent, "mount_point": worst_mount}
            if worst_pct is not None
            else None
        )

        worst_label, worst_temp = None, None
        for reading in payload.get("temperatures") or []:
            celsius = reading.get("celsius")
            if celsius is not None and celsius > self._s.alert_temperature_c:
                if worst_temp is None or celsius > worst_temp:
                    worst_label, worst_temp = reading.get("label"), celsius
        conditions["temperature_high"] = (
            {"value": worst_temp, "threshold": self._s.alert_temperature_c, "label": worst_label}
            if worst_temp is not None
            else None
        )
        return conditions

    async def _open_or_resolve(
        self,
        repos: Repositories,
        *,
        node_id: str,
        rule: str,
        active: bool,
        details: dict[str, Any] | None,
        now: datetime,
    ) -> dict[str, Any] | None:
        """Open once / resolve when cleared; returns an alert frame payload or None."""
        existing = await repos.alerts.find_open(node_id, rule)
        if active and existing is None:
            row = await repos.alerts.open(
                node_id=node_id, rule=rule, severity=_SEVERITY[rule], details=details, now=now
            )
            return {"event": "opened", "alert": alert_dict(row)}
        if not active and existing is not None:
            row = await repos.alerts.resolve(existing.id, now, details)
            if row is not None:
                return {"event": "resolved", "alert": alert_dict(row)}
        return None

    # ------------------------------------------------------------------ ingest
    async def evaluate_ingest(
        self, repos: Repositories, node_id: str, payload: dict[str, Any], now: datetime
    ) -> list[dict[str, Any]]:
        """Evaluate sample-based rules on an accepted telemetry payload."""
        events: list[dict[str, Any]] = []
        conditions = self._sample_conditions(payload)
        sustain = {
            "cpu_high": self._s.alert_cpu_sustain,
            "memory_high": self._s.alert_memory_sustain,
            "disk_high": self._s.alert_disk_sustain,
            "temperature_high": 1,
        }
        for rule in ("cpu_high", "memory_high", "disk_high", "temperature_high"):
            detail = conditions[rule]
            streak = self._bump(node_id, rule, detail is not None)
            active = detail is not None and streak >= sustain[rule]
            event = await self._open_or_resolve(
                repos, node_id=node_id, rule=rule, active=active, details=detail, now=now
            )
            if event is not None:
                events.append(event)
        # Fresh telemetry clears node_offline immediately.
        event = await self._open_or_resolve(
            repos, node_id=node_id, rule="node_offline", active=False,
            details={"reason": "telemetry received"}, now=now,
        )
        if event is not None:
            events.append(event)
        return events

    # ------------------------------------------------------------------ tick
    async def evaluate_tick(
        self, repos: Repositories, nodes: list[NodeRow], now: datetime
    ) -> list[dict[str, Any]]:
        """Periodic node_offline evaluation (the alert-engine tick)."""
        events: list[dict[str, Any]] = []
        for node in nodes:
            active = (
                node.last_telemetry_at is not None
                and (now - node.last_telemetry_at).total_seconds() > self._s.delayed_threshold_s
            )
            detail = None
            if active:
                detail = {
                    "age_seconds": round((now - node.last_telemetry_at).total_seconds(), 3),
                    "threshold": self._s.delayed_threshold_s,
                }
            event = await self._open_or_resolve(
                repos, node_id=node.node_id, rule="node_offline", active=active, details=detail, now=now
            )
            if event is not None:
                events.append(event)
        return events


def alert_dict(row: Any) -> dict[str, Any]:
    """Serialize an AlertRow into the api-v1 alert shape."""
    return {
        "id": row.id,
        "node_id": row.node_id,
        "rule": row.rule,
        "severity": row.severity,
        "state": row.state,
        "opened_at": iso_z(row.opened_at),
        "resolved_at": iso_z(row.resolved_at) if row.resolved_at is not None else None,
        "details": row.details,
    }
