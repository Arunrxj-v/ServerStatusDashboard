"""Retry policy shared by the transport and the token manager.

Kept in its own module so authentication code does not depend on the HTTP
transport module (avoiding an import cycle).
"""

from __future__ import annotations

import random
from collections.abc import Callable
from dataclasses import dataclass

import httpx


@dataclass(frozen=True)
class RetryPolicy:
    """Exponential backoff with jitter: delay = base * multiplier^(n-1), capped."""

    base_delay_seconds: float = 1.0
    max_delay_seconds: float = 60.0
    multiplier: float = 2.0
    jitter_fraction: float = 0.25

    def delay_for(
        self, attempt: int, random_: Callable[[float, float], float] = random.uniform
    ) -> float:
        """Delay before the next attempt (1-based), jittered and capped."""
        raw = min(
            self.base_delay_seconds * (self.multiplier ** (max(1, attempt) - 1)),
            self.max_delay_seconds,
        )
        if self.jitter_fraction <= 0.0 or raw <= 0.0:
            return raw
        return min(raw + random_(0.0, raw * self.jitter_fraction), self.max_delay_seconds)


def retry_after_seconds(response: httpx.Response) -> float | None:
    """Parse a Retry-After header (seconds form only); None when absent/invalid."""
    value = response.headers.get("Retry-After")
    if value is None:
        return None
    try:
        seconds = float(value)
    except ValueError:
        return None
    return seconds if seconds >= 0 else None
