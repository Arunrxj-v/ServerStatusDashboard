"""Memory and swap collector.

``used = total - available`` (the htop "used", not free-based) and
``used_percent = (total - available) / total`` are the primary memory-pressure
metrics per the telemetry contract. ``cached``/``buffers`` are absent on some
platforms and reported as None there. ``swap_percent`` is None when the
machine has no swap at all.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Any

import psutil

from app.collectors.base import CollectorContext
from app.models.telemetry import MemoryMetrics

_log = logging.getLogger("homelab.agent.memory")


def _default_virtual_memory() -> Any:
    return psutil.virtual_memory()


def _default_swap_memory() -> Any:
    return psutil.swap_memory()


class MemoryCollector:
    """Collects MemoryMetrics. All psutil access is injectable for tests."""

    def __init__(
        self,
        *,
        virtual_memory: Callable[[], Any] = _default_virtual_memory,
        swap_memory: Callable[[], Any] = _default_swap_memory,
    ) -> None:
        self._virtual_memory = virtual_memory
        self._swap_memory = swap_memory

    async def collect(self, ctx: CollectorContext) -> MemoryMetrics:
        vm = _call(self._virtual_memory, "virtual_memory")
        sw = _call(self._swap_memory, "swap_memory")
        if vm is None:
            return MemoryMetrics(**_swap(sw))
        return MemoryMetrics(**_main(vm), **_swap(sw))


def _main(vm: Any) -> dict[str, Any]:
    total = _bytes(vm, "total")
    available = _bytes(vm, "available")
    used = total - available if total is not None and available is not None else None
    used_percent = (
        round((total - available) / total * 100.0, 1)
        if total is not None and available is not None and total > 0
        else None
    )
    return {
        "total_bytes": total,
        "used_bytes": used,
        "available_bytes": available,
        "free_bytes": _bytes(vm, "free"),
        # Not exposed by all platforms (absent on macOS) -> None.
        "cached_bytes": _bytes(vm, "cached"),
        "buffers_bytes": _bytes(vm, "buffers"),
        "used_percent": used_percent,
    }


def _swap(sw: Any) -> dict[str, Any]:
    swap_total = _bytes(sw, "total")
    swap_percent = getattr(sw, "percent", None)
    return {
        "swap_total_bytes": swap_total,
        "swap_used_bytes": _bytes(sw, "used"),
        # No swap on the machine -> None, never a fabricated 0.0%.
        "swap_percent": (
            round(float(swap_percent), 1)
            if swap_percent is not None and swap_total
            else None
        ),
    }


def _bytes(source: Any, attribute: str) -> int | None:
    value = getattr(source, attribute, None)
    return int(value) if value else None


def _call(function: Callable[[], Any], label: str) -> Any | None:
    try:
        return function()
    except Exception as exc:  # noqa: BLE001 - field-level honesty
        _log.warning("%s failed: %s", label, exc)
        return None
