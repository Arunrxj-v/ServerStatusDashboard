"""Ollama collector — optional application-level metrics, read-only.

Talks to Ollama's local HTTP API (127.0.0.1:11434) with short timeouts.
Only GET endpoints are used: /api/version, /api/tags, /api/ps.

Ollama not installed or not running is reported as available=False with a
null error — an unremarkable state, never an alert condition and never a
collector failure.
"""

from __future__ import annotations

import http.client
import json
import logging
import time
from collections.abc import Callable
from typing import Any

from app.models.telemetry import OllamaInfo, OllamaLoadedModel, OllamaModelInfo

_log = logging.getLogger("homelab.agent.ollama")


class OllamaCollector:
    def __init__(
        self,
        host: str = "127.0.0.1",
        port: int = 11434,
        timeout_seconds: float = 2.0,
        refresh_seconds: float = 10.0,
        connection_factory: Callable[[], http.client.HTTPConnection] | None = None,
    ) -> None:
        self._host = host
        self._port = port
        self._timeout = timeout_seconds
        self._refresh = max(1.0, float(refresh_seconds))
        self._factory = connection_factory
        self._cache: OllamaInfo | None = None
        self._cache_at = 0.0

    def collect(self) -> OllamaInfo:
        now = time.monotonic()
        if self._cache is not None and (now - self._cache_at) < self._refresh:
            return self._cache
        result = self._collect_now()
        self._cache = result
        self._cache_at = now
        return result

    def _collect_now(self) -> OllamaInfo:
        version = self._request_json("/api/version")
        tags = self._request_json("/api/tags")
        ps = self._request_json("/api/ps")

        if not isinstance(tags, dict):
            # Not installed, not running, or too old: unremarkable, no error.
            return OllamaInfo(available=False)

        models: list[OllamaModelInfo] | None = None
        if isinstance(tags.get("models"), list):
            models = [
                OllamaModelInfo(
                    name=str(m.get("name") or m.get("model") or "unknown"),
                    size_bytes=m.get("size"),
                )
                for m in tags["models"]
                if isinstance(m, dict)
            ]

        loaded: list[OllamaLoadedModel] | None = None
        if isinstance(ps, dict) and isinstance(ps.get("models"), list):
            loaded = [
                OllamaLoadedModel(
                    name=str(m.get("name") or m.get("model") or "unknown"),
                    size_bytes=m.get("size"),
                    vram_bytes=m.get("size_vram"),
                    expires_at=m.get("expires_at"),
                )
                for m in ps["models"]
                if isinstance(m, dict)
            ]

        engine_version = version.get("version") if isinstance(version, dict) else None
        return OllamaInfo(available=True, version=engine_version, models=models, loaded=loaded)

    def _request_json(self, path: str) -> Any | None:
        try:
            connection: http.client.HTTPConnection = (
                self._factory()
                if self._factory
                else http.client.HTTPConnection(self._host, self._port, timeout=self._timeout)
            )
        except OSError as exc:
            _log.debug("ollama connection failed: %s", exc)
            return None
        try:
            connection.request("GET", path, headers={"Accept": "application/json"})
            response = connection.getresponse()
            raw = response.read()
            if response.status != 200:
                return None
            return json.loads(raw)
        except (OSError, ValueError, http.client.HTTPException) as exc:
            _log.debug("ollama request %s failed: %s", path, exc)
            return None
        finally:
            try:
                connection.close()
            except OSError:
                pass
