"""Scheduler: asyncio orchestration of collection, queueing, and heartbeats.

Every tick builds a TelemetryPayload: schema_version 1, node_id, a monotonic
sequence (reset each boot), a boot_id (uuid4 generated ONCE per process run),
a UTC timestamp, and all collector sections. Each collector is guarded: one
broken sensor logs a warning with timing, increments
health.collection_errors, and nulls only its own section — it never kills the
tick.

The outbound queue is bounded with drop-OLDEST policy: a gateway outage can
never cause unbounded buffering. A dedicated sender task drains it through
the transport (which owns retry/backoff); a heartbeat task posts
HeartbeatPayload at agent.heartbeat_seconds with state running|degraded.

Docker/Ollama integration: when enabled in config, the modules are imported
lazily by name (importlib). A module that cannot be imported logs ONE
warning and is treated as permanently disabled — never a per-tick error.
Resolution honors the cross-agent contract first (a module-level
``collect(ctx)`` coroutine) and falls back to the well-known collector class
with a synchronous ``collect()`` awaited in a worker thread.
"""

from __future__ import annotations

import asyncio
import importlib
import inspect
import logging
import time
import uuid
from collections.abc import Callable, Mapping
from typing import Any

from app import __version__
from app.collectors.base import CollectorContext
from app.collectors.cpu import CpuCollector
from app.collectors.gpu import GpuCollector
from app.collectors.memory import MemoryCollector
from app.collectors.network import NetworkCollector
from app.collectors.processes import ProcessCollector
from app.collectors.storage import StorageCollector
from app.collectors.system import SystemInfoCollector
from app.collectors.temperature import (
    TemperatureCollector,
    TemperatureSnapshot,
    pick_cpu_temperature,
)
from app.config import AgentConfig
from app.models.telemetry import (
    AgentHealth,
    HeartbeatPayload,
    SystemInfo,
    TelemetryPayload,
)
from app.sdnotify import watchdog_ping
from app.timeutil import ClockMonitor, utc_now_iso
from app.transport import TransportStats

_log = logging.getLogger("homelab.agent.scheduler")

_FLUSH_TIMEOUT_SECONDS = 10.0


class OptionalCollectorDisabled(Exception):
    """An optional collector (docker/ollama) is unavailable and stays disabled."""


class OutboundQueue:
    """Bounded asyncio queue with drop-OLDEST policy and a drop counter."""

    def __init__(self, maxsize: int) -> None:
        self._queue: asyncio.Queue[TelemetryPayload] = asyncio.Queue(maxsize=max(1, int(maxsize)))
        self.dropped = 0

    def put(self, payload: TelemetryPayload) -> None:
        if self._queue.full():
            try:
                self._queue.get_nowait()
                self.dropped += 1
            except asyncio.QueueEmpty:  # pragma: no cover - single-loop race guard
                pass
        self._queue.put_nowait(payload)

    async def get(self) -> TelemetryPayload:
        return await self._queue.get()

    def task_done(self) -> None:
        self._queue.task_done()

    async def join(self) -> None:
        await self._queue.join()

    def __len__(self) -> int:
        return self._queue.qsize()


class LazyCollector:
    """Lazily imports an optional collector module exactly once (docker/ollama).

    The cross-agent interface is a module-level ``collect(ctx)`` coroutine;
    for compatibility with the currently deployed class-shaped modules a
    well-known class is instantiated once and its synchronous ``collect()``
    is awaited in a worker thread. Import failure or a missing interface
    disables the collector with ONE warning — the section stays None and no
    collection error is counted (a missing optional module is not a broken
    sensor).
    """

    def __init__(self, module_name: str, fallback_class: str) -> None:
        self._module_name = module_name
        self._fallback_class = fallback_class
        self._collect: Callable[[CollectorContext], Any] | None = None
        self._instance: Any = None
        self._disabled = False

    async def collect(self, ctx: CollectorContext) -> Any:
        if self._disabled:
            raise OptionalCollectorDisabled(self._module_name)
        if self._collect is None and self._instance is None:
            self._resolve()
            if self._disabled:
                raise OptionalCollectorDisabled(self._module_name)
        if self._instance is not None:
            # Class-shaped module: synchronous collect(), cached internally,
            # run off the event loop.
            return await asyncio.to_thread(self._instance.collect)
        result = self._collect(ctx)  # type: ignore[misc]
        if inspect.isawaitable(result):
            result = await result
        return result

    def _resolve(self) -> None:
        try:
            module = importlib.import_module(self._module_name)
        except Exception as exc:  # noqa: BLE001 - a broken optional module must not
            # error every tick; log ONE warning and treat it as disabled.
            _log.warning(
                "optional collector %s unavailable, treating as disabled: %s",
                self._module_name,
                exc,
            )
            self._disabled = True
            return
        function = getattr(module, "collect", None)
        if callable(function):
            self._collect = function
            return
        cls = getattr(module, self._fallback_class, None)
        if callable(cls):
            try:
                self._instance = cls()
                return
            except Exception as exc:  # noqa: BLE001 - optional module must not break startup
                _log.warning("optional collector %s failed to initialize: %s", self._module_name, exc)
        _log.warning(
            "optional collector %s exposes neither collect() nor %s: disabled",
            self._module_name,
            self._fallback_class,
        )
        self._disabled = True


def build_collectors(config: AgentConfig) -> dict[str, Any]:
    """Collector registry keyed by payload section. Temperatures run first so
    the CPU collector can pick up the best CPU reading from the context."""
    hostname = config.resolved_hostname()
    flags = config.collection
    collectors: dict[str, Any] = {"temperatures": TemperatureCollector()}
    if flags.cpu:
        collectors["cpu"] = CpuCollector()
    if flags.memory:
        collectors["memory"] = MemoryCollector()
    if flags.network:
        collectors["network"] = NetworkCollector()
    if flags.disk:
        collectors["storage"] = StorageCollector(skip_filesystems=config.limits.skip_filesystems)
    if flags.processes:
        collectors["process_summary"] = ProcessCollector()
    # Always on: identity is needed for registration and the payload envelope.
    collectors["system"] = SystemInfoCollector(hostname)
    if flags.gpu:
        collectors["gpu"] = GpuCollector()
    if flags.docker:
        collectors["docker"] = LazyCollector("app.collectors.docker", "DockerCollector")
    if flags.ollama:
        collectors["ollama"] = LazyCollector("app.collectors.ollama", "OllamaCollector")
    return collectors


class Scheduler:
    """Sampling loop + sender + heartbeat over the collector registry."""

    def __init__(
        self,
        config: AgentConfig,
        transport: Any | None = None,
        *,
        collectors: Mapping[str, Any] | None = None,
        queue: OutboundQueue | None = None,
        clock: Callable[[], float] = time.monotonic,
        utc_now: Callable[[], str] = utc_now_iso,
        boot_id: str | None = None,
    ) -> None:
        self._config = config
        self._transport = transport
        self._stats = getattr(transport, "stats", TransportStats())
        self._collectors: dict[str, Any] = (
            dict(collectors) if collectors is not None else build_collectors(config)
        )
        self._queue = queue or OutboundQueue(config.queue.max_pending)
        self._clock = clock
        self._utc_now = utc_now
        self._clock_monitor = ClockMonitor()
        self._boot_id = boot_id or str(uuid.uuid4())
        self._sequence = 0
        self._errors = 0
        self._timings: dict[str, float] = {}
        self._ctx = CollectorContext(limits=config.limits, monotonic=clock, utc_now=utc_now)
        self._started_at = time.time()
        self._stop_event = asyncio.Event()
        self._status = "starting"
        self._error_since_beat = False
        self._tasks: list[asyncio.Task] = []
        self._sender_task: asyncio.Task | None = None

    # ------------------------------------------------------------------ public
    @property
    def boot_id(self) -> str:
        return self._boot_id

    @property
    def sequence(self) -> int:
        return self._sequence

    def request_stop(self) -> None:
        """Ask the run loop to stop (idempotent; safe from signal handlers)."""
        self._stop_event.set()

    def snapshot(self) -> dict[str, Any]:
        """Agent self-stats for the localhost health endpoint."""
        return {
            "status": self._status,
            "node_id": self._config.agent.node_id,
            "agent_version": __version__,
            "uptime_seconds": int(time.time() - self._started_at),
            "sequence": self._sequence,
            "queue_depth": len(self._queue),
            "dropped_payloads": self._queue.dropped,
            "collection_errors": self._errors,
            "send_failures": self._stats.send_failures,
            "last_send_ok": self._stats.last_send_ok,
            "last_send_error": self._stats.last_send_error,
            "auth_state": self._stats.auth_state,
            "clock_synchronized": self._clock_monitor.synchronized,
            "collector_timings_ms": dict(self._timings),
        }

    async def collect_once(self) -> TelemetryPayload:
        """One collection pass with no queueing or sending (--once mode)."""
        return await self._tick(offer=False)

    async def run(self) -> None:
        """Run sampling/sender/heartbeat until request_stop(), then shut down."""
        self._status = "running"
        _log.info(
            "monitoring started: interval=%.1fs node=%s",
            self._config.agent.collection_interval_seconds,
            self._config.agent.node_id,
        )
        sampler = asyncio.create_task(self._sample_loop(), name="sample")
        heartbeat = asyncio.create_task(self._heartbeat_loop(), name="heartbeat")
        self._tasks = [sampler, heartbeat]
        if self._transport is not None:
            self._sender_task = asyncio.create_task(self._sender_loop(), name="sender")
        await self._stop_event.wait()
        await self.shutdown()

    async def shutdown(self, flush_timeout: float = _FLUSH_TIMEOUT_SECONDS) -> None:
        """Stop the loops, flush the queue (bounded), and stop the sender."""
        for task in self._tasks:
            task.cancel()
        if self._tasks:
            await asyncio.gather(*self._tasks, return_exceptions=True)
        self._tasks = []
        if self._sender_task is not None:
            try:
                await asyncio.wait_for(self._queue.join(), timeout=flush_timeout)
            except asyncio.TimeoutError:
                _log.warning(
                    "shutdown flush timed out with %d payloads unsent", len(self._queue)
                )
            self._sender_task.cancel()
            await asyncio.gather(self._sender_task, return_exceptions=True)
            self._sender_task = None
        self._status = "stopped"
        _log.info("monitoring stopped (%d payloads dropped total)", self._queue.dropped)

    # ------------------------------------------------------------------- loops
    async def _sample_loop(self) -> None:
        interval = self._config.agent.collection_interval_seconds
        while not self._stop_event.is_set():
            started = self._clock()
            try:
                await self._tick()
            except Exception as exc:  # noqa: BLE001 - the loop must survive its own bugs
                _log.exception("tick failed: %s", exc)
            watchdog_ping()
            try:
                await asyncio.wait_for(
                    self._stop_event.wait(), timeout=max(interval - (self._clock() - started), 0.0)
                )
            except asyncio.TimeoutError:
                pass

    async def _sender_loop(self) -> None:
        transport = self._transport
        if transport is None:  # pragma: no cover - the task is only started with one
            return
        while True:
            payload = await self._queue.get()
            try:
                await transport.send_telemetry(payload)
            except Exception as exc:  # noqa: BLE001 - transport never raises; belt and braces
                _log.exception("send failed unexpectedly: %s", exc)
            finally:
                self._queue.task_done()
            if len(self._queue):
                # Yield between catch-up sends so a long outage recovery
                # cannot monopolize the event loop.
                await asyncio.sleep(0)

    async def _heartbeat_loop(self) -> None:
        if self._transport is None:
            return
        interval = self._config.agent.heartbeat_seconds
        while not self._stop_event.is_set():
            await self._send_heartbeat()
            self._error_since_beat = False
            try:
                await asyncio.wait_for(self._stop_event.wait(), timeout=interval)
            except asyncio.TimeoutError:
                pass

    async def _send_heartbeat(self) -> None:
        if self._transport is None:
            return
        state = "degraded" if self._error_since_beat else "running"
        try:
            payload = HeartbeatPayload(
                node_id=self._config.agent.node_id or "local",
                timestamp=self._utc_now(),
                sequence=self._sequence,
                state=state,
            )
            await self._transport.heartbeat(payload)
        except Exception as exc:  # noqa: BLE001 - heartbeats are best effort
            _log.debug("heartbeat failed: %s", exc)

    # -------------------------------------------------------------------- tick
    async def _tick(self, offer: bool = True) -> TelemetryPayload:
        sections: dict[str, Any] = {}
        for name, collector in self._collectors.items():
            started = self._clock()
            try:
                result = await _acollect(collector, self._ctx)
                sections[name] = result
                # Publish the best CPU reading immediately so the CPU
                # collector (which runs right after temperatures) sees THIS
                # tick's value, not the previous one.
                if isinstance(result, TemperatureSnapshot):
                    cpu_temperature = pick_cpu_temperature(result.temperatures)
                    if cpu_temperature is not None:
                        self._ctx.cpu_temperature = cpu_temperature
            except OptionalCollectorDisabled:
                # Missing optional module: disabled with one earlier warning,
                # not a broken sensor — the section simply stays None.
                sections[name] = None
            except Exception as exc:  # noqa: BLE001 - isolation by design
                self._errors += 1
                self._error_since_beat = True
                elapsed_ms = (self._clock() - started) * 1000.0
                _log.warning(
                    "collector '%s' failed after %.1f ms: %s", name, elapsed_ms, exc
                )
                sections[name] = None
            finally:
                self._timings[name] = round((self._clock() - started) * 1000.0, 1)

        # Temperature snapshot -> payload sections (CPU temperature context is
        # published inside the loop above, before the CPU collector runs).
        snapshot = sections.get("temperatures")
        if isinstance(snapshot, TemperatureSnapshot):
            sections["temperatures"] = snapshot.temperatures or None
            sections["fans"] = snapshot.fans or None
        # An empty GPU list means "no GPU interface exposed" -> null.
        if sections.get("gpu") == []:
            sections["gpu"] = None

        system = sections.get("system")
        uptime = system.uptime_seconds if isinstance(system, SystemInfo) else None

        self._sequence += 1
        payload = TelemetryPayload(
            node_id=self._config.agent.node_id or "local",
            sequence=self._sequence,
            boot_id=self._boot_id,
            timestamp=self._utc_now(),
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
                clock_synchronized=self._clock_monitor.check(),
                collection_errors=self._errors,
                collector_timings_ms=dict(self._timings),
                queue_depth=len(self._queue),
                dropped_payloads=self._queue.dropped,
                send_failures=self._stats.send_failures,
                last_send_ok=self._stats.last_send_ok,
                last_send_error=self._stats.last_send_error,
            ),
        )
        if offer:
            # Single-threaded event loop: no await between put and the
            # queue_depth fixup, so the sender can never observe the
            # intermediate state.
            self._queue.put(payload)
            payload.health.queue_depth = len(self._queue)
        return payload


async def _acollect(collector: Any, ctx: CollectorContext) -> Any:
    """Await async collect(); call sync collect() (test doubles) directly."""
    result = collector.collect(ctx)
    if inspect.isawaitable(result):
        result = await result
    return result
