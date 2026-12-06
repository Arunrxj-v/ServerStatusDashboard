"""Process collection: CPU% deltas, permissions, sorting, bounds."""

import time
from collections import namedtuple
from types import SimpleNamespace

import psutil

from app.collectors import processes as processes_mod
from app.collectors.processes import ProcessCollector

ProcMem = namedtuple("ProcMem", "rss vms")


def make_proc(pid, name, cpu_times, rss, mem_pct):
    return SimpleNamespace(
        info={
            "pid": pid,
            "name": name,
            "username": "ubuntu",
            "memory_info": ProcMem(rss, rss * 2),
            "memory_percent": mem_pct,
            "status": "running",
            "num_threads": 4,
            "create_time": 1700000000.0,
            "cpu_times": cpu_times,
        }
    )


class DeniedProc:
    @property
    def info(self):
        raise psutil.AccessDenied(pid=999)


def _patch_processes(monkeypatch, procs):
    monkeypatch.setattr(processes_mod.psutil, "process_iter", lambda fields: list(procs))


def test_first_pass_has_no_cpu_percent(monkeypatch):
    procs = [make_proc(10, "python", (1.0, 1.0), 500, 1.0)]
    _patch_processes(monkeypatch, procs)
    summary = ProcessCollector().collect()
    assert summary.total_processes == 1
    assert summary.top_cpu[0].cpu_percent is None
    assert summary.top_cpu[0].memory_rss_bytes == 500


def test_cpu_percent_from_baseline(monkeypatch):
    procs = [make_proc(10, "python", (3.0, 2.0), 500, 1.0)]
    _patch_processes(monkeypatch, procs)
    collector = ProcessCollector()
    collector._last_cpu = {10: (2.0, time.monotonic() - 1.0)}
    summary = collector.collect()
    # (5.0 - 2.0) ticks over 1 second -> 300% (multi-core semantics like htop)
    assert summary.top_cpu[0].cpu_percent == 300.0


def test_permission_errors_are_skipped(monkeypatch):
    procs = [DeniedProc(), make_proc(10, "init", (0.0, 0.0), 100, 0.1)]
    _patch_processes(monkeypatch, procs)
    summary = ProcessCollector().collect()
    assert summary.total_processes == 1
    assert summary.top_cpu[0].pid == 10


def test_sorting_and_limits(monkeypatch):
    procs = [
        make_proc(1, "idle-proc", (0.0, 0.0), 100, 0.5),
        make_proc(2, "cpu-hog", (5.0, 5.0), 200, 2.0),
        make_proc(3, "mem-hog", (0.0, 0.0), 900, 9.0),
    ]
    _patch_processes(monkeypatch, procs)
    collector = ProcessCollector(max_processes=2)
    now = time.monotonic()
    collector._last_cpu = {1: (0.0, now - 1.0), 2: (0.0, now - 1.0), 3: (0.0, now - 1.0)}
    summary = collector.collect()
    # cpu-hog: 10 ticks over 1s -> 1000%; others 0%.
    assert summary.top_cpu[0].pid == 2
    assert summary.top_cpu[0].cpu_percent == 1000.0
    assert summary.top_cpu[1].pid == 1
    assert [r.pid for r in summary.top_memory] == [3, 2]


def test_refresh_reuses_last_summary(monkeypatch):
    procs = [make_proc(10, "python", (1.0, 1.0), 500, 1.0)]
    _patch_processes(monkeypatch, procs)
    collector = ProcessCollector(max_processes=5, refresh_seconds=30)
    first = collector.collect()
    # A second call within the refresh window returns the same snapshot.
    second = collector.collect()
    assert second is first


def test_no_secrets_in_records(monkeypatch):
    procs = [make_proc(10, "python", (1.0, 1.0), 500, 1.0)]
    _patch_processes(monkeypatch, procs)
    summary = ProcessCollector().collect()
    record = summary.top_cpu[0].model_dump()
    for forbidden in ("cmdline", "environ", "cwd", "connections"):
        assert forbidden not in record
