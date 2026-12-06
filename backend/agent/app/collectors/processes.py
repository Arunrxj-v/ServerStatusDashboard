"""Process collector — htop-style, bounded, privacy-preserving.

Collects PID, name, username, CPU%, RSS, memory%, state, thread count and
creation time. Never collects command lines, environment variables or any
other process secrets.

CPU% per process is computed from cpu_times deltas against the previous
pass (htop semantics: 100% == one core, multi-threaded processes can exceed
it). The first pass has no baseline and reports None.

The list is refreshed every refresh_seconds and reused between refreshes
with an explicit collected_at timestamp, so the gateway can tell that the
records were captured at an earlier moment.
"""

from __future__ import annotations

import logging
import time
from typing import Any

import psutil

from app.models.telemetry import ProcessRecord, ProcessSummary
from app.timeutil import utc_now_iso

_log = logging.getLogger("homelab.agent.processes")

_PROC_FIELDS = [
    "pid",
    "name",
    "username",
    "memory_info",
    "memory_percent",
    "status",
    "num_threads",
    "create_time",
    "cpu_times",
]

_MIN_WALL_FOR_CPU = 0.05


class ProcessCollector:
    def __init__(self, max_processes: int = 30, refresh_seconds: float = 5.0) -> None:
        self._max = max(1, int(max_processes))
        self._refresh = max(1.0, float(refresh_seconds))
        self._last_cpu: dict[int, tuple[float, float]] = {}
        self._last_summary: ProcessSummary | None = None
        self._last_collect_at = 0.0

    def collect(self) -> ProcessSummary | None:
        now = time.monotonic()
        if self._last_summary is not None and (now - self._last_collect_at) < self._refresh:
            return self._last_summary

        records: list[ProcessRecord] = []
        total = 0
        next_cpu: dict[int, tuple[float, float]] = {}

        try:
            iterator: Any = psutil.process_iter(_PROC_FIELDS)
        except Exception as exc:  # noqa: BLE001
            _log.warning("process_iter failed: %s", exc)
            return self._last_summary

        for proc in iterator:
            try:
                info = proc.info or {}
            except Exception:  # noqa: BLE001 - a vanished or protected process is skipped
                continue
            pid = info.get("pid")
            if pid is None:
                continue
            total += 1

            cpu_percent: float | None = None
            cpu_times = info.get("cpu_times")
            if cpu_times:
                cpu_total = float(sum(t for t in cpu_times if t is not None))
                prev = self._last_cpu.get(pid)
                if prev is not None:
                    wall = now - prev[1]
                    if wall >= _MIN_WALL_FOR_CPU:
                        cpu_percent = max(0.0, (cpu_total - prev[0]) / wall * 100.0)
                next_cpu[pid] = (cpu_total, now)

            memory_info = info.get("memory_info")
            rss = int(getattr(memory_info, "rss", 0) or 0) or None
            memory_percent = info.get("memory_percent")

            records.append(
                ProcessRecord(
                    pid=int(pid),
                    name=info.get("name"),
                    username=info.get("username"),
                    cpu_percent=round(cpu_percent, 1) if cpu_percent is not None else None,
                    memory_rss_bytes=rss,
                    memory_percent=round(memory_percent, 2) if memory_percent is not None else None,
                    status=info.get("status"),
                    num_threads=info.get("num_threads"),
                    create_time=info.get("create_time"),
                )
            )

        # Prune PIDs that no longer exist to keep memory bounded.
        self._last_cpu = next_cpu

        top_cpu = sorted(
            records,
            key=lambda r: r.cpu_percent if r.cpu_percent is not None else float("-inf"),
            reverse=True,
        )[: self._max]
        top_memory = sorted(
            records,
            key=lambda r: r.memory_percent if r.memory_percent is not None else float("-inf"),
            reverse=True,
        )[: self._max]

        summary = ProcessSummary(
            total_processes=total,
            collected_at=utc_now_iso(),
            top_cpu=top_cpu,
            top_memory=top_memory,
        )
        self._last_summary = summary
        self._last_collect_at = now
        return summary
