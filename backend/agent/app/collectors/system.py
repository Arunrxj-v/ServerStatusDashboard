"""Operating-system identity: hostname, distribution, kernel, uptime, users.

``hostname`` is the config-resolved value ("auto" -> machine hostname,
resolved once at startup). Distribution comes from /etc/os-release where
readable (None elsewhere, e.g. macOS). ``reboot_required`` is True when the
Ubuntu flag file /var/run/reboot-required exists, False when the flag file
is absent but its parent directory is (the check ran and found nothing), and
None when the path cannot be evaluated at all.
"""

from __future__ import annotations

import logging
import platform
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import psutil

from app.collectors.base import CollectorContext
from app.models.telemetry import SystemInfo

_log = logging.getLogger("homelab.agent.system")


def _default_boot_time() -> float:
    return float(psutil.boot_time())


def _default_users() -> list[Any]:
    return psutil.users()


class SystemInfoCollector:
    """Collects SystemInfo. All system access is injectable for tests."""

    def __init__(
        self,
        hostname: str,
        *,
        os_release_path: str | Path = "/etc/os-release",
        reboot_required_path: str | Path = "/var/run/reboot-required",
        boot_time: Callable[[], float] = _default_boot_time,
        users: Callable[[], list[Any]] = _default_users,
    ) -> None:
        self._hostname = hostname
        self._os_release_path = Path(os_release_path)
        self._reboot_required_path = Path(reboot_required_path)
        self._boot_time = boot_time
        self._users = users
        self._distribution, self._distribution_version = self._read_os_release()
        self._kernel = platform.release() or None
        self._architecture = platform.machine() or None

    async def collect(self, ctx: CollectorContext) -> SystemInfo:
        boot_time: float | None = None
        uptime_seconds: int | None = None
        try:
            boot_time = float(self._boot_time())
            uptime_seconds = max(0, int(time.time() - boot_time))
        except Exception as exc:  # noqa: BLE001
            _log.debug("boot_time unavailable: %s", exc)

        logged_in_users: int | None = None
        try:
            logged_in_users = len(self._users())
        except Exception as exc:  # noqa: BLE001
            _log.debug("users unavailable: %s", exc)

        return SystemInfo(
            hostname=self._hostname,
            distribution=self._distribution,
            distribution_version=self._distribution_version,
            kernel=self._kernel,
            architecture=self._architecture,
            uptime_seconds=uptime_seconds,
            boot_time=boot_time,
            logged_in_users=logged_in_users,
            reboot_required=self._reboot_required(),
        )

    def _read_os_release(self) -> tuple[str | None, str | None]:
        try:
            text = self._os_release_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return None, None
        pretty_name: str | None = None
        version_id: str | None = None
        for line in text.splitlines():
            if "=" not in line:
                continue
            key, _, value = line.partition("=")
            value = value.strip().strip('"').strip("'")
            if key == "PRETTY_NAME" and value:
                pretty_name = value
            elif key == "VERSION_ID" and value:
                version_id = value
        return pretty_name, version_id

    def _reboot_required(self) -> bool | None:
        """True when the flag file exists; None when the path is unevaluable."""
        try:
            if self._reboot_required_path.exists():
                return True
            # The check ran and found no flag: genuinely no reboot required.
            if self._reboot_required_path.parent.exists():
                return False
        except OSError:
            pass
        return None
