"""HTTP transport to the gateway (httpx.AsyncClient wrapper).

Endpoints: POST /api/v1/agents/register, /api/v1/agents/heartbeat,
/api/v1/telemetry — all with ``Authorization: Bearer <token>``.

- TLS verification follows config and is never disabled in code.
- Retryable failures (network errors, 5xx, 429) back off exponentially with
  jitter (config retry.*: base 1s, max 60s, multiplier 2, jitter 0.25).
- 401: the token source is re-read (token-file mtime/size). A changed token
  is adopted and the request retried; an unchanged token logs CRITICAL at
  most once per minute and backs off.
- Permanent rejections (403 NODE_MISMATCH, 409 duplicate, 413 too large,
  415 schema, 422 validation) drop the payload.
- No method here ever raises into the scheduler, and the token is never
  logged.
"""

from __future__ import annotations

import asyncio
import logging
import random
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path

import httpx

from app.config import AgentConfig
from app.models.telemetry import HeartbeatPayload, RegistrationPayload, TelemetryPayload
from app.timeutil import utc_now_iso

_log = logging.getLogger("homelab.agent.transport")

_REGISTER_PATH = "/api/v1/agents/register"
_HEARTBEAT_PATH = "/api/v1/agents/heartbeat"
_TELEMETRY_PATH = "/api/v1/telemetry"

# Retrying these can never succeed: the gateway rejected this payload.
_PERMANENT_STATUS = frozenset({400, 403, 409, 413, 415, 422})

_AUTH_CRITICAL_INTERVAL_SECONDS = 60.0


class TransportStats:
    """Self-reported send health (mirrored into the payload health section)."""

    def __init__(self) -> None:
        self.send_failures = 0
        self.last_send_ok: str | None = None
        self.last_send_error: str | None = None


@dataclass(frozen=True)
class RetryPolicy:
    """Exponential backoff with jitter: delay = base * multiplier^(n-1), capped."""

    base_delay_seconds: float = 1.0
    max_delay_seconds: float = 60.0
    multiplier: float = 2.0
    jitter_fraction: float = 0.25

    def delay_for(self, attempt: int, random_: Callable[[float, float], float] = random.uniform
                  ) -> float:
        """Delay before the next attempt (1-based), jittered and capped."""
        raw = min(
            self.base_delay_seconds * (self.multiplier ** (max(1, attempt) - 1)),
            self.max_delay_seconds,
        )
        if self.jitter_fraction <= 0.0 or raw <= 0.0:
            return raw
        return min(raw + random_(0.0, raw * self.jitter_fraction), self.max_delay_seconds)


class TokenProvider:
    """Bearer token source: environment value first, then the token file.

    ``refresh`` re-reads the token file when its mtime/size changes (token
    rotation on the gateway host) and adopts the new value. The token file is
    expected to have mode 0600; a looser mode is warned about. The token
    itself is never logged.
    """

    def __init__(self, token: str | None, token_file: str | Path | None) -> None:
        self._token = token or None
        self._path = Path(token_file) if token_file else None
        self._fingerprint: tuple[int, int] | None = None
        if self._token is None and self._path is not None:
            self._token = self._load()

    @property
    def value(self) -> str | None:
        return self._token

    def refresh(self) -> bool:
        """Re-read the token file if it changed; True when a new token was adopted."""
        if self._path is None:
            return False
        try:
            stat = self._path.stat()
            fingerprint = (stat.st_mtime_ns, stat.st_size)
        except OSError:
            return False
        if fingerprint == self._fingerprint:
            return False
        token = self._load()
        self._fingerprint = fingerprint
        if token and token != self._token:
            self._token = token
            _log.info("agent token rotated: adopting the new token from %s", self._path)
            return True
        return False

    def _load(self) -> str | None:
        if self._path is None:
            return None
        try:
            mode = self._path.stat().st_mode & 0o777
            if mode & 0o077:
                _log.warning(
                    "token file %s has mode %04o (expected 0600): run chmod 600 %s",
                    self._path,
                    mode,
                    self._path,
                )
            token = self._path.read_text(encoding="utf-8").strip()
        except OSError as exc:
            _log.debug("token file not readable: %s", exc)
            return None
        return token or None


class GatewayTransport:
    """Async HTTP client for the three agent routes. Never raises to callers."""

    def __init__(
        self,
        config: AgentConfig,
        *,
        token_provider: TokenProvider | None = None,
        client: httpx.AsyncClient | None = None,
        policy: RetryPolicy | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        clock: Callable[[], float] = time.monotonic,
        random_: Callable[[float, float], float] = random.uniform,
    ) -> None:
        self._config = config
        self._provider = token_provider or TokenProvider(
            config.token, config.security.token_file
        )
        self._client = client or httpx.AsyncClient(
            base_url=config.gateway.url or "",
            timeout=config.gateway.timeout_seconds,
            verify=config.security.verify_tls,
        )
        retry = config.retry
        self._policy = policy or RetryPolicy(
            base_delay_seconds=retry.base_delay_seconds,
            max_delay_seconds=retry.max_delay_seconds,
            multiplier=retry.multiplier,
            jitter_fraction=retry.jitter_fraction,
        )
        self.stats = TransportStats()
        self._sleep = sleep
        self._clock = clock
        self._random = random_
        self._last_auth_critical = float("-inf")

    async def aclose(self) -> None:
        await self._client.aclose()

    # ------------------------------------------------------------------ routes
    async def register(
        self, payload: RegistrationPayload, *, max_attempts: int = 6
    ) -> bool:
        """POST /api/v1/agents/register. 409 (already registered) is a success."""
        return await self._deliver(
            _REGISTER_PATH,
            payload.model_dump_json(),
            max_attempts=max_attempts,
            conflict_is_success=True,
        )

    async def heartbeat(self, payload: HeartbeatPayload) -> bool:
        """POST /api/v1/agents/heartbeat: single attempt, one token-reload retry."""
        body = payload.model_dump_json()
        try:
            response = await self._post(_HEARTBEAT_PATH, body)
        except httpx.HTTPError as exc:
            _log.debug("heartbeat failed: %s", exc)
            return False
        if 200 <= response.status_code < 300:
            return True
        if response.status_code == 401 and self._provider.refresh():
            try:
                response = await self._post(_HEARTBEAT_PATH, body)
                return 200 <= response.status_code < 300
            except httpx.HTTPError as exc:
                _log.debug("heartbeat retry failed: %s", exc)
                return False
        _log.debug("heartbeat rejected: HTTP %s", response.status_code)
        return False

    async def send_telemetry(
        self, payload: TelemetryPayload, *, max_attempts: int | None = None
    ) -> bool:
        """POST /api/v1/telemetry with backoff; True once the gateway accepted it.

        Retries retryable failures forever (bounded queue upstream keeps
        memory in check) unless ``max_attempts`` bounds the loop (tests).
        ``max_attempts`` is None in production.
        """
        body = _compact_json(payload, self._config.limits.max_payload_bytes)
        if body is None:
            self.stats.last_send_error = "payload too large even after compaction"
            return False
        return await self._deliver(_TELEMETRY_PATH, body, max_attempts=max_attempts)

    # ------------------------------------------------------------------ internals
    async def _post(self, path: str, body: str) -> httpx.Response:
        headers = {"Content-Type": "application/json"}
        if self._config.security.authentication_enabled:
            token = self._provider.value
            if token:
                headers["Authorization"] = f"Bearer {token}"
        return await self._client.post(path, content=body.encode("utf-8"), headers=headers)

    async def _deliver(
        self,
        path: str,
        body: str,
        *,
        max_attempts: int | None = None,
        conflict_is_success: bool = False,
    ) -> bool:
        attempt = 0
        while True:
            attempt += 1
            try:
                response = await self._post(path, body)
            except httpx.HTTPError as exc:
                self.stats.send_failures += 1
                self.stats.last_send_error = f"transport error: {exc}"
                _log.warning("%s failed (attempt %d): %s", path, attempt, exc)
                delay = self._policy.delay_for(attempt, self._random)
                if not await self._maybe_sleep_and_continue(path, delay, attempt, max_attempts):
                    return False
                continue

            status = response.status_code
            if 200 <= status < 300 or (conflict_is_success and status == 409):
                self.stats.last_send_ok = utc_now_iso()
                self.stats.last_send_error = None
                return True
            if status == 401:
                # Credentials rejected: re-read the token source. A rotated
                # token is adopted and retried immediately; an unchanged one
                # means the credential itself is bad -> CRITICAL (rate
                # limited) + back off.
                if self._provider.refresh():
                    continue
                self.stats.send_failures += 1
                self.stats.last_send_error = "HTTP 401"
                self._log_auth_rejected(path)
                delay = self._policy.delay_for(attempt, self._random)
                if not await self._maybe_sleep_and_continue(path, delay, attempt, max_attempts):
                    return False
                continue
            if status in _PERMANENT_STATUS and not (
                conflict_is_success and status == 409
            ):
                self.stats.last_send_error = f"HTTP {status}"
                _log.error("%s rejected permanently (HTTP %s): dropping the payload", path, status)
                return False
            if status >= 500 or status == 429:
                self.stats.send_failures += 1
                self.stats.last_send_error = f"HTTP {status}"
                delay = _retry_after(response) or self._policy.delay_for(attempt, self._random)
                _log.warning("%s failed (HTTP %s, attempt %d): retrying in %.1fs", path, status,
                             attempt, delay)
                if not await self._maybe_sleep_and_continue(path, delay, attempt, max_attempts):
                    return False
                continue
            # Any other 4xx is unexpected and permanent.
            self.stats.last_send_error = f"HTTP {status}"
            _log.error("%s rejected with HTTP %s: dropping the payload", path, status)
            return False

    async def _maybe_sleep_and_continue(
        self, path: str, delay: float, attempt: int, max_attempts: int | None
    ) -> bool:
        """Back off, honoring the optional attempt bound. False = give up."""
        if max_attempts is not None and attempt >= max_attempts:
            _log.warning("%s: giving up after %d attempts", path, attempt)
            return False
        await self._sleep(delay)
        return True

    def _log_auth_rejected(self, path: str) -> None:
        """CRITICAL for persistent 401s, at most once per minute."""
        now = self._clock()
        if now - self._last_auth_critical >= _AUTH_CRITICAL_INTERVAL_SECONDS:
            _log.critical(
                "%s returned 401 and the token is unchanged: credentials rejected by the"
                " gateway — check or rotate the agent credential",
                path,
                extra={"event": "auth_rejected"},
            )
            self._last_auth_critical = now


def _retry_after(response: httpx.Response) -> float | None:
    value = response.headers.get("Retry-After")
    if value is None:
        return None
    try:
        seconds = float(value)
    except ValueError:
        return None
    return seconds if seconds >= 0 else None


def _compact_json(payload: TelemetryPayload, max_bytes: int) -> str | None:
    """Serialize; when oversized, drop process lists once (gateway 413 guard)."""
    body = payload.model_dump_json()
    if len(body.encode("utf-8")) <= max_bytes:
        return body
    _log.warning(
        "payload %d exceeds %d bytes: dropping process lists to fit", payload.sequence, max_bytes
    )
    if payload.process_summary is not None:
        payload.process_summary.top_cpu = []
        payload.process_summary.top_memory = []
        body = payload.model_dump_json()
    if len(body.encode("utf-8")) > max_bytes:
        _log.error("payload %d still exceeds %d bytes: dropping it", payload.sequence, max_bytes)
        return None
    return body
