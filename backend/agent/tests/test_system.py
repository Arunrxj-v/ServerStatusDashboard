"""System info: os-release parsing, uptime, reboot flag."""

import time

from app.collectors import system as system_mod
from app.collectors.system import SystemInfoCollector

OS_RELEASE = """
NAME="Ubuntu"
VERSION="22.04.5 LTS (Jammy Jellyfish)"
ID=ubuntu
PRETTY_NAME="Ubuntu 22.04.5 LTS"
VERSION_ID="22.04"
"""


def test_os_release_parsed(monkeypatch, tmp_path):
    os_release = tmp_path / "os-release"
    os_release.write_text(OS_RELEASE)
    reboot_flag = tmp_path / "reboot-required"
    reboot_flag.write_text("")
    monkeypatch.setattr(system_mod.psutil, "boot_time", lambda: time.time() - 7200)

    info = SystemInfoCollector(
        hostname="hp-laptop",
        os_release_path=str(os_release),
        reboot_required_path=str(reboot_flag),
    ).collect()

    assert info.hostname == "hp-laptop"
    assert info.distribution == "Ubuntu 22.04.5 LTS"
    assert info.distribution_version == "22.04"
    assert info.kernel  # platform.release() always yields something
    assert 7190 <= info.uptime_seconds <= 7210
    assert info.reboot_required is True


def test_reboot_flag_absent(monkeypatch, tmp_path):
    monkeypatch.setattr(system_mod.psutil, "boot_time", lambda: time.time())
    info = SystemInfoCollector(
        hostname="home-server",
        os_release_path=str(tmp_path / "missing"),
        reboot_required_path=str(tmp_path / "missing"),
    ).collect()
    assert info.distribution is None
    assert info.reboot_required is False
    assert info.uptime_seconds is not None and info.uptime_seconds >= 0
