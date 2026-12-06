"""Network collector: per-interface counters, addresses, and throughput.

Throughput comes from cumulative-counter deltas over the monotonic elapsed
time (via the shared RateSampler): the first sample after startup has no
baseline and reports None rates — never zero.

``is_tailscale`` is true for interfaces named ``tailscale*`` or carrying a
CGNAT address in 100.64.0.0/10. Totals aggregate all non-loopback interfaces
(the Tailscale interface counts).
"""

from __future__ import annotations

import ipaddress
import logging
import socket
from collections.abc import Callable
from typing import Any

import psutil

from app.collectors.base import CollectorContext, RateSampler
from app.models.telemetry import NetworkInterfaceMetrics, NetworkMetrics

_log = logging.getLogger("homelab.agent.network")

_CGNAT = ipaddress.ip_network("100.64.0.0/10")
_LOOPBACK_NAMES = ("lo", "lo0")


def _default_net_io_counters() -> dict[str, Any]:
    return psutil.net_io_counters(pernic=True)


def _default_net_if_addrs() -> dict[str, list[Any]]:
    return psutil.net_if_addrs()


def _default_net_if_stats() -> dict[str, Any]:
    return psutil.net_if_stats()


class NetworkCollector:
    """Collects NetworkMetrics. All psutil access is injectable for tests."""

    def __init__(
        self,
        *,
        net_io_counters: Callable[[], dict[str, Any]] = _default_net_io_counters,
        net_if_addrs: Callable[[], dict[str, list[Any]]] = _default_net_if_addrs,
        net_if_stats: Callable[[], dict[str, Any]] = _default_net_if_stats,
    ) -> None:
        self._net_io_counters = net_io_counters
        self._net_if_addrs = net_if_addrs
        self._net_if_stats = net_if_stats

    async def collect(self, ctx: CollectorContext) -> NetworkMetrics:
        counters = _call(self._net_io_counters, "net_io_counters") or {}
        addresses = _call(self._net_if_addrs, "net_if_addrs") or {}
        stats = _call(self._net_if_stats, "net_if_stats") or {}

        sampler: RateSampler = ctx.caches.setdefault(
            "network.sampler", RateSampler(ctx.monotonic)
        )
        sample = sampler.sample(
            {
                f"{name}:rx": int(getattr(item, "bytes_recv", 0) or 0)
                for name, item in counters.items()
            }
            | {
                f"{name}:tx": int(getattr(item, "bytes_sent", 0) or 0)
                for name, item in counters.items()
            }
        )

        af_inet = getattr(socket, "AF_INET", None)
        af_inet6 = getattr(socket, "AF_INET6", None)

        interfaces: list[NetworkInterfaceMetrics] = []
        total_rx = total_tx = 0
        total_rx_rate = 0.0
        total_tx_rate = 0.0
        have_rate_sample = False

        for name, item in counters.items():
            ipv4, ipv6 = _addresses(addresses.get(name, []), af_inet, af_inet6)
            is_loopback = _is_loopback(name, ipv4, ipv6)
            rx_rate = tx_rate = None
            if sample is not None:
                rx_rate = sample.rates.get(f"{name}:rx")
                tx_rate = sample.rates.get(f"{name}:tx")

            stat = stats.get(name)
            status_up = bool(getattr(stat, "isup", False)) if stat is not None else None

            interfaces.append(
                NetworkInterfaceMetrics(
                    name=name,
                    is_loopback=is_loopback,
                    is_tailscale=(not is_loopback) and _is_tailscale(name, ipv4),
                    status_up=status_up,
                    ipv4_addresses=ipv4 or None,
                    ipv6_addresses=ipv6 or None,
                    rx_bytes=_int(item, "bytes_recv"),
                    tx_bytes=_int(item, "bytes_sent"),
                    rx_bytes_per_second=round(rx_rate, 1) if rx_rate is not None else None,
                    tx_bytes_per_second=round(tx_rate, 1) if tx_rate is not None else None,
                    packets_rx=_int(item, "packets_recv"),
                    packets_tx=_int(item, "packets_sent"),
                    errors_rx=_int(item, "errin"),
                    errors_tx=_int(item, "errout"),
                    drops_rx=_int(item, "dropin"),
                    drops_tx=_int(item, "dropout"),
                )
            )

            if not is_loopback:
                total_rx += int(getattr(item, "bytes_recv", 0) or 0)
                total_tx += int(getattr(item, "bytes_sent", 0) or 0)
                if rx_rate is not None and tx_rate is not None:
                    have_rate_sample = True
                    total_rx_rate += rx_rate
                    total_tx_rate += tx_rate

        return NetworkMetrics(
            rx_bytes_total=total_rx or None,
            tx_bytes_total=total_tx or None,
            # Aggregate rates: only reported once at least one interface has
            # a measured window (priming otherwise yields None).
            rx_bytes_per_second=round(total_rx_rate, 1) if have_rate_sample else None,
            tx_bytes_per_second=round(total_tx_rate, 1) if have_rate_sample else None,
            interfaces=interfaces,
        )


def _addresses(entries: list[Any], af_inet: Any, af_inet6: Any) -> tuple[list[str], list[str]]:
    ipv4: list[str] = []
    ipv6: list[str] = []
    for entry in entries:
        family = getattr(entry, "family", None)
        address = str(getattr(entry, "address", "") or "")
        if not address:
            continue
        if family == af_inet:
            ipv4.append(address)
        elif family == af_inet6:
            # Strip the interface scope suffix of link-local addresses.
            ipv6.append(address.split("%", 1)[0])
    return ipv4, ipv6


def _is_loopback(name: str, ipv4: list[str], ipv6: list[str]) -> bool:
    if name in _LOOPBACK_NAMES:
        return True
    return any(address.startswith("127.") for address in ipv4) or "::1" in ipv6


def _is_tailscale(name: str, ipv4: list[str]) -> bool:
    """Tailscale interface: by name, or by CGNAT (100.64.0.0/10) address."""
    if name.startswith("tailscale"):
        return True
    for address in ipv4:
        try:
            if ipaddress.ip_address(address) in _CGNAT:
                return True
        except ValueError:
            continue
    return False


def _int(source: Any, attribute: str) -> int | None:
    value = getattr(source, attribute, None)
    return int(value) if value else None


def _call(function: Callable[[], Any], label: str) -> Any | None:
    try:
        return function()
    except Exception as exc:  # noqa: BLE001 - field-level honesty
        _log.warning("%s failed: %s", label, exc)
        return None
