"""Scheduler behavior: queueing on failure, oldest-first flush, backoff."""

import json
import threading

from app.config import AgentConfig
from app.models.telemetry import AgentHealth, TelemetryPayload
from app.scheduler import MonitoringScheduler
from app.timeutil import utc_now_iso
from app.transport.client import GatewayError, GatewayUnavailable
from app.transport.retry import BoundedPayloadQueue, RetryPolicy


class FakeCollector:
    def __init__(self):
        self.sequence = 0

    def collect(self) -> TelemetryPayload:
        self.sequence += 1
        return TelemetryPayload(
            node_id="test-node",
            sequence=self.sequence,
            timestamp=utc_now_iso(),
            health=AgentHealth(agent_version="0.1.0"),
        )

    @property
    def errors(self) -> int:
        return 0

    @property
    def timings(self) -> dict:
        return {}

    @property
    def clock_synchronized(self) -> bool | None:
        return True


class FakeClient:
    def __init__(self, failures: int = 0):
        self.failures_remaining = failures
        self.sent: list[dict] = []
        self.heartbeats = 0
        self.statuses = 0

    def send_telemetry(self, body: bytes) -> None:
        if self.failures_remaining > 0:
            self.failures_remaining -= 1
            raise GatewayUnavailable("gateway down")
        self.sent.append(json.loads(body))

    def heartbeat(self, payload: dict) -> None:
        if self.failures_remaining > 0:
            raise GatewayUnavailable("gateway down")
        self.heartbeats += 1

    def report_status(self, payload: dict) -> None:
        self.statuses += 1


class PermanentFailClient(FakeClient):
    def send_telemetry(self, body: bytes) -> None:
        raise GatewayError("schema rejected")


def _scheduler(config: AgentConfig, client, collector=None):
    policy = RetryPolicy(base_delay_seconds=100.0, max_delay_seconds=100.0, jitter_fraction=0.0)
    return MonitoringScheduler(
        config,
        collector or FakeCollector(),
        client,
        queue=BoundedPayloadQueue(max_pending=100),
        policy=policy,
    )


def test_failure_queues_payload(base_config):
    client = FakeClient(failures=1)
    scheduler = _scheduler(base_config, client)
    scheduler._cycle()

    assert client.sent == []
    assert len(scheduler._queue) == 1
    assert scheduler._send_failures == 1
    # Backoff is active: the next cycle must not attempt a send.
    scheduler._cycle()
    assert len(scheduler._queue) == 2


def test_recovered_gateway_flushes_oldest_first(base_config):
    client = FakeClient(failures=1)
    scheduler = _scheduler(base_config, client)
    scheduler._cycle()  # fails, queues sequence 1, enters ~100s backoff

    # Simulate backoff expiry while the gateway has recovered.
    scheduler._backoff_until = 0.0
    scheduler._cycle()  # flushes seq 1, then sends seq 2

    assert [payload["sequence"] for payload in client.sent] == [1, 2]
    assert len(scheduler._queue) == 0
    assert scheduler._last_send_ok is not None


def test_permanent_rejection_drops_payload(base_config):
    client = PermanentFailClient()
    scheduler = _scheduler(base_config, client)
    scheduler._cycle()
    assert client.sent == []
    assert len(scheduler._queue) == 0  # not queued: retrying cannot help
    assert scheduler._send_failures == 1


def test_health_is_amended(base_config):
    client = FakeClient()
    scheduler = _scheduler(base_config, client)
    scheduler._cycle()
    body = client.sent[0]
    assert body["health"]["queue_depth"] == 0
    assert body["health"]["send_failures"] == 0
    assert body["health"]["agent_version"] == "0.1.0"


def test_sequences_increase(base_config):
    client = FakeClient()
    scheduler = _scheduler(base_config, client)
    scheduler._cycle()
    scheduler._cycle()
    scheduler._cycle()
    assert [p["sequence"] for p in client.sent] == [1, 2, 3]


def test_heartbeat_sent_on_schedule(base_config):
    base_config.agent.heartbeat_seconds = 1.0
    client = FakeClient()
    scheduler = _scheduler(base_config, client)
    scheduler._cycle()
    assert client.heartbeats == 1
    # Within the heartbeat window, no extra heartbeat.
    scheduler._cycle()
    assert client.heartbeats == 1


def test_run_stops_cleanly(base_config):
    base_config.agent.collection_interval_seconds = 0.01
    client = FakeClient()
    scheduler = _scheduler(base_config, client)

    stop_event = threading.Event()

    original_send = client.send_telemetry

    def send_and_maybe_stop(body):
        original_send(body)
        if len(client.sent) >= 3:
            stop_event.set()

    client.send_telemetry = send_and_maybe_stop
    thread = threading.Thread(target=scheduler.run, args=(stop_event,), daemon=True)
    thread.start()
    thread.join(timeout=5.0)
    assert not thread.is_alive()
    assert len(client.sent) >= 3
    assert scheduler.snapshot()["status"] == "stopped"


def test_snapshot_reports_state(base_config):
    scheduler = _scheduler(base_config, FakeClient())
    snapshot = scheduler.snapshot()
    assert snapshot["node_id"] == "test-node"
    assert snapshot["status"] == "starting"
    assert "queue_depth" in snapshot
