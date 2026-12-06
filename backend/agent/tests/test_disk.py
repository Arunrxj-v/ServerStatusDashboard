"""Disk collection: partition filtering, device mapping, usage, I/O deltas."""

import time
from collections import namedtuple

from app.collectors import disk as disk_mod
from app.collectors.disk import DiskCollector, device_root

Partition = namedtuple("Partition", "device mountpoint fstype opts")
DiskUsage = namedtuple("DiskUsage", "total used free percent")
DiskIO = namedtuple("DiskIO", "read_count write_count read_bytes write_bytes read_time write_time busy_time")


def test_device_root_mapping():
    keys = {"sda", "nvme0n1", "dm-0"}
    assert device_root("/dev/sda1", keys) == "sda"
    assert device_root("/dev/nvme0n1p2", keys) == "nvme0n1"
    assert device_root("/dev/nvme0n1", keys) == "nvme0n1"
    assert device_root("/dev/sda", keys) == "sda"
    assert device_root("/dev/unknown9", keys) is None


def test_device_root_resolves_mapper_via_realpath(monkeypatch):
    monkeypatch.setattr(disk_mod.os.path, "realpath", lambda p: "/dev/dm-0")
    assert device_root("/dev/mapper/vg--ubuntu--lv", {"dm-0"}) == "dm-0"


def _configure(monkeypatch, tmp_path, partitions, io_current, io_baseline, io_at):
    monkeypatch.setattr(disk_mod.psutil, "disk_partitions", lambda all=False: partitions)
    monkeypatch.setattr(
        disk_mod.psutil, "disk_usage", lambda mount: DiskUsage(1000, 400, 600, 40.0)
    )
    monkeypatch.setattr(disk_mod.psutil, "disk_io_counters", lambda perdisk=False: io_current)
    collector = DiskCollector(sys_block_base=str(tmp_path / "sys" / "block"))
    collector._io_baseline = io_baseline
    collector._io_at = io_at
    return collector


def test_disk_entry_shape_and_speeds(monkeypatch, tmp_path):
    (tmp_path / "sys" / "block" / "sda").mkdir(parents=True)
    (tmp_path / "sys" / "block" / "sda" / "model").write_text("Samsung SSD 860")
    (tmp_path / "sys" / "block" / "sda" / "size").write_text("1953525168")

    old = DiskIO(100, 50, 10_000, 5_000, 1_000, 500, 1_500)
    new = DiskIO(200, 100, 11_000, 6_000, 2_000, 1_500, 3_500)
    collector = _configure(
        monkeypatch,
        tmp_path,
        [Partition("/dev/sda1", "/", "ext4", "rw")],
        {"sda": new},
        {"sda": old},
        time.monotonic() - 2.0,
    )

    entries = collector.collect()
    assert len(entries) == 1
    entry = entries[0]
    assert entry.device == "/dev/sda1"
    assert entry.mount_point == "/"
    assert entry.filesystem_type == "ext4"
    assert entry.model == "Samsung SSD 860"
    assert entry.device_capacity_bytes == 1953525168 * 512
    assert entry.total_bytes == 1000
    assert entry.used_percent == 40.0
    assert entry.read_bytes_total == 11_000
    assert entry.write_bytes_total == 6_000
    # 1000 bytes read over 2 seconds -> 500 B/s
    assert entry.read_bytes_per_second == 500.0
    assert entry.write_bytes_per_second == 500.0
    # busy_time delta 2000 ms over 2000 ms -> 100%
    assert entry.io_utilization_percent == 100.0


def test_first_sample_has_no_speeds(monkeypatch, tmp_path):
    new = DiskIO(1, 1, 10, 10, 1, 1, 1)
    collector = _configure(
        monkeypatch,
        tmp_path,
        [Partition("/dev/sda1", "/", "ext4", "rw")],
        {"sda": new},
        {},
        None,
    )
    entry = collector.collect()[0]
    assert entry.read_bytes_per_second is None
    assert entry.io_utilization_percent is None


def test_pseudo_filesystems_skipped(monkeypatch, tmp_path):
    partitions = [
        Partition("/dev/sda1", "/", "ext4", "rw"),
        Partition("overlay", "/var/lib/docker/overlay2/x", "overlay", "rw"),
        Partition("tmpfs", "/run", "tmpfs", "rw"),
    ]
    collector = _configure(monkeypatch, tmp_path, partitions, {}, {}, time.monotonic())
    entries = collector.collect()
    assert [e.mount_point for e in entries] == ["/"]


def test_unreadable_mount_keeps_entry(monkeypatch, tmp_path):
    def failing_usage(mount):
        raise OSError("permission denied")

    monkeypatch.setattr(disk_mod.psutil, "disk_partitions", lambda all=False: [
        Partition("/dev/sda1", "/restricted", "ext4", "rw")
    ])
    monkeypatch.setattr(disk_mod.psutil, "disk_usage", failing_usage)
    monkeypatch.setattr(disk_mod.psutil, "disk_io_counters", lambda perdisk=False: {})
    collector = DiskCollector(sys_block_base=str(tmp_path))
    entry = collector.collect()[0]
    assert entry.total_bytes is None
    assert entry.used_percent is None
    assert entry.mount_point == "/restricted"


def test_nvme_partition_maps_to_device(monkeypatch, tmp_path):
    collector = _configure(
        monkeypatch,
        tmp_path,
        [Partition("/dev/nvme0n1p2", "/", "ext4", "rw")],
        {"nvme0n1": DiskIO(1, 1, 1, 1, 1, 1, 1)},
        {},
        None,
    )
    entry = collector.collect()[0]
    assert entry.read_bytes_total == 1
