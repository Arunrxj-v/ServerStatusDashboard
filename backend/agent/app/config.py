"""Agent configuration: typed sections loaded from defaults, YAML, and env.

Precedence: built-in defaults < config.yaml < environment variables.

Fail-fast policy: unknown keys and bad values raise :class:`ConfigError` with
a clear message at startup. A misconfigured agent must never run half-blind.

Credential policy: the agent token is NEVER accepted from YAML (a ``token:``
key under ``security`` is rejected as an unknown key by design). It comes from
``HOMELAB_AGENT_TOKEN`` or from ``security.token_file``, which is expected to
have mode 0600 — a looser mode is warned about loudly.

The gateway URL must parse as http(s); plain HTTP is only tolerated for
loopback gateways (development). ``agent.hostname: auto`` resolves to the
machine hostname at startup.
"""

from __future__ import annotations

import logging
import os
import re
import socket
from collections.abc import Mapping
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import yaml
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.credentials import CredentialsError, read_credentials_env, read_credentials_file

_log = logging.getLogger("homelab.agent.config")

NODE_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")

# Pseudo/virtual filesystems never reported as storage[] entries. The default
# covers the standard Linux set (snap squashfs mounts, container overlays)
# plus macOS development machines (devfs, fdescfs).
DEFAULT_SKIP_FILESYSTEMS: tuple[str, ...] = (
    "tmpfs", "devtmpfs", "proc", "sysfs", "cgroup", "cgroup2", "squashfs",
    "squashfuse", "iso9660", "overlay", "overlayfs", "ramfs", "efivarfs",
    "devpts", "mqueue", "shm", "autofs", "tracefs", "debugfs", "fuse.sshfs",
    "nsfs", "pstore", "binder", "bpf", "configfs", "securityfs", "fdescfs",
    "devfs",
)

_LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1", "[::1]"}


class ConfigError(Exception):
    """Invalid configuration (fatal at startup)."""


class _Section(BaseModel):
    """Base for config sections: unknown keys are rejected, not ignored."""

    model_config = ConfigDict(extra="forbid")


class AgentSection(_Section):
    node_id: str | None = None
    hostname: str = "auto"
    collection_interval_seconds: float = 2.0
    heartbeat_seconds: float = 30.0


class GatewaySection(_Section):
    url: str | None = None
    timeout_seconds: float = 5.0


class CollectionSection(_Section):
    cpu: bool = True
    memory: bool = True
    disk: bool = True
    network: bool = True
    temperatures: bool = True
    processes: bool = True
    gpu: bool = True
    docker: bool = True
    ollama: bool = True


class LimitsSection(_Section):
    max_processes: int = 30
    process_refresh_seconds: float = 5.0
    max_payload_bytes: int = 262144
    skip_filesystems: list[str] = Field(
        default_factory=lambda: list(DEFAULT_SKIP_FILESYSTEMS)
    )


class SecuritySection(_Section):
    """Credential paths and TLS policy.

    Credentials are never settable in YAML: the client_id/client_secret pair is
    read from environment variables or from ``credentials_file``. Issued
    access/refresh tokens are persisted separately in ``token_state_file``.
    """

    authentication_enabled: bool = True
    verify_tls: bool = True
    credentials_file: str | None = "/etc/homelab/agent/credentials"
    token_state_file: str | None = "/var/lib/homelab-agent/tokens.json"
    refresh_skew_seconds: float = 60.0
    # Deprecated: the former static-bearer-token model. Accepted so existing
    # config files keep validating; it is ignored (a warning is logged).
    token_file: str | None = None


class QueueSection(_Section):
    max_pending: int = 300
    flush_burst: int = 10


class RetrySection(_Section):
    base_delay_seconds: float = 1.0
    max_delay_seconds: float = 60.0
    multiplier: float = 2.0
    jitter_fraction: float = 0.25


class HealthSection(_Section):
    enabled: bool = True
    bind: str = "127.0.0.1"
    port: int = 9650


class AgentConfig(BaseModel):
    """Fully resolved agent configuration.

    ``client_id``/``client_secret`` are populated by the loader from the
    environment or the credentials file only — they are intentionally not part
    of any YAML section, and ``redacted_dict`` never exposes the secret.
    """

    agent: AgentSection = Field(default_factory=AgentSection)
    gateway: GatewaySection = Field(default_factory=GatewaySection)
    collection: CollectionSection = Field(default_factory=CollectionSection)
    limits: LimitsSection = Field(default_factory=LimitsSection)
    security: SecuritySection = Field(default_factory=SecuritySection)
    queue: QueueSection = Field(default_factory=QueueSection)
    retry: RetrySection = Field(default_factory=RetrySection)
    health: HealthSection = Field(default_factory=HealthSection)
    client_id: str | None = None
    client_secret: str | None = None
    credentials_from_env: bool = False

    def resolved_hostname(self) -> str:
        """Configured hostname, with "auto" resolved to the machine hostname."""
        hostname = self.agent.hostname
        if hostname and hostname != "auto":
            return hostname
        try:
            return socket.gethostname()
        except OSError:  # pragma: no cover - pathological environments only
            return "unknown"


_SECTION_MODELS: dict[str, type[_Section]] = {
    "agent": AgentSection,
    "gateway": GatewaySection,
    "collection": CollectionSection,
    "limits": LimitsSection,
    "security": SecuritySection,
    "queue": QueueSection,
    "retry": RetrySection,
    "health": HealthSection,
}

# Environment overrides (explicit mapping). Booleans accept the usual
# 1/true/yes/on spellings via Pydantic's bool parsing.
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
    "HOMELAB_AGENT_SKIP_FILESYSTEMS": ("limits", "skip_filesystems"),
    "HOMELAB_AGENT_AUTHENTICATION_ENABLED": ("security", "authentication_enabled"),
    "HOMELAB_AGENT_VERIFY_TLS": ("security", "verify_tls"),
    "HOMELAB_AGENT_CREDENTIALS_FILE": ("security", "credentials_file"),
    "HOMELAB_AGENT_TOKEN_STATE_FILE": ("security", "token_state_file"),
    "HOMELAB_AGENT_REFRESH_SKEW_SECONDS": ("security", "refresh_skew_seconds"),
    "HOMELAB_AGENT_TOKEN_FILE": ("security", "token_file"),  # deprecated, ignored
    "HOMELAB_AGENT_QUEUE_MAX_PENDING": ("queue", "max_pending"),
    "HOMELAB_AGENT_QUEUE_FLUSH_BURST": ("queue", "flush_burst"),
    "HOMELAB_AGENT_RETRY_BASE_DELAY_SECONDS": ("retry", "base_delay_seconds"),
    "HOMELAB_AGENT_RETRY_MAX_DELAY_SECONDS": ("retry", "max_delay_seconds"),
    "HOMELAB_AGENT_RETRY_MULTIPLIER": ("retry", "multiplier"),
    "HOMELAB_AGENT_RETRY_JITTER_FRACTION": ("retry", "jitter_fraction"),
    "HOMELAB_AGENT_HEALTH_ENABLED": ("health", "enabled"),
    "HOMELAB_AGENT_HEALTH_BIND": ("health", "bind"),
    "HOMELAB_AGENT_HEALTH_PORT": ("health", "port"),
    # security.token is handled separately in _resolve_token: it must never
    # appear in YAML, so it is not a section field.
}


def load_agent_config(
    path: Path | str | None = None, env: Mapping[str, str] | None = None
) -> AgentConfig:
    """Load and validate configuration.

    Raises :class:`ConfigError` on any fatal problem (bad YAML, unknown
    keys, invalid values). Environment variables override file values.
    """
    env_map = os.environ if env is None else env
    raw = _load_yaml(Path(path)) if path is not None else {}

    overrides: dict[str, dict[str, Any]] = {}
    for env_key, (section_name, field_name) in _ENV_MAP.items():
        if env_key not in env_map:
            continue
        value: Any = env_map[env_key]
        if field_name == "skip_filesystems":
            value = [item.strip() for item in str(value).split(",") if item.strip()]
        overrides.setdefault(section_name, {})[field_name] = value

    sections: dict[str, _Section] = {}
    for name, model in _SECTION_MODELS.items():
        merged: dict[str, Any] = {**raw.get(name, {}), **overrides.get(name, {})}
        sections[name] = _build_section(name, model, merged)

    config = AgentConfig(**sections)  # type: ignore[arg-type]
    _resolve_credentials(config, env_map)
    _validate_common(config)
    return config


def _load_yaml(path: Path) -> dict[str, Any]:
    """Read the YAML file; return {} when absent. Unknown sections fail fast."""
    if not path.exists():
        return {}
    try:
        loaded = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError) as exc:
        raise ConfigError(f"cannot read config file {path}: {exc}") from exc
    if loaded is None:
        return {}
    if not isinstance(loaded, dict):
        raise ConfigError(f"config root in {path} must be a mapping")
    unknown = sorted(set(loaded) - set(_SECTION_MODELS))
    if unknown:
        raise ConfigError(f"unknown config section(s) in {path}: {', '.join(unknown)}")
    for name, value in loaded.items():
        if not isinstance(value, dict):
            raise ConfigError(f"config section [{name}] in {path} must be a mapping")
    return {name: dict(value) for name, value in loaded.items()}


def _build_section(name: str, model: type[_Section], values: Mapping[str, Any]) -> _Section:
    try:
        return model(**values)
    except ValidationError as exc:
        raise ConfigError(f"invalid [{name}] section: {_format_validation_error(exc)}") from exc


def _format_validation_error(exc: ValidationError) -> str:
    parts: list[str] = []
    for error in exc.errors():
        field = ".".join(str(item) for item in error["loc"]) or "<root>"
        if error["type"] == "extra_forbidden":
            parts.append(f"unknown key '{field}'")
        else:
            parts.append(f"{field}: {error['msg']}")
    return "; ".join(parts)


def _resolve_credentials(config: AgentConfig, env: Mapping[str, str]) -> None:
    """Credentials precedence: HOMELAB_AGENT_CLIENT_ID/SECRET, then credentials_file.

    The old ``HOMELAB_AGENT_TOKEN`` variable is deliberately ignored: it held a
    static bearer token that could never outlive the gateway's 15-minute access
    token. A warning tells the operator what to use instead.
    """
    if config.security.token_file:
        _log.warning(
            "security.token_file is deprecated and ignored; the agent now exchanges"
            " client credentials (security.credentials_file)"
        )
    if env.get("HOMELAB_AGENT_TOKEN"):
        _log.warning(
            "HOMELAB_AGENT_TOKEN is deprecated and ignored; set"
            " HOMELAB_AGENT_CLIENT_ID and HOMELAB_AGENT_CLIENT_SECRET (or a"
            " credentials file) instead"
        )
    try:
        credentials = read_credentials_env(env)
        if credentials is not None:
            config.client_id = credentials.client_id
            config.client_secret = credentials.client_secret
            config.credentials_from_env = True
            return
        if config.security.credentials_file:
            path = Path(config.security.credentials_file)
            # A missing credentials file is not a config error: --once must work
            # without credentials, and validate_for_runtime() produces the clear
            # "no credential configured" error when telemetry is about to start.
            if path.exists():
                credentials = read_credentials_file(path)
                config.client_id = credentials.client_id
                config.client_secret = credentials.client_secret
                config.credentials_from_env = False
    except CredentialsError as exc:
        # Fail fast: a malformed/unreadable credential source is a config error,
        # not something to discover later in the sender loop.
        raise ConfigError(str(exc)) from exc


def _validate_common(config: AgentConfig) -> None:
    """Checks applied in every mode (including --once and --check-config)."""
    node_id = config.agent.node_id
    if node_id is not None and not NODE_ID_PATTERN.match(node_id):
        raise ConfigError(
            f"invalid agent.node_id {node_id!r}: use lowercase letters, digits, '.', '_', '-'"
        )
    if config.agent.collection_interval_seconds < 0.5:
        raise ConfigError("agent.collection_interval_seconds must be at least 0.5")
    if not 1 <= config.agent.heartbeat_seconds <= 3600:
        raise ConfigError("agent.heartbeat_seconds must be between 1 and 3600")
    if not 1 <= config.limits.max_processes <= 500:
        raise ConfigError("limits.max_processes must be between 1 and 500")
    if config.limits.process_refresh_seconds < 1:
        raise ConfigError("limits.process_refresh_seconds must be at least 1")
    if config.limits.max_payload_bytes < 1024:
        raise ConfigError("limits.max_payload_bytes must be at least 1024")
    if config.queue.max_pending < 1:
        raise ConfigError("queue.max_pending must be at least 1")
    if config.queue.flush_burst < 1:
        raise ConfigError("queue.flush_burst must be at least 1")
    if not 1 <= config.health.port <= 65535:
        raise ConfigError("health.port must be a valid port number")
    if config.retry.base_delay_seconds <= 0:
        raise ConfigError("retry.base_delay_seconds must be positive")
    if config.retry.max_delay_seconds < config.retry.base_delay_seconds:
        raise ConfigError("retry delays are inconsistent (need 0 < base <= max)")
    if config.retry.multiplier < 1:
        raise ConfigError("retry.multiplier must be at least 1")
    if not 0.0 <= config.retry.jitter_fraction <= 1.0:
        raise ConfigError("retry.jitter_fraction must be between 0.0 and 1.0")
    if not 0.0 <= config.security.refresh_skew_seconds <= 3600.0:
        raise ConfigError(
            "security.refresh_skew_seconds must be between 0 and 3600 seconds"
        )
    if config.gateway.url:
        _validate_gateway_url(config.gateway.url)


def _validate_gateway_url(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ConfigError(f"gateway.url must be an http(s) URL, got: {url!r}")
    if parsed.scheme == "http" and parsed.hostname.lower() not in _LOOPBACK_HOSTS:
        raise ConfigError(
            "gateway.url must use HTTPS (plain HTTP is only allowed for localhost"
            f" gateways); got: {url}"
        )
    if parsed.scheme == "http":
        _log.warning("plain HTTP to a local gateway is fine for development only")


def validate_for_runtime(config: AgentConfig) -> None:
    """Additional checks required only when the agent will contact the gateway."""
    _validate_common(config)
    if not config.agent.node_id:
        raise ConfigError("agent.node_id is required (set it in config or HOMELAB_AGENT_NODE_ID)")
    if not config.gateway.url:
        raise ConfigError("gateway.url is required (set it in config or HOMELAB_AGENT_GATEWAY_URL)")
    if config.security.authentication_enabled and not (
        config.client_id and config.client_secret
    ):
        raise ConfigError(
            "authentication is enabled but no client credential was found. Provide"
            " HOMELAB_AGENT_CLIENT_ID + HOMELAB_AGENT_CLIENT_SECRET or a readable"
            " security.credentials_file (JSON with client_id/client_secret)."
            " Refusing to run without credentials."
        )


def redacted_dict(config: AgentConfig) -> dict[str, Any]:
    """Config as a JSON-safe dict with the client secret redacted."""
    data = config.model_dump()
    data["client_secret"] = "<redacted>" if config.client_secret else None
    return data
