"""Agent routes: registration and heartbeat (agent credentials only)."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends

from app.api.deps import (
    get_alert_engine,
    get_broker,
    get_clock,
    get_repositories,
    get_settings,
    rate_limit_credential,
    require_agent,
)
from app.core.config import Settings
from app.db.models import CredentialRow
from app.db.repositories import Repositories
from app.models import HeartbeatPayload, RegistrationPayload
from app.services.alert_engine import AlertEngine
from app.services.telemetry_service import TelemetryService
from app.services.ws_broker import WSBroker

router = APIRouter(prefix="/api/v1/agents")

# api-v1: heartbeat (and agent traffic generally) 120/min per credential.
_rl_agent = rate_limit_credential("telemetry_rate_per_min", require_agent)


def _telemetry_service(
    repos: Annotated[Repositories, Depends(get_repositories)],
    settings: Annotated[Settings, Depends(get_settings)],
    alert_engine: Annotated[AlertEngine, Depends(get_alert_engine)],
    broker: Annotated[WSBroker, Depends(get_broker)],
) -> TelemetryService:
    return TelemetryService(repos, settings, alert_engine, broker)


@router.post("/register")
async def register(
    payload: RegistrationPayload,
    credential: Annotated[CredentialRow, Depends(require_agent)],
    service: Annotated[TelemetryService, Depends(_telemetry_service)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
    _rl: Annotated[CredentialRow, Depends(_rl_agent)],
) -> dict[str, str]:
    return await service.register(credential, payload, clock())


@router.post("/heartbeat")
async def heartbeat(
    payload: HeartbeatPayload,
    credential: Annotated[CredentialRow, Depends(require_agent)],
    service: Annotated[TelemetryService, Depends(_telemetry_service)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
    _rl: Annotated[CredentialRow, Depends(_rl_agent)],
) -> dict[str, str]:
    return await service.heartbeat(credential, payload, clock())
