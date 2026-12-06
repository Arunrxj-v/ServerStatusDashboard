"""Transport: signed requests, error mapping, retry bounds, queue limits."""

import hashlib
import hmac

import httpx
import pytest

from app.transport.client import (
    AuthenticationError,
    GatewayClient,
    GatewayError,
    GatewayUnavailable,
    json_bytes,
)
from app.transport.retry import BoundedPayloadQueue, RetryPolicy


# --------------------------------------------------------------- retry policy
def test_retry_delays_grow_and_cap():
    policy = RetryPolicy(base_delay_seconds=1.0, max_delay_seconds=10.0, multiplier=2.0, jitter_fraction=0.25)
    seen = [policy.delay_for(attempt) for attempt in range(1, 12)]
    for i, delay in enumerate(seen, start=1):
        raw = min(1.0 * (2 ** (i - 1)), 10.0)
        assert raw <= delay <= min(raw * 1.25, 10.0)
    assert seen[-1] == 10.0  # capped exactly at the maximum


def test_retry_without_jitter_is_deterministic():
    policy = RetryPolicy(jitter_fraction=0.0)
    assert policy.delay_for(1) == 1.0
    assert policy.delay_for(4) == 8.0


def test_retry_never_negative():
    policy = RetryPolicy(base_delay_seconds=0.5)
    assert policy.delay_for(1) >= 0.5


# ---------------------------------------------------------------- bounded queue
def test_queue_drops_oldest_and_counts():
    queue = BoundedPayloadQueue(max_pending=3)
    for sequence in range(1, 6):
        queue.push(sequence, f"body-{sequence}".encode())
    assert len(queue) == 3
    assert queue.dropped == 2
    first = queue.pop_oldest()
    assert first is not None and first[0] == 3  # oldest survivors first
    assert queue.pop_oldest()[0] == 4
    assert queue.pop_oldest()[0] == 5
    assert queue.pop_oldest() is None


def test_queue_never_grows_unbounded():
    queue = BoundedPayloadQueue(max_pending=10)
    for sequence in range(10_000):
        queue.push(sequence, b"x" * 100)
    assert len(queue) == 10
    assert queue.dropped == 9_990


# ---------------------------------------------------------------------- client
def test_signed_headers_are_verifiable(base_config):
    client = GatewayClient(base_config)
    body = json_bytes({"node_id": "test-node", "sequence": 1})
    headers = client._headers(body)
    client.close()

    assert headers["Authorization"] == "Bearer unit-test-secret"
    timestamp = headers["X-HL-Timestamp"]
    nonce = headers["X-HL-Nonce"]
    digest = hashlib.sha256(body).hexdigest()
    expected = hmac.new(
        b"unit-test-secret", f"{timestamp}.{nonce}.{digest}".encode(), hashlib.sha256
    ).hexdigest()
    assert headers["X-HL-Signature"] == expected
    assert headers["X-HL-Node"] == "test-node"


def test_signature_changes_with_body_and_nonce(base_config):
    client = GatewayClient(base_config)
    first = client._headers(b"{'a': 1}")
    second = client._headers(b"{'a': 2}")
    client.close()
    assert first["X-HL-Nonce"] != second["X-HL-Nonce"]
    assert first["X-HL-Signature"] != second["X-HL-Signature"]


def test_no_auth_headers_when_disabled(base_config):
    base_config.security.authentication_enabled = False
    client = GatewayClient(base_config)
    headers = client._headers(b"{}")
    client.close()
    assert "Authorization" not in headers
    assert "X-HL-Signature" not in headers


def _client_with(handler, base_config):
    client = GatewayClient(base_config, transport=httpx.MockTransport(handler))
    return client


def test_register_success(base_config):
    def handler(request):
        return httpx.Response(200)

    client = _client_with(handler, base_config)
    client.register({"node_id": "test-node"})
    client.close()


def test_register_409_is_idempotent_ok(base_config):
    def handler(request):
        return httpx.Response(409)

    client = _client_with(handler, base_config)
    client.register({"node_id": "test-node"})  # already registered is fine
    client.close()


def test_register_401_is_fatal(base_config):
    def handler(request):
        return httpx.Response(401)

    client = _client_with(handler, base_config)
    with pytest.raises(AuthenticationError):
        client.register({"node_id": "test-node"})
    client.close()


def test_telemetry_400_is_permanent_rejection(base_config):
    def handler(request):
        return httpx.Response(400)

    client = _client_with(handler, base_config)
    with pytest.raises(GatewayError) as excinfo:
        client.send_telemetry(b"{}")
    assert not isinstance(excinfo.value, GatewayUnavailable)
    client.close()


def test_telemetry_503_is_retryable(base_config):
    def handler(request):
        return httpx.Response(503)

    client = _client_with(handler, base_config)
    with pytest.raises(GatewayUnavailable):
        client.send_telemetry(b"{}")
    client.close()


def test_connection_error_is_retryable(base_config):
    def handler(request):
        raise httpx.ConnectError("refused")

    client = _client_with(handler, base_config)
    with pytest.raises(GatewayUnavailable):
        client.send_telemetry(b"{}")
    client.close()
