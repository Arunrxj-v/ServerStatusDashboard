"""Storage collector: skip list, usage, I/O priming and utilization."""

from pathlib import Path
from types import SimpleNamespace

from app.collectors.base import CollectorContext
from app.collectors.storage import StorageCollector, device_root
from app.config import LimitsSection
from conftest import FakeClock


def _part(device, mount, fstype):
    return SimpleNamespace(device=device, mountpoint=mount, fstype=fstype)


def _io(read_bytes=1000, write_bytes=500, read_count=10, write_count=5, read_time=100,
        write_time=50):
    return SimpleNamespace(
        read_bytes=read_bytes,
        write_bytes=write_bytes,
        read_count=read_count,
        write_count=write_count,
        read_time=read_time,
        write_time=write_time,
    )


def make_collector(parts, io, usage=None, read_text=None):
    return StorageCollector(
        disk_partitions=lambda: parts,
        disk_usage=lambda mount: usage or SimpleNamespace(total=100, used=50, free=50,
                                                          percent=50.0),
        disk_io_counters=lambda: io,
        read_text=read_text or (lambda path: None),
    )


def _ctx(clock):
    return CollectorContext(limits=LimitsSection(), monotonic=clock)


async def test_pseudo_filesystems_skipped_by_default():
    parts = [
        _part("/dev/sda1", "/", "ext4"),
        _part("/dev/loop0", "/snap/core/123", "squashfs"),  # snap mount
        _part("devfs", "/dev", "devfs"),  # macOS dev machine
    ]
    collector = make_collector(parts, io={})
    entries = await collector.collect(_ctx(FakeClock()))
    assert [entry.mount_point for entry in entries] == ["/"]


async def test_skip_list_is_configurable():
    parts = [_part("/dev/sda1", "/", "ext4"), _part("/dev/sdb1", "/data", "zfs")]
    collector = StorageCollector(
        skip_filesystems=["ext4"],
        disk_partitions=lambda: parts,
        disk_usage=lambda mount: SimpleNamespace(total=1, used=1, free=0, percent=100.0),
        disk_io_counters=lambda: {},
        read_text=lambda path: None,
    )
    entries = await collector.collect(_ctx(FakeClock()))
    assert [entry.mount_point for entry in entries] == ["/data"]


async def test_usage_fields():
    collector = make_collector([_part("/dev/sda1", "/", "ext4")], io={})
    entries = await collector.collect(_ctx(FakeClock()))
    entry = entries[0]
    assert entry.device == "/dev/sda1"
    assert entry.filesystem_type == "ext4"
    assert entry.total_bytes == 100
    assert entry.used_bytes == 50
    assert entry.free_bytes == 50
    assert entry.used_percent == 50.0  # primary disk-pressure metric


async def test_io_priming_then_rates_and_utilization():
    state = {"sda": _io()}
    collector = make_collector([_part("/dev/sda1", "/", "ext4")], io=state)
    ctx = _ctx(FakeClock(step=2.0))

    first = (await collector.collect(ctx))[0]
    assert first.read_bytes_per_second is None  # priming: no fabricated rates
    assert first.io_utilization_percent is None

    state["sda"] = _io(read_bytes=2000, write_bytes=1500, read_time=300, write_time=150)
    second = (await collector.collect(ctx))[0]
    assert second.read_bytes_per_second == 500.0  # (2000-1000)/2
    assert second.write_bytes_per_second == 500.0
    # (read_ms delta 200 + write_ms delta 100) / 2000ms * 100 = 15%
    assert second.io_utilization_percent == 15.0


async def test_io_utilization_clamped_to_100():
    state = {"sda": _io(read_time=0, write_time=0)}
    collector = make_collector([_part("/dev/sda1", "/", "ext4")], io=state)
    ctx = _ctx(FakeClock(step=1.0))
    await collector.collect(ctx)
    state["sda"] = _io(read_time=900, write_time=900)  # 1800 ms busy in a 1000 ms window
    entry = (await collector.collect(ctx))[0]
    assert entry.io_utilization_percent == 100.0


async def test_counters_unavailable_yields_nulls():
    collector = make_collector([_part("/dev/sda1", "/", "ext4")], io={})
    ctx = _ctx(FakeClock(step=1.0))
    entry = (await collector.collect(ctx))[0]
    assert entry.read_bytes_total is None
    assert entry.read_ops_total is None
    assert entry.io_utilization_percent is None
    assert entry.used_percent == 50.0  # usage still honest


async def test_partitions_share_device_counters():
    state = {"sda": _io()}
    parts = [_part("/dev/sda1", "/", "ext4"), _part("/dev/sda2", "/home", "ext4")]
    collector = make_collector(parts, io=state)
    ctx = _ctx(FakeClock(step=1.0))
    await collector.collect(ctx)
    state["sda"] = _io(read_bytes=1500, read_time=200, write_time=100)
    entries = await collector.collect(ctx)
    assert entries[0].read_bytes_per_second == 500.0
    assert entries[1].read_bytes_per_second == 500.0  # same physical device


async def test_device_model_and_capacity_from_sys(tmp_path):
    texts = {
        str(tmp_path / "sys" / "block" / "sda" / "device" / "model"): "Samsung SSD 970",
        str(tmp_path / "sys" / "block" / "sda" / "size"): "1953525168",
    }

    def read_text(path: Path):
        return texts.get(str(path))

    collector = StorageCollector(
        sys_block_base=str(tmp_path / "sys" / "block"),
        disk_partitions=lambda: [_part("/dev/sda1", "/", "ext4")],
        disk_usage=lambda mount: SimpleNamespace(total=1, used=1, free=0, percent=100.0),
        disk_io_counters=lambda: {"sda": _io()},
        read_text=read_text,
    )
    entry = (await collector.collect(_ctx(FakeClock())))[0]
    assert entry.model == "Samsung SSD 970"
    assert entry.device_capacity_bytes == 1953525168 * 512


def test_device_root_mapping():
    keys = {"sda", "nvme0n1", "dm-0", "disk1"}
    identity = lambda device: device  # noqa: E731
    assert device_root("/dev/sda1", keys, identity) == "sda"
    assert device_root("/dev/nvme0n1p2", keys, identity) == "nvme0n1"
    assert device_root("/dev/disk1s1", keys, identity) == "disk1"
    assert device_root("/dev/mapper/vg-root", keys, lambda device: "/dev/dm-0") == "dm-0"
    assert device_root("/dev/unknown9", keys, identity) is None
