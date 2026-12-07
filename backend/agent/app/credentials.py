"""Agent credential material: the mobile-style client_id/client_secret pair.

Credentials are NEVER accepted from YAML. They come from environment variables
(``HOMELAB_AGENT_CLIENT_ID`` / ``HOMELAB_AGENT_CLIENT_SECRET``) or from a JSON
file (``security.credentials_file``, default
``/etc/homelab/agent/credentials``) with restrictive permissions.

File format (mode 0600, owned by the service user)::

    {"client_id": "agent-...", "client_secret": "..."}

The dataclass repr is redacted so credentials cannot leak through logging or
tracebacks.
"""

from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

_log = logging.getLogger("homelab.agent.credentials")


class CredentialsError(Exception):
    """The credential source exists but is unusable (format/permissions)."""


@dataclass(frozen=True)
class Credentials:
    client_id: str
    client_secret: str

    def __repr__(self) -> str:
        return f"Credentials(client_id={self.client_id!r}, client_secret=<redacted>)"

    __str__ = __repr__


def read_credentials_file(path: Path | str) -> Credentials:
    """Read a credentials JSON file, warning when its mode is looser than 0600."""
    file_path = Path(path)
    try:
        mode = file_path.stat().st_mode & 0o777
        if mode & 0o077:
            _log.warning(
                "credentials file %s has mode %04o (expected 0600): group/other can read it;"
                " run: chmod 600 %s",
                file_path,
                mode,
                file_path,
            )
        raw = file_path.read_text(encoding="utf-8")
    except OSError as exc:
        raise CredentialsError(f"cannot read credentials file {file_path}: {exc}") from exc

    try:
        parsed: Any = json.loads(raw)
    except ValueError as exc:
        raise CredentialsError(f"credentials file {file_path} is not valid JSON") from exc
    return _validate(parsed, source=str(file_path))


def read_credentials_env(env: dict[str, str] | os._Environ[str]) -> Credentials | None:
    """Read credentials from the environment; both variables must be present."""
    client_id = (env.get("HOMELAB_AGENT_CLIENT_ID") or "").strip()
    client_secret = (env.get("HOMELAB_AGENT_CLIENT_SECRET") or "").strip()
    if not client_id and not client_secret:
        return None
    if not client_id or not client_secret:
        raise CredentialsError(
            "HOMELAB_AGENT_CLIENT_ID and HOMELAB_AGENT_CLIENT_SECRET must be set together"
        )
    return _validate(
        {"client_id": client_id, "client_secret": client_secret}, source="environment"
    )


def _validate(parsed: Any, *, source: str) -> Credentials:
    if not isinstance(parsed, dict):
        raise CredentialsError(f"credentials from {source} must be a JSON object")
    client_id = parsed.get("client_id")
    client_secret = parsed.get("client_secret")
    if not isinstance(client_id, str) or not client_id.strip():
        raise CredentialsError(f"credentials from {source} are missing a non-empty client_id")
    if not isinstance(client_secret, str) or not client_secret.strip():
        raise CredentialsError(f"credentials from {source} are missing a non-empty client_secret")
    return Credentials(client_id=client_id.strip(), client_secret=client_secret.strip())
