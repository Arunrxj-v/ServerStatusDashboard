"""Homelab Monitor agent entry point.

Modes:
- default     : register with the gateway, then collect and push telemetry forever
- --once      : collect one payload locally and print it as JSON (no sending)
- --check-config : validate the configuration and exit
- --print-config : show the resolved configuration with secrets redacted

Config file resolution: --config PATH, else /etc/homelab/agent/config.yaml,
else ./config.yaml, else built-in defaults.

The localhost health server (GET /healthz, 127.0.0.1:9650 by default) is
agent self-health only — uptime, queue depth, send failures — never system
metrics, and it binds loopback explicitly.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import logging
import os
import signal
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

from app import TELEMETRY_SCHEMA_VERSION, __version__
from app.collectors.base import CollectorContext
from app.collectors.system import SystemInfoCollector
from app.config import (
    AgentConfig,
    ConfigError,
    load_agent_config,
    redacted_dict,
    validate_for_runtime,
)
from app.models.telemetry import RegistrationPayload
from app.scheduler import Scheduler
from app.sdnotify import notify_ready, notify_stopping
from app.timeutil import utc_now_iso
from app.transport import GatewayTransport

DEFAULT_CONFIG_CANDIDATES = (
    Path("/etc/homelab/agent/config.yaml"),
    Path("config.yaml"),
)

_LOG = logging.getLogger("homelab.agent")


class JsonFormatter(logging.Formatter):
    """Structured JSON logging: one object per line, no secrets ever logged."""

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
    # httpx logs every request at INFO: far too chatty at a 2s send cadence.
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpcore").setLevel(logging.WARNING)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="homelab-agent", description="Homelab Monitor agent")
    parser.add_argument("--config", type=Path, default=None, help="Path to config.yaml")
    parser.add_argument(
        "--once",
        action="store_true",
        help="Collect one telemetry payload, print it as JSON, and exit (no sending)",
    )
    parser.add_argument(
        "--check-config",
        action="store_true",
        help="Validate the configuration (including runtime requirements) and exit",
    )
    parser.add_argument(
        "--print-config", action="store_true", help="Print the resolved configuration and exit"
    )
    parser.add_argument(
        "--log-level",
        default=None,
        help="Log level (default INFO; env HOMELAB_LOG_LEVEL overrides the default)",
    )
    parser.add_argument("--version", action="version", version=f"homelab-agent {__version__}")
    return parser


def _resolve_config_path(explicit: Path | None) -> Path | None:
    if explicit is not None:
        return explicit
    for candidate in DEFAULT_CONFIG_CANDIDATES:
        if candidate.exists():
            return candidate
    return None


def _capabilities(config: AgentConfig) -> list[str]:
    """Enabled payload-section names, announced at registration."""
    names = {"disk": "storage"}
    return [
        names.get(flag, flag)
        for flag, enabled in config.collection.model_dump().items()
        if enabled
    ] + ["system"]


async def _registration_payload(config: AgentConfig) -> RegistrationPayload:
    system = await SystemInfoCollector(config.resolved_hostname()).collect(CollectorContext())
    return RegistrationPayload(
        node_id=config.agent.node_id or "local",
        hostname=config.resolved_hostname(),
        agent_version=__version__,
        schema_version=TELEMETRY_SCHEMA_VERSION,
        capabilities=_capabilities(config),
        system=system,
    )


class HealthServer:
    """Tiny loopback HTTP server exposing GET /healthz with agent self-stats."""

    def __init__(self, bind: str, port: int, provider: Callable[[], dict[str, Any]]) -> None:
        self._bind = bind
        self._port = port
        self._provider = provider
        self._server: asyncio.AbstractServer | None = None

    async def start(self) -> None:
        self._server = await asyncio.start_server(self._handle, self._bind, self._port)
        sockets = self._server.sockets or []
        bound = sockets[0].getsockname() if sockets else (self._bind, self._port)
        _LOG.info("health endpoint listening on http://%s:%s/healthz", *bound[:2])

    async def _handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            request_line = await asyncio.wait_for(reader.readline(), timeout=5.0)
            parts = request_line.split()
            if len(parts) >= 2 and parts[0] == b"GET" and parts[1].startswith(b"/healthz"):
                body = json.dumps(self._provider()).encode("utf-8")
                head = (
                    b"HTTP/1.0 200 OK\r\nContent-Type: application/json\r\n"
                    b"Content-Length: "
                    + str(len(body)).encode()
                    + b"\r\nConnection: close\r\n\r\n"
                )
            else:
                body = b'{"error":"not found"}'
                head = b"HTTP/1.0 404 Not Found\r\nContent-Type: application/json\r\n"
                head += b"Content-Length: " + str(len(body)).encode() + b"\r\nConnection: close\r\n\r\n"
            writer.write(head + body)
            await writer.drain()
        except (asyncio.TimeoutError, OSError):
            pass
        finally:
            with contextlib.suppress(OSError):
                writer.close()

    async def close(self) -> None:
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None


def cmd_once(config: AgentConfig) -> int:
    if not config.agent.node_id:
        _LOG.error("--once needs agent.node_id to build a contract-valid payload")
        return 2
    scheduler = Scheduler(config, None)
    payload = asyncio.run(scheduler.collect_once())
    print(payload.model_dump_json(indent=2))
    return 0


async def cmd_run(config: AgentConfig) -> int:
    transport = GatewayTransport(config)
    scheduler = Scheduler(config, transport)

    health: HealthServer | None = None
    if config.health.enabled:
        try:
            health = HealthServer(config.health.bind, config.health.port, scheduler.snapshot)
            await health.start()
        except OSError as exc:
            _LOG.warning("health endpoint not started: %s", exc)
            health = None

    loop = asyncio.get_running_loop()
    for signum in (signal.SIGTERM, signal.SIGINT):
        with contextlib.suppress(NotImplementedError):  # non-POSIX fallback
            loop.add_signal_handler(signum, scheduler.request_stop)

    _LOG.info(
        "agent starting",
        extra={
            "event": "startup",
            "node_id": config.agent.node_id,
            "gateway": config.gateway.url,
            "agent_version": __version__,
            "interval": config.agent.collection_interval_seconds,
        },
    )

    # Registration is best effort with its own backoff: a gateway outage at
    # boot must not block collection (telemetry retries independently).
    async def register() -> None:
        registration = await _registration_payload(config)
        if await transport.register(registration):
            _LOG.info("registered with gateway", extra={"event": "registered"})
        else:
            _LOG.warning(
                "registration did not complete; continuing (telemetry will retry)",
                extra={"event": "register_failed"},
            )

    registration_task = asyncio.create_task(register(), name="registration")
    notify_ready()
    try:
        await scheduler.run()
    finally:
        registration_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await registration_task
        if health is not None:
            await health.close()
        await transport.aclose()
        notify_stopping()

    _LOG.info("agent stopped cleanly", extra={"event": "stopped"})
    return 0


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    level = args.log_level or os.environ.get("HOMELAB_LOG_LEVEL", "INFO")
    setup_logging(level)

    try:
        config = load_agent_config(_resolve_config_path(args.config))
    except ConfigError as exc:
        _LOG.error("configuration error: %s", exc, extra={"event": "config_error"})
        return 2

    if args.print_config:
        print(json.dumps(redacted_dict(config), indent=2))
        return 0

    if args.check_config:
        try:
            validate_for_runtime(config)
        except ConfigError as exc:
            _LOG.error("configuration invalid: %s", exc, extra={"event": "config_error"})
            return 2
        print(
            f"configuration OK: node_id={config.agent.node_id}"
            f" gateway={config.gateway.url} interval={config.agent.collection_interval_seconds}s"
        )
        return 0

    if args.once:
        return cmd_once(config)
    try:
        validate_for_runtime(config)
    except ConfigError as exc:
        _LOG.error("configuration error: %s", exc, extra={"event": "config_error"})
        return 2
    return asyncio.run(cmd_run(config))


if __name__ == "__main__":
    raise SystemExit(main())
