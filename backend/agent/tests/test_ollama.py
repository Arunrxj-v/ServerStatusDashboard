"""Ollama collector: read-only local API, graceful unavailability."""

import json

from app.collectors.ollama import OllamaCollector

VERSION = {"version": "0.5.7"}
TAGS = {"models": [{"name": "llama3:8b", "size": 4_700_000_000}]}
PS = {
    "models": [
        {"name": "llama3:8b", "size": 1_000_000, "size_vram": 900_000, "expires_at": "2026-12-06T18:00:00Z"}
    ]
}


class FakeResponse:
    def __init__(self, status, body):
        self.status = status
        self._body = body

    def read(self):
        return self._body


class FakeConnection:
    def __init__(self, script):
        self._script = script
        self._current = None

    def request(self, method, path, headers=None):
        self._current = self._script.pop(0)

    def getresponse(self):
        status, obj = self._current
        return FakeResponse(status, json.dumps(obj).encode())

    def close(self):
        pass


def test_ollama_inventory_parsed():
    script = [(200, VERSION), (200, TAGS), (200, PS)]
    collector = OllamaCollector(connection_factory=lambda: FakeConnection(script))
    info = collector.collect()

    assert info.available is True
    assert info.version == "0.5.7"
    assert info.models[0].name == "llama3:8b"
    assert info.models[0].size_bytes == 4_700_000_000
    assert info.loaded[0].vram_bytes == 900_000
    assert info.loaded[0].expires_at is not None
    assert info.error is None


def test_ollama_not_running_is_unremarkable():
    def refused():
        raise ConnectionRefusedError("nobody listening")

    collector = OllamaCollector(connection_factory=refused)
    info = collector.collect()
    assert info.available is False
    assert info.error is None  # explicitly not an error condition
    assert info.version is None


def test_ollama_old_version_missing_ps():
    # /api/ps returns 404 on older Ollama: available, loaded=None.
    script = [(200, VERSION), (200, TAGS), (404, {})]
    collector = OllamaCollector(connection_factory=lambda: FakeConnection(script))
    info = collector.collect()
    assert info.available is True
    assert info.loaded is None
    assert info.models is not None


def test_ollama_cache_reused_within_refresh():
    calls = {"count": 0}

    class CountingConnection(FakeConnection):
        def request(self, method, path, headers=None):
            calls["count"] += 1
            super().request(method, path, headers=headers)

    script = [(200, VERSION), (200, TAGS), (200, PS)]
    collector = OllamaCollector(
        refresh_seconds=30, connection_factory=lambda: CountingConnection(script)
    )
    collector.collect()
    collector.collect()
    assert calls["count"] == 3  # second collect hit the cache
