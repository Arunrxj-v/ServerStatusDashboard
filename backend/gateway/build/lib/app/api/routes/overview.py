"""Overview route (client credentials): cluster roll-up + node quick metrics."""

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
from app.services.node_status_service import NodeStatusService

router = APIRouter(prefix="/api/v1")

_rl_client = rate_limit_credential("default_rate_per_min", require_client)


def _service(
    repos: Annotated[Repositories, Depends(get_repositories)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> NodeStatusService:
    return NodeStatusService(repos, settings)


@router.get("/overview")
async def overview(
    _credential: Annotated[object, Depends(_rl_client)],
    service: Annotated[NodeStatusService, Depends(_service)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
) -> dict:
    return await service.overview(clock())
