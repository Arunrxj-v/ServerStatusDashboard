"""In-process async token buckets (ADR-013: no Redis, single gateway process).

Buckets are keyed by the caller (per source address for unauthenticated auth
routes, per credential everywhere else). 429 responses carry ``Retry-After``.
"""

from __future__ import annotations

import asyncio
import math
import time
from dataclasses import dataclass

_IDLE_SWEEP_BUCKETS = 8192  # sweep the map once it grows past this many keys
_IDLE_SECONDS = 180.0  # drop buckets untouched for 3 minutes


@dataclass(frozen=True)
class RateLimitResult:
    allowed: bool
    retry_after_s: int


class RateLimiter:
    """Token bucket: capacity = per-minute limit, refill = per_minute/60 per second."""

    def __init__(self) -> None:
        self._buckets: dict[str, tuple[float, float]] = {}  # key -> (tokens, last_refill)
        self._lock = asyncio.Lock()

    async def check(self, key: str, per_minute: int) -> RateLimitResult:
        capacity = float(per_minute)
        refill_per_s = per_minute / 60.0
        async with self._lock:
            now = time.monotonic()
            tokens, last = self._buckets.get(key, (capacity, now))
            tokens = min(capacity, tokens + (now - last) * refill_per_s)
            if tokens >= 1.0:
                tokens -= 1.0
                allowed = True
                retry_after = 0
            else:
                allowed = False
                retry_after = max(1, math.ceil((1.0 - tokens) / refill_per_s))
            self._buckets[key] = (tokens, now)
            if len(self._buckets) > _IDLE_SWEEP_BUCKETS:
                self._sweep(now)
        return RateLimitResult(allowed=allowed, retry_after_s=retry_after)

    def _sweep(self, now: float) -> None:
        stale = [k for k, (_, last) in self._buckets.items() if now - last > _IDLE_SECONDS]
        for key in stale:
            del self._buckets[key]
