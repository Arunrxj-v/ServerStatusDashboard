"""Shared test fixtures: fresh SQLite DB per test, app factory, HTTP/WS clients.

The schema for every test is created by the *Alembic migration* (not by
``metadata.create_all``) so the suite continuously verifies that the
handwritten migration matches reality.
"""

from __future__ import annotations

import asyncio
import sys
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))

from app.core.config import Settings
from app.db.migrations import run_migrations
from app.main import create_app
from app.services.auth_service import AuthService

TEST_BASE_TIME = datetime(2026, 12, 6, 17, 0, 0, tzinfo=UTC)


@pytest.fixture
def db_path(tmp_path: Path) -> str:
    return str(tmp_path / "gateway.sqlite")


@pytest.fixture
def settings(db_path: str) -> Settings:
    return Settings(db_path=db_path, docs_enabled=False)


@pytest.fixture
def app(settings: Settings):
    run_migrations(settings.db_path)
    return create_app(settings)


@pytest.fixture
def build_env(db_path: str):
    """Async context-manager factory: fresh app + lifespan + httpx AsyncClient."""

    @asynccontextmanager
    async def _make(**settings_overrides):
        overrides = {"docs_enabled": False, **settings_overrides}
        resolved = Settings(db_path=db_path, **overrides)
        run_migrations(resolved.db_path)
        application = create_app(resolved)
        async with application.router.lifespan_context(application):
            transport = httpx.ASGITransport(app=application)
            async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as c:
                yield SimpleNamespace(app=application, client=c, settings=resolved)

    return _make


@pytest.fixture
async def env(build_env):
    async with build_env() as e:
        yield e


@pytest.fixture
def ws_env(db_path: str, settings: Settings):
    """Sync fixture for WebSocket tests: app running under starlette TestClient."""
    from app.db.repositories import Repositories
    from app.db.session import make_engine, make_session_factory

    run_migrations(db_path)
    application = create_app(settings)

    async def _seed():
        engine = make_engine(db_path)
        factory = make_session_factory(engine)
        async with factory() as session:
            service = AuthService(Repositories.for_session(session), settings)
            agent_row, agent_secret = await service.create_credential(
                kind="agent", node_id="home-server", now=TEST_BASE_TIME
            )
            client_row, client_secret = await service.create_credential(
                kind="client", name="ws-test", now=TEST_BASE_TIME
            )
        await engine.dispose()
        return (agent_row.client_id, agent_secret), (client_row.client_id, client_secret)

    (agent_cid, agent_secret), (client_cid, client_secret) = asyncio.run(_seed())

    from starlette.testclient import TestClient  # deferred: emits a deprecation
    # warning that pytest's filterwarnings (see pyproject) suppresses at runtime.

    with TestClient(application) as c:
        agent_token = c.post(
            "/api/v1/auth/token", json={"client_id": agent_cid, "client_secret": agent_secret}
        ).json()["access_token"]
        client_token = c.post(
            "/api/v1/auth/token", json={"client_id": client_cid, "client_secret": client_secret}
        ).json()["access_token"]
        yield SimpleNamespace(
            app=application,
            client=c,
            agent_client_id=agent_cid,
            agent_secret=agent_secret,
            client_client_id=client_cid,
            client_secret=client_secret,
            agent_token=agent_token,
            client_token=client_token,
        )
