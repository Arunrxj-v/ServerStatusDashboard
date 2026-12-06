"""Network collector: per-interface counters, addresses, and derived throughput.

Speeds come from counter deltas over the elapsed monotonic time. The first
sample after startup has no baseline and reports None speeds — never zero.
The Tailscale interface is identified by name or by a CGNAT (100.64.0.0/10)
address and flagged separately, but it still counts toward the totals.
"""

from __future__ import annotations

import ipaddress
import logging
import socket
import time
from typing import Any

import psutil

from app.models.telemetry import NetworkInterfaceMetrics, NetworkMetrics

_log = logging.getLogger("homelab.agent.network")

_CGNAT = ipaddress.ip_network("100.64.0.0/10")
_LOOPBACK_NAMES = ("lo", "lo0")


def _is_tailscale(name: str, ipv4_addresses: list[str]) -> bool:
    if name == "tailscale0":
        return True
    for address in ipv4_addresses:
        try:
            if ipaddress.ip_address(address) in _CGNAT:
                return True
        except ValueError:
            continue
    return False


class NetworkCollector:
    def __init__(self) -> None:
        self._baseline: dict[str, Any] = {}
        self._baseline_at: float | None = None

    def collect(self) -> NetworkMetrics:
        try:
            counters = psutil.net_io_counters(pernic=True) or {}
        except Exception as exc:  # noqa: BLE001
            _log.warning("net_io_counters failed: %s", exc)
            counters = {}
        try:
            addresses = psutil.net_if_addrs() or {}
        except Exception as exc:  # noqa: BLE001
            _log.warning("net_if_addrs failed: %s", exc)
            addresses = {}
        try:
            stats = psutil.net_if_stats() or {}
        except Exception as exc:  # noqa: BLE001
            _log.warning("net_if_stats failed: %s", exc)
            stats = {}

        now = time.monotonic()
        elapsed = (now - self._baseline_at) if self._baseline_at is not None else None

        interfaces: list[NetworkInterfaceMetrics] = []
        total_rx = total_tx = 0
        total_rx_bps: float | None = None
        total_tx_bps: float | None = None
        have_bps_sample = False

        af_inet = getattr(socket, "AF_INET", None)
        af_inet6 = getattr(socket, "AF_INET6", None)

        for name, counters_item in counters.items():
            prev = self._baseline.get(name)
            rx_bps = tx_bps = None
            if prev is not None and elapsed is not None and elapsed > 0:
                rx_bps = max(0, int(counters_item.bytes_recv) - int(prev.bytes_recv)) / elapsed
                tx_bps = max(0, int(counters_item.bytes_sent) - int(prev.bytes_sent)) / elapsed

            ipv4: list[str] = []
            ipv6: list[str] = []
            for entry in addresses.get(name, []):
                family = getattr(entry, "family", None)
                if family == af_inet:
                    ipv4.append(entry.address)
                elif family == af_inet6:
                    # Strip the interface scope suffix for link-local addresses.
                    ipv6.append(str(entry.address).split("%", 1)[0])

            is_loopback = name in _LOOPBACK_NAMES or any(a.startswith("127.") for a in ipv4)
            is_tailscale = (not is_loopback) and _is_tailscale(name, ipv4)
            stat = stats.get(name)
            status_up = bool(getattr(stat, "isup")) if stat is not None else None

            interfaces.append(
                NetworkInterfaceMetrics(
                    name=name,
                    is_loopback=is_loopback,
                    is_tailscale=is_tailscale,
                    status_up=status_up,
                    ipv4_addresses=ipv4 or None,
                    ipv6_addresses=ipv6 or None,
                    rx_bytes=int(getattr(counters_item, "bytes_recv", 0) or 0) or None,
                    tx_bytes=int(getattr(counters_item, "bytes_sent", 0) or 0) or None,
                    rx_bytes_per_second=round(rx_bps, 1) if rx_bps is not None else None,
                    tx_bytes_per_second=round(tx_bps, 1) if tx_bps is not None else None,
                    packets_rx=int(getattr(counters_item, "packets_recv", 0) or 0) or None,
                    packets_tx=int(getattr(counters_item, "packets_sent", 0) or 0) or None,
                    errors_rx=int(getattr(counters_item, "errin", 0) or 0) or None,
                    errors_tx=int(getattr(counters_item, "errout", 0) or 0) or None,
                    drops_rx=int(getattr(counters_item, "dropin", 0) or 0) or None,
                    drops_tx=int(getattr(counters_item, "dropout", 0) or 0) or None,
                )
            )

            if not is_loopback:
                total_rx += int(getattr(counters_item, "bytes_recv", 0) or 0)
                total_tx += int(getattr(counters_item, "bytes_sent", 0) or 0)
                if rx_bps is not None:
                    have_bps_sample = True
                    total_rx_bps = (total_rx_bps or 0.0) + rx_bps
                    total_tx_bps = (total_tx_bps or 0.0) + tx_bps

        self._baseline = dict(counters)
        self._baseline_at = now

        if not have_bps_sample:
            total_rx_bps = total_tx_bps = None

        return NetworkMetrics(
            rx_bytes_total=total_rx or None,
            tx_bytes_total=total_tx or None,
            rx_bytes_per_second=round(total_rx_bps, 1) if total_rx_bps is not None else None,
            tx_bytes_per_second=round(total_tx_bps, 1) if total_tx_bps is not None else None,
            interfaces=interfaces,
        )
