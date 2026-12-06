"""Network collection: speeds, totals, loopback exclusion, Tailscale flagging."""

import socket
import time
from collections import namedtuple

from app.collectors import network as network_mod
from app.collectors.network import NetworkCollector

NetIO = namedtuple("NetIO", "bytes_sent bytes_recv packets_sent packets_recv errin errout dropin dropout")
NicAddr = namedtuple("NicAddr", "family address netmask broadcast ptp")
NicStats = namedtuple("NicStats", "isup duplex speed mtu")


def _interfaces():
    return {
        "lo": NetIO(5000, 5000, 50, 50, 0, 0, 0, 0),
        "eth0": NetIO(1_000_000, 2_000_000, 1000, 2000, 0, 0, 0, 0),
        "tailscale0": NetIO(300_000, 400_000, 300, 400, 0, 0, 0, 0),
    }


def _addresses():
    return {
        "lo": [NicAddr(socket.AF_INET, "127.0.0.1", "255.0.0.0", None, None)],
        "eth0": [NicAddr(socket.AF_INET, "192.168.1.10", "255.255.255.0", None, None)],
        "tailscale0": [NicAddr(socket.AF_INET, "100.101.5.7", "255.255.255.255", None, None)],
    }


def _stats():
    return {
        "lo": NicStats(True, 0, 0, 65536),
        "eth0": NicStats(True, 40, 1000, 1500),
        "tailscale0": NicStats(True, 0, 0, 1280),
    }


def _patch(monkeypatch, baseline=None):
    monkeypatch.setattr(network_mod.psutil, "net_io_counters", lambda pernic=False: _interfaces())
    monkeypatch.setattr(network_mod.psutil, "net_if_addrs", lambda: _addresses())
    monkeypatch.setattr(network_mod.psutil, "net_if_stats", lambda: _stats())


def test_first_sample_has_no_speeds(monkeypatch):
    _patch(monkeypatch)
    metrics = NetworkCollector().collect()
    assert metrics.rx_bytes_per_second is None
    assert metrics.tx_bytes_per_second is None
    assert metrics.rx_bytes_total == 2_400_000
    assert metrics.tx_bytes_total == 1_300_000


def test_speeds_from_deltas(monkeypatch):
    _patch(monkeypatch)
    collector = NetworkCollector()
    # Deltas over 1 second: eth0 +1000 B/s each way, tailscale0 +1000 B/s each way.
    baseline = {
        "lo": NetIO(5000, 5000, 50, 50, 0, 0, 0, 0),
        "eth0": NetIO(999_000, 1_999_000, 900, 1800, 0, 0, 0, 0),
        "tailscale0": NetIO(299_000, 399_000, 290, 390, 0, 0, 0, 0),
    }
    collector._baseline = baseline
    collector._baseline_at = time.monotonic() - 1.0

    metrics = collector.collect()
    by_name = {nic.name: nic for nic in metrics.interfaces}

    assert by_name["eth0"].rx_bytes_per_second == 1000.0
    assert by_name["eth0"].tx_bytes_per_second == 1000.0
    # Loopback excluded from totals; Tailscale included.
    assert metrics.rx_bytes_per_second == 2000.0
    assert metrics.tx_bytes_per_second == 2000.0
    assert metrics.rx_bytes_total == 2_400_000


def test_interface_flags(monkeypatch):
    _patch(monkeypatch)
    collector = NetworkCollector()
    collector._baseline = {}
    collector._baseline_at = time.monotonic()

    metrics = collector.collect()
    by_name = {nic.name: nic for nic in metrics.interfaces}

    assert by_name["lo"].is_loopback is True
    assert by_name["lo"].is_tailscale is False
    assert by_name["tailscale0"].is_tailscale is True
    assert by_name["eth0"].is_tailscale is False
    assert by_name["tailscale0"].ipv4_addresses == ["100.101.5.7"]
    assert by_name["eth0"].status_up is True
    assert by_name["eth0"].packets_rx == 2000


def test_cgnat_address_marks_tailscale(monkeypatch):
    monkeypatch.setattr(
        network_mod.psutil,
        "net_io_counters",
        lambda pernic=False: {"wg0": NetIO(1, 2, 1, 2, 0, 0, 0, 0)},
    )
    monkeypatch.setattr(
        network_mod.psutil,
        "net_if_addrs",
        lambda: {"wg0": [NicAddr(socket.AF_INET, "100.75.1.9", "255.255.255.255", None, None)]},
    )
    monkeypatch.setattr(network_mod.psutil, "net_if_stats", lambda: {})
    metrics = NetworkCollector().collect()
    assert metrics.interfaces[0].is_tailscale is True
