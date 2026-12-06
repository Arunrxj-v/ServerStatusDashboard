"""Retry policy with exponential backoff and jitter, plus a bounded payload queue.

The queue guarantees that a gateway outage can never consume unbounded
memory: when full, the oldest payload is dropped and counted.
"""

from __future__ import annotations

import random
from collections import deque
from dataclasses import dataclass


@dataclass(frozen=True)
class RetryPolicy:
    base_delay_seconds: float = 1.0
    max_delay_seconds: float = 60.0
    multiplier: float = 2.0
    jitter_fraction: float = 0.25

    def delay_for(self, attempt: int) -> float:
        """Delay before the next attempt (1-based). Exponential, capped, jittered."""
        attempt = max(1, int(attempt))
        raw = self.base_delay_seconds * (self.multiplier ** (attempt - 1))
        raw = min(raw, self.max_delay_seconds)
        if self.jitter_fraction <= 0.0 or raw <= 0.0:
            return raw
        jitter = random.uniform(0.0, raw * self.jitter_fraction)
        return min(raw + jitter, self.max_delay_seconds)


class BoundedPayloadQueue:
    """FIFO queue of (sequence, serialized_payload) with a hard upper bound."""

    def __init__(self, max_pending: int = 300) -> None:
        self._queue: deque[tuple[int, bytes]] = deque(maxlen=max(1, int(max_pending)))
        self.dropped = 0

    def push(self, sequence: int, body: bytes) -> None:
        if len(self._queue) >= (self._queue.maxlen or 0):
            self.dropped += 1  # oldest item silently evicted by deque
        self._queue.append((sequence, body))

    def pop_oldest(self) -> tuple[int, bytes] | None:
        if not self._queue:
            return None
        return self._queue.popleft()

    def __len__(self) -> int:
        return len(self._queue)
