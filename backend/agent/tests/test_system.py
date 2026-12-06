"""System collector: os-release, reboot-required semantics, uptime, users."""

import time

from app.collectors.base import CollectorContext
from app.collectors.system import SystemInfoCollector


def make_collector(tmp_path, hostname="home-server", os_release=None, reboot_flag=None):
    os_release_path = tmp_path / "os-release"
    if os_release is not None:
        os_release_path.write_text(os_release, encoding="utf-8")
    reboot_path = tmp_path / "reboot-required"
    if reboot_flag is not None:
        reboot_path.write_text("", encoding="utf-8")
    return SystemInfoCollector(
        hostname,
        os_release_path=os_release_path,
        reboot_required_path=reboot_path,
        boot_time=lambda: time.time() - 3600,
        users=lambda: ["u1", "u2"],
    )


async def test_distribution_from_os_release(tmp_path):
    collector = make_collector(
        tmp_path,
        os_release='PRETTY_NAME="Ubuntu 24.04.1 LTS"\nVERSION_ID="24.04"\n',
    )
    info = await collector.collect(CollectorContext())
    assert info.distribution == "Ubuntu 24.04.1 LTS"
    assert info.distribution_version == "24.04"


async def test_distribution_none_without_os_release(tmp_path):
    collector = make_collector(tmp_path)  # macOS / non-Linux: file absent
    info = await collector.collect(CollectorContext())
    assert info.distribution is None
    assert info.distribution_version is None


async def test_identity_and_uptime(tmp_path):
    collector = make_collector(tmp_path, hostname="hp-laptop")
    info = await collector.collect(CollectorContext())
    assert info.hostname == "hp-laptop"  # config override wins
    assert info.kernel  # platform.release()
    assert info.architecture  # platform.machine()
    assert 3599 <= info.uptime_seconds <= 3601
    assert info.boot_time is not None
    assert info.logged_in_users == 2


async def test_reboot_required_true_when_flag_file_exists(tmp_path):
    collector = make_collector(tmp_path, reboot_flag=True)
    info = await collector.collect(CollectorContext())
    assert info.reboot_required is True


async def test_reboot_required_false_when_flag_absent_but_parent_exists(tmp_path):
    collector = make_collector(tmp_path)  # flag file absent, tmp_path exists
    info = await collector.collect(CollectorContext())
    assert info.reboot_required is False


async def test_reboot_required_none_when_path_unevaluable(tmp_path):
    collector = SystemInfoCollector(
        "home-server",
        os_release_path=tmp_path / "os-release",
        reboot_required_path=tmp_path / "missing-dir" / "reboot-required",
        boot_time=lambda: time.time(),
        users=lambda: [],
    )
    info = await collector.collect(CollectorContext())
    assert info.reboot_required is None
