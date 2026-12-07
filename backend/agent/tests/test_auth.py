"""AuthManager/TokenStore unit tests.

The gateway token endpoints are emulated at the HTTP layer (status codes,
rotation, malformed payloads). Every decision under test — exchange, proactive
refresh, 401 recovery, fallback, bounded retry, persistence, redaction — is the
real implementation. Full-stack integration against the real gateway is in
``backend/gateway/tests/test_agent_integration.py``.
"""

import asyncio
import json
import os

import httpx
import pytest

from app.auth import (
    AuthManager,
    AuthRejected,
    AuthUnavailable,
    CredentialsMissing,
    TokenState,
    TokenStore,
)
from app.credentials import Credentials


class Clock:
    def __init__(self, now: float = 1_000_000.0) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


class AuthServer:
    def __init__(
        self,
        *,
        expires_in: int = 900,
        token_status: int = 200,
        refresh_status: int = 200,
        token_failures: int = 0,
        malformed_token: bool = False,
    ) -> None:
        self.expires_in = expires_in
        self.token_status = token_status
        self.refresh_status = refresh_status
        self.token_failures = token_failures
        self.malformed_token = malformed_token
        self.token_requests = 0
        self.refresh_requests = 0
        self.counter = 0

    def _pair(self) -> dict:
        self.counter += 1
        return {
            "access_token": f"access-{self.counter}",
            "refresh_token": f"refresh-{self.counter}",
            "token_type": "bearer",
            "expires_in": self.expires_in,
        }

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/api/v1/auth/token":
            self.token_requests += 1
            if self.token_failures > 0:
                self.token_failures -= 1
                return httpx.Response(503)
            if self.token_status != 200:
                return httpx.Response(self.token_status)
            if self.malformed_token:
                return httpx.Response(200, json={"access_token": "x", "expires_in": "soon"})
            return httpx.Response(200, json=self._pair())
        if path == "/api/v1/auth/refresh":
            self.refresh_requests += 1
            if self.refresh_status != 200:
                return httpx.Response(self.refresh_status)
            return httpx.Response(200, json=self._pair())
        return httpx.Response(404)


class Stats:
    def __init__(self) -> None:
        self.auth_state = "unknown"


def _manager(config, server, *, sleeps=None, max_attempts=3, clock=None, stats=None):
    client = httpx.AsyncClient(transport=httpx.MockTransport(server), base_url="https://gw.test")
    manager = AuthManager(
        config,
        client,
        sleep=_sleep_recorder(sleeps) if sleeps is not None else asyncio.sleep,
        wall_clock=clock or Clock(),
        random_=lambda low, high: 0.0,
        max_attempts=max_attempts,
        stats=stats,
    )
    return manager, client


def _sleep_recorder(sleeps: list[float]):
    async def sleep(delay: float) -> None:
        sleeps.append(delay)

    return sleep


async def test_exchange_persists_state_with_0600(base_config, tmp_path):
    state_file = tmp_path / "tokens.json"
    base_config.security.token_state_file = str(state_file)
    server = AuthServer()
    manager, client = _manager(base_config, server)
    assert await manager.get_access_token() == "access-1"
    assert state_file.exists()
    assert state_file.stat().st_mode & 0o077 == 0
    data = json.loads(state_file.read_text(encoding="utf-8"))
    assert data["client_id"] == "agent-test"
    assert data["refresh_token"] == "refresh-1"
    assert not list(tmp_path.glob("*.tmp"))
    # A valid access token is reused, not re-exchanged.
    assert await manager.get_access_token() == "access-1"
    assert server.token_requests == 1
    await client.aclose()


async def test_proactive_refresh_before_expiry(base_config, tmp_path):
    base_config.security.token_state_file = str(tmp_path / "tokens.json")
    base_config.security.refresh_skew_seconds = 5.0
    clock = Clock()
    server = AuthServer(expires_in=10)
    manager, client = _manager(base_config, server, clock=clock)
    assert await manager.get_access_token() == "access-1"
    clock.now += 6  # inside the skew window
    assert await manager.get_access_token() == "access-2"
    assert server.refresh_requests == 1
    await client.aclose()


async def test_401_forces_refresh(base_config, tmp_path):
    base_config.security.token_state_file = str(tmp_path / "tokens.json")
    server = AuthServer()
    manager, client = _manager(base_config, server)
    assert await manager.get_access_token() == "access-1"
    assert await manager.handle_unauthorized() == "access-2"
    assert server.refresh_requests == 1
    await client.aclose()


async def test_rejected_refresh_falls_back_to_full_exchange(base_config, tmp_path):
    base_config.security.token_state_file = str(tmp_path / "tokens.json")
    server = AuthServer(refresh_status=401)
    manager, client = _manager(base_config, server)
    assert await manager.get_access_token() == "access-1"
    assert await manager.handle_unauthorized() == "access-2"
    assert server.refresh_requests == 1
    assert server.token_requests == 2
    await client.aclose()


async def test_invalid_credentials_raise_rejected(base_config, tmp_path):
    base_config.security.token_state_file = str(tmp_path / "tokens.json")
    server = AuthServer(token_status=401)
    manager, client = _manager(base_config, server)
    with pytest.raises(AuthRejected):
        await manager.get_access_token()
    assert not (tmp_path / "tokens.json").exists()
    await client.aclose()


async def test_token_endpoint_500_retries_bounded_then_succeeds(base_config, tmp_path):
    base_config.security.token_state_file = str(tmp_path / "tokens.json")
    sleeps: list[float] = []
    server = AuthServer(token_failures=2)
    manager, client = _manager(base_config, server, sleeps=sleeps, max_attempts=3)
    assert await manager.get_access_token() == "access-1"
    assert sleeps == [1.0, 2.0]
    assert server.token_requests == 3
    await client.aclose()


async def test_token_endpoint_exhaustion_raises_unavailable(base_config, tmp_path):
    base_config.security.token_state_file = str(tmp_path / "tokens.json")
    sleeps: list[float] = []
    server = AuthServer(token_failures=10)
    manager, client = _manager(base_config, server, sleeps=sleeps, max_attempts=2)
    with pytest.raises(AuthUnavailable):
        await manager.get_access_token()
    assert sleeps == [1.0]
    await client.aclose()


async def test_malformed_token_response_is_unavailable(base_config, tmp_path):
    base_config.security.token_state_file = str(tmp_path / "tokens.json")
    server = AuthServer(malformed_token=True)
    manager, client = _manager(base_config, server)
    with pytest.raises(AuthUnavailable):
        await manager.get_access_token()
    await client.aclose()


async def test_missing_credentials_raise(base_config):
    base_config.client_id = None
    base_config.client_secret = None
    server = AuthServer()
    with pytest.raises(CredentialsMissing):
        _manager(base_config, server)


async def test_repr_and_logs_never_contain_secrets(base_config, tmp_path, caplog):
    base_config.security.token_state_file = str(tmp_path / "tokens.json")
    server = AuthServer()
    manager, client = _manager(base_config, server)
    with caplog.at_level("DEBUG"):
        token = await manager.get_access_token()
    assert token == "access-1"
    assert repr(Credentials("cid", "super-secret")) == (
        "Credentials(client_id='cid', client_secret=<redacted>)"
    )
    assert "super-secret" not in repr(Credentials("cid", "super-secret"))
    assert "<redacted>" in repr(
        TokenState("cid", "access-x", "refresh-x", 1.0)
    )
    assert "unit-test-secret" not in caplog.text
    assert "access-1" not in caplog.text
    assert "refresh-1" not in caplog.text
    await client.aclose()


def test_token_store_corrupt_file_is_ignored(tmp_path, caplog):
    state_file = tmp_path / "tokens.json"
    state_file.write_text("not-json", encoding="utf-8")
    os.chmod(state_file, 0o600)
    with caplog.at_level("WARNING"):
        assert TokenStore(state_file).load() is None
    assert "corrupt" in caplog.text


async def test_token_store_for_other_client_is_discarded(base_config, tmp_path):
    state_file = tmp_path / "tokens.json"
    store = TokenStore(state_file)
    store.save(TokenState("other-client", "access", "refresh", 2_000_000_000.0))
    server = AuthServer()
    base_config.security.token_state_file = str(state_file)
    manager, client = _manager(base_config, server)
    # The stale pair must not be used: the manager discards it and re-exchanges.
    assert await manager.get_access_token() == "access-1"
    assert server.token_requests == 1
    await client.aclose()


def test_token_store_atomic_permissions(tmp_path):
    state_file = tmp_path / "nested" / "tokens.json"
    store = TokenStore(state_file)
    store.save(TokenState("cid", "access", "refresh", 2_000_000_000.0))
    assert state_file.exists()
    assert state_file.stat().st_mode & 0o077 == 0
    assert state_file.parent.stat().st_mode & 0o077 == 0
    assert store.load() is not None
    store.clear()
    assert not state_file.exists()
    assert not list(state_file.parent.glob("*.tmp"))


async def test_auth_state_for_rejected_credentials(base_config, tmp_path):
    base_config.security.token_state_file = str(tmp_path / "tokens.json")
    stats = Stats()
    server = AuthServer(token_status=401)
    manager, client = _manager(base_config, server, stats=stats)
    with pytest.raises(AuthRejected):
        await manager.get_access_token()
    assert stats.auth_state == "rejected"
    await client.aclose()


async def test_auth_state_for_unavailable_token_endpoint(base_config, tmp_path):
    base_config.security.token_state_file = str(tmp_path / "tokens.json")
    stats = Stats()
    server = AuthServer(token_failures=10)
    manager, client = _manager(base_config, server, stats=stats, max_attempts=1)
    with pytest.raises(AuthUnavailable):
        await manager.get_access_token()
    assert stats.auth_state == "unavailable"
    await client.aclose()
