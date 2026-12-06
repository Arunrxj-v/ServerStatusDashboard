"""Memory and swap collector.

used_percent is derived from available memory: (total - available) / total.
That is the primary memory-pressure metric, rather than total minus free,
which overstates pressure by ignoring reclaimable cache.
"""

from __future__ import annotations

import logging

import psutil

from app.models.telemetry import MemoryMetrics

_log = logging.getLogger("homelab.agent.memory")


class MemoryCollector:
    def collect(self) -> MemoryMetrics:
        vm = psutil.virtual_memory()
        sw = psutil.swap_memory()

        total = int(getattr(vm, "total", 0) or 0)
        available = int(getattr(vm, "available", 0) or 0)
        used_percent = round((total - available) / total * 100.0, 1) if total > 0 else None

        swap_total = int(getattr(sw, "total", 0) or 0)
        swap_percent = getattr(sw, "percent", None)
        swap_ok = swap_percent is not None and swap_total > 0

        return MemoryMetrics(
            total_bytes=total or None,
            used_bytes=int(getattr(vm, "used", 0) or 0) or None,
            available_bytes=available or None,
            free_bytes=int(getattr(vm, "free", 0) or 0) or None,
            cached_bytes=int(getattr(vm, "cached", 0) or 0) or None,
            buffers_bytes=int(getattr(vm, "buffers", 0) or 0) or None,
            used_percent=used_percent,
            swap_total_bytes=swap_total or None,
            swap_used_bytes=int(getattr(sw, "used", 0) or 0) or None,
            swap_percent=round(float(swap_percent), 1) if swap_ok else None,
        )
