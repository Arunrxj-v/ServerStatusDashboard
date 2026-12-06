"""Unauthenticated liveness routes.

GET /api/v1/health is for uptime probes ONLY: no metrics, no node list, no
authentication, no database access — exactly {status, gateway_time,
uptime_seconds} and nothing else.
"""

from __future__ import annotations

from fastapi import APIRouter, Request

from app.core.clock import iso_z

router = APIRouter(prefix="/api/v1")


@router.get("/health")
async def health(request: Request) -> dict[str, object]:
    clock = request.app.state.clock
    now = clock()
    uptime = round((now - request.app.state.started_at).total_seconds(), 3)
    return {"status": "ok", "gateway_time": iso_z(now), "uptime_seconds": uptime}


root_router = APIRouter()


@root_router.get("/")
async def liveness() -> dict[str, str]:
    return {"status": "ok"}
