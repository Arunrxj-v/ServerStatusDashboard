"""Time helpers: ISO-8601 UTC timestamps and clock-step detection."""

from __future__ import annotations

import time
from datetime import datetime, timezone


def utc_now_iso() -> str:
    """Current UTC time as an ISO-8601 string with a trailing Z, second precision."""
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


class ClockMonitor:
    """Detects wall-clock steps (NTP corrections, suspend/resume, manual changes).

    Compares the progression of wall-clock time against the monotonic clock.
    A divergence beyond ``max_drift_seconds`` indicates the wall clock jumped,
    which matters for telemetry timestamps and replay-protection windows.
    """

    def __init__(self, max_drift_seconds: float = 5.0) -> None:
        self._max_drift = max_drift_seconds
        self._last_wall = time.time()
        self._last_mono = time.monotonic()
        self._ok: bool | None = None

    def check(self) -> bool | None:
        wall = time.time()
        mono = time.monotonic()
        expected = self._last_wall + (mono - self._last_mono)
        drift = abs(wall - expected)
        self._last_wall = wall
        self._last_mono = mono
        self._ok = drift <= self._max_drift
        return self._ok

    @property
    def synchronized(self) -> bool | None:
        return self._ok
