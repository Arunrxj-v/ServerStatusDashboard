"""Minimal sd_notify(3) support for systemd integration.

Only sends messages when systemd provides NOTIFY_SOCKET (Type=notify
services, or any service with WatchdogSec configured). Safe no-op
everywhere else, including development machines.
"""

from __future__ import annotations

import logging
import os
import socket

_log = logging.getLogger("homelab.agent.sdnotify")


def sd_notify(message: str) -> None:
    notify_socket = os.environ.get("NOTIFY_SOCKET")
    if not notify_socket:
        return
    address = notify_socket
    if address.startswith("@"):  # abstract namespace socket
        address = "\0" + address[1:]
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sock:
            sock.connect(address)
            sock.sendall(message.encode("utf-8"))
    except OSError as exc:
        # Never let watchdog plumbing crash the agent.
        _log.debug("sd_notify failed: %s", exc)


def notify_ready() -> None:
    sd_notify("READY=1")


def watchdog_ping() -> None:
    sd_notify("WATCHDOG=1")


def notify_stopping() -> None:
    sd_notify("STOPPING=1")
