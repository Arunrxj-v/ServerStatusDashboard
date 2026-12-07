"""Full-stack integration: real gateway + real auth + real agent process.

Nothing here mocks authentication. The gateway is the actual FastAPI app
(lifespan, migrations, SQLite, auth service, rate limits). Credentials are
created with the real admin CLI. The agent is the real ``homelab-agent``
console script from its own virtualenv, using its real token manager and
transport over real HTTP.

Requires the agent virtualenv (CI runs ``uv sync`` in backend/agent first).
"""

from __future__ import annotations

import asyncio
import json
import os
import socket
import subprocess
import time
from pathlib import Path
from typing import Any

import httpx
import pytest
import uvicorn

from app.core.config import Settings
from app.main import create_app

REPO = Path(__file__).resolve().parents[3]
AGENT_BIN = REPO / "backend/agent/.venv/bin/homelab-agent"
GATEWAY_BIN = REPO / "backend/gateway/.venv/bin/homelab-gateway"

@pytest.fixture(autouse=True)
def _require_agent_binary() -> None:
    if not AGENT_BIN.exists():
        pytest.fail("agent virtualenv missing; run `cd backend/agent && uv sync` first")


@pytest.fixture(autouse=True)
def _require_gateway_cli() -> None:
    if not GATEWAY_BIN.exists():
        pytest.fail("gateway virtualenv missing; run `cd backend/gateway && uv sync` first")


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


async def _cli(db_path: Path, *args: str) -> str:
    """Run the real admin CLI against the real SQLite database."""
    assert GATEWAY_BIN.exists(), f"gateway CLI missing: {GATEWAY_BIN}"

    def run() -> subprocess.CompletedProcess[str]:
        env = os.environ.copy()
        env["HOMELAB_GATEWAY_DB_PATH"] = str(db_path)
        return subprocess.run(
            [str(GATEWAY_BIN), *args],
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )

    result = await asyncio.to_thread(run)
    if result.returncode != 0:
        # Never echo stdout/stderr blindly: create-credential prints secrets.
        raise AssertionError(f"gateway CLI {args} failed with exit {result.returncode}")
    return result.stdout


def _parse_credentials(output: str) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in output.splitlines():
        stripped = line.strip()
        if stripped.startswith("client_id:"):
            values["client_id"] = stripped.split(":", 1)[1].strip()
        elif stripped.startswith("client_secret:"):
            values["client_secret"] = stripped.split(":", 1)[1].strip()
    assert "client_id" in values and "client_secret" in values
    return values


async def _create_credential(db_path: Path, *args: str) -> dict[str, str]:
    output = await _cli(db_path, "create-credential", *args)
    return _parse_credentials(output)


class GatewayProcess:
    """An in-process uvicorn server running the real app (real port)."""

    def __init__(self, db_path: Path, *, port: int | None = None, access_token_ttl_s: int = 900):
        self.port = port or _free_port()
        self.settings = Settings(
            db_path=str(db_path),
            bind_host="127.0.0.1",
            bind_port=self.port,
            migrate_on_startup=True,
            access_token_ttl_s=access_token_ttl_s,
            auth_rate_per_min=10_000,
            telemetry_rate_per_min=10_000,
            default_rate_per_min=10_000,
            ws_ticket_rate_per_min=10_000,
            alert_tick_interval_s=3600,
            prune_interval_s=3600,
            docs_enabled=False,
        )
        self.app = create_app(self.settings)
        self.server = uvicorn.Server(
            uvicorn.Config(
                self.app,
                host="127.0.0.1",
                port=self.port,
                log_level="warning",
                access_log=False,
                lifespan="on",
            )
        )
        self.task: asyncio.Task[Any] | None = None

    async def start(self) -> None:
        self.task = asyncio.create_task(self.server.serve())
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            if self.server.started:
                return
            await asyncio.sleep(0.05)
        raise AssertionError("gateway did not start within 20s")

    async def stop(self) -> None:
        self.server.should_exit = True
        if self.task is not None:
            try:
                await asyncio.wait_for(self.task, timeout=10)
            except TimeoutError:  # pragma: no cover - shutdown hung
                self.task.cancel()
                await asyncio.gather(self.task, return_exceptions=True)

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}"


class AgentProcess:
    def __init__(self, config_path: Path) -> None:
        self.config_path = config_path
        self.proc: asyncio.subprocess.Process | None = None
        self.lines: list[str] = []
        self._drain: asyncio.Task[Any] | None = None

    async def start(self) -> None:
        self.proc = await asyncio.create_subprocess_exec(
            str(AGENT_BIN),
            "--config",
            str(self.config_path),
            "--log-level",
            "INFO",
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )

        async def drain() -> None:
            assert self.proc is not None and self.proc.stdout is not None
            async for raw in self.proc.stdout:
                self.lines.append(raw.decode("utf-8", errors="replace"))

        self._drain = asyncio.create_task(drain())

    async def stop(self) -> None:
        if self.proc is not None and self.proc.returncode is None:
            self.proc.terminate()
            try:
                await asyncio.wait_for(self.proc.wait(), timeout=10)
            except TimeoutError:  # pragma: no cover - shutdown hung
                self.proc.kill()
                await self.proc.wait()
        if self._drain is not None:
            self._drain.cancel()
            await asyncio.gather(self._drain, return_exceptions=True)

    @property
    def alive(self) -> bool:
        return self.proc is not None and self.proc.returncode is None


def _write_agent_config(
    tmp_path: Path,
    *,
    port: int,
    node_id: str,
    credential: dict[str, str],
    refresh_skew_s: float = 0.5,
) -> tuple[Path, Path]:
    credentials_file = tmp_path / "credentials"
    credentials_file.write_text(json.dumps(credential), encoding="utf-8")
    os.chmod(credentials_file, 0o600)
    token_state_file = tmp_path / "tokens.json"
    config_path = tmp_path / "config.yaml"
    config_path.write_text(
        f"""agent:
  node_id: {node_id}
  hostname: auto
  collection_interval_seconds: 0.5
  heartbeat_seconds: 1
gateway:
  url: http://127.0.0.1:{port}
  timeout_seconds: 5
collection:
  cpu: true
  memory: true
  disk: true
  network: true
  temperatures: true
  processes: true
  gpu: true
  docker: false
  ollama: false
limits:
  max_processes: 5
  process_refresh_seconds: 5
  max_payload_bytes: 262144
security:
  authentication_enabled: true
  verify_tls: true
  credentials_file: {credentials_file}
  token_state_file: {token_state_file}
  refresh_skew_seconds: {refresh_skew_s}
queue:
  max_pending: 50
  flush_burst: 10
retry:
  base_delay_seconds: 0.2
  max_delay_seconds: 2.0
  multiplier: 2.0
  jitter_fraction: 0.0
health:
  enabled: false
""",
        encoding="utf-8",
    )
    return config_path, token_state_file


async def _client_token(http: httpx.AsyncClient, credential: dict[str, str]) -> str:
    response = await http.post("/api/v1/auth/token", json=credential)
    assert response.status_code == 200, response.text
    return response.json()["access_token"]


async def _get_authed(
    http: httpx.AsyncClient, credential: dict[str, str], path: str
) -> httpx.Response:
    """GET with a fresh client token (short TTLs in tests cannot go stale)."""
    token = await _client_token(http, credential)
    return await http.get(path, headers={"Authorization": f"Bearer {token}"})


async def _wait_node_online(
    http: httpx.AsyncClient,
    credential: dict[str, str],
    node_id: str,
    timeout: float = 20.0,
) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    last: dict[str, Any] | None = None
    while time.monotonic() < deadline:
        response = await _get_authed(http, credential, "/api/v1/nodes")
        if response.status_code == 200:
            nodes = {node["node_id"]: node for node in response.json()["nodes"]}
            last = nodes.get(node_id)
            if last is not None and last["status"] in ("online", "degraded"):
                return last
        await asyncio.sleep(0.25)
    raise AssertionError(f"node {node_id!r} did not come online; last={last}")


async def test_agent_authenticates_streams_and_refreshes(tmp_path):
    db = tmp_path / "gateway.sqlite"
    agent_cred = await _create_credential(db, "--kind", "agent", "--node-id", "home-server")
    client_cred = await _create_credential(db, "--kind", "client", "--name", "integration")
    gateway = GatewayProcess(db, access_token_ttl_s=2)
    await gateway.start()
    agent: AgentProcess | None = None
    try:
        config_path, token_state_file = _write_agent_config(
            tmp_path, port=gateway.port, node_id="home-server", credential=agent_cred
        )
        agent = AgentProcess(config_path)
        await agent.start()

        async with httpx.AsyncClient(base_url=gateway.url, timeout=10) as http:
            await _wait_node_online(http, client_cred, "home-server")
            detail = (
                await _get_authed(http, client_cred, "/api/v1/nodes/home-server")
            ).json()
            first_sequence = detail["snapshot"]["sequence"]
            assert detail["snapshot"]["schema_version"] == 1
            assert detail["snapshot"]["node_id"] == "home-server"

            # Access-token TTL is 2s and the skew is 0.5s: the agent must
            # refresh repeatedly while remaining authenticated.
            state_before = json.loads(token_state_file.read_text(encoding="utf-8"))
            await asyncio.sleep(5)
            detail_later = (
                await _get_authed(http, client_cred, "/api/v1/nodes/home-server")
            ).json()
            state_after = json.loads(token_state_file.read_text(encoding="utf-8"))

            assert detail_later["snapshot"]["sequence"] > first_sequence
            assert state_after["refresh_token"] != state_before["refresh_token"]
            assert state_after["client_id"] == agent_cred["client_id"]
            assert token_state_file.stat().st_mode & 0o077 == 0
            assert agent.alive
    finally:
        if agent is not None:
            await agent.stop()
        await gateway.stop()


async def test_agent_recovers_when_gateway_starts_later(tmp_path):
    db = tmp_path / "gateway.sqlite"
    agent_cred = await _create_credential(db, "--kind", "agent", "--node-id", "hp-laptop")
    client_cred = await _create_credential(db, "--kind", "client", "--name", "integration")
    port = _free_port()
    config_path, _ = _write_agent_config(
        tmp_path, port=port, node_id="hp-laptop", credential=agent_cred
    )
    agent = AgentProcess(config_path)
    await agent.start()
    try:
        await asyncio.sleep(2)  # gateway absent: auth/send retries with backoff
        assert agent.alive

        gateway = GatewayProcess(db, port=port)
        await gateway.start()
        try:
            async with httpx.AsyncClient(base_url=gateway.url, timeout=10) as http:
                await _wait_node_online(http, client_cred, "hp-laptop", timeout=25)
                assert agent.alive
        finally:
            await gateway.stop()
    finally:
        await agent.stop()


async def test_invalid_credential_fails_safe_then_rotation_recovers(tmp_path):
    db = tmp_path / "gateway.sqlite"
    agent_cred = await _create_credential(db, "--kind", "agent", "--node-id", "home-server")
    client_cred = await _create_credential(db, "--kind", "client", "--name", "integration")
    gateway = GatewayProcess(db)
    await gateway.start()
    wrong = {
        "client_id": agent_cred["client_id"],
        "client_secret": agent_cred["client_secret"] + "-wrong",
    }
    config_path, _ = _write_agent_config(
        tmp_path, port=gateway.port, node_id="home-server", credential=wrong
    )
    agent = AgentProcess(config_path)
    await agent.start()
    try:
        await asyncio.sleep(3)
        assert agent.alive  # fail-safe: no crash loop

        async with httpx.AsyncClient(base_url=gateway.url, timeout=10) as http:
            nodes = (await _get_authed(http, client_cred, "/api/v1/nodes")).json()["nodes"]
            assert not any(node["status"] in ("online", "degraded") for node in nodes)

            # Operator rotation: rewrite the credentials file (atomic-ish here)
            # and the agent must adopt it without a restart.
            (tmp_path / "credentials").write_text(json.dumps(agent_cred), encoding="utf-8")
            os.chmod(tmp_path / "credentials", 0o600)
            future = time.time() + 5
            os.utime(tmp_path / "credentials", (future, future))

            await _wait_node_online(http, client_cred, "home-server", timeout=25)
            assert agent.alive
    finally:
        await agent.stop()
        await gateway.stop()


async def test_refresh_rotation_reuse_detection_and_revocation(tmp_path):
    db = tmp_path / "gateway.sqlite"
    client_cred = await _create_credential(db, "--kind", "client", "--name", "integration")
    gateway = GatewayProcess(db, access_token_ttl_s=60)
    await gateway.start()
    try:
        async with httpx.AsyncClient(base_url=gateway.url, timeout=10) as http:
            first = (await http.post("/api/v1/auth/token", json=client_cred)).json()
            rotated = (
                await http.post(
                    "/api/v1/auth/refresh", json={"refresh_token": first["refresh_token"]}
                )
            ).json()
            assert rotated["refresh_token"] != first["refresh_token"]

            # Reusing the consumed refresh token revokes ALL tokens.
            reuse = await http.post(
                "/api/v1/auth/refresh", json={"refresh_token": first["refresh_token"]}
            )
            assert reuse.status_code == 401
            revoked_access = await http.get(
                "/api/v1/nodes",
                headers={"Authorization": f"Bearer {rotated['access_token']}"},
            )
            assert revoked_access.status_code == 401

            # The credential itself survives and can exchange again.
            fresh = await http.post("/api/v1/auth/token", json=client_cred)
            assert fresh.status_code == 200

            # Revocation via the real CLI kills the credential and its tokens.
            token = fresh.json()["access_token"]
            await _cli(db, "revoke-credential", "--client-id", client_cred["client_id"])
            assert (
                await http.get(
                    "/api/v1/nodes", headers={"Authorization": f"Bearer {token}"}
                )
            ).status_code == 401
            assert (await http.post("/api/v1/auth/token", json=client_cred)).status_code == 401
    finally:
        await gateway.stop()


async def test_expired_access_token_is_rejected(tmp_path):
    db = tmp_path / "gateway.sqlite"
    client_cred = await _create_credential(db, "--kind", "client", "--name", "integration")
    gateway = GatewayProcess(db, access_token_ttl_s=1)
    await gateway.start()
    try:
        async with httpx.AsyncClient(base_url=gateway.url, timeout=10) as http:
            token = await _client_token(http, client_cred)
            assert (
                await http.get(
                    "/api/v1/nodes", headers={"Authorization": f"Bearer {token}"}
                )
            ).status_code == 200
            await asyncio.sleep(1.5)
            assert (
                await http.get(
                    "/api/v1/nodes", headers={"Authorization": f"Bearer {token}"}
                )
            ).status_code == 401
    finally:
        await gateway.stop()
