"""Process collector — htop-style, bounded, privacy-preserving.

Collects PID, name, username, CPU%, RSS, memory%, state, thread count and
creation time. Never command lines, never environments, never arguments.

CPU% uses htop semantics (100% == one core): computed from each process's
cumulative cpu_times against a pid-keyed previous reading. The first time a
pid is seen it only primes and reports None — psutil's own cpu_percent value
cannot distinguish a priming zero from a real 0.0, so it is requested but
ignored in favor of this cache.

The FULL scan runs every ``limits.process_refresh_seconds`` (default 5) in a
worker thread (it is the one measurably slow operation) and the cached
result serves the fast tick.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable, Iterable
from typing import Any

import psutil

from app.collectors.base import CollectorContext
from app.models.telemetry import ProcessRecord, ProcessSummary

_log = logging.getLogger("homelab.agent.processes")

# Requested per the contract; cpu_percent itself is ignored (see module doc).
_PROC_FIELDS = [
    "pid",
    "name",
    "username",
    "memory_percent",
    "memory_info",
    "cpu_percent",
    "status",
    "num_threads",
    "create_time",
    "cpu_times",
]

# A pid seen less than this ago gets no cpu_percent (measured window too short).
_MIN_WALL_FOR_CPU = 0.05


def _default_process_iter() -> Iterable[Any]:
    return psutil.process_iter(_PROC_FIELDS)


class ProcessCollector:
    """Collects ProcessSummary. The process iterator is injectable for tests."""

    def __init__(self, *, process_iter: Callable[[], Iterable[Any]] = _default_process_iter):
        self._process_iter = process_iter

    async def collect(self, ctx: CollectorContext) -> ProcessSummary | None:
        now = ctx.monotonic()
        cached: ProcessSummary | None = ctx.caches.get("processes.summary")
        last_scan = ctx.caches.get("processes.scanned_at")
        if cached is not None and last_scan is not None:
            if now - last_scan < ctx.limits.process_refresh_seconds:
                return cached

        summary, denied = await asyncio.to_thread(self._scan, ctx, now)
        ctx.caches["processes.summary"] = summary
        ctx.caches["processes.scanned_at"] = now
        if denied:
            _log.debug("process scan: %d processes skipped (access denied)", denied)
        return summary

    def _scan(self, ctx: CollectorContext, now: float) -> tuple[ProcessSummary, int]:
        cpu_cache: dict[int, tuple[float, float]] = ctx.caches.setdefault(
            "processes.cpu", {}
        )
        next_cpu_cache: dict[int, tuple[float, float]] = {}
        records: list[ProcessRecord] = []
        total = 0
        denied = 0

        for process in self._process_iter():
            try:
                info = process.info or {}
                pid = info.get("pid")
                if pid is None:
                    continue

                cpu_percent: float | None = None
                cpu_times = info.get("cpu_times")
                if cpu_times:
                    cpu_total = float(sum(value for value in cpu_times if value is not None))
                    previous = cpu_cache.get(int(pid))
                    if previous is not None and now - previous[1] >= _MIN_WALL_FOR_CPU:
                        elapsed = now - previous[1]
                        cpu_percent = max(0.0, (cpu_total - previous[0]) / elapsed * 100.0)
                    next_cpu_cache[int(pid)] = (cpu_total, now)

                memory_info = info.get("memory_info")
                rss = getattr(memory_info, "rss", None)
                memory_percent = info.get("memory_percent")
                records.append(
                    ProcessRecord(
                        pid=int(pid),
                        name=info.get("name"),
                        username=info.get("username"),
                        cpu_percent=round(cpu_percent, 1) if cpu_percent is not None else None,
                        memory_rss_bytes=int(rss) if rss else None,
                        memory_percent=(
                            round(float(memory_percent), 2)
                            if memory_percent is not None
                            else None
                        ),
                        status=info.get("status"),
                        num_threads=info.get("num_threads"),
                        create_time=info.get("create_time"),
                    )
                )
                total += 1
            except psutil.AccessDenied:
                # Protected process: skip silently, but count it.
                denied += 1
                continue
            except psutil.NoSuchProcess:
                continue  # vanished between listing and reading

        # Prune dead pids so the cache stays bounded.
        ctx.caches["processes.cpu"] = next_cpu_cache

        maximum = max(1, int(ctx.limits.max_processes))
        top_cpu = _top(records, key=lambda record: record.cpu_percent, cap=maximum)
        top_memory = _top(records, key=lambda record: record.memory_rss_bytes, cap=maximum)
        return (
            ProcessSummary(
                total_processes=total,
                collected_at=ctx.utc_now(),
                top_cpu=top_cpu,
                top_memory=top_memory,
            ),
            denied,
        )


def _top(records: list[ProcessRecord], key: Callable[[ProcessRecord], Any], cap: int) -> list[
    ProcessRecord
]:
    """Sort descending by key; records whose key is None sort last. Capped."""
    return sorted(
        records,
        key=lambda record: (key(record) is not None, key(record) or 0.0),
        reverse=True,
    )[:cap]
