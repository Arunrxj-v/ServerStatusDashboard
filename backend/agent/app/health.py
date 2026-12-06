"""Local health endpoint (localhost only) for diagnostics and monitoring checks.

GET /health returns a JSON snapshot of agent state. It never exposes
credentials or detailed process data.
"""

from __future__ import annotations

import json
import logging
import threading
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

_log = logging.getLogger("homelab.agent.health")


class _HealthHandler(BaseHTTPRequestHandler):
    provider: Callable[[], dict] = lambda: {}  # type: ignore[assignment]

    def do_GET(self) -> None:  # noqa: N802 - http.server API
        if self.path != "/health":
            self.send_response(404)
            self.end_headers()
            return
        try:
            body = json.dumps(self.provider()).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except Exception as exc:  # noqa: BLE001 - never crash the server thread
            _log.warning("health handler failed: %s", exc)
            self.send_response(500)
            self.end_headers()

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        _log.debug("health request: %s", format % args)


class HealthEndpoint:
    def __init__(self, bind: str, port: int, provider: Callable[[], dict]) -> None:
        self._bind = bind
        self._port = port
        self._provider = provider
        self._httpd: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        handler = type("BoundHealthHandler", (_HealthHandler,), {"provider": staticmethod(self._provider)})
        self._httpd = ThreadingHTTPServer((self._bind, self._port), handler)
        self._httpd.daemon_threads = True
        self._thread = threading.Thread(target=self._httpd.serve_forever, name="health", daemon=True)
        self._thread.start()
        _log.info("health endpoint listening on http://%s:%s/health", self._bind, self._port)

    def stop(self) -> None:
        if self._httpd is not None:
            self._httpd.shutdown()
            self._httpd.server_close()
            self._httpd = None
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None
