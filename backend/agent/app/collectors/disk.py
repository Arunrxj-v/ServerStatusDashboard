"""Disk / filesystem collector.

One StorageDeviceMetrics entry per mounted (non-pseudo) filesystem with:
- usage from psutil.disk_usage,
- device-level model/capacity from /sys/block/<dev>,
- device-level I/O counters, throughput and busy% from psutil.disk_io_counters
  deltas (first sample after startup reports None speeds, never zero).

Partitions of the same physical device share that device's I/O counters.
"""

from __future__ import annotations

import logging
import os
import re
import time
from pathlib import Path

import psutil

from app.models.telemetry import StorageDeviceMetrics

_log = logging.getLogger("homelab.agent.disk")

_SKIPPED_FILESYSTEMS = {
    "tmpfs", "devtmpfs", "proc", "sysfs", "cgroup", "cgroup2", "squashfs",
    "squashfuse", "iso9660", "overlay", "overlayfs", "ramfs", "efivarfs",
    "devpts", "mqueue", "shm", "autofs", "tracefs", "debugfs", "fuse.sshfs",
    "nsfs", "pstore", "binder", "bpf", "configfs", "securityfs", "fdescfs",
}


def device_root(device: str, counter_keys: set[str]) -> str | None:
    """Map a partition device path to its disk_io_counters key.

    /dev/sda1      -> "sda"
    /dev/nvme0n1p2 -> "nvme0n1"   (trailing "p<digits>" partition suffix)
    /dev/mapper/x  -> resolved via realpath to /dev/dm-N
    """
    try:
        real = os.path.realpath(device)
    except OSError:
        return None
    name = os.path.basename(real)
    if not name:
        return None
    current = name
    for _ in range(4):
        if current in counter_keys:
            return current
        stripped = re.sub(r"p\d+$", "", current)
        if stripped == current:
            stripped = re.sub(r"\d+$", "", current)
        if stripped == current:
            break
        current = stripped
    return None


class DiskCollector:
    def __init__(self, sys_block_base: str = "/sys/block") -> None:
        self._sys_block = Path(sys_block_base)
        self._io_baseline: dict[str, psutil._common.sdiskio] = {}  # type: ignore[name-mangled]
        self._io_at: float | None = None
        self._model_cache: dict[str, str | None] = {}
        self._capacity_cache: dict[str, int | None] = {}

    def collect(self) -> list[StorageDeviceMetrics]:
        try:
            partitions = psutil.disk_partitions(all=False)
        except Exception as exc:  # noqa: BLE001
            _log.warning("disk_partitions failed: %s", exc)
            partitions = []

        try:
            io_counters = psutil.disk_io_counters(perdisk=True) or {}
        except Exception as exc:  # noqa: BLE001
            _log.warning("disk_io_counters failed: %s", exc)
            io_counters = {}

        now = time.monotonic()
        elapsed = (now - self._io_at) if self._io_at is not None else None

        per_root: dict[str, tuple[float | None, float | None, float | None]] = {}
        for root, counters in io_counters.items():
            per_root[root] = self._io_derived(counters, self._io_baseline.get(root), elapsed)

        self._io_baseline = dict(io_counters)
        self._io_at = now

        entries: list[StorageDeviceMetrics] = []
        for part in partitions:
            if part.fstype in _SKIPPED_FILESYSTEMS:
                continue
            usage = None
            try:
                usage = psutil.disk_usage(part.mountpoint)
            except (OSError, RuntimeError) as exc:
                _log.debug("disk_usage failed for %s: %s", part.mountpoint, exc)

            root = device_root(part.device, set(io_counters.keys()))
            read_bps = write_bps = util = None
            if root is not None:
                read_bps, write_bps, util = per_root.get(root, (None, None, None))
                counters = io_counters.get(root)
            else:
                counters = None

            usage_fields: dict[str, object] = {}
            if usage is not None:
                usage_fields = {
                    "total_bytes": int(getattr(usage, "total", 0) or 0) or None,
                    "used_bytes": int(getattr(usage, "used", 0) or 0) or None,
                    "free_bytes": int(getattr(usage, "free", 0) or 0) or None,
                    "used_percent": round(float(usage.percent), 1),
                }

            io_fields: dict[str, object] = {}
            if counters is not None:
                io_fields = {
                    "read_bytes_total": int(getattr(counters, "read_bytes", 0) or 0) or None,
                    "write_bytes_total": int(getattr(counters, "write_bytes", 0) or 0) or None,
                    "read_ops_total": int(getattr(counters, "read_count", 0) or 0) or None,
                    "write_ops_total": int(getattr(counters, "write_count", 0) or 0) or None,
                }

            entries.append(
                StorageDeviceMetrics(
                    device=part.device,
                    model=self._device_model(root),
                    mount_point=part.mountpoint,
                    filesystem_type=part.fstype,
                    device_capacity_bytes=self._device_capacity(root),
                    total_bytes=usage_fields.get("total_bytes"),
                    used_bytes=usage_fields.get("used_bytes"),
                    free_bytes=usage_fields.get("free_bytes"),
                    used_percent=usage_fields.get("used_percent"),
                    read_bytes_total=io_fields.get("read_bytes_total"),
                    write_bytes_total=io_fields.get("write_bytes_total"),
                    read_ops_total=io_fields.get("read_ops_total"),
                    write_ops_total=io_fields.get("write_ops_total"),
                    read_bytes_per_second=round(read_bps, 1) if read_bps is not None else None,
                    write_bytes_per_second=round(write_bps, 1) if write_bps is not None else None,
                    io_utilization_percent=round(util, 1) if util is not None else None,
                )
            )
        return entries

    def _io_derived(
        self, counters: object, baseline: object | None, elapsed: float | None
    ) -> tuple[float | None, float | None, float | None]:
        """Throughput (B/s) and busy% for one device from counter deltas."""
        if baseline is None or elapsed is None or elapsed <= 0:
            return None, None, None

        read_delta = max(
            0, int(getattr(counters, "read_bytes", 0) or 0) - int(getattr(baseline, "read_bytes", 0) or 0)
        )
        write_delta = max(
            0, int(getattr(counters, "write_bytes", 0) or 0) - int(getattr(baseline, "write_bytes", 0) or 0)
        )
        read_bps = read_delta / elapsed
        write_bps = write_delta / elapsed

        busy_now = getattr(counters, "busy_time", None)
        busy_old = getattr(baseline, "busy_time", None)
        if busy_now is not None and busy_old is not None:
            busy_ms = max(0.0, float(busy_now) - float(busy_old))
        else:
            rt = getattr(counters, "read_time", 0) or 0
            wt = getattr(counters, "write_time", 0) or 0
            rt_old = getattr(baseline, "read_time", 0) or 0
            wt_old = getattr(baseline, "write_time", 0) or 0
            busy_ms = max(0.0, (float(rt) - float(rt_old)) + (float(wt) - float(wt_old)))
        util = min(100.0, busy_ms / (elapsed * 1000.0) * 100.0)
        return read_bps, write_bps, util

    def _device_model(self, root: str | None) -> str | None:
        if not root:
            return None
        if root in self._model_cache:
            return self._model_cache[root]
        model: str | None = None
        for candidate in (self._sys_block / root / "device" / "model", self._sys_block / root / "model"):
            try:
                text = candidate.read_text(encoding="utf-8", errors="replace").strip()
                if text:
                    model = text
                    break
            except OSError:
                continue
        self._model_cache[root] = model
        return model

    def _device_capacity(self, root: str | None) -> int | None:
        if not root:
            return None
        if root in self._capacity_cache:
            return self._capacity_cache[root]
        capacity: int | None = None
        try:
            sectors = int((self._sys_block / root / "size").read_text().strip())
            capacity = sectors * 512
        except (OSError, ValueError):
            capacity = None
        self._capacity_cache[root] = capacity
        return capacity
