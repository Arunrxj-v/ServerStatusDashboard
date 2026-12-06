"""MonitoringScheduler: collect -> serialize -> send, with queueing, backoff,
heartbeat, and systemd watchdog pings.

Design:
- Collection happens every interval regardless of gateway availability
  (the gateway must not become a blocker for local collection).
- Failed sends go to a bounded queue; the send cadence backs off
  exponentially with jitter while the gateway is unreachable.
- Queued payloads are flushed oldest-first when connectivity returns,
  so the gateway receives monotonically increasing sequence numbers.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from dataclasses import asdict

from app import __version__
from app.collector import TelemetryCollector
from app.config import AgentConfig
from app.models.telemetry import ProcessSummary
from app.sdnotify import watchdog_ping
from app.timeutil import utc_now_iso
from app.transport.client import (
    AuthenticationError,
    GatewayClient,
    GatewayError,
    GatewayUnavailable,
)
from app.transport.retry import BoundedPayloadQueue, RetryPolicy

_log = logging.getLogger("homelab.agent.scheduler")


class MonitoringScheduler:
    def __init__(
        self,
        config: AgentConfig,
        collector: TelemetryCollector,
        client: GatewayClient,
        queue: BoundedPayloadQueue | None = None,
        policy: RetryPolicy | None = None,
    ) -> None:
        self._config = config
        self._collector = collector
        self._client = client
        self._queue = queue or BoundedPayloadQueue(config.queue.max_pending)
        self._policy = policy or RetryPolicy(**asdict(config.retry))
        self._started_at = time.time()
        self._status = "starting"
        self._consecutive_failures = 0
        self._backoff_until = 0.0
        self._send_failures = 0
        self._last_send_ok: str | None = None
        self._last_send_error: str | None = None
        self._next_heartbeat = 0.0

    # ------------------------------------------------------------------ state
    def snapshot(self) -> dict:
        return {
            "status": self._status,
            "node_id": self._config.agent.node_id,
            "agent_version": __version__,
            "uptime_seconds": int(time.time() - self._started_at),
            "queue_depth": len(self._queue),
            "dropped_payloads": self._queue.dropped,
            "collection_errors": self._collector.errors,
            "send_failures": self._send_failures,
            "last_send_ok": self._last_send_ok,
            "last_send_error": self._last_send_error,
            "clock_synchronized": self._collector.clock_synchronized,
            "collector_timings_ms": self._collector.timings,
        }

    # ------------------------------------------------------------------- loop
    def run(self, stop_event: threading.Event) -> None:
        self._status = "running"
        interval = self._config.agent.collection_interval_seconds
        _log.info(
            "monitoring started: interval=%.1fs node=%s",
            interval,
            self._config.agent.node_id,
        )
        while not stop_event.is_set():
            cycle_started = time.monotonic()
            try:
                self._cycle()
            except AuthenticationError:
                raise
            except Exception as exc:  # noqa: BLE001 - keep the loop alive
                _log.exception("cycle failed: %s", exc)
            watchdog_ping()
            remaining = interval - (time.monotonic() - cycle_started)
            stop_event.wait(max(remaining, 0.0))
        self._status = "stopped"
        _log.info("monitoring stopped")

    def _cycle(self) -> None:
        payload = self._collector.collect()
        self._amend_health(payload)
        body = self._serialize(payload)
        now = time.monotonic()

        if now >= self._backoff_until:
            self._flush_queued()
            self._send(body, payload.sequence, now)
        else:
            self._queue.push(payload.sequence, body)
        self._heartbeat(now)

    def _send(self, body: bytes, sequence: int, now: float) -> None:
        try:
            self._client.send_telemetry(body)
            self._last_send_ok = utc_now_iso()
            self._last_send_error = None
            self._consecutive_failures = 0
        except AuthenticationError:
            raise
        except GatewayUnavailable as exc:
            self._consecutive_failures += 1
            self._send_failures += 1
            self._last_send_error = str(exc)
            delay = self._policy.delay_for(self._consecutive_failures)
            self._backoff_until = now + delay
            self._queue.push(sequence, body)
            _log.warning(
                "telemetry send failed (attempt %d, next try in %.1fs): %s",
                self._consecutive_failures,
                delay,
                exc,
            )
        except GatewayError as exc:
            # Rejected payload (e.g. schema error): retrying cannot help; drop it.
            self._send_failures += 1
            self._last_send_error = str(exc)
            _log.error("telemetry rejected permanently, dropping sequence %d: %s", sequence, exc)

    def _flush_queued(self) -> None:
        for _ in range(min(self._config.queue.flush_burst, len(self._queue))):
            item = self._queue.pop_oldest()
            if item is None:
                return
            sequence, body = item
            try:
                self._client.send_telemetry(body)
            except AuthenticationError:
                raise
            except GatewayUnavailable as exc:
                self._send_failures += 1
                self._last_send_error = str(exc)
                _log.warning("flush stopped, gateway unavailable: %s", exc)
                return
            except GatewayError as exc:
                _log.error("queued payload %d rejected, dropping: %s", sequence, exc)

    def _heartbeat(self, now: float) -> None:
        if now < self._next_heartbeat:
            return
        self._next_heartbeat = now + self._config.agent.heartbeat_seconds
        payload = {
            "node_id": self._config.agent.node_id,
            "timestamp": utc_now_iso(),
            "sequence": self._collector.sequence,
            "state": "running",
        }
        try:
            self._client.heartbeat(payload)
        except AuthenticationError:
            raise
        except GatewayError as exc:
            _log.debug("heartbeat failed: %s", exc)

    def _amend_health(self, payload) -> None:
        if payload.health is None:
            return
        payload.health.queue_depth = len(self._queue)
        payload.health.dropped_payloads = self._queue.dropped
        payload.health.send_failures = self._send_failures
        payload.health.last_send_ok = self._last_send_ok
        payload.health.last_send_error = self._last_send_error

    def _serialize(self, payload) -> bytes:
        body = json.dumps(payload.model_dump(), separators=(",", ":")).encode("utf-8")
        limit = self._config.limits.max_payload_bytes
        if len(body) > limit:
            # Keep process totals but drop the record lists, then retry once.
            _log.warning(
                "payload %d exceeds %d bytes, dropping process lists",
                payload.sequence,
                limit,
            )
            if payload.process_summary is not None:
                payload.process_summary = ProcessSummary(
                    total_processes=payload.process_summary.total_processes,
                    collected_at=payload.process_summary.collected_at,
                )
            body = json.dumps(payload.model_dump(), separators=(",", ":")).encode("utf-8")
        return body
