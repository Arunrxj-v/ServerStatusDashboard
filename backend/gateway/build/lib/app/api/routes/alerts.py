"""Alerts route (client credentials)."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends

from app.api.deps import get_repositories, rate_limit_credential, require_client
from app.db.repositories import Repositories
from app.services.alert_engine import alert_dict

router = APIRouter(prefix="/api/v1/alerts")

_rl_client = rate_limit_credential("default_rate_per_min", require_client)


@router.get("")
async def list_alerts(
    _auth: Annotated[object, Depends(_rl_client)],
    repos: Annotated[Repositories, Depends(get_repositories)],
    state: Literal["open", "all"] = "open",
) -> dict:
    rows = await repos.alerts.list(state=None if state == "all" else "open")
    return {"alerts": [alert_dict(row) for row in rows]}
