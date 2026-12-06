"""Node routes (client credentials): status list, detail, metric sections."""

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
from app.core.errors import ApiError
from app.db.repositories import Repositories
from app.services.node_status_service import NodeStatusService, node_status_dict

router = APIRouter(prefix="/api/v1/nodes")

_rl_client = rate_limit_credential("default_rate_per_min", require_client)


def _service(
    repos: Annotated[Repositories, Depends(get_repositories)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> NodeStatusService:
    return NodeStatusService(repos, settings)


@router.get("")
async def list_nodes(
    _auth: Annotated[object, Depends(_rl_client)],
    service: Annotated[NodeStatusService, Depends(_service)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
) -> dict[str, Any]:
    return {"received_at": iso_z(clock()), "nodes": await service.statuses(clock())}


@router.get("/{node_id}")
async def node_detail(
    node_id: str,
    _auth: Annotated[object, Depends(_rl_client)],
    repos: Annotated[Repositories, Depends(get_repositories)],
    settings: Annotated[Settings, Depends(get_settings)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
) -> dict[str, Any]:
    service = NodeStatusService(repos, settings)
    found = await service.status_for(node_id, clock())
    if found is None:
        raise ApiError(404, "NODE_NOT_FOUND", f"Unknown node_id {node_id!r}")
    node, result = found
    snapshot = await repos.snapshots.get(node_id)
    body = node_status_dict(node, result)
    body["snapshot"] = snapshot.payload if snapshot is not None else None
    return body


async def _snapshot_section(
    repos: Repositories, node_id: str, *keys: str
) -> dict[str, Any] | None:
    node = await repos.nodes.get(node_id)
    if node is None:
        raise ApiError(404, "NODE_NOT_FOUND", f"Unknown node_id {node_id!r}")
    snapshot = await repos.snapshots.get(node_id)
    if snapshot is None or snapshot.payload is None:
        return None
    payload = snapshot.payload
    for key in keys[:-1]:
        payload = payload.get(key) or {}
    value = payload.get(keys[-1])
    return value


@router.get("/{node_id}/cpu")
async def node_cpu(
    node_id: str,
    _auth: Annotated[object, Depends(_rl_client)],
    repos: Annotated[Repositories, Depends(get_repositories)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
) -> dict[str, Any]:
    cpu = await _snapshot_section(repos, node_id, "cpu")
    return {"received_at": iso_z(clock()), "node_id": node_id, "cpu": cpu}


@router.get("/{node_id}/memory")
async def node_memory(
    node_id: str,
    _auth: Annotated[object, Depends(_rl_client)],
    repos: Annotated[Repositories, Depends(get_repositories)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
) -> dict[str, Any]:
    memory = await _snapshot_section(repos, node_id, "memory")
    return {"received_at": iso_z(clock()), "node_id": node_id, "memory": memory}


@router.get("/{node_id}/disk")
async def node_disk(
    node_id: str,
    _auth: Annotated[object, Depends(_rl_client)],
    repos: Annotated[Repositories, Depends(get_repositories)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
) -> dict[str, Any]:
    devices = await _snapshot_section(repos, node_id, "storage")
    return {"received_at": iso_z(clock()), "node_id": node_id, "devices": devices}


@router.get("/{node_id}/network")
async def node_network(
    node_id: str,
    _auth: Annotated[object, Depends(_rl_client)],
    repos: Annotated[Repositories, Depends(get_repositories)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
) -> dict[str, Any]:
    network = await _snapshot_section(repos, node_id, "network") or {}
    return {
        "received_at": iso_z(clock()),
        "node_id": node_id,
        "interfaces": network.get("interfaces"),
        "totals": {
            "rx_bytes_total": network.get("rx_bytes_total"),
            "tx_bytes_total": network.get("tx_bytes_total"),
            "rx_bytes_per_second": network.get("rx_bytes_per_second"),
            "tx_bytes_per_second": network.get("tx_bytes_per_second"),
        },
    }


@router.get("/{node_id}/processes")
async def node_processes(
    node_id: str,
    _auth: Annotated[object, Depends(_rl_client)],
    repos: Annotated[Repositories, Depends(get_repositories)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
) -> dict[str, Any]:
    summary = await _snapshot_section(repos, node_id, "process_summary")
    collected_at = (summary or {}).get("collected_at")
    return {
        "received_at": iso_z(clock()),
        "node_id": node_id,
        "process_summary": summary,
        "collected_at": collected_at,
    }


@router.get("/{node_id}/hardware")
async def node_hardware(
    node_id: str,
    _auth: Annotated[object, Depends(_rl_client)],
    repos: Annotated[Repositories, Depends(get_repositories)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
) -> dict[str, Any]:
    system = await _snapshot_section(repos, node_id, "system")
    temperatures = await _snapshot_section(repos, node_id, "temperatures")
    fans = await _snapshot_section(repos, node_id, "fans")
    gpu = await _snapshot_section(repos, node_id, "gpu")
    return {
        "received_at": iso_z(clock()),
        "node_id": node_id,
        "system": system,
        "temperatures": temperatures,
        "fans": fans,
        "gpu": gpu,
    }
