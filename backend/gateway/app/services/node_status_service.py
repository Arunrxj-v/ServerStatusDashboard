"""Node status + overview composition (ADR-005: receipt time is the only clock)."""

from __future__ import annotations

import math
from datetime import datetime
from typing import Any

from app.core.clock import iso_z
from app.core.config import Settings
from app.db.models import NodeRow, NodeSnapshotRow
from app.db.repositories import Repositories
from app.domain.status import NodeStatusResult, NodeVitals, compute_status


def node_status_dict(node: NodeRow, result: NodeStatusResult) -> dict[str, Any]:
    """The api-v1 ``NodeStatus`` shape."""
    return {
        "node_id": node.node_id,
        "hostname": node.hostname,
        "status": result.status,
        "freshness": result.freshness,
        "registered_at": iso_z(node.registered_at),
        "last_telemetry_at": iso_z(node.last_telemetry_at) if node.last_telemetry_at else None,
        "age_seconds": round(result.age_seconds, 3) if result.age_seconds is not None else None,
        "agent_version": node.agent_version,
        "capabilities": node.capabilities or [],
    }


def _vitals_from(node: NodeRow, snapshot: NodeSnapshotRow | None) -> NodeVitals:
    collection_errors = 0
    if snapshot is not None:
        health = (snapshot.payload or {}).get("health") or {}
        collection_errors = int(health.get("collection_errors") or 0)
    return NodeVitals(
        node_id=node.node_id,
        hostname=node.hostname,
        agent_version=node.agent_version,
        registered_at=node.registered_at,
        last_telemetry_at=node.last_telemetry_at,
        collection_errors=collection_errors,
    )


def _best_temperature(payload: dict[str, Any]) -> float | None:
    cpu_temp = (payload.get("cpu") or {}).get("temperature_celsius")
    if cpu_temp is not None:
        return cpu_temp
    readings = [r.get("celsius") for r in payload.get("temperatures") or [] if r.get("celsius") is not None]
    return max(readings) if readings else None


def _optional_string(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


def _optional_number(value: Any) -> float | int | None:
    """JSON number, or None for malformed/non-finite values (bool is not a number)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


def _gpu_summary(payload: dict[str, Any]) -> dict[str, Any]:
    """Compact GPU fields for the overview. The first GPU supplies scalars."""
    raw = payload.get("gpu")
    gpus = [gpu for gpu in raw if isinstance(gpu, dict)] if isinstance(raw, list) else []
    first = gpus[0] if gpus else {}
    return {
        "gpu_count": len(gpus),
        "gpu_vendor": _optional_string(first.get("vendor")),
        "gpu_model": _optional_string(first.get("model")),
        "gpu_utilization_percent": _optional_number(first.get("utilization_percent")),
        "gpu_temperature_celsius": _optional_number(first.get("temperature_celsius")),
        "gpu_memory_used_bytes": _optional_number(first.get("memory_used_bytes")),
        "gpu_memory_total_bytes": _optional_number(first.get("memory_total_bytes")),
        "gpu_power_watts": _optional_number(first.get("power_watts")),
    }


class NodeStatusService:
    def __init__(self, repos: Repositories, settings: Settings) -> None:
        self._repos = repos
        self._s = settings

    async def _snapshots_by_node(self) -> dict[str, NodeSnapshotRow]:
        rows = await self._repos.snapshots.list_all()
        return {row.node_id: row for row in rows}

    async def statuses(self, now: datetime) -> list[dict[str, Any]]:
        """NodeStatus for every known node, sorted by node_id."""
        nodes = await self._repos.nodes.list_all()
        snapshots = await self._snapshots_by_node()
        result: list[dict[str, Any]] = []
        for node in nodes:
            vitals = _vitals_from(node, snapshots.get(node.node_id))
            status = compute_status(
                vitals, now, self._s.online_threshold_s, self._s.delayed_threshold_s
            )
            result.append(node_status_dict(node, status))
        return result

    async def status_for(self, node_id: str, now: datetime) -> tuple[NodeRow, NodeStatusResult] | None:
        node = await self._repos.nodes.get(node_id)
        if node is None:
            return None
        snapshot = await self._repos.snapshots.get(node_id)
        vitals = _vitals_from(node, snapshot)
        status = compute_status(
            vitals, now, self._s.online_threshold_s, self._s.delayed_threshold_s
        )
        return node, status

    async def overview(self, now: datetime) -> dict[str, Any]:
        """GET /api/v1/overview: cluster roll-up + per-node quick metrics."""
        nodes = await self._repos.nodes.list_all()
        snapshots = await self._snapshots_by_node()
        entries: list[dict[str, Any]] = []
        swarm = False
        manager_count = 0
        nodes_ready = 0
        docker_seen = 0
        for node in nodes:
            snapshot = snapshots.get(node.node_id)
            payload = snapshot.payload if snapshot is not None else None
            status = compute_status(
                _vitals_from(node, snapshot), now, self._s.online_threshold_s, self._s.delayed_threshold_s
            )
            docker = (payload or {}).get("docker") or {}
            ollama = (payload or {}).get("ollama") or {}
            cpu = (payload or {}).get("cpu") or {}
            memory = (payload or {}).get("memory") or {}
            network = (payload or {}).get("network") or {}
            gpu = _gpu_summary(payload or {})
            if docker:
                docker_seen += 1
                if docker.get("node_role") is not None or docker.get("swarm_node_id") is not None:
                    swarm = True
                if docker.get("node_role") == "manager":
                    manager_count += 1
                if docker.get("swarm_node_state") == "ready":
                    nodes_ready += 1
            entries.append(
                {
                    "node_id": node.node_id,
                    "hostname": node.hostname,
                    "status": status.status,
                    "freshness": status.freshness,
                    "last_telemetry_at": iso_z(node.last_telemetry_at)
                    if node.last_telemetry_at
                    else None,
                    "age_seconds": round(status.age_seconds, 3) if status.age_seconds is not None else None,
                    "cpu_percent": cpu.get("usage_percent"),
                    "memory_used_percent": memory.get("used_percent"),
                    "temperature_celsius": _best_temperature(payload or {}),
                    "rx_bytes_per_second": network.get("rx_bytes_per_second"),
                    "tx_bytes_per_second": network.get("tx_bytes_per_second"),
                    "uptime_seconds": (payload or {}).get("uptime_seconds"),
                    "docker_node_role": docker.get("node_role"),
                    "ollama_available": ollama.get("available") if ollama else None,
                    "gpu_count": gpu["gpu_count"],
                    "gpu_vendor": gpu["gpu_vendor"],
                    "gpu_model": gpu["gpu_model"],
                    "gpu_utilization_percent": gpu["gpu_utilization_percent"],
                    "gpu_temperature_celsius": gpu["gpu_temperature_celsius"],
                    "gpu_memory_used_bytes": gpu["gpu_memory_used_bytes"],
                    "gpu_memory_total_bytes": gpu["gpu_memory_total_bytes"],
                    "gpu_power_watts": gpu["gpu_power_watts"],
                }
            )
        return {
            "gateway_time": iso_z(now),
            "cluster": {
                "swarm": swarm,
                "manager_count": manager_count,
                "node_count": len(nodes),
                "nodes_ready": nodes_ready,
            },
            "nodes": entries,
        }
