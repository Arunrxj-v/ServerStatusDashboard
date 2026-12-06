"""Operating-system metrics: hostname, distribution, kernel, uptime, users."""

from __future__ import annotations

import logging
import platform
import time
from pathlib import Path

import psutil

from app.models.telemetry import SystemInfo

_log = logging.getLogger("homelab.agent.system")


class SystemInfoCollector:
    def __init__(
        self,
        hostname: str,
        os_release_path: str = "/etc/os-release",
        reboot_required_path: str = "/var/run/reboot-required",
    ) -> None:
        self._hostname = hostname
        self._os_release_path = Path(os_release_path)
        self._reboot_required_path = Path(reboot_required_path)
        self._distribution, self._distribution_version = self._read_os_release()
        self._kernel = platform.release() or None
        self._architecture = platform.machine() or None

    def _read_os_release(self) -> tuple[str | None, str | None]:
        pretty_name: str | None = None
        version_id: str | None = None
        try:
            for line in self._os_release_path.read_text(
                encoding="utf-8", errors="replace"
            ).splitlines():
                if "=" not in line:
                    continue
                key, _, value = line.partition("=")
                value = value.strip().strip('"').strip("'")
                if key == "PRETTY_NAME" and value:
                    pretty_name = value
                elif key == "VERSION_ID" and value:
                    version_id = value
        except OSError:
            return None, None
        return pretty_name, version_id

    def collect(self) -> SystemInfo:
        boot_time: float | None = None
        uptime_seconds: int | None = None
        try:
            boot_time = float(psutil.boot_time())
            uptime_seconds = max(0, int(time.time() - boot_time))
        except Exception as exc:  # noqa: BLE001
            _log.debug("boot_time unavailable: %s", exc)

        logged_in_users: int | None = None
        try:
            logged_in_users = len(psutil.users())
        except Exception as exc:  # noqa: BLE001
            _log.debug("users unavailable: %s", exc)

        try:
            reboot_required = self._reboot_required_path.exists()
        except OSError:
            reboot_required = None

        return SystemInfo(
            hostname=self._hostname,
            distribution=self._distribution,
            distribution_version=self._distribution_version,
            kernel=self._kernel,
            architecture=self._architecture,
            uptime_seconds=uptime_seconds,
            boot_time=boot_time,
            logged_in_users=logged_in_users,
            reboot_required=reboot_required,
        )


def static_system_info(hostname: str) -> SystemInfo:
    """One-shot snapshot used for gateway registration."""
    return SystemInfoCollector(hostname).collect()
