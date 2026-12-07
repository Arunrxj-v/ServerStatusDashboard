"""Auth routes: token issue, refresh rotation, one-time WS tickets."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.api.deps import (
    get_clock,
    get_repositories,
    get_settings,
    get_tickets,
    rate_limit_address,
    rate_limit_credential,
    require_client,
)
from app.core.config import Settings
from app.db.models import CredentialRow
from app.db.repositories import Repositories
from app.services.auth_service import AuthService, TicketRegistry

router = APIRouter(prefix="/api/v1/auth")

_AUTH_SCHEME = "bearer"  # response field, not a secret

# api-v1 rate limits: token/refresh 10/min per source address; ws-ticket 30/min per credential.
_rl_auth = rate_limit_address("auth_rate_per_min")
_rl_ws_ticket = rate_limit_credential("ws_ticket_rate_per_min", require_client)


class TokenRequest(BaseModel):
    client_id: str
    client_secret: str


class RefreshRequest(BaseModel):
    refresh_token: str


class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    expires_in: int


class WsTicketResponse(BaseModel):
    ticket: str
    expires_in: int


def _auth_service(
    repos: Annotated[Repositories, Depends(get_repositories)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> AuthService:
    return AuthService(repos, settings)


@router.post("/token", response_model=TokenResponse)
async def issue_token(
    request: TokenRequest,
    service: Annotated[AuthService, Depends(_auth_service)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
    _rl: Annotated[None, Depends(_rl_auth)],
) -> TokenResponse:
    pair = await service.issue_tokens_for_secret(
        request.client_id, request.client_secret, clock()
    )
    return TokenResponse(
        access_token=pair.access_token,
        refresh_token=pair.refresh_token,
        token_type=_AUTH_SCHEME,
        expires_in=pair.expires_in,
    )


@router.post("/refresh", response_model=TokenResponse)
async def refresh_token(
    request: RefreshRequest,
    service: Annotated[AuthService, Depends(_auth_service)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
    _rl: Annotated[None, Depends(_rl_auth)],
) -> TokenResponse:
    pair = await service.rotate_refresh(request.refresh_token, clock())
    return TokenResponse(
        access_token=pair.access_token,
        refresh_token=pair.refresh_token,
        token_type=_AUTH_SCHEME,
        expires_in=pair.expires_in,
    )


@router.post("/ws-ticket", response_model=WsTicketResponse)
async def ws_ticket(
    credential: Annotated[CredentialRow, Depends(require_client)],
    tickets: Annotated[TicketRegistry, Depends(get_tickets)],
    settings: Annotated[Settings, Depends(get_settings)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
    _rl: Annotated[CredentialRow, Depends(_rl_ws_ticket)],
) -> WsTicketResponse:
    ticket = tickets.issue(credential.id, clock())
    return WsTicketResponse(ticket=ticket, expires_in=settings.ws_ticket_ttl_s)
