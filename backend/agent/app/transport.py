"""HTTP transport to the gateway (httpx.AsyncClient wrapper).

Endpoints: POST /api/v1/agents/register, /api/v1/agents/heartbeat,
/api/v1/telemetry — all authenticated with a short-lived access token obtained
by :class:`app.auth.AuthManager` from the agent's client credential.

- TLS verification follows config and is never disabled in code.
- Retryable failures (network errors, 5xx, 429) back off exponentially with
  jitter (config retry.*: base 1s, max 60s, multiplier 2, jitter 0.25).
- 401: exactly one forced refresh + immediate retry. A second 401 (or an
  auth exchange rejection) is handled as an auth failure: CRITICAL at most
  once per minute and the normal backoff, while the credential file is
  re-read so an operator rotation recovers without a restart.
- Permanent rejections (403 NODE_MISMATCH, 409 duplicate, 413 too large,
  415 schema, 422 validation) drop the payload.
- No method here ever raises into the scheduler, and no credential, token or
  authorization header is ever logged.
"""

from __future__ import annotations

import asyncio
import logging
import random
import time
from collections.abc import Awaitable, Callable

import httpx

from app.auth import (
    AuthManager,
    AuthRejected,
    AuthUnavailable,
    CredentialsMissing,
)
from app.config import AgentConfig
from app.models.telemetry import HeartbeatPayload, RegistrationPayload, TelemetryPayload
from app.retry import RetryPolicy, retry_after_seconds
from app.timeutil import utc_now_iso

_log = logging.getLogger("homelab.agent.transport")

_REGISTER_PATH = "/api/v1/agents/register"
_HEARTBEAT_PATH = "/api/v1/agents/heartbeat"
_TELEMETRY_PATH = "/api/v1/telemetry"

# Retrying these can never succeed: the gateway rejected this payload.
_PERMANENT_STATUS = frozenset({400, 403, 409, 413, 415, 422})

_AUTH_CRITICAL_INTERVAL_SECONDS = 60.0

__all__ = ["GatewayTransport", "RetryPolicy", "TransportStats"]


class TransportStats:
    """Self-reported send health (mirrored into the payload health section)."""

    def __init__(self) -> None:
        self.send_failures = 0
        self.last_send_ok: str | None = None
        self.last_send_error: str | None = None
        self.auth_state = "unknown"  # ok | rejected | unavailable | unknown


class GatewayTransport:
    """Async HTTP client for the three agent routes. Never raises to callers."""

    def __init__(
        self,
        config: AgentConfig,
        *,
        client: httpx.AsyncClient | None = None,
        policy: RetryPolicy | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        clock: Callable[[], float] = time.monotonic,
        wall_clock: Callable[[], float] = time.time,
        random_: Callable[[float, float], float] = random.uniform,
    ) -> None:
        self._config = config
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
        self._auth = (
            AuthManager(
                config,
                self._client,
                policy=self._policy,
                sleep=sleep,
                wall_clock=wall_clock,
                random_=random_,
                stats=self.stats,
            )
            if config.security.authentication_enabled
            else None
        )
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
        """POST /api/v1/agents/heartbeat: one auth-recovery retry, no backoff loop."""
        body = payload.model_dump_json()
        for attempt in (1, 2):
            try:
                response = await self._post(_HEARTBEAT_PATH, body)
            except (AuthRejected, CredentialsMissing, AuthUnavailable):
                return False
            except httpx.HTTPError as exc:
                _log.debug("heartbeat failed: %s", exc)
                return False
            if 200 <= response.status_code < 300:
                return True
            if response.status_code == 401 and self._auth is not None and attempt == 1:
                try:
                    await self._auth.handle_unauthorized()
                except (AuthRejected, CredentialsMissing, AuthUnavailable):
                    return False
                continue
            _log.debug("heartbeat rejected: HTTP %s", response.status_code)
            return False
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
        if self._auth is not None:
            token = await self._auth.get_access_token()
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
        refreshed = False
        while True:
            attempt += 1
            try:
                response = await self._post(path, body)
            except (AuthRejected, CredentialsMissing):
                self.stats.send_failures += 1
                self.stats.last_send_error = "credentials rejected"
                self.stats.auth_state = "rejected"
                self._log_auth_rejected(path)
                delay = self._policy.delay_for(attempt, self._random)
                if not await self._maybe_sleep_and_continue(path, delay, attempt, max_attempts):
                    return False
                continue
            except AuthUnavailable as exc:
                self.stats.send_failures += 1
                self.stats.last_send_error = "authentication temporarily unavailable"
                _log.warning(
                    "%s authentication temporarily unavailable (attempt %d): %s",
                    path,
                    attempt,
                    exc,
                )
                delay = self._policy.delay_for(attempt, self._random)
                if not await self._maybe_sleep_and_continue(path, delay, attempt, max_attempts):
                    return False
                continue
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
            if status == 401 and self._auth is not None:
                if refreshed:
                    self.stats.send_failures += 1
                    self.stats.last_send_error = "HTTP 401 after token refresh"
                    self.stats.auth_state = "rejected"
                    self._log_auth_rejected(path)
                    delay = self._policy.delay_for(attempt, self._random)
                    if not await self._maybe_sleep_and_continue(path, delay, attempt, max_attempts):
                        return False
                    continue
                try:
                    await self._auth.handle_unauthorized()
                except (AuthRejected, CredentialsMissing):
                    self.stats.send_failures += 1
                    self.stats.last_send_error = "credentials rejected"
                    self._log_auth_rejected(path)
                    delay = self._policy.delay_for(attempt, self._random)
                    if not await self._maybe_sleep_and_continue(path, delay, attempt, max_attempts):
                        return False
                    continue
                except AuthUnavailable as exc:
                    self.stats.send_failures += 1
                    self.stats.last_send_error = "authentication temporarily unavailable"
                    _log.warning("%s token refresh failed: %s", path, exc)
                    delay = self._policy.delay_for(attempt, self._random)
                    if not await self._maybe_sleep_and_continue(path, delay, attempt, max_attempts):
                        return False
                    continue
                refreshed = True
                continue  # retry the same body immediately with the new token
            if status in _PERMANENT_STATUS and not (
                conflict_is_success and status == 409
            ):
                self.stats.last_send_error = f"HTTP {status}"
                _log.error("%s rejected permanently (HTTP %s): dropping the payload", path, status)
                return False
            if status >= 500 or status == 429:
                self.stats.send_failures += 1
                self.stats.last_send_error = f"HTTP {status}"
                delay = retry_after_seconds(response) or self._policy.delay_for(
                    attempt, self._random
                )
                _log.warning(
                    "%s failed (HTTP %s, attempt %d): retrying in %.1fs",
                    path,
                    status,
                    attempt,
                    delay,
                )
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
        """CRITICAL for persistent auth failures, at most once per minute."""
        now = self._clock()
        if now - self._last_auth_critical >= _AUTH_CRITICAL_INTERVAL_SECONDS:
            _log.critical(
                "%s: the gateway rejected the agent credential; telemetry cannot be sent."
                " Rotate the credential (the agent re-reads its credentials file) or"
                " check the gateway.",
                path,
                extra={"event": "auth_rejected"},
            )
            self._last_auth_critical = now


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
