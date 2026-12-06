"""History routes (client credentials): cpu / memory / network series."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends

from app.api.deps import (
    get_clock,
    get_repositories,
    get_settings,
    rate_limit_credential,
    require_client,
)
from app.core.config import Settings
from app.db.repositories import Repositories
from app.services.history_service import HistoryService

router = APIRouter(prefix="/api/v1/history")

_rl_client = rate_limit_credential("default_rate_per_min", require_client)


def _service(
    repos: Annotated[Repositories, Depends(get_repositories)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> HistoryService:
    return HistoryService(repos, settings)


@router.get("/cpu")
async def history_cpu(
    _auth: Annotated[object, Depends(_rl_client)],
    service: Annotated[HistoryService, Depends(_service)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
    node_id: str,
    minutes: int = 60,
) -> dict:
    return await service.cpu(node_id, minutes, clock())


@router.get("/memory")
async def history_memory(
    _auth: Annotated[object, Depends(_rl_client)],
    service: Annotated[HistoryService, Depends(_service)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
    node_id: str,
    minutes: int = 60,
) -> dict:
    return await service.memory(node_id, minutes, clock())


@router.get("/network")
async def history_network(
    _auth: Annotated[object, Depends(_rl_client)],
    service: Annotated[HistoryService, Depends(_service)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
    node_id: str,
    minutes: int = 60,
) -> dict:
    return await service.network(node_id, minutes, clock())
