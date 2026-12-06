"""Shared collector plumbing: the collection context and rate sampling.

Every collector is a small class exposing ``async def collect(ctx)`` that
returns a model from ``app.models.telemetry``. All hardware/kernel access is
isolated behind tiny injectable reader functions (module-level defaults,
constructor-injectable) so each collector is unit-testable on a development
machine without real Linux hardware.

Honesty policy: whatever cannot be read is reported as ``None`` — never 0,
never fabricated. The :class:`RateSampler` exists to enforce the hardest
case: rates are never computed from an unknown or zero baseline; the first
sample after startup only primes.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from app.config import LimitsSection
from app.timeutil import utc_now_iso

MonotonicClock = Callable[[], float]
UtcNow = Callable[[], str]


@dataclass
class CollectorContext:
    """Per-run context handed to every collector on each tick.

    The scheduler builds ONE context at startup and reuses it across ticks:
    ``caches`` therefore carries cross-tick state (rate baselines, process
    cpu-times caches), keyed by collector name. ``cpu_temperature`` is set
    by the scheduler from the temperature collector's best CPU reading before
    the CPU collector runs, so the CPU collector never re-reads sensors.

    Clock functions are injectable so tests can drive monotonic time.
    """

    limits: LimitsSection = field(default_factory=LimitsSection)
    monotonic: MonotonicClock = time.monotonic
    utc_now: UtcNow = utc_now_iso
    caches: dict[str, Any] = field(default_factory=dict)
    cpu_temperature: float | None = None


@dataclass(frozen=True)
class RateSample:
    """One sampling window's result.

    ``rates`` maps counter name to per-second rate; a counter that reset
    (device re-attach, counter wrap) maps to None for this window and is
    re-primed for the next one.
    """

    rates: dict[str, float | None]
    elapsed_seconds: float


class RateSampler:
    """Turns cumulative counter readings into per-second rates.

    Priming semantics: the FIRST call records the baseline and returns None.
    Subsequent calls return the delta divided by the monotonic elapsed time.
    A counter whose value decreased (reset/wrap) yields None — never a
    negative or fabricated rate — and is re-primed.
    """

    def __init__(self, clock: MonotonicClock) -> None:
        self._clock = clock
        self._baseline: dict[str, float] | None = None
        self._baseline_at: float | None = None

    def sample(self, counters: Mapping[str, float | int | None]) -> RateSample | None:
        """Record one reading; None while priming, rates afterwards."""
        current = {name: float(value) for name, value in counters.items() if value is not None}
        now = self._clock()

        if self._baseline is None or self._baseline_at is None:
            self._baseline, self._baseline_at = current, now
            return None

        elapsed = now - self._baseline_at
        if elapsed <= 0:
            self._baseline, self._baseline_at = current, now
            return None

        # Compute rates against the OLD baseline before replacing it.
        rates: dict[str, float | None] = {}
        for name, value in current.items():
            previous = self._baseline.get(name)
            if previous is None or value < previous:
                rates[name] = None  # new counter or reset: prime, do not guess
            else:
                rates[name] = (value - previous) / elapsed
        self._baseline, self._baseline_at = current, now
        return RateSample(rates=rates, elapsed_seconds=elapsed)
