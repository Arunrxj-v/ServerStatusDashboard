"""HTTP transport to the FastAPI gateway.

Authentication (per spec security section):
- Bearer credential per node, plus
- HMAC-SHA256 signed requests: X-HL-Timestamp / X-HL-Nonce / X-HL-Signature
  over the SHA-256 body digest. The gateway uses the timestamp window and
  nonce for replay protection. All of this rides inside TLS.

Error mapping:
- 401/403            -> AuthenticationError  (fatal; stop retrying)
- 4xx contract error -> GatewayError          (permanent; drop the payload)
- 5xx / 429 / transport failure -> GatewayUnavailable (retry with backoff)
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import secrets
import time

import httpx

from app.config import AgentConfig

_log = logging.getLogger("homelab.agent.transport")


class GatewayError(Exception):
    """Base class for gateway communication errors."""


class AuthenticationError(GatewayError):
    """Credentials were rejected. Retrying cannot fix this."""


class GatewayUnavailable(GatewayError):
    """The gateway could not be reached or answered with a retryable error."""


def json_bytes(payload: dict) -> bytes:
    return json.dumps(payload, separators=(",", ":")).encode("utf-8")


class GatewayClient:
    def __init__(self, config: AgentConfig, transport: httpx.BaseTransport | None = None) -> None:
        self._config = config
        self._client = httpx.Client(
            base_url=config.gateway.url,
            timeout=config.gateway.timeout_seconds,
            verify=config.security.verify_tls,
            transport=transport,
        )

    def close(self) -> None:
        self._client.close()

    def _headers(self, body: bytes) -> dict[str, str]:
        headers = {
            "Content-Type": "application/json",
            "X-HL-Node": self._config.agent.node_id or "",
        }
        token = self._config.security.token
        if self._config.security.authentication_enabled and token:
            headers["Authorization"] = f"Bearer {token}"
            timestamp = str(int(time.time()))
            nonce = secrets.token_hex(8)
            body_digest = hashlib.sha256(body).hexdigest()
            message = f"{timestamp}.{nonce}.{body_digest}".encode()
            signature = hmac.new(token.encode("utf-8"), message, hashlib.sha256).hexdigest()
            headers["X-HL-Timestamp"] = timestamp
            headers["X-HL-Nonce"] = nonce
            headers["X-HL-Signature"] = signature
        return headers

    def _post(self, path: str, body: bytes) -> httpx.Response:
        try:
            return self._client.post(path, content=body, headers=self._headers(body))
        except httpx.TransportError as exc:
            raise GatewayUnavailable(f"transport error: {exc}") from exc
        except httpx.HTTPError as exc:
            raise GatewayUnavailable(f"http error: {exc}") from exc

    def register(self, registration: dict) -> None:
        response = self._post("/api/v1/agents/register", json_bytes(registration))
        if response.status_code in (200, 201, 409):
            return
        if response.status_code in (401, 403):
            raise AuthenticationError(f"registration rejected: HTTP {response.status_code}")
        if response.status_code >= 500 or response.status_code == 429:
            raise GatewayUnavailable(f"registration failed: HTTP {response.status_code}")
        raise GatewayError(f"registration rejected: HTTP {response.status_code}")

    def send_telemetry(self, body: bytes) -> None:
        response = self._post("/api/v1/telemetry", body)
        if response.status_code in (200, 201, 202):
            return
        if response.status_code in (401, 403):
            raise AuthenticationError(f"telemetry rejected: HTTP {response.status_code}")
        if response.status_code >= 500 or response.status_code == 429:
            raise GatewayUnavailable(f"telemetry failed: HTTP {response.status_code}")
        raise GatewayError(f"telemetry rejected: HTTP {response.status_code}")

    def heartbeat(self, payload: dict) -> None:
        response = self._post("/api/v1/agents/heartbeat", json_bytes(payload))
        if response.status_code in (200, 201, 202):
            return
        if response.status_code in (401, 403):
            raise AuthenticationError(f"heartbeat rejected: HTTP {response.status_code}")
        raise GatewayUnavailable(f"heartbeat failed: HTTP {response.status_code}")

    def report_status(self, payload: dict) -> None:
        self._post("/api/v1/agents/status", json_bytes(payload))
