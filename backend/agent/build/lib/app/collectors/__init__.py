"""Metric collectors.

Each collector is a small class exposing ``async def collect(ctx)`` returning
a model from ``app.models.telemetry``, with all hardware/kernel access behind
injectable reader functions (unit-testable without real Linux hardware).

This package intentionally performs NO eager imports: ``app.collectors.docker``
and ``app.collectors.ollama`` are optional modules owned by another agent and
are looked up lazily by module name from the scheduler. Collectors import
models (and only models plus shared plumbing) — never transport.
"""

from app.collectors.base import CollectorContext, RateSample, RateSampler

__all__ = ["CollectorContext", "RateSample", "RateSampler"]
