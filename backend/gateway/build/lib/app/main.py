"""FastAPI application factory + lifespan.

Lifespan responsibilities:
- optional migrate-on-startup (HOMELAB_GATEWAY_MIGRATE_ON_STARTUP=true)
- async engine + session factory (WAL mode)
- shared state: WS broker, ticket registry, rate limiter, alert engine, clock
- background tasks: alert-engine tick (node_offline + status transitions) and
  the retention pruner (history/tokens/security events)

Middleware (outermost first): request logging (path only — never query strings
or bodies) and the payload-size cap (413 above 256 KiB, also enforced at the
read level for chunked bodies).
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from typing import Any

from fastapi import FastAPI
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.clock import utcnow
from app.core.config import Settings
from app.core.errors import error_response, install_error_handlers
from app.core.ratelimit import RateLimiter
from app.db.migrations import run_migrations
from app.db.repositories import Repositories
from app.services.alert_engine import AlertEngine
from app.services.auth_service import TicketRegistry
from app.services.node_status_service import NodeStatusService
from app.services.ws_broker import WSBroker

logger = logging.getLogger("homelab.gateway")
access_logger = logging.getLogger("homelab.gateway.access")


# --------------------------------------------------------------------------- middleware
class PayloadSizeMiddleware:
    """413 PAYLOAD_TOO_LARGE when Content-Length exceeds the cap (fast path).

    Chunked/lying bodies are additionally bounded during the read in the
    telemetry route.
    """

    def __init__(self, app: ASGIApp, max_bytes: int) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            for name, value in scope.get("headers", []):
                if name == b"content-length":
                    try:
                        declared = int(value)
                    except ValueError:
                        break
                    if declared > self.max_bytes:
                        response = error_response(
                            413,
                            "PAYLOAD_TOO_LARGE",
                            f"Payload exceeds {self.max_bytes} bytes",
                            {"max_bytes": self.max_bytes},
                        )
                        await response(scope, receive, send)
                        return
                    break
        await self.app(scope, receive, send)


class RequestLoggingMiddleware:
    """Access log with method, path (NEVER the query string), status, duration.

    Query strings carry WS tickets and would leak into logs — they are
    deliberately dropped here, and uvicorn's own access log is disabled in
    ``serve`` for the same reason.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        start = time.perf_counter()
        status = 500

        async def send_wrapper(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        finally:
            duration_ms = (time.perf_counter() - start) * 1000.0
            access_logger.info(
                "%s %s -> %d (%.1f ms)",
                scope.get("method", "?"),
                scope.get("path", "?"),
                status,
                duration_ms,
            )


# --------------------------------------------------------------------------- background loops
async def alert_tick(app: FastAPI) -> None:
    """One alert-engine tick: node_offline open/resolve + status transitions."""
    clock: Callable[[], datetime] = app.state.clock
    now = clock()
    async with app.state.session_factory() as session:
        repos = Repositories.for_session(session)
        nodes = await repos.nodes.list_all()
        events = await app.state.alert_engine.evaluate_tick(repos, nodes, now)
        await session.commit()
        for event in events:
            app.state.ws_broker.broadcast(WSBroker.alert_frame(event["alert"]))
        # Broadcast status transitions even when no telemetry is flowing.
        statuses = await NodeStatusService(repos, app.state.settings).statuses(now)
        if statuses != app.state.last_statuses:
            app.state.last_statuses = statuses
            app.state.ws_broker.broadcast(WSBroker.status_frame(statuses))


async def prune_tick(app: FastAPI) -> None:
    now = app.state.clock()
    retention = timedelta(days=app.state.settings.retention_days)
    async with app.state.session_factory() as session:
        repos = Repositories.for_session(session)
        pruned_history = await repos.history.prune_before(now - retention)
        pruned_tokens = await repos.tokens.prune_expired(now - timedelta(days=7))
        pruned_events = await repos.security_events.prune_before(now - retention)
        await session.commit()
    if pruned_history or pruned_tokens or pruned_events:
        logger.info(
            "pruned %d history samples, %d expired tokens, %d security events",
            pruned_history,
            pruned_tokens,
            pruned_events,
        )


async def _periodic(app: FastAPI, interval_s: float, job: Callable[[FastAPI], Any]) -> None:
    while True:
        await asyncio.sleep(interval_s)
        try:
            await job(app)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("background task %s failed", getattr(job, "__name__", job))


# --------------------------------------------------------------------------- lifespan
@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings: Settings = app.state.settings

    if settings.migrate_on_startup:
        run_migrations(settings.db_path)

    from app.db.session import make_engine, make_session_factory

    engine = make_engine(settings.db_path)
    app.state.engine = engine
    app.state.session_factory = make_session_factory(engine)
    app.state.ws_broker = WSBroker(settings.ws_queue_bound)
    app.state.tickets = TicketRegistry(settings.ws_ticket_ttl_s)
    app.state.limiter = RateLimiter()
    app.state.alert_engine = AlertEngine(settings)
    app.state.clock = utcnow
    app.state.started_at = app.state.clock()
    app.state.last_statuses: list[dict[str, Any]] = []

    tasks = [
        asyncio.create_task(_periodic(app, settings.alert_tick_interval_s, alert_tick)),
        asyncio.create_task(_periodic(app, settings.prune_interval_s, prune_tick)),
    ]
    logger.info("gateway up (db=%s)", settings.db_path)
    try:
        yield
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await engine.dispose()
        logger.info("gateway down")


# --------------------------------------------------------------------------- app factory
def _include_routes(app: FastAPI) -> None:
    from fastapi import APIRouter

    from app.api.routes import agents, alerts, auth, health, history, nodes, overview, telemetry, ws

    api = APIRouter()
    api.include_router(auth.router)
    api.include_router(agents.router)
    api.include_router(telemetry.router)
    api.include_router(overview.router)
    api.include_router(nodes.router)
    api.include_router(history.router)
    api.include_router(alerts.router)
    api.include_router(ws.router)
    # SG6's docker router lands in Wave B; activate it when present, fail quietly
    # (guard documented in docs/dependency-map.md #5) — never import it in tests.
    try:
        from app.api.routes import docker as _docker

        api.include_router(_docker.router)
    except ImportError:
        pass
    app.include_router(api)
    app.include_router(health.router)
    app.include_router(health.root_router)


def create_app(settings: Settings | None = None) -> FastAPI:
    if settings is None:
        settings = Settings()
    app = FastAPI(
        title="Homelab Monitor Gateway",
        version="0.1.0",
        lifespan=lifespan,
        docs_url="/docs" if settings.docs_enabled else None,
        redoc_url=None,
        openapi_url="/openapi.json" if settings.docs_enabled else None,
    )
    app.state.settings = settings

    app.add_middleware(PayloadSizeMiddleware, max_bytes=settings.payload_max_bytes)
    app.add_middleware(RequestLoggingMiddleware)  # outermost: logs 413s too
    install_error_handlers(app)
    _include_routes(app)
    return app


def create_default_app() -> FastAPI:
    """Uvicorn factory entrypoint (homelab-gateway serve)."""
    return create_app(Settings())
