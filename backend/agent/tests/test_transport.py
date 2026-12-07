"""Transport tests against the real AuthManager (fake gateway HTTP surface).

The gateway's token endpoints are emulated at the HTTP layer only; all agent
authentication logic (exchange, refresh, rotation, rejection handling) is the
real implementation. Real-gateway integration lives in
``backend/gateway/tests/test_agent_integration.py``.
"""

import asyncio
import json
import os

import httpx
import pytest

from app.models.telemetry import (
    AgentHealth,
    HeartbeatPayload,
    RegistrationPayload,
    TelemetryPayload,
)
from app.timeutil import utc_now_iso
from app.transport import GatewayTransport, RetryPolicy


def _payload(sequence=1, **overrides) -> TelemetryPayload:
    values = dict(
        node_id="test-node",
        sequence=sequence,
        timestamp=utc_now_iso(),
        health=AgentHealth(agent_version="0.1.0"),
    )
    values.update(overrides)
    return TelemetryPayload(**values)


class FakeTokenGateway:
    """Serves /auth/token + /auth/refresh and forwards everything else."""

    def __init__(
        self,
        data_handler,
        *,
        token_status=200,
        refresh_status=200,
        expires_in=900,
        accept_token_body=None,
    ):
        self.data_handler = data_handler
        self.token_status = token_status
        self.refresh_status = refresh_status
        self.expires_in = expires_in
        self.accept_token_body = accept_token_body
        self.token_requests: list[httpx.Request] = []
        self.refresh_requests: list[httpx.Request] = []
        self.data_requests: list[httpx.Request] = []
        self._counter = 0
        self._access = ""
        self._refresh = ""
        # No pre-issued pair: the first /auth/token response issues access-1.

    def _issue(self) -> None:
        self._counter += 1
        self._access = f"access-{self._counter}"
        self._refresh = f"refresh-{self._counter}"

    def _pair(self) -> dict:
        return {
            "access_token": self._access,
            "refresh_token": self._refresh,
            "token_type": "bearer",
            "expires_in": self.expires_in,
        }

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/api/v1/auth/token":
            self.token_requests.append(request)
            if self.accept_token_body is not None:
                try:
                    body = json.loads(request.content)
                except ValueError:
                    body = {}
                if not self.accept_token_body(body):
                    return httpx.Response(401, json={"error": {"code": "INVALID_CREDENTIALS"}})
            if self.token_status != 200:
                return httpx.Response(self.token_status, json={"error": {"code": "NOPE"}})
            self._issue()
            return httpx.Response(200, json=self._pair())
        if path == "/api/v1/auth/refresh":
            self.refresh_requests.append(request)
            if self.refresh_status != 200:
                return httpx.Response(self.refresh_status, json={"error": {"code": "INVALID_REFRESH"}})
            self._issue()
            return httpx.Response(200, json=self._pair())
        self.data_requests.append(request)
        return self.data_handler(request)


class Recorder:
    """Queue of responses for data requests (non-auth paths)."""

    def __init__(self, responses):
        self.responses = list(responses)

    def __call__(self, request: httpx.Request) -> httpx.Response:
        action = self.responses.pop(0)
        if isinstance(action, Exception):
            raise action
        if isinstance(action, httpx.Response):
            return action
        return httpx.Response(action)


def _sleep_recorder(sleeps: list[float]):
    async def sleep(delay: float) -> None:
        sleeps.append(delay)

    return sleep


def _transport(
    data_handler,
    config,
    *,
    policy=None,
    sleeps=None,
    gateway=None,
):
    gw = gateway or FakeTokenGateway(data_handler)
    client = httpx.AsyncClient(transport=httpx.MockTransport(gw), base_url="https://gw.test")
    transport = GatewayTransport(
        config,
        client=client,
        policy=policy,
        sleep=_sleep_recorder(sleeps) if sleeps is not None else asyncio.sleep,
        random_=lambda low, high: 0.0,
    )
    return transport, gw


@pytest.fixture()
def no_sleep_policy():
    return RetryPolicy(
        base_delay_seconds=1.0, max_delay_seconds=60.0, multiplier=2.0, jitter_fraction=0.0
    )


async def test_success_path_uses_access_token_and_records_ok(base_config, no_sleep_policy):
    recorder = Recorder([200])
    transport, gw = _transport(recorder, base_config, policy=no_sleep_policy)
    assert await transport.send_telemetry(_payload()) is True
    assert len(gw.token_requests) == 1
    body = json.loads(gw.token_requests[0].content)
    assert body == {"client_id": "agent-test", "client_secret": "unit-test-secret"}
    assert gw.data_requests[0].url.path == "/api/v1/telemetry"
    assert gw.data_requests[0].headers["Authorization"] == "Bearer access-1"
    assert "unit-test-secret" not in str(gw.data_requests[0].headers)
    assert transport.stats.last_send_ok is not None
    assert transport.stats.auth_state == "ok"
    await transport.aclose()


async def test_valid_access_token_is_reused(base_config, no_sleep_policy):
    recorder = Recorder([200, 200])
    transport, gw = _transport(recorder, base_config, policy=no_sleep_policy)
    assert await transport.send_telemetry(_payload(sequence=1)) is True
    assert await transport.send_telemetry(_payload(sequence=2)) is True
    assert len(gw.token_requests) == 1  # exchanged once, reused until near expiry
    await transport.aclose()


async def test_500_retry_then_success_honors_backoff(base_config, no_sleep_policy):
    sleeps: list[float] = []
    recorder = Recorder([500, 200])
    transport, gw = _transport(recorder, base_config, policy=no_sleep_policy, sleeps=sleeps)
    assert await transport.send_telemetry(_payload()) is True
    assert sleeps == [1.0]
    assert len(gw.data_requests) == 2
    await transport.aclose()


async def test_backoff_grows_and_caps(base_config):
    policy = RetryPolicy(
        base_delay_seconds=1.0, max_delay_seconds=4.0, multiplier=2.0, jitter_fraction=0.0
    )
    sleeps: list[float] = []
    recorder = Recorder([500, 500, 500, 500, 200])
    transport, _ = _transport(recorder, base_config, policy=policy, sleeps=sleeps)
    assert await transport.send_telemetry(_payload()) is True
    assert sleeps == [1.0, 2.0, 4.0, 4.0]
    await transport.aclose()


async def test_max_attempts_gives_up_without_raising(base_config, no_sleep_policy):
    sleeps: list[float] = []
    recorder = Recorder([httpx.Response(503)] * 10)
    transport, _ = _transport(recorder, base_config, policy=no_sleep_policy, sleeps=sleeps)
    assert await transport.send_telemetry(_payload(), max_attempts=3) is False
    assert len(sleeps) == 2
    assert transport.stats.send_failures == 3
    await transport.aclose()


async def test_permanent_rejections_drop_payload_without_retry(base_config, no_sleep_policy):
    for status in (400, 403, 409, 413, 415, 422):
        sleeps: list[float] = []
        recorder = Recorder([status])
        transport, _ = _transport(recorder, base_config, policy=no_sleep_policy, sleeps=sleeps)
        assert await transport.send_telemetry(_payload()) is False
        assert sleeps == []
        await transport.aclose()


async def test_network_error_is_retryable_and_counted(base_config, no_sleep_policy):
    sleeps: list[float] = []
    recorder = Recorder([httpx.ConnectError("refused"), 200])
    transport, _ = _transport(recorder, base_config, policy=no_sleep_policy, sleeps=sleeps)
    assert await transport.send_telemetry(_payload()) is True
    assert sleeps == [1.0]
    assert transport.stats.send_failures == 1
    await transport.aclose()


async def test_429_honors_retry_after(base_config, no_sleep_policy):
    sleeps: list[float] = []
    recorder = Recorder([httpx.Response(429, headers={"Retry-After": "2.5"}), 200])
    transport, _ = _transport(recorder, base_config, policy=no_sleep_policy, sleeps=sleeps)
    assert await transport.send_telemetry(_payload()) is True
    assert sleeps == [2.5]
    await transport.aclose()


async def test_401_triggers_one_refresh_and_retry(base_config, no_sleep_policy):
    recorder = Recorder([401, 200])
    transport, gw = _transport(recorder, base_config, policy=no_sleep_policy)
    assert await transport.send_telemetry(_payload()) is True
    assert len(gw.token_requests) == 1
    assert len(gw.refresh_requests) == 1
    assert len(gw.data_requests) == 2
    assert gw.data_requests[0].headers["Authorization"] == "Bearer access-1"
    assert gw.data_requests[1].headers["Authorization"] == "Bearer access-2"
    await transport.aclose()


async def test_401_after_refresh_is_auth_rejection_with_backoff(base_config, no_sleep_policy, caplog):
    sleeps: list[float] = []
    recorder = Recorder([401, 401, 401, 401, 401])
    transport, gw = _transport(recorder, base_config, policy=no_sleep_policy, sleeps=sleeps)
    with caplog.at_level("CRITICAL"):
        result = await transport.send_telemetry(_payload(), max_attempts=3)
    assert result is False
    assert len(gw.refresh_requests) == 1  # exactly one refresh, never a loop
    assert sleeps == [2.0]  # one backoff after the refreshed request was rejected
    assert transport.stats.auth_state == "rejected"
    criticals = [r for r in caplog.records if r.levelname == "CRITICAL"]
    assert len(criticals) == 1
    assert "unit-test-secret" not in caplog.text
    assert "access-" not in caplog.text  # tokens are not logged either
    await transport.aclose()


async def test_invalid_client_credentials_fail_safely(base_config, no_sleep_policy, caplog):
    sleeps: list[float] = []
    gateway = FakeTokenGateway(Recorder([]), token_status=401)
    transport, gw = _transport(
        Recorder([]), base_config, policy=no_sleep_policy, sleeps=sleeps, gateway=gateway
    )
    with caplog.at_level("CRITICAL"):
        result = await transport.send_telemetry(_payload(), max_attempts=2)
    assert result is False
    assert len(gw.data_requests) == 0  # never sent the secret as a bearer token
    assert len(gw.token_requests) == 2  # bounded retries, no tight loop
    assert len(sleeps) == 1
    assert transport.stats.auth_state == "rejected"
    assert "unit-test-secret" not in caplog.text
    await transport.aclose()


async def test_credential_file_rotation_recovers_without_restart(
    base_config, no_sleep_policy, tmp_path
):
    credentials_file = tmp_path / "credentials"
    credentials_file.write_text(
        json.dumps({"client_id": "old-client", "client_secret": "old-secret"}), encoding="utf-8"
    )
    os.chmod(credentials_file, 0o600)
    base_config.credentials_from_env = False
    base_config.client_id = "old-client"
    base_config.client_secret = "old-secret"
    base_config.security.credentials_file = str(credentials_file)
    base_config.security.token_state_file = str(tmp_path / "tokens.json")

    def accept(body: dict) -> bool:
        return body.get("client_id") == "new-client"

    sleeps: list[float] = []

    def on_sleep(delay: float) -> None:
        sleeps.append(delay)
        # Operator rotates the credential while the agent is backing off.
        credentials_file.write_text(
            json.dumps({"client_id": "new-client", "client_secret": "new-secret"}),
            encoding="utf-8",
        )
        os.chmod(credentials_file, 0o600)
        future = 2_000_000_000
        os.utime(credentials_file, ns=(future, future))

    async def sleep(delay: float) -> None:
        on_sleep(delay)

    gateway = FakeTokenGateway(Recorder([200]), accept_token_body=accept)
    client = httpx.AsyncClient(transport=httpx.MockTransport(gateway), base_url="https://gw.test")
    transport = GatewayTransport(
        base_config, client=client, policy=no_sleep_policy, sleep=sleep,
        random_=lambda low, high: 0.0,
    )
    assert await transport.send_telemetry(_payload(), max_attempts=3) is True
    bodies = [json.loads(request.content)["client_id"] for request in gateway.token_requests]
    assert bodies == ["old-client", "new-client"]
    assert len(gateway.data_requests) == 1
    assert gateway.data_requests[0].headers["Authorization"].startswith("Bearer access-")
    await transport.aclose()


async def test_refresh_rejection_falls_back_to_full_exchange(base_config, no_sleep_policy):
    recorder = Recorder([401, 200])
    gateway = FakeTokenGateway(recorder, refresh_status=401)
    transport, gw = _transport(recorder, base_config, policy=no_sleep_policy, gateway=gateway)
    assert await transport.send_telemetry(_payload()) is True
    assert len(gw.refresh_requests) == 1
    assert len(gw.token_requests) == 2  # initial exchange + fallback exchange
    assert gw.data_requests[-1].headers["Authorization"] == "Bearer access-2"
    await transport.aclose()


async def test_tokens_are_persisted_with_0600_and_rotate(base_config, no_sleep_policy, tmp_path):
    state_file = tmp_path / "tokens.json"
    base_config.security.token_state_file = str(state_file)
    recorder = Recorder([200, 401, 200])
    transport, gw = _transport(recorder, base_config, policy=no_sleep_policy)
    assert await transport.send_telemetry(_payload(sequence=1)) is True
    first = json.loads(state_file.read_text(encoding="utf-8"))
    assert state_file.stat().st_mode & 0o077 == 0
    assert first["refresh_token"] == gw._refresh
    assert not list(tmp_path.glob("*.tmp"))  # atomic replace leaves no temp files

    assert await transport.send_telemetry(_payload(sequence=2)) is True  # 401 -> refresh
    second = json.loads(state_file.read_text(encoding="utf-8"))
    assert second["refresh_token"] != first["refresh_token"]
    assert state_file.stat().st_mode & 0o077 == 0
    await transport.aclose()


async def test_oversized_payload_compacts_process_lists(base_config, no_sleep_policy):
    base_config.limits.max_payload_bytes = 1024
    bodies: list[bytes] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(request.content)
        return httpx.Response(200)

    from app.models.telemetry import ProcessRecord, ProcessSummary

    transport, _ = _transport(handler, base_config, policy=no_sleep_policy)
    payload = _payload()
    payload.process_summary = ProcessSummary(
        total_processes=500,
        collected_at=utc_now_iso(),
        top_cpu=[
            ProcessRecord(
                pid=index,
                name="p" * 60,
                username="u" * 60,
                cpu_percent=1.0,
                memory_rss_bytes=2,
                memory_percent=0.5,
                status="running",
                num_threads=2,
                create_time=1.0,
            )
            for index in range(30)
        ],
        top_memory=[],
    )
    assert await transport.send_telemetry(payload) is True
    body = bodies[0].decode("utf-8")
    assert len(body.encode("utf-8")) <= 1024
    assert '"top_cpu":[],"top_memory":[]' in body.replace(" ", "")
    assert '"total_processes":500' in body.replace(" ", "")
    await transport.aclose()


async def test_register_success_and_conflict(base_config, no_sleep_policy):
    registration = RegistrationPayload(
        node_id="test-node", hostname="h", agent_version="0.1.0", schema_version=1
    )
    transport, gw = _transport(Recorder([200]), base_config, policy=no_sleep_policy)
    assert await transport.register(registration) is True
    assert gw.data_requests[-1].url.path == "/api/v1/agents/register"
    await transport.aclose()

    transport, gw = _transport(Recorder([409]), base_config, policy=no_sleep_policy)
    assert await transport.register(registration) is True
    assert gw.data_requests[-1].url.path == "/api/v1/agents/register"
    await transport.aclose()


async def test_heartbeat_single_attempt(base_config, no_sleep_policy):
    sleeps: list[float] = []
    recorder = Recorder([500])
    transport, gw = _transport(recorder, base_config, policy=no_sleep_policy, sleeps=sleeps)
    beat = HeartbeatPayload(node_id="test-node", timestamp=utc_now_iso(), state="running")
    assert await transport.heartbeat(beat) is False
    assert sleeps == []  # heartbeats do not loop with backoff
    assert gw.data_requests[-1].url.path == "/api/v1/agents/heartbeat"
    await transport.aclose()


def test_retry_policy_bounds():
    policy = RetryPolicy(
        base_delay_seconds=1.0, max_delay_seconds=60.0, multiplier=2.0, jitter_fraction=0.25
    )
    for attempt in range(1, 12):
        delay = policy.delay_for(attempt, random_=lambda low, high: high)
        raw = min(1.0 * (2 ** (attempt - 1)), 60.0)
        assert raw <= delay <= min(raw * 1.25, 60.0)
    assert policy.delay_for(20, random_=lambda low, high: high) == 60.0
    zero_jitter = RetryPolicy(jitter_fraction=0.0)
    assert zero_jitter.delay_for(3, random_=lambda low, high: high) == 4.0
