"""Transport: MockTransport success, backoff bounds, 401 token rotation (case i)."""

import asyncio
import time

import httpx
import pytest

from app.models.telemetry import (
    AgentHealth,
    HeartbeatPayload,
    RegistrationPayload,
    TelemetryPayload,
)
from app.timeutil import utc_now_iso
from app.transport import GatewayTransport, RetryPolicy, TokenProvider


def _payload(sequence=1, **overrides) -> TelemetryPayload:
    values = dict(
        node_id="test-node",
        sequence=sequence,
        timestamp=utc_now_iso(),
        health=AgentHealth(agent_version="0.1.0"),
    )
    values.update(overrides)
    return TelemetryPayload(**values)


class Recorder:
    """Collects everything a MockTransport handler sees."""

    def __init__(self, responses):
        self.responses = list(responses)
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        action = self.responses.pop(0)
        if isinstance(action, Exception):
            raise action
        if isinstance(action, httpx.Response):
            return action
        return httpx.Response(action)

    @property
    def last(self) -> httpx.Request:
        return self.requests[-1]


def _transport(
    handler,
    config,
    *,
    provider=None,
    policy=None,
    sleeps=None,
    random_=None,
):
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler), base_url="https://gw.test")
    return GatewayTransport(
        config,
        token_provider=provider or TokenProvider("unit-test-secret", None),
        client=client,
        policy=policy,
        sleep=_sleep_recorder(sleeps) if sleeps is not None else asyncio.sleep,
        random_=random_ if random_ is not None else (lambda low, high: 0.0),
    )


def _sleep_recorder(sleeps: list[float]):
    async def sleep(delay: float) -> None:
        sleeps.append(delay)

    return sleep


def _close(transport: GatewayTransport) -> None:
    asyncio.run(transport.aclose())


@pytest.fixture()
def no_sleep_policy():
    return RetryPolicy(base_delay_seconds=1.0, max_delay_seconds=60.0, multiplier=2.0,
                        jitter_fraction=0.0)


async def test_success_path_sends_bearer_and_records_ok(base_config, no_sleep_policy):
    recorder = Recorder([200])
    transport = _transport(recorder, base_config, policy=no_sleep_policy)
    assert await transport.send_telemetry(_payload()) is True
    request = recorder.last
    assert request.url.path == "/api/v1/telemetry"
    assert request.headers["Authorization"] == "Bearer unit-test-secret"
    assert transport.stats.last_send_ok is not None
    assert transport.stats.last_send_error is None
    await transport.aclose()


async def test_500_retry_then_success_honors_backoff(base_config, no_sleep_policy):
    sleeps: list[float] = []
    recorder = Recorder([500, 200])
    transport = _transport(recorder, base_config, policy=no_sleep_policy, sleeps=sleeps)
    assert await transport.send_telemetry(_payload()) is True
    assert sleeps == [1.0]  # base delay once; jitter 0 for determinism
    assert recorder.requests[0].url.path == "/api/v1/telemetry"
    await transport.aclose()


async def test_backoff_grows_and_caps(base_config):
    policy = RetryPolicy(base_delay_seconds=1.0, max_delay_seconds=4.0, multiplier=2.0,
                          jitter_fraction=0.0)
    sleeps: list[float] = []
    recorder = Recorder([500, 500, 500, 500, 200])
    transport = _transport(recorder, base_config, policy=policy, sleeps=sleeps)
    assert await transport.send_telemetry(_payload()) is True
    assert sleeps == [1.0, 2.0, 4.0, 4.0]  # exponential, capped at max
    await transport.aclose()


async def test_max_attempts_gives_up_without_raising(base_config, no_sleep_policy):
    sleeps: list[float] = []
    recorder = Recorder([httpx.Response(503)] * 10)
    transport = _transport(recorder, base_config, policy=no_sleep_policy, sleeps=sleeps)
    assert await transport.send_telemetry(_payload(), max_attempts=3) is False
    assert len(sleeps) == 2  # backoffs BETWEEN attempts: 3 attempts -> 2 sleeps
    assert transport.stats.send_failures == 3
    await transport.aclose()


async def test_permanent_rejections_drop_payload_without_retry(base_config, no_sleep_policy):
    for status in (400, 403, 409, 413, 415, 422):
        sleeps: list[float] = []
        recorder = Recorder([status])
        transport = _transport(recorder, base_config, policy=no_sleep_policy, sleeps=sleeps)
        assert await transport.send_telemetry(_payload()) is False
        assert sleeps == []  # retrying cannot help: dropped immediately
        await transport.aclose()


async def test_network_error_is_retryable_and_counted(base_config, no_sleep_policy):
    sleeps: list[float] = []
    recorder = Recorder([httpx.ConnectError("refused"), 200])
    transport = _transport(recorder, base_config, policy=no_sleep_policy, sleeps=sleeps)
    assert await transport.send_telemetry(_payload()) is True
    assert sleeps == [1.0]
    assert transport.stats.send_failures == 1  # the failed attempt was counted
    await transport.aclose()


async def test_429_honors_retry_after(base_config, no_sleep_policy):
    sleeps: list[float] = []
    first = httpx.Response(429, headers={"Retry-After": "2.5"})
    recorder = Recorder([first, 200])
    transport = _transport(recorder, base_config, policy=no_sleep_policy, sleeps=sleeps)
    assert await transport.send_telemetry(_payload()) is True
    assert sleeps == [2.5]
    await transport.aclose()


async def test_401_with_changed_token_file_recovers(base_config, no_sleep_policy, tmp_path):
    import os

    token_file = tmp_path / "token"
    token_file.write_text("old-secret", encoding="utf-8")
    os.chmod(token_file, 0o600)
    provider = TokenProvider(None, token_file)
    assert provider.value == "old-secret"

    # The operator rotates the credential on the gateway host: the token file
    # now holds the new value while the agent still holds the old one cached.
    token_file.write_text("new-secret-123456", encoding="utf-8")

    now = time.time()
    os.utime(token_file, ns=(int(now * 1e9) + 1_000_000_000, int(now * 1e9) + 1_000_000_000))

    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers.get("Authorization") or "")
        if seen[-1] == "Bearer new-secret-123456":
            return httpx.Response(200)
        return httpx.Response(401)

    transport = _transport(handler, base_config, provider=provider, policy=no_sleep_policy)
    assert await transport.send_telemetry(_payload()) is True
    assert seen == ["Bearer old-secret", "Bearer new-secret-123456"]
    await transport.aclose()


async def test_401_with_unchanged_token_backs_off_without_crash(base_config, no_sleep_policy,
                                                                caplog):
    sleeps: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401)

    transport = _transport(handler, base_config, policy=no_sleep_policy, sleeps=sleeps)
    with caplog.at_level("CRITICAL"):
        result = await transport.send_telemetry(_payload(), max_attempts=3)
    assert result is False  # no crash, no raise into the scheduler
    assert len(sleeps) == 2  # it did back off between the three attempts
    criticals = [record for record in caplog.records if record.levelname == "CRITICAL"]
    assert len(criticals) == 1  # CRITICAL at most once per minute
    assert "unit-test-secret" not in caplog.text  # the token is never logged
    await transport.aclose()


async def test_oversized_payload_compacts_process_lists(base_config, no_sleep_policy):
    base_config.limits.max_payload_bytes = 1024
    bodies: list[bytes] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(request.content)
        return httpx.Response(200)

    from app.models.telemetry import ProcessRecord, ProcessSummary

    transport = _transport(handler, base_config, policy=no_sleep_policy)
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
    assert '"top_cpu":[],"top_memory":[]' in body.replace(" ", "")  # lists dropped to fit
    assert '"total_processes":500' in body.replace(" ", "")  # totals retained
    await transport.aclose()


async def test_register_success_and_conflict(base_config, no_sleep_policy):
    recorder = Recorder([200])
    transport = _transport(recorder, base_config, policy=no_sleep_policy)
    registration = RegistrationPayload(
        node_id="test-node", hostname="h", agent_version="0.1.0", schema_version=1
    )
    assert await transport.register(registration) is True
    assert recorder.last.url.path == "/api/v1/agents/register"
    await transport.aclose()

    recorder = Recorder([409])  # already registered: idempotent success
    transport = _transport(recorder, base_config, policy=no_sleep_policy)
    assert await transport.register(registration) is True
    await transport.aclose()


async def test_heartbeat_single_attempt(base_config, no_sleep_policy):
    sleeps: list[float] = []
    recorder = Recorder([500])
    transport = _transport(recorder, base_config, policy=no_sleep_policy, sleeps=sleeps)
    beat = HeartbeatPayload(node_id="test-node", timestamp=utc_now_iso(), state="running")
    assert await transport.heartbeat(beat) is False
    assert sleeps == []  # heartbeats do not loop with backoff
    await transport.aclose()


def test_retry_policy_bounds():
    policy = RetryPolicy(base_delay_seconds=1.0, max_delay_seconds=60.0, multiplier=2.0,
                         jitter_fraction=0.25)
    for attempt in range(1, 12):
        delay = policy.delay_for(attempt, random_=lambda low, high: high)
        raw = min(1.0 * (2 ** (attempt - 1)), 60.0)
        assert raw <= delay <= min(raw * 1.25, 60.0)
    assert policy.delay_for(20, random_=lambda low, high: high) == 60.0  # capped
    zero_jitter = RetryPolicy(jitter_fraction=0.0)
    assert zero_jitter.delay_for(3, random_=lambda low, high: high) == 4.0


def test_token_provider_refresh_detects_rotation(tmp_path):
    import os

    token_file = tmp_path / "token"
    token_file.write_text("first-token", encoding="utf-8")
    os.chmod(token_file, 0o600)
    provider = TokenProvider(None, token_file)
    assert provider.value == "first-token"
    assert provider.refresh() is False  # unchanged
    token_file.write_text("second-token-longer", encoding="utf-8")  # size changes
    now = time.time()
    os.utime(token_file, ns=(int(now * 1e9) + 1_000_000_000, int(now * 1e9) + 1_000_000_000))
    assert provider.refresh() is True
    assert provider.value == "second-token-longer"
    assert provider.refresh() is False  # fingerprint now current
