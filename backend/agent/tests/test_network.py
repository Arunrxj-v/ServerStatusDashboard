"""Network collector: Tailscale detection, priming, loopback totals (case c)."""

import socket
from types import SimpleNamespace

from app.collectors.base import CollectorContext
from app.collectors.network import NetworkCollector
from app.config import LimitsSection
from conftest import FakeClock


def _counters(rx=0, tx=0, packets_rx=0, packets_tx=0, errin=0, errout=0, dropin=0, dropout=0):
    return SimpleNamespace(
        bytes_recv=rx,
        bytes_sent=tx,
        packets_recv=packets_rx,
        packets_sent=packets_tx,
        errin=errin,
        errout=errout,
        dropin=dropin,
        dropout=dropout,
    )


def _addr(family, address):
    return SimpleNamespace(family=family, address=address)


def make_collector(interfaces, addresses=None, stats=None):
    """interfaces: dict name -> counters dict; addresses: dict name -> [addr]."""
    return NetworkCollector(
        net_io_counters=lambda: {
            name: _counters(**values) for name, values in interfaces.items()
        },
        net_if_addrs=lambda: addresses or {},
        net_if_stats=lambda: stats or {},
    )


def _ctx(clock):
    return CollectorContext(limits=LimitsSection(), monotonic=clock)


async def test_tailscale_detected_by_name():
    collector = make_collector(
        {"tailscale0": {"rx": 10, "tx": 20}, "en0": {"rx": 5, "tx": 6}},
        addresses={"en0": [_addr(socket.AF_INET, "192.168.1.5")]},
    )
    metrics = await collector.collect(_ctx(FakeClock()))
    by_name = {item.name: item for item in metrics.interfaces}
    assert by_name["tailscale0"].is_tailscale is True
    assert by_name["en0"].is_tailscale is False


async def test_tailscale_detected_by_cgnat_address():
    collector = make_collector(
        {"eth9": {"rx": 10, "tx": 20}},
        addresses={"eth9": [_addr(socket.AF_INET, "100.101.5.6")]},
    )
    metrics = await collector.collect(_ctx(FakeClock()))
    assert metrics.interfaces[0].is_tailscale is True


async def test_cgnat_range_boundaries():
    collector = make_collector(
        {"a": {"rx": 1}, "b": {"rx": 1}, "c": {"rx": 1}},
        addresses={
            "a": [_addr(socket.AF_INET, "100.63.255.255")],  # just below the range
            "b": [_addr(socket.AF_INET, "100.64.0.0")],  # first CGNAT address
            "c": [_addr(socket.AF_INET, "100.128.0.0")],  # first address above the range
        },
    )
    metrics = await collector.collect(_ctx(FakeClock()))
    flags = {item.name: item.is_tailscale for item in metrics.interfaces}
    assert flags["a"] is False
    assert flags["b"] is True
    assert flags["c"] is False


async def test_first_collect_primes_rates_to_none():
    collector = make_collector({"en0": {"rx": 100, "tx": 200}})
    metrics = await collector.collect(_ctx(FakeClock(step=2.0)))
    assert metrics.interfaces[0].rx_bytes_per_second is None
    assert metrics.interfaces[0].tx_bytes_per_second is None
    assert metrics.rx_bytes_per_second is None  # aggregate too


async def test_second_collect_computes_rates():
    state = {"rx": 100, "tx": 200}
    collector = make_collector({"en0": state})
    ctx = _ctx(FakeClock(step=2.0))
    await collector.collect(ctx)
    state["rx"] = 160
    state["tx"] = 300
    metrics = await collector.collect(ctx)
    item = metrics.interfaces[0]
    assert item.rx_bytes_per_second == 30.0  # (160-100)/2
    assert item.tx_bytes_per_second == 50.0
    assert metrics.rx_bytes_per_second == 30.0
    assert metrics.tx_bytes_per_second == 50.0


async def test_loopback_excluded_from_totals():
    collector = make_collector(
        {"lo": {"rx": 5000, "tx": 6000}, "en0": {"rx": 100, "tx": 200}, "tailscale0": {"rx": 7,
                                                                                        "tx": 8}},
        addresses={"lo": [_addr(socket.AF_INET, "127.0.0.1")]},
    )
    metrics = await collector.collect(_ctx(FakeClock()))
    assert metrics.rx_bytes_total == 107  # en0 + tailscale0, loopback excluded
    assert metrics.tx_bytes_total == 208
    by_name = {item.name: item for item in metrics.interfaces}
    assert by_name["lo"].is_loopback is True
    assert by_name["lo"].is_tailscale is False  # loopback can never be tailscale
    assert by_name["en0"].is_loopback is False


async def test_ipv6_scope_suffix_stripped():
    collector = make_collector(
        {"en0": {"rx": 1}},
        addresses={"en0": [_addr(socket.AF_INET6, "fe80::1%en0"), _addr(socket.AF_INET,
                                                                        "192.168.1.5")]},
    )
    metrics = await collector.collect(_ctx(FakeClock()))
    item = metrics.interfaces[0]
    assert item.ipv4_addresses == ["192.168.1.5"]
    assert item.ipv6_addresses == ["fe80::1"]


async def test_status_and_error_counters_flow_through():
    collector = make_collector(
        {"en0": {"rx": 10, "tx": 20, "errin": 1, "errout": 2, "dropin": 3, "dropout": 4,
                 "packets_rx": 5, "packets_tx": 6}},
        stats={"en0": SimpleNamespace(isup=True)},
    )
    metrics = await collector.collect(_ctx(FakeClock()))
    item = metrics.interfaces[0]
    assert item.status_up is True
    assert item.errors_rx == 1
    assert item.errors_tx == 2
    assert item.drops_rx == 3
    assert item.drops_tx == 4
    assert item.packets_rx == 5
    assert item.packets_tx == 6
