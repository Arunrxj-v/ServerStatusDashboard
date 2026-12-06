"""TelemetryCollector: orchestrates all collectors with per-collector error
isolation and timing, assembles and validates the TelemetryPayload.

A failing collector never takes down the agent: its section becomes None,
the error is counted, and every other section keeps reporting.

Each collector instance owns a boot_id (UUID) that is attached to every
payload. The gateway tracks (node_id, boot_id) -> last accepted sequence,
so payload replay across agent restarts is defeated.
"""

from __future__ import annotations

import logging
import time
import uuid
from collections.abc import Callable, Mapping
from typing import Any

from app import __version__
from app.collectors.cpu import CpuCollector
from app.collectors.disk import DiskCollector
from app.collectors.docker import DockerCollector
from app.collectors.gpu import GpuCollector
from app.collectors.memory import MemoryCollector
from app.collectors.network import NetworkCollector
from app.collectors.ollama import OllamaCollector
from app.collectors.processes import ProcessCollector
from app.collectors.system import SystemInfoCollector
from app.collectors.temperature import TemperatureCollector, TemperatureSnapshot, pick_cpu_temperature
from app.config import AgentConfig
from app.models.telemetry import (
    AgentHealth,
    CpuMetrics,
    SystemInfo,
    TelemetryPayload,
)
from app.timeutil import ClockMonitor, utc_now_iso

_log = logging.getLogger("homelab.agent.collector")

CollectorFactory = Callable[[], Any]


class TelemetryCollector:
    def __init__(
        self,
        config: AgentConfig,
        overrides: Mapping[str, CollectorFactory] | None = None,
    ) -> None:
        self._config = config
        self._clock = ClockMonitor()
        self._errors = 0
        self._timings: dict[str, float] = {}
        self._sequence = 0
        self._boot_id = str(uuid.uuid4())

        flags = config.collection
        hostname = config.resolved_hostname()
        factories: dict[str, CollectorFactory] = {
            "system": lambda: SystemInfoCollector(hostname),
        }
        if flags.cpu:
            factories["cpu"] = lambda: CpuCollector()
        if flags.memory:
            factories["memory"] = lambda: MemoryCollector()
        if flags.disk:
            factories["storage"] = lambda: DiskCollector()
        if flags.network:
            factories["network"] = lambda: NetworkCollector()
        if flags.temperatures:
            factories["temperatures"] = lambda: TemperatureCollector()
        if flags.gpu:
            factories["gpu"] = lambda: GpuCollector(refresh_seconds=5.0)
        if flags.processes:
            factories["process_summary"] = lambda: ProcessCollector(
                max_processes=config.limits.max_processes,
                refresh_seconds=config.limits.process_refresh_seconds,
            )
        if flags.docker:
            factories["docker"] = lambda: DockerCollector()
        if flags.ollama:
            factories["ollama"] = lambda: OllamaCollector()
        if overrides:
            factories.update(overrides)

        self._collectors: dict[str, Any] = {}
        for name, factory in factories.items():
            try:
                self._collectors[name] = factory()
            except Exception as exc:  # noqa: BLE001 - startup must survive bad hardware
                self._errors += 1
                _log.warning("collector '%s' failed to initialize: %s", name, exc)

    def collect(self) -> TelemetryPayload:
        sections: dict[str, Any] = {}
        for name, collector in self._collectors.items():
            started = time.perf_counter()
            try:
                sections[name] = collector.collect()
            except Exception as exc:  # noqa: BLE001 - isolation by design
                self._errors += 1
                _log.warning("collector '%s' failed: %s", name, exc)
                sections[name] = None
            self._timings[name] = round((time.perf_counter() - started) * 1000.0, 1)

        # Normalize the temperature snapshot and inject CPU temperature.
        temp_snapshot = sections.get("temperatures")
        if isinstance(temp_snapshot, TemperatureSnapshot):
            sections["temperatures"] = temp_snapshot.temperatures or None
            sections["fans"] = temp_snapshot.fans or None
        else:
            sections.pop("temperatures", None)

        cpu_metrics = sections.get("cpu")
        if (
            isinstance(cpu_metrics, CpuMetrics)
            and isinstance(temp_snapshot, TemperatureSnapshot)
            and temp_snapshot.temperatures
        ):
            cpu_temp = pick_cpu_temperature(temp_snapshot.temperatures)
            if cpu_temp is not None:
                cpu_metrics.temperature_celsius = cpu_temp

        # An empty GPU list means "no GPUs or no readable interface" -> null.
        if isinstance(sections.get("gpu"), list) and not sections["gpu"]:
            sections["gpu"] = None

        system_info = sections.get("system")
        uptime = system_info.uptime_seconds if isinstance(system_info, SystemInfo) else None

        self._sequence += 1
        return TelemetryPayload(
            node_id=self._config.agent.node_id or "local",
            sequence=self._sequence,
            boot_id=self._boot_id,
            timestamp=utc_now_iso(),
            uptime_seconds=uptime,
            cpu=sections.get("cpu"),
            memory=sections.get("memory"),
            network=sections.get("network"),
            storage=sections.get("storage"),
            temperatures=sections.get("temperatures"),
            fans=sections.get("fans"),
            gpu=sections.get("gpu"),
            process_summary=sections.get("process_summary"),
            system=sections.get("system"),
            docker=sections.get("docker"),
            ollama=sections.get("ollama"),
            health=AgentHealth(
                agent_version=__version__,
                clock_synchronized=self._clock.check(),
                collection_errors=self._errors,
                collector_timings_ms=dict(self._timings),
            ),
        )

    @property
    def sequence(self) -> int:
        return self._sequence

    @property
    def errors(self) -> int:
        return self._errors

    @property
    def timings(self) -> dict[str, float]:
        return dict(self._timings)

    @property
    def clock_synchronized(self) -> bool | None:
        return self._clock.synchronized
