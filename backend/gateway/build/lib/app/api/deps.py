"""FastAPI dependencies: settings, session/repositories, auth, rate limits.

Dependency rule: routes consume services through these; they never touch
SQLAlchemy directly.

NOTE: this module deliberately avoids ``from __future__ import annotations``.
The ``rate_limit_credential`` factory embeds its closure variable
(``credential_dep``) inside an ``Annotated`` annotation; with PEP 563 string
annotations FastAPI cannot resolve that local name and silently degrades the
parameter to a plain query parameter.
"""

from collections.abc import AsyncIterator, Callable
from datetime import datetime
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import ApiError
from app.core.ratelimit import RateLimiter
from app.db.models import CredentialRow
from app.db.repositories import Repositories
from app.services.alert_engine import AlertEngine
from app.services.auth_service import AuthService, TicketRegistry
from app.services.ws_broker import WSBroker


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_clock(request: Request) -> Callable[[], datetime]:
    """Gateway clock; overridable in tests for deterministic time-based behavior."""
    return request.app.state.clock


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    factory = request.app.state.session_factory
    async with factory() as session:
        yield session


def get_repositories(session: Annotated[AsyncSession, Depends(get_session)]) -> Repositories:
    return Repositories.for_session(session)


def get_limiter(request: Request) -> RateLimiter:
    return request.app.state.limiter


def get_broker(request: Request) -> WSBroker:
    return request.app.state.ws_broker


def get_tickets(request: Request) -> TicketRegistry:
    return request.app.state.tickets


def get_alert_engine(request: Request) -> AlertEngine:
    return request.app.state.alert_engine


async def get_current_credential(
    request: Request,
    repos: Annotated[Repositories, Depends(get_repositories)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
) -> CredentialRow:
    """Bearer access-token authentication (hash lookup, expiry, revocation)."""
    header = request.headers.get("authorization", "")
    if not header.lower().startswith("bearer "):
        raise ApiError(
            401, "UNAUTHORIZED", "Missing bearer token", headers={"WWW-Authenticate": "Bearer"}
        )
    token = header[7:].strip()
    service = AuthService(repos, request.app.state.settings)
    return await service.authenticate_access(token, clock())


def require_kind(kind: str):  # noqa: ANN201 - FastAPI dependency factory
    async def dependency(
        credential: Annotated[CredentialRow, Depends(get_current_credential)],
    ) -> CredentialRow:
        if credential.kind != kind:
            raise ApiError(
                403,
                "INVALID_CREDENTIAL_KIND",
                f"This endpoint requires a {kind} credential",
                {"required_kind": kind, "actual_kind": credential.kind},
            )
        return credential

    return dependency


require_agent = require_kind("agent")
require_client = require_kind("client")


def rate_limit_address(rate_attr: str):  # noqa: ANN201 - FastAPI dependency factory
    """Token bucket keyed by source address; rate read from Settings.<rate_attr>."""

    async def dependency(
        request: Request,
        limiter: Annotated[RateLimiter, Depends(get_limiter)],
        settings: Annotated[Settings, Depends(get_settings)],
    ) -> None:
        host = request.client.host if request.client else "unknown"
        result = await limiter.check(f"addr:{host}", getattr(settings, rate_attr))
        if not result.allowed:
            raise ApiError(
                429,
                "RATE_LIMITED",
                "Too many requests; slow down",
                {"retry_after_s": result.retry_after_s},
                headers={"Retry-After": str(result.retry_after_s)},
            )

    return dependency


def rate_limit_credential(rate_attr: str, credential_dep):  # noqa: ANN201
    """Token bucket keyed by credential id; runs AFTER authentication."""

    async def dependency(
        request: Request,
        limiter: Annotated[RateLimiter, Depends(get_limiter)],
        settings: Annotated[Settings, Depends(get_settings)],
        credential: Annotated[CredentialRow, Depends(credential_dep)],
    ) -> CredentialRow:
        result = await limiter.check(f"cred:{credential.id}", getattr(settings, rate_attr))
        if not result.allowed:
            raise ApiError(
                429,
                "RATE_LIMITED",
                "Too many requests; slow down",
                {"retry_after_s": result.retry_after_s},
                headers={"Retry-After": str(result.retry_after_s)},
            )
        return credential

    return dependency
