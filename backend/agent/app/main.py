"""Homelab Monitor agent entry point.

Modes:
- default : register with the gateway, then collect and push telemetry forever
- --once  : collect one payload locally and print it (deployment verification)
- --print-config : show the resolved configuration with secrets redacted
"""

from __future__ import annotations

import argparse
import json
import logging
import signal
import sys
import threading
from dataclasses import asdict
from pathlib import Path
from typing import Any

from app import TELEMETRY_SCHEMA_VERSION, __version__
from app.collector import TelemetryCollector
from app.collectors.system import SystemInfoCollector
from app.config import (
    AgentConfig,
    ConfigError,
    load_agent_config,
    redacted_dict,
    validate_for_runtime,
)
from app.health import HealthEndpoint
from app.models.telemetry import SystemInfo
from app.scheduler import MonitoringScheduler
from app.sdnotify import notify_ready, notify_stopping, watchdog_ping
from app.timeutil import utc_now_iso
from app.transport.client import (
    AuthenticationError,
    GatewayClient,
    GatewayError,
    GatewayUnavailable,
)
from app.transport.retry import BoundedPayloadQueue, RetryPolicy

DEFAULT_CONFIG_CANDIDATES = (
    Path("config.yaml"),
    Path("/etc/homelab/agent/config.yaml"),
)

_LOG = logging.getLogger("homelab.agent")


class JsonFormatter(logging.Formatter):
    """Structured JSON logging (one object per line, no extras by default)."""

    _STANDARD = frozenset(
        {
            "name", "msg", "args", "levelname", "levelno", "pathname", "filename",
            "module", "exc_info", "exc_text", "stack_info", "lineno", "funcName",
            "created", "msecs", "relativeCreated", "thread", "threadName",
            "processName", "process", "taskName", "message",
        }
    )

    def format(self, record: logging.LogRecord) -> str:
        entry: dict[str, Any] = {
            "ts": utc_now_iso(),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
        }
        if record.exc_info:
            entry["exc"] = self.formatException(record.exc_info)
        for key, value in record.__dict__.items():
            if key not in self._STANDARD and not key.startswith("_"):
                entry[key] = value
        return json.dumps(entry, separators=(",", ":"), default=str)


def setup_logging(level: str) -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers.clear()
    root.addHandler(handler)
    root.setLevel(getattr(logging, level.upper(), logging.INFO))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="homelab-agent", description="Homelab Monitor agent")
    parser.add_argument("--config", type=Path, default=None, help="Path to config.yaml")
    parser.add_argument(
        "--once",
        action="store_true",
        help="Collect one telemetry payload, print it as JSON, and exit (no sending)",
    )
    parser.add_argument(
        "--print-config", action="store_true", help="Print the resolved configuration and exit"
    )
    parser.add_argument("--log-level", default="INFO", help="Log level (default INFO)")
    parser.add_argument("--version", action="version", version=f"homelab-agent {__version__}")
    return parser


def _resolve_config_path(explicit: Path | None) -> Path | None:
    if explicit is not None:
        return explicit
    for candidate in DEFAULT_CONFIG_CANDIDATES:
        if candidate.exists():
            return candidate
    return None


def _registration_payload(config: AgentConfig, system: SystemInfo) -> dict:
    capabilities = [
        name
        for name, enabled in asdict(config.collection).items()
        if enabled
    ]
    return {
        "node_id": config.agent.node_id,
        "hostname": config.resolved_hostname(),
        "agent_version": __version__,
        "schema_version": TELEMETRY_SCHEMA_VERSION,
        "capabilities": capabilities,
        "system": system.model_dump(),
    }


def _register_with_retry(
    client: GatewayClient,
    registration: dict,
    policy: RetryPolicy,
    stop_event: threading.Event,
) -> bool:
    """Returns True on success, False if stopped before succeeding."""
    attempt = 0
    while not stop_event.is_set():
        try:
            client.register(registration)
            return True
        except AuthenticationError as exc:
            _LOG.error("gateway rejected credentials: %s", exc, extra={"event": "auth_rejected"})
            raise
        except GatewayError as exc:
            # A contract-level rejection will not fix itself.
            _LOG.error("gateway rejected registration: %s", exc, extra={"event": "register_rejected"})
            raise
        except GatewayUnavailable as exc:
            attempt += 1
            delay = policy.delay_for(attempt)
            _LOG.warning(
                "gateway unreachable, retrying registration in %.1fs: %s",
                delay,
                exc,
                extra={"event": "register_retry", "attempt": attempt},
            )
            watchdog_ping()
            stop_event.wait(delay)
    return False


def cmd_once(config: AgentConfig) -> int:
    if not config.agent.node_id:
        _LOG.warning("no node_id configured; using 'local' for --once output")
    collector = TelemetryCollector(config)
    payload = collector.collect()
    print(payload.model_dump_json(indent=2))
    return 0


def cmd_run(config: AgentConfig) -> int:
    validate_for_runtime(config)

    stop_event = threading.Event()

    def _signal_handler(signum: int, _frame: Any) -> None:
        _LOG.info("signal %d received, stopping", signum, extra={"event": "signal", "signum": signum})
        stop_event.set()

    signal.signal(signal.SIGTERM, _signal_handler)
    signal.signal(signal.SIGINT, _signal_handler)

    client = GatewayClient(config)
    policy = RetryPolicy(**asdict(config.retry))
    queue = BoundedPayloadQueue(config.queue.max_pending)
    collector = TelemetryCollector(config)
    scheduler = MonitoringScheduler(config, collector, client, queue=queue, policy=policy)

    health: HealthEndpoint | None = None
    if config.health.enabled:
        try:
            health = HealthEndpoint(config.health.bind, config.health.port, scheduler.snapshot)
            health.start()
        except OSError as exc:
            _LOG.warning("health endpoint not started: %s", exc)
            health = None

    _LOG.info(
        "agent starting",
        extra={
            "event": "startup",
            "node_id": config.agent.node_id,
            "gateway": config.gateway.url,
            "agent_version": __version__,
        },
    )

    registration = _registration_payload(
        config, SystemInfoCollector(config.resolved_hostname()).collect()
    )

    try:
        if not _register_with_retry(client, registration, policy, stop_event):
            _LOG.info("stopped before registration completed")
            return 0
        notify_ready()
        _LOG.info("registered with gateway", extra={"event": "registered"})
        scheduler.run(stop_event)
    except AuthenticationError as exc:
        _LOG.error("authentication failed: %s", exc, extra={"event": "auth_failed"})
        return 2
    except GatewayError as exc:
        _LOG.error("gateway rejected the agent: %s", exc, extra={"event": "gateway_rejected"})
        return 2
    finally:
        notify_stopping()
        try:
            client.report_status(
                {
                    "node_id": config.agent.node_id,
                    "timestamp": utc_now_iso(),
                    "state": "stopped",
                }
            )
        except GatewayError as exc:
            _LOG.debug("final status report failed: %s", exc)
        if health is not None:
            health.stop()
        client.close()

    _LOG.info("agent stopped cleanly", extra={"event": "stopped"})
    return 0


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    setup_logging(args.log_level)

    try:
        config = load_agent_config(_resolve_config_path(args.config))
        if args.print_config:
            print(json.dumps(redacted_dict(config), indent=2))
            return 0
        if args.once:
            return cmd_once(config)
        return cmd_run(config)
    except ConfigError as exc:
        _LOG.error("configuration error: %s", exc, extra={"event": "config_error"})
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
