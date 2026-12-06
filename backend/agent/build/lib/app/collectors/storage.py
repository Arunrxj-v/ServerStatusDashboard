"""Storage collector: one entry per mounted real filesystem.

Pseudo/virtual filesystems (tmpfs, squashfs snap mounts, container overlays,
macOS devfs, ...) are skipped — the skip list is configurable via
``limits.skip_filesystems``. Usage comes from psutil.disk_usage per mount;
device I/O counters from psutil.disk_io_counters(perdisk=True) with rate
priming (first sample -> None rates, never zero). Partitions of the same
physical device share that device's counters.

``io_utilization_percent`` = (read_ms + write_ms delta) / interval_ms * 100,
clamped to 0..100, None when counters are unavailable.
"""

from __future__ import annotations

import logging
import os
import re
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any

import psutil

from app.collectors.base import CollectorContext, RateSampler
from app.config import DEFAULT_SKIP_FILESYSTEMS
from app.models.telemetry import StorageDeviceMetrics

_log = logging.getLogger("homelab.agent.storage")


def _default_disk_partitions() -> list[Any]:
    return psutil.disk_partitions(all=False)


def _default_disk_usage(mount_point: str) -> Any:
    return psutil.disk_usage(mount_point)


def _default_disk_io_counters() -> dict[str, Any]:
    return psutil.disk_io_counters(perdisk=True)


def _default_read_text(path: Path) -> str | None:
    try:
        return path.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return None


class StorageCollector:
    """Collects list[StorageDeviceMetrics]. All system access is injectable."""

    def __init__(
        self,
        *,
        skip_filesystems: Iterable[str] | None = None,
        sys_block_base: str = "/sys/block",
        disk_partitions: Callable[[], list[Any]] = _default_disk_partitions,
        disk_usage: Callable[[str], Any] = _default_disk_usage,
        disk_io_counters: Callable[[], dict[str, Any]] = _default_disk_io_counters,
        read_text: Callable[[Path], str | None] = _default_read_text,
        realpath: Callable[[str], str] = os.path.realpath,
    ) -> None:
        self._skip = set(skip_filesystems) if skip_filesystems is not None else set(
            DEFAULT_SKIP_FILESYSTEMS
        )
        self._sys_block = Path(sys_block_base)
        self._disk_partitions = disk_partitions
        self._disk_usage = disk_usage
        self._disk_io_counters = disk_io_counters
        self._read_text = read_text
        self._realpath = realpath
        self._model_cache: dict[str, str | None] = {}
        self._capacity_cache: dict[str, int | None] = {}

    async def collect(self, ctx: CollectorContext) -> list[StorageDeviceMetrics]:
        partitions = _call(self._disk_partitions, "disk_partitions") or []
        io_counters = _call(self._disk_io_counters, "disk_io_counters") or {}

        roots = sorted(
            {
                root
                for part in partitions
                if (root := device_root(part.device, io_counters, self._realpath)) is not None
            }
        )
        sampler: RateSampler = ctx.caches.setdefault(
            "storage.sampler", RateSampler(ctx.monotonic)
        )
        counters_by_key: dict[str, int] = {}
        for root in roots:
            counters = io_counters.get(root)
            if counters is None:
                continue
            counters_by_key[f"{root}:read_bytes"] = int(getattr(counters, "read_bytes", 0) or 0)
            counters_by_key[f"{root}:write_bytes"] = int(getattr(counters, "write_bytes", 0) or 0)
            counters_by_key[f"{root}:read_ms"] = int(getattr(counters, "read_time", 0) or 0)
            counters_by_key[f"{root}:write_ms"] = int(getattr(counters, "write_time", 0) or 0)
        sample = sampler.sample(counters_by_key)

        entries: list[StorageDeviceMetrics] = []
        for part in partitions:
            if part.fstype in self._skip:
                continue
            root = device_root(part.device, io_counters, self._realpath)
            usage = _usage(self._disk_usage, part.mountpoint)
            counters = io_counters.get(root)
            read_rate = write_rate = utilization = None
            if sample is not None and root is not None:
                read_rate = sample.rates.get(f"{root}:read_bytes")
                write_rate = sample.rates.get(f"{root}:write_bytes")
                read_ms = sample.rates.get(f"{root}:read_ms")
                write_ms = sample.rates.get(f"{root}:write_ms")
                utilization = _io_utilization(read_ms, write_ms)
            entries.append(
                StorageDeviceMetrics(
                    device=part.device,
                    model=self._device_model(root),
                    mount_point=part.mountpoint,
                    filesystem_type=part.fstype,
                    device_capacity_bytes=self._device_capacity(root),
                    total_bytes=_usage_value(usage, "total"),
                    used_bytes=_usage_value(usage, "used"),
                    free_bytes=_usage_value(usage, "free"),
                    used_percent=(
                        round(float(usage.percent), 1)
                        if usage is not None and getattr(usage, "percent", None) is not None
                        else None
                    ),
                    read_bytes_total=_counter(counters, "read_bytes") if counters else None,
                    write_bytes_total=_counter(counters, "write_bytes") if counters else None,
                    read_ops_total=_counter(counters, "read_count") if counters else None,
                    write_ops_total=_counter(counters, "write_count") if counters else None,
                    read_bytes_per_second=round(read_rate, 1) if read_rate is not None else None,
                    write_bytes_per_second=round(write_rate, 1) if write_rate is not None else None,
                    io_utilization_percent=utilization,
                )
            )
        return entries

    def _device_model(self, root: str | None) -> str | None:
        if not root:
            return None
        if root not in self._model_cache:
            model = self._read_text(self._sys_block / root / "device" / "model")
            if not model:
                model = self._read_text(self._sys_block / root / "model")
            self._model_cache[root] = model or None
        return self._model_cache[root]

    def _device_capacity(self, root: str | None) -> int | None:
        if not root:
            return None
        if root not in self._capacity_cache:
            capacity: int | None = None
            raw = self._read_text(self._sys_block / root / "size")
            if raw is not None:
                try:
                    capacity = int(raw) * 512  # /sys/block/<dev>/size is in 512B sectors
                except ValueError:
                    capacity = None
            self._capacity_cache[root] = capacity
        return self._capacity_cache[root]


def device_root(
    device: str, counter_keys: set[str] | dict[str, Any], realpath: Callable[[str], str]
) -> str | None:
    """Map a partition device path to its disk_io_counters key.

    /dev/sda1       -> "sda"
    /dev/nvme0n1p2  -> "nvme0n1"   (trailing "p<digits>" partition suffix)
    /dev/disk1s1    -> "disk1"      (iterative digit stripping)
    /dev/mapper/x   -> resolved via realpath to /dev/dm-N
    """
    try:
        name = os.path.basename(realpath(device))
    except OSError:
        return None
    if not name:
        return None
    keys = counter_keys if isinstance(counter_keys, set) else set(counter_keys)
    current = name
    for _ in range(4):
        if current in keys:
            return current
        stripped = re.sub(r"p\d+$", "", current)  # nvme0n1p2 -> nvme0n1
        if stripped == current:
            stripped = re.sub(r"s\d+$", "", current)  # Apple disk1s1 -> disk1
        if stripped == current:
            stripped = re.sub(r"\d+$", "", current)  # sda1 -> sda
        if stripped == current:
            break
        current = stripped
    return None


def _io_utilization(read_ms_rate: float | None, write_ms_rate: float | None) -> float | None:
    """(read_ms + write_ms delta)/interval_ms*100, clamped to 0..100.

    Rates are per-second milliseconds, so percent = ms_per_second / 10.
    None when either counter is unavailable or was reset this window.
    """
    if read_ms_rate is None or write_ms_rate is None:
        return None
    return round(min(100.0, max(0.0, (read_ms_rate + write_ms_rate) / 10.0)), 1)


def _usage(disk_usage: Callable[[str], Any], mount_point: str) -> Any | None:
    try:
        return disk_usage(mount_point)
    except (OSError, RuntimeError) as exc:
        _log.debug("disk_usage failed for %s: %s", mount_point, exc)
        return None


def _usage_value(usage: Any, attribute: str) -> int | None:
    value = getattr(usage, attribute, None) if usage is not None else None
    return int(value) if value else None


def _counter(counters: Any, attribute: str) -> int | None:
    value = getattr(counters, attribute, None)
    return int(value) if value else None


def _call(function: Callable, label: str) -> Any | None:
    try:
        return function()
    except Exception as exc:  # noqa: BLE001 - field-level honesty
        _log.warning("%s failed: %s", label, exc)
        return None
