"""Docker/Swarm routes (client credentials) — read-only views over agent-reported
Docker sections of the latest persisted snapshots.

The gateway never talks to a Docker daemon: everything here comes from what the
agents discovered (ADR-009). A node whose agent has no Docker access simply has
no ``docker`` section and is omitted from these views with a null-honest
``available: false`` entry when the node exists but docker is unavailable.

Freshness is computed from receipt time only (ADR-005): ``live``/``delayed``/
``stale`` per node, and every response carries ``received_at`` (gateway clock)
plus per-node ``last_telemetry_at`` so clients can never present stale Docker
data as current.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends

from app.api.deps import (
    get_clock,
    get_repositories,
    get_settings,
    rate_limit_credential,
    require_client,
)
from app.core.clock import iso_z
from app.core.config import Settings
from app.db.models import NodeRow
from app.db.repositories import Repositories
from app.domain.status import NodeVitals, compute_status

router = APIRouter(prefix="/api/v1/docker")

_rl_client = rate_limit_credential("default_rate_per_min", require_client)


def _age_seconds(node: NodeRow, now: datetime) -> float | None:
    if node.last_telemetry_at is None:
        return None
    return max(0.0, (now - node.last_telemetry_at).total_seconds())


def _freshness(node: NodeRow, now: datetime, settings: Settings) -> str:
    """live/delayed/stale from receipt time only (ADR-005), via the domain rules."""
    result = compute_status(
        NodeVitals(node_id=node.node_id, last_telemetry_at=node.last_telemetry_at),
        now,
        settings.online_threshold_s,
        settings.delayed_threshold_s,
    )
    return result.freshness


def _docker_entries(
    nodes: list[NodeRow],
    snapshots: dict[str, Any],
    now: datetime,
    settings: Settings,
) -> list[dict[str, Any]]:
    """One entry per known node: docker section (or null-honest unavailable)."""
    entries: list[dict[str, Any]] = []
    for node in nodes:
        snapshot = snapshots.get(node.node_id)
        payload = (snapshot.payload if snapshot is not None else None) or {}
        docker = payload.get("docker")
        entries.append(
            {
                "node_id": node.node_id,
                "hostname": node.hostname,
                "freshness": _freshness(node, now, settings),
                "last_telemetry_at": iso_z(node.last_telemetry_at)
                if node.last_telemetry_at
                else None,
                "available": bool(docker and docker.get("available")),
                "engine_version": (docker or {}).get("engine_version"),
                "swarm_node_state": (docker or {}).get("swarm_node_state"),
                "node_role": (docker or {}).get("node_role"),
                "node_availability": (docker or {}).get("node_availability"),
                "manager_status": (docker or {}).get("manager_status"),
                "containers": (docker or {}).get("containers") or [],
                "services": (docker or {}).get("services") or [],
            }
        )
    return entries


@router.get("/nodes")
async def docker_nodes(
    _auth: Annotated[object, Depends(_rl_client)],
    repos: Annotated[Repositories, Depends(get_repositories)],
    settings: Annotated[Settings, Depends(get_settings)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
) -> dict[str, Any]:
    """Swarm self-state as reported by each agent (roles, availability, health).

    Cluster counts reflect REPORTING nodes only: an agent without Docker access
    cannot contribute swarm facts, and its absence from the count is honest.
    """
    now = clock()
    nodes = await repos.nodes.list_all()
    snapshots = {row.node_id: row for row in await repos.snapshots.list_all()}
    entries = _docker_entries(nodes, snapshots, now, settings)
    reporting = [e for e in entries if e["available"]]
    return {
        "received_at": iso_z(now),
        "cluster": {
            "manager_count": sum(1 for e in reporting if e["node_role"] == "manager"),
            "node_count": len(reporting),
            "nodes_reporting": len(reporting),
        },
        "nodes": [
            {
                "node_id": e["node_id"],
                "hostname": e["hostname"],
                "freshness": e["freshness"],
                "last_telemetry_at": e["last_telemetry_at"],
                "available": e["available"],
                "engine_version": e["engine_version"],
                "swarm_node_state": e["swarm_node_state"],
                "node_role": e["node_role"],
                "node_availability": e["node_availability"],
                "manager_status": e["manager_status"],
                "containers_running": sum(
                    1 for c in e["containers"] if (c or {}).get("state") == "running"
                ),
                "containers_total": len(e["containers"]),
            }
            for e in entries
        ],
    }


@router.get("/services")
async def docker_services(
    _auth: Annotated[object, Depends(_rl_client)],
    repos: Annotated[Repositories, Depends(get_repositories)],
    settings: Annotated[Settings, Depends(get_settings)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
) -> dict[str, Any]:
    """Swarm services from manager snapshots.

    Workers cannot list services; only managers report them, so the list is the
    union of manager-reported services with the reporting node attached.
    ``degraded`` is true when running replicas are below the desired count.
    """
    now = clock()
    nodes = await repos.nodes.list_all()
    snapshots = {row.node_id: row for row in await repos.snapshots.list_all()}
    services: list[dict[str, Any]] = []
    seen: set[str] = set()
    for entry in _docker_entries(nodes, snapshots, now, settings):
        for service in entry["services"]:
            sid = (service or {}).get("id")
            if not sid or sid in seen:
                continue
            seen.add(sid)
            desired = service.get("desired_replicas")
            running = service.get("running_replicas")
            degraded = (
                desired is not None and running is not None and running < desired
            )
            services.append(
                {
                    "node_id": entry["node_id"],
                    "freshness": entry["freshness"],
                    "id": sid,
                    "name": service.get("name"),
                    "image": service.get("image"),
                    "mode": service.get("mode"),
                    "desired_replicas": desired,
                    "running_replicas": running,
                    "degraded": degraded,
                }
            )
    services.sort(key=lambda s: (s["name"] or "", s["id"]))
    return {"received_at": iso_z(now), "services": services}


@router.get("/containers")
async def docker_containers(
    _auth: Annotated[object, Depends(_rl_client)],
    repos: Annotated[Repositories, Depends(get_repositories)],
    settings: Annotated[Settings, Depends(get_settings)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
) -> dict[str, Any]:
    """All containers across nodes, flat with ``node_id`` attached.

    Container HEALTH and node AVAILABILITY are independent facts (contract
    note): nothing here infers one from the other.
    """
    now = clock()
    nodes = await repos.nodes.list_all()
    snapshots = {row.node_id: row for row in await repos.snapshots.list_all()}
    containers: list[dict[str, Any]] = []
    for entry in _docker_entries(nodes, snapshots, now, settings):
        for container in entry["containers"]:
            containers.append(
                {
                    "node_id": entry["node_id"],
                    "freshness": entry["freshness"],
                    **(container or {}),
                }
            )
    containers.sort(key=lambda c: (c["node_id"], c.get("name") or "", c.get("id") or ""))
    return {"received_at": iso_z(now), "containers": containers}
