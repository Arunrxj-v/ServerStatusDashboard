"""Agent configuration: YAML file + environment-variable overrides.

Precedence: defaults < YAML < environment.

Credential policy: the agent token is never stored in YAML. It comes from
HOMELAB_AGENT_TOKEN or from a protected token file (read at startup, mode
0600 expected). --print-config redacts secrets.
"""

from __future__ import annotations

import logging
import os
import re
import socket
from collections.abc import Mapping
from dataclasses import asdict, dataclass, fields
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import yaml

_log = logging.getLogger("homelab.agent.config")

NODE_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
_LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1", "[::1]"}


class ConfigError(Exception):
    """Invalid or incomplete configuration (fatal at startup)."""


@dataclass
class AgentSection:
    node_id: str | None = None
    hostname: str = "auto"
    collection_interval_seconds: float = 2.0
    heartbeat_seconds: float = 30.0


@dataclass
class GatewaySection:
    url: str | None = None
    timeout_seconds: float = 5.0


@dataclass
class CollectionSection:
    cpu: bool = True
    memory: bool = True
    disk: bool = True
    network: bool = True
    temperatures: bool = True
    processes: bool = True
    gpu: bool = True
    docker: bool = True
    ollama: bool = True


@dataclass
class LimitsSection:
    max_processes: int = 30
    process_refresh_seconds: float = 5.0
    max_payload_bytes: int = 262144


@dataclass
class SecuritySection:
    authentication_enabled: bool = True
    verify_tls: bool = True
    token: str | None = None
    token_file: str | None = "/etc/homelab/agent/token"


@dataclass
class QueueSection:
    max_pending: int = 300
    flush_burst: int = 10


@dataclass
class RetrySection:
    base_delay_seconds: float = 1.0
    max_delay_seconds: float = 60.0
    multiplier: float = 2.0
    jitter_fraction: float = 0.25


@dataclass
class HealthSection:
    enabled: bool = True
    bind: str = "127.0.0.1"
    port: int = 9650


@dataclass
class AgentConfig:
    agent: AgentSection
    gateway: GatewaySection
    collection: CollectionSection
    limits: LimitsSection
    security: SecuritySection
    queue: QueueSection
    retry: RetrySection
    health: HealthSection

    def resolved_hostname(self) -> str:
        if self.agent.hostname and self.agent.hostname != "auto":
            return self.agent.hostname
        try:
            return socket.gethostname()
        except OSError:  # pragma: no cover
            return "unknown"


# Environment variable overrides (explicit mapping; see docs/deployment.md).
_SECTION_TYPES = {
    "agent": AgentSection,
    "gateway": GatewaySection,
    "collection": CollectionSection,
    "limits": LimitsSection,
    "security": SecuritySection,
    "queue": QueueSection,
    "retry": RetrySection,
    "health": HealthSection,
}

_ENV_MAP: dict[str, tuple[str, str]] = {
    "HOMELAB_AGENT_NODE_ID": ("agent", "node_id"),
    "HOMELAB_AGENT_HOSTNAME": ("agent", "hostname"),
    "HOMELAB_AGENT_COLLECTION_INTERVAL_SECONDS": ("agent", "collection_interval_seconds"),
    "HOMELAB_AGENT_HEARTBEAT_SECONDS": ("agent", "heartbeat_seconds"),
    "HOMELAB_AGENT_GATEWAY_URL": ("gateway", "url"),
    "HOMELAB_AGENT_GATEWAY_TIMEOUT_SECONDS": ("gateway", "timeout_seconds"),
    "HOMELAB_AGENT_COLLECT_CPU": ("collection", "cpu"),
    "HOMELAB_AGENT_COLLECT_MEMORY": ("collection", "memory"),
    "HOMELAB_AGENT_COLLECT_DISK": ("collection", "disk"),
    "HOMELAB_AGENT_COLLECT_NETWORK": ("collection", "network"),
    "HOMELAB_AGENT_COLLECT_TEMPERATURES": ("collection", "temperatures"),
    "HOMELAB_AGENT_COLLECT_PROCESSES": ("collection", "processes"),
    "HOMELAB_AGENT_COLLECT_GPU": ("collection", "gpu"),
    "HOMELAB_AGENT_COLLECT_DOCKER": ("collection", "docker"),
    "HOMELAB_AGENT_COLLECT_OLLAMA": ("collection", "ollama"),
    "HOMELAB_AGENT_MAX_PROCESSES": ("limits", "max_processes"),
    "HOMELAB_AGENT_PROCESS_REFRESH_SECONDS": ("limits", "process_refresh_seconds"),
    "HOMELAB_AGENT_MAX_PAYLOAD_BYTES": ("limits", "max_payload_bytes"),
    "HOMELAB_AGENT_AUTHENTICATION_ENABLED": ("security", "authentication_enabled"),
    "HOMELAB_AGENT_VERIFY_TLS": ("security", "verify_tls"),
    "HOMELAB_AGENT_TOKEN": ("security", "token"),
    "HOMELAB_AGENT_TOKEN_FILE": ("security", "token_file"),
    "HOMELAB_AGENT_QUEUE_MAX_PENDING": ("queue", "max_pending"),
    "HOMELAB_AGENT_QUEUE_FLUSH_BURST": ("queue", "flush_burst"),
    "HOMELAB_AGENT_RETRY_BASE_DELAY_SECONDS": ("retry", "base_delay_seconds"),
    "HOMELAB_AGENT_RETRY_MAX_DELAY_SECONDS": ("retry", "max_delay_seconds"),
    "HOMELAB_AGENT_RETRY_MULTIPLIER": ("retry", "multiplier"),
    "HOMELAB_AGENT_RETRY_JITTER_FRACTION": ("retry", "jitter_fraction"),
    "HOMELAB_AGENT_HEALTH_ENABLED": ("health", "enabled"),
    "HOMELAB_AGENT_HEALTH_BIND": ("health", "bind"),
    "HOMELAB_AGENT_HEALTH_PORT": ("health", "port"),
}


def _coerce(section_name: str, field_name: str, annotation: Any, value: str) -> Any:
    if annotation is bool or annotation == "bool":
        text = str(value).strip().lower()
        if text in ("1", "true", "yes", "on"):
            return True
        if text in ("0", "false", "no", "off"):
            return False
        raise ConfigError(f"invalid boolean for {section_name}.{field_name}: {value!r}")
    if annotation is int or annotation == "int":
        try:
            return int(str(value))
        except ValueError as exc:
            raise ConfigError(f"invalid integer for {section_name}.{field_name}: {value!r}") from exc
    if annotation is float or annotation == "float":
        try:
            return float(str(value))
        except ValueError as exc:
            raise ConfigError(f"invalid number for {section_name}.{field_name}: {value!r}") from exc
    return str(value)


def _field_annotations(section_type: type) -> dict[str, Any]:
    annotations: dict[str, Any] = {}
    for field_info in fields(section_type):
        annotation = field_info.type
        if isinstance(annotation, str):  # from __future__ annotations
            annotation = annotation.replace(" | None", "").strip()
        annotations[field_info.name] = annotation
    return annotations


def _build_section(name: str, raw: Any, env: Mapping[str, str]) -> Any:
    section_type = _SECTION_TYPES[name]
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        raise ConfigError(f"section '{name}' must be a mapping")
    known = {field_info.name for field_info in fields(section_type)}
    for key in raw:
        if key not in known:
            _log.warning("unknown config key ignored: %s.%s", name, key)

    annotations = _field_annotations(section_type)
    values: dict[str, Any] = {}
    for field_name in known:
        if field_name in raw:
            raw_value = raw[field_name]
            expected = annotations.get(field_name)
            if expected is bool:
                values[field_name] = _coerce(name, field_name, bool, raw_value)
            else:
                values[field_name] = _coerce(name, field_name, expected, str(raw_value))
    for env_key, (section, field_name) in _ENV_MAP.items():
        if section != name:
            continue
        if env_key in env:
            values[field_name] = _coerce(
                name, field_name, annotations.get(field_name), str(env[env_key])
            )
    return section_type(**values)


def load_agent_config(path: Path | None, env: Mapping[str, str] | None = None) -> AgentConfig:
    """Load and validate configuration. Raises ConfigError on fatal problems."""
    env_map = os.environ if env is None else env
    raw: dict[str, Any] = {}
    if path is not None and Path(path).exists():
        try:
            loaded = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
        except yaml.YAMLError as exc:
            raise ConfigError(f"invalid YAML in {path}: {exc}") from exc
        if loaded is not None:
            if not isinstance(loaded, dict):
                raise ConfigError(f"config root in {path} must be a mapping")
            unknown_sections = set(loaded) - set(_SECTION_TYPES)
            for section in unknown_sections:
                _log.warning("unknown config section ignored: %s", section)
            raw = {k: v for k, v in loaded.items() if k in _SECTION_TYPES}

    config = AgentConfig(
        agent=_build_section("agent", raw.get("agent"), env_map),
        gateway=_build_section("gateway", raw.get("gateway"), env_map),
        collection=_build_section("collection", raw.get("collection"), env_map),
        limits=_build_section("limits", raw.get("limits"), env_map),
        security=_build_section("security", raw.get("security"), env_map),
        queue=_build_section("queue", raw.get("queue"), env_map),
        retry=_build_section("retry", raw.get("retry"), env_map),
        health=_build_section("health", raw.get("health"), env_map),
    )

    # Resolve the token: environment wins over token file.
    if config.security.token is None and config.security.token_file:
        token_path = Path(config.security.token_file)
        try:
            token = token_path.read_text(encoding="utf-8").strip()
            if token:
                config.security.token = token
        except OSError:
            _log.debug("token file not readable: %s", token_path)

    _validate_common(config)
    return config


def _validate_common(config: AgentConfig) -> None:
    node_id = config.agent.node_id
    if node_id is not None and not NODE_ID_PATTERN.match(node_id):
        raise ConfigError(
            f"invalid agent.node_id {node_id!r}: use lowercase letters, digits, '.', '_', '-'"
        )
    if config.agent.collection_interval_seconds < 0.5:
        raise ConfigError("agent.collection_interval_seconds must be at least 0.5")
    if not (1 <= config.agent.heartbeat_seconds <= 3600):
        raise ConfigError("agent.heartbeat_seconds must be between 1 and 3600")
    if config.limits.max_processes < 1 or config.limits.max_processes > 500:
        raise ConfigError("limits.max_processes must be between 1 and 500")
    if config.queue.max_pending < 1:
        raise ConfigError("queue.max_pending must be at least 1")
    if config.queue.flush_burst < 1:
        raise ConfigError("queue.flush_burst must be at least 1")
    if not (1 <= config.health.port <= 65535):
        raise ConfigError("health.port must be a valid port (1-65535)")
    base = config.retry.base_delay_seconds
    maximum = config.retry.max_delay_seconds
    if base <= 0 or maximum < base:
        raise ConfigError("retry delays are inconsistent (need 0 < base <= max)")
    if not (0.0 <= config.retry.jitter_fraction <= 1.0):
        raise ConfigError("retry.jitter_fraction must be between 0.0 and 1.0")


def validate_for_runtime(config: AgentConfig) -> None:
    """Additional checks required only when the agent will contact the gateway."""
    _validate_common(config)
    if not config.agent.node_id:
        raise ConfigError("agent.node_id is required (set it in config or HOMELAB_AGENT_NODE_ID)")
    if not config.gateway.url:
        raise ConfigError("gateway.url is required (set it in config or HOMELAB_AGENT_GATEWAY_URL)")

    parsed = urlparse(config.gateway.url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme == "https":
        pass
    elif parsed.scheme == "http" and host in _LOCAL_HOSTS:
        _log.warning("plain HTTP allowed only because the gateway is local (%s)", host)
    else:
        raise ConfigError(
            "gateway.url must use HTTPS (plain HTTP is only allowed for "
            f"localhost); got: {config.gateway.url}"
        )

    if config.security.authentication_enabled and not config.security.token:
        raise ConfigError(
            "authentication is enabled but no token was found. Provide HOMELAB_AGENT_TOKEN "
            "or a readable security.token_file. Refusing to run without credentials."
        )


def redacted_dict(config: AgentConfig) -> dict[str, Any]:
    """Config as a JSON-safe dict with secrets replaced (for --print-config)."""
    data = asdict(config)
    token = data.get("security", {}).get("token")
    data["security"]["token"] = "<redacted>" if token else None
    return data
