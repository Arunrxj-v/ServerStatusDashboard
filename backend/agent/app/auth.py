"""Agent authentication lifecycle: client credential -> access/refresh tokens.

The agent authenticates like any other OAuth-style client:

1. POST ``/api/v1/auth/token`` with ``client_id`` + ``client_secret``.
2. Use the returned access token as ``Authorization: Bearer``.
3. Refresh proactively before expiry via ``/api/v1/auth/refresh`` (rotating).
4. On a 401, force one refresh, retry the request once; if the refresh is
   rejected, fall back to a full credential exchange (the credential itself
   survives token revocation).
5. Persist the rotated token pair atomically (mode 0600) so a restart never
   reuses a consumed refresh token.
6. If the credential is revoked/rejected, fail safely: report ``rejected``,
   keep retrying with backoff (bounded per attempt), and re-read the
   credentials file so an operator rotation is picked up without a restart.

Secrets never appear in logs or exception messages. TLS verification is
owned by the shared ``httpx.AsyncClient`` and is never disabled here.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import random
import tempfile
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

import httpx

from app.config import AgentConfig
from app.credentials import Credentials, CredentialsError, read_credentials_file
from app.retry import RetryPolicy, retry_after_seconds

_log = logging.getLogger("homelab.agent.auth")

_EXCHANGE_PATH = "/api/v1/auth/token"
_REFRESH_PATH = "/api/v1/auth/refresh"

_REJECTED_LOG_INTERVAL_S = 60.0


class AuthError(Exception):
    """Base class for authentication failures (never contains secret values)."""


class AuthRejected(AuthError):
    """The gateway definitively rejected the credential or refresh token."""


class AuthUnavailable(AuthError):
    """Transient failure while talking to the token endpoint (network/5xx/429)."""


class CredentialsMissing(AuthError):
    """No client credential is configured."""


class _StatsLike(Protocol):
    auth_state: str


@dataclass(frozen=True)
class TokenState:
    """Persisted token pair. The repr is redacted."""

    client_id: str
    access_token: str
    refresh_token: str
    expires_at: float

    def __repr__(self) -> str:
        return (
            f"TokenState(client_id={self.client_id!r}, access_token=<redacted>, "
            f"refresh_token=<redacted>, expires_at={self.expires_at:.0f})"
        )

    __str__ = __repr__


class TokenStore:
    """Atomic JSON persistence for the token pair (mode 0600).

    ``path=None`` keeps tokens in memory only (tests, development). Corruption
    or permission problems are reported and treated as "no tokens" so the
    agent re-authenticates instead of crashing.
    """

    def __init__(self, path: str | Path | None) -> None:
        self._path = Path(path) if path else None

    @property
    def path(self) -> Path | None:
        return self._path

    def load(self) -> TokenState | None:
        if self._path is None:
            return None
        try:
            mode = self._path.stat().st_mode & 0o777
            if mode & 0o077:
                _log.warning(
                    "token state file %s has mode %04o (expected 0600): run chmod 600 %s",
                    self._path,
                    mode,
                    self._path,
                )
            raw = self._path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return None
        except OSError as exc:
            _log.warning("token state file %s not readable: %s", self._path, exc)
            return None
        try:
            data = json.loads(raw)
        except ValueError:
            _log.warning("token state file %s is corrupt; ignoring it", self._path)
            return None
        return _parse_state(data)

    def save(self, state: TokenState) -> None:
        if self._path is None:
            return
        parent = self._path.parent
        parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        payload = json.dumps(
            {
                "schema_version": 1,
                "client_id": state.client_id,
                "access_token": state.access_token,
                "refresh_token": state.refresh_token,
                "expires_at": state.expires_at,
                "obtained_at": time.time(),
            },
            separators=(",", ":"),
        )
        fd, tmp_name = tempfile.mkstemp(
            prefix=f".{self._path.name}.", suffix=".tmp", dir=str(parent)
        )
        tmp = Path(tmp_name)
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, self._path)
            os.chmod(self._path, 0o600)
            # Persist the rename itself (best effort; some filesystems reject dir fsync).
            with contextlib.suppress(OSError):
                dir_fd = os.open(parent, os.O_RDONLY)
                try:
                    os.fsync(dir_fd)
                finally:
                    os.close(dir_fd)
        except BaseException:
            with contextlib.suppress(OSError):
                tmp.unlink()
            raise

    def clear(self) -> None:
        if self._path is None:
            return
        with contextlib.suppress(FileNotFoundError):
            self._path.unlink()


def _parse_state(data: Any) -> TokenState | None:
    if not isinstance(data, dict) or data.get("schema_version") != 1:
        _log.warning("token state has an unsupported format; ignoring it")
        return None
    client_id = data.get("client_id")
    access = data.get("access_token")
    refresh = data.get("refresh_token")
    expires_at = data.get("expires_at")
    if not all(isinstance(value, str) and value for value in (client_id, access, refresh)):
        _log.warning("token state is missing required fields; ignoring it")
        return None
    if isinstance(expires_at, bool) or not isinstance(expires_at, (int, float)):
        _log.warning("token state has an invalid expiry; ignoring it")
        return None
    return TokenState(
        client_id=client_id,
        access_token=access,
        refresh_token=refresh,
        expires_at=float(expires_at),
    )


class AuthManager:
    """Owns the token lifecycle for one agent process (serialized by a lock)."""

    def __init__(
        self,
        config: AgentConfig,
        client: httpx.AsyncClient,
        *,
        token_store: TokenStore | None = None,
        policy: RetryPolicy | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        wall_clock: Callable[[], float] = time.time,
        random_: Callable[[float, float], float] = random.uniform,
        stats: _StatsLike | None = None,
        max_attempts: int = 3,
    ) -> None:
        self._config = config
        self._client = client
        self._policy = policy or RetryPolicy(
            base_delay_seconds=config.retry.base_delay_seconds,
            max_delay_seconds=config.retry.max_delay_seconds,
            multiplier=config.retry.multiplier,
            jitter_fraction=config.retry.jitter_fraction,
        )
        self._sleep = sleep
        self._now = wall_clock
        self._random = random_
        self._stats = stats
        self._max_attempts = max(1, int(max_attempts))
        self._lock = asyncio.Lock()
        self._store = token_store or TokenStore(config.security.token_state_file)
        self._skew = config.security.refresh_skew_seconds
        self._credentials_from_env = config.credentials_from_env
        self._credentials_file = (
            Path(config.security.credentials_file)
            if config.security.credentials_file and not config.credentials_from_env
            else None
        )
        self._credentials = self._initial_credentials(config)
        self._credentials_fingerprint = self._fingerprint(self._credentials_file)
        self._state = self._store.load()
        if self._state is not None and self._state.client_id != self._credentials.client_id:
            _log.info("stored tokens belong to a different client credential; discarding them")
            self._state = None
            self._store.clear()
        self._last_rejected_log = float("-inf")

    # ------------------------------------------------------------------ public
    async def get_access_token(self) -> str:
        """Return a usable access token, refreshing/exchanging as needed."""
        async with self._lock:
            credentials = self._current_credentials()
            state = self._state
            if (
                state is not None
                and state.client_id == credentials.client_id
                and state.expires_at - self._now() > self._skew
            ):
                self._mark("ok")
                return state.access_token
            token = await self._refresh_or_exchange(credentials)
            self._mark("ok")
            return token

    async def handle_unauthorized(self) -> str:
        """Force a refresh after a 401, falling back to a full exchange."""
        async with self._lock:
            credentials = self._current_credentials()
            state = self._state
            if (
                state is not None
                and state.client_id == credentials.client_id
                and state.refresh_token
            ):
                try:
                    return await self._refresh(credentials, state)
                except AuthUnavailable:
                    raise
                except AuthRejected:
                    _log.warning(
                        "refresh token rejected by the gateway; exchanging the client"
                        " credential for a fresh token pair"
                    )
                    self._state = None
                    self._store.clear()
            return await self._exchange(credentials)

    # ---------------------------------------------------------------- internals
    async def _refresh_or_exchange(self, credentials: Credentials) -> str:
        state = self._state
        if (
            state is not None
            and state.client_id == credentials.client_id
            and state.refresh_token
        ):
            try:
                return await self._refresh(credentials, state)
            except AuthUnavailable:
                raise
            except AuthRejected:
                _log.warning(
                    "refresh token expired or was invalidated; exchanging the client"
                    " credential for a fresh token pair"
                )
                self._state = None
                self._store.clear()
        return await self._exchange(credentials)

    async def _refresh(self, credentials: Credentials, state: TokenState) -> str:
        data = await self._post_tokens(
            _REFRESH_PATH, {"refresh_token": state.refresh_token}
        )
        return self._store_pair(credentials, data, refreshed=True)

    async def _exchange(self, credentials: Credentials, *, allow_reload: bool = True) -> str:
        enabled = self._reload_credentials_if_changed()
        if enabled:
            credentials = self._current_credentials()
        try:
            data = await self._post_tokens(
                _EXCHANGE_PATH,
                {"client_id": credentials.client_id, "client_secret": credentials.client_secret},
            )
        except AuthRejected:
            if allow_reload and self._reload_credentials_if_changed(force=True):
                return await self._exchange(self._current_credentials(), allow_reload=False)
            self._mark("rejected")
            self._log_rejected()
            raise
        return self._store_pair(credentials, data, refreshed=False)

    async def _post_tokens(self, path: str, payload: dict[str, str]) -> dict[str, Any]:
        """Bounded retry loop for the token endpoints; never logs the body."""
        attempt = 0
        while True:
            attempt += 1
            try:
                response = await self._client.post(path, json=payload)
            except httpx.HTTPError as exc:
                if attempt >= self._max_attempts:
                    self._mark("unavailable")
                    raise AuthUnavailable(
                        f"token endpoint unreachable after {attempt} attempts"
                    ) from exc
                delay = self._policy.delay_for(attempt, self._random)
                _log.warning(
                    "token endpoint network error (attempt %d/%d); retrying in %.1fs",
                    attempt,
                    self._max_attempts,
                    delay,
                )
                await self._sleep(delay)
                continue

            status = response.status_code
            if status == 200:
                try:
                    data = response.json()
                except ValueError as exc:
                    raise AuthUnavailable("token endpoint returned invalid JSON") from exc
                if not isinstance(data, dict):
                    raise AuthUnavailable("token endpoint returned an unexpected payload")
                return data
            if status == 401:
                self._mark("rejected")
                raise AuthRejected("the gateway rejected the client credential")
            if status == 429 or status >= 500:
                if attempt >= self._max_attempts:
                    self._mark("unavailable")
                    raise AuthUnavailable(
                        f"token endpoint failed with HTTP {status} after {attempt} attempts"
                    )
                delay = retry_after_seconds(response) or self._policy.delay_for(
                    attempt, self._random
                )
                _log.warning(
                    "token endpoint HTTP %s (attempt %d/%d); retrying in %.1fs",
                    status,
                    attempt,
                    self._max_attempts,
                    delay,
                )
                await self._sleep(delay)
                continue
            raise AuthUnavailable(f"token endpoint returned HTTP {status}")

    def _store_pair(
        self, credentials: Credentials, data: dict[str, Any], *, refreshed: bool
    ) -> str:
        access = data.get("access_token")
        refresh = data.get("refresh_token")
        expires_in = data.get("expires_in")
        if not isinstance(access, str) or not access:
            raise AuthUnavailable("token response is missing access_token")
        if not isinstance(refresh, str) or not refresh:
            raise AuthUnavailable("token response is missing refresh_token")
        if isinstance(expires_in, bool) or not isinstance(expires_in, (int, float)):
            raise AuthUnavailable("token response is missing a numeric expires_in")
        if expires_in <= 0:
            raise AuthUnavailable("token response returned a non-positive expires_in")
        state = TokenState(
            client_id=credentials.client_id,
            access_token=access,
            refresh_token=refresh,
            expires_at=self._now() + float(expires_in),
        )
        self._state = state
        try:
            self._store.save(state)
        except OSError as exc:
            # Keep serving with the in-memory token; the rotated refresh token
            # is lost on restart, which triggers a full re-exchange (safe).
            _log.error("could not persist the token state file: %s", exc)
        if refreshed:
            _log.info("access token refreshed (expires in %ds)", int(expires_in))
        else:
            _log.info("access token acquired (expires in %ds)", int(expires_in))
        self._mark("ok")
        return access

    def _initial_credentials(self, config: AgentConfig) -> Credentials:
        client_id = (config.client_id or "").strip()
        client_secret = (config.client_secret or "").strip()
        if not client_id or not client_secret:
            raise CredentialsMissing(
                "no client credential configured; set HOMELAB_AGENT_CLIENT_ID/"
                "HOMELAB_AGENT_CLIENT_SECRET or security.credentials_file"
            )
        return Credentials(client_id=client_id, client_secret=client_secret)

    def _current_credentials(self) -> Credentials:
        if self._credentials is None:  # pragma: no cover - constructor guarantees it
            raise CredentialsMissing("no client credential configured")
        return self._credentials

    def _reload_credentials_if_changed(self, *, force: bool = False) -> bool:
        """Adopt an operator-rotated credentials file (never env credentials)."""
        if self._credentials_from_env or self._credentials_file is None:
            return False
        fingerprint = self._fingerprint(self._credentials_file)
        if fingerprint is None:
            return False
        if not force and fingerprint == self._credentials_fingerprint:
            return False
        try:
            credentials = read_credentials_file(self._credentials_file)
        except CredentialsError as exc:
            _log.warning("credentials file could not be reloaded: %s", exc)
            return False
        self._credentials_fingerprint = fingerprint
        if credentials == self._credentials:
            return False
        self._credentials = credentials
        self._state = None
        self._store.clear()
        _log.info(
            "credentials file changed; adopting the new client credential and discarding"
            " the old token pair"
        )
        return True

    @staticmethod
    def _fingerprint(path: Path | None) -> tuple[int, int] | None:
        if path is None:
            return None
        try:
            stat = path.stat()
        except OSError:
            return None
        return (stat.st_mtime_ns, stat.st_size)

    def _mark(self, state: str) -> None:
        if self._stats is not None:
            self._stats.auth_state = state

    def _log_rejected(self) -> None:
        now = self._now()
        if now - self._last_rejected_log >= _REJECTED_LOG_INTERVAL_S:
            _log.error(
                "client credential rejected by the gateway: telemetry cannot be sent;"
                " rotate the credential and the agent will adopt it without a restart"
            )
            self._last_rejected_log = now
