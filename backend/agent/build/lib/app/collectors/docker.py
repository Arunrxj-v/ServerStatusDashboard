"""Docker collector — read-only Engine API access over the local unix socket.

Uses a minimal http.client transport (no docker SDK dependency). Only GET
endpoints are ever requested: /version, /info, /containers/json. This
collector never sends POST/DELETE or exec-style requests.

A missing socket, permission error, or stopped daemon is reported as
available=False, never as an exception. Note that membership in the docker
group is effectively root on that machine — see docs/security.md before
enabling this collector.
"""

from __future__ import annotations

import http.client
import json
import logging
import socket
import time
from collections.abc import Callable
from typing import Any

from app.models.telemetry import DockerContainerInfo, DockerInfo, DockerServiceInfo

_log = logging.getLogger("homelab.agent.docker")

_CONTAINERS_PATH = "/containers/json?all=1"


def _parse_health(status: str | None) -> str | None:
    """Extract healthcheck state embedded in the docker status line, if any."""
    if not status:
        return None
    lowered = status.lower()
    if "(healthy)" in lowered:
        return "healthy"
    if "(unhealthy)" in lowered:
        return "unhealthy"
    if "(health: starting)" in lowered:
        return "starting"
    return None


class _UnixHTTPConnection(http.client.HTTPConnection):
    def __init__(self, socket_path: str, timeout: float) -> None:
        super().__init__("localhost", timeout=timeout)
        self._unix_path = socket_path

    def connect(self) -> None:  # pragma: no cover - exercised on Linux hosts
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        sock.connect(self._unix_path)
        self.sock = sock


class DockerCollector:
    def __init__(
        self,
        socket_path: str = "/var/run/docker.sock",
        timeout_seconds: float = 2.0,
        refresh_seconds: float = 10.0,
        connection_factory: Callable[[], http.client.HTTPConnection] | None = None,
    ) -> None:
        self._socket_path = socket_path
        self._timeout = timeout_seconds
        self._refresh = max(1.0, float(refresh_seconds))
        self._factory = connection_factory
        self._cache: DockerInfo | None = None
        self._cache_at = 0.0
        # Container stats are point-in-time and expensive (one GET per
        # container): scanned at most every stats_refresh_seconds and reused
        # between scans. None values are never fabricated.
        self._stats_refresh = max(5.0, float(refresh_seconds) * 3)
        self._stats_at = 0.0
        self._stats_cache: dict[str, tuple[float | None, int | None]] = {}

    def collect(self) -> DockerInfo:
        now = time.monotonic()
        if self._cache is not None and (now - self._cache_at) < self._refresh:
            return self._cache

        version = self._request_json("/version")
        info = self._request_json("/info")
        containers = self._request_json(_CONTAINERS_PATH)

        available = version is not None or info is not None
        engine_version = version.get("Version") if isinstance(version, dict) else None

        swarm: dict[str, Any] = {}
        if isinstance(info, dict) and isinstance(info.get("Swarm"), dict):
            swarm = info["Swarm"]
        node_state = swarm.get("LocalNodeState")
        node_id = swarm.get("NodeID")
        is_manager = bool(swarm.get("ControlAvailable"))
        role = None
        if node_state == "active" or swarm.get("ControlAvailable") is not None:
            role = "manager" if is_manager else "worker"

        # Swarm-wide context is only visible to managers (read-only, best effort).
        node_availability: str | None = None
        manager_status: str | None = None
        services: list[DockerServiceInfo] | None = None
        if is_manager and node_id:
            node_availability, manager_status = self._self_swarm_state(node_id)
            services = self._services()

        container_models: list[DockerContainerInfo] | None = None
        if isinstance(containers, list):
            parsed: list[DockerContainerInfo] = []
            for item in containers:
                if not isinstance(item, dict):
                    continue
                names = item.get("Names") or []
                container_id = str(item.get("Id", ""))[:12] or "unknown"
                cpu_percent, memory_used = self._container_stats(str(item.get("Id", "")))
                parsed.append(
                    DockerContainerInfo(
                        id=container_id,
                        name=str(names[0]).lstrip("/") if names else None,
                        image=item.get("Image"),
                        state=item.get("State"),
                        status=item.get("Status"),
                        created=item.get("Created"),
                        health=_parse_health(item.get("Status")),
                        restart_count=item.get("RestartCount"),
                        cpu_percent=cpu_percent,
                        memory_used_bytes=memory_used,
                    )
                )
            container_models = sorted(parsed, key=lambda c: (c.name or ""))

        result = DockerInfo(
            available=available,
            engine_version=engine_version,
            swarm_node_id=node_id,
            swarm_node_state=node_state,
            node_role=role,
            node_availability=node_availability,
            manager_status=manager_status,
            containers=container_models,
            services=services,
        )
        self._cache = result
        self._cache_at = now
        return result

    def _self_swarm_state(self, node_id: str) -> tuple[str | None, str | None]:
        """Look up this node's Availability and manager status via /nodes (manager only)."""
        nodes = self._request_json("/nodes")
        if not isinstance(nodes, list):
            return None, None
        for node in nodes:
            if not isinstance(node, dict) or node.get("ID") != node_id:
                continue
            spec = node.get("Spec") or {}
            availability = spec.get("Availability")
            manager = node.get("ManagerStatus") or {}
            status_text = "leader" if manager.get("Leader") else "reachable"
            return availability, status_text if manager else None
        return None, None

    def _services(self) -> list[DockerServiceInfo] | None:
        """Swarm services as visible to a manager (read-only /services + /tasks)."""
        raw = self._request_json("/services")
        if not isinstance(raw, list):
            return None
        # Running replicas come from /tasks (read-only GET), aggregated per
        # service by DesiredState == "running". Absent tasks data -> None.
        tasks_raw = self._request_json("/tasks")
        running_by_service: dict[str, int] | None = None
        if isinstance(tasks_raw, list):
            running_by_service = {}
            for task in tasks_raw:
                if not isinstance(task, dict):
                    continue
                if task.get("DesiredState") != "running":
                    continue
                service_id = str(task.get("ServiceID", ""))[:12]
                running_by_service[service_id] = running_by_service.get(service_id, 0) + 1
        parsed: list[DockerServiceInfo] = []
        for item in raw:
            if not isinstance(item, dict):
                continue
            spec = item.get("Spec") or {}
            mode_obj = spec.get("Mode") or {}
            mode: str | None = None
            desired: int | None = None
            if isinstance(mode_obj.get("Replicated"), dict):
                mode = "replicated"
                desired = mode_obj["Replicated"].get("Replicas")
            elif "Global" in mode_obj:
                mode = "global"
            task_template = spec.get("TaskTemplate") or {}
            container_spec = task_template.get("ContainerSpec") or {}
            service_id = str(item.get("ID", ""))[:12] or "unknown"
            parsed.append(
                DockerServiceInfo(
                    id=service_id,
                    name=spec.get("Name") or service_id,
                    image=container_spec.get("Image"),
                    mode=mode,
                    desired_replicas=desired,
                    running_replicas=(
                        running_by_service.get(service_id)
                        if running_by_service is not None
                        else None
                    ),
                )
            )
        return sorted(parsed, key=lambda s: (s.name or ""))

    def _container_stats(self, container_id: str) -> tuple[float | None, int | None]:
        """Cached one-shot CPU/memory stats for one container.

        Point-in-time values from GET /containers/{id}/stats?stream=false (no
        stream). The CPU formula follows the Docker docs: the ratio of the
        container's CPU delta to the system CPU delta, times online CPUs.
        Values are cached for stats_refresh and reused between scans; missing
        fields stay None (honest-null), never 0.
        """
        if not container_id:
            return (None, None)
        now = time.monotonic()
        if self._stats_cache and (now - self._stats_at) < self._stats_refresh:
            return self._stats_cache.get(container_id, (None, None))
        if (now - self._stats_at) >= self._stats_refresh:
            self._stats_cache = {}
            self._stats_at = now
        raw = self._request_json(f"/containers/{container_id}/stats?stream=false")
        cpu_percent: float | None = None
        memory_used: int | None = None
        if isinstance(raw, dict):
            try:
                cpu_stats = raw.get("cpu_stats") or {}
                pre = raw.get("precpu_stats") or {}
                cpu_delta = (cpu_stats.get("cpu_usage") or {}).get("total_usage", 0) - (
                    pre.get("cpu_usage") or {}
                ).get("total_usage", 0)
                system_delta = cpu_stats.get("system_cpu_usage", 0) - pre.get("system_cpu_usage", 0)
                online = cpu_stats.get("online_cpus") or len(
                    (cpu_stats.get("cpu_usage") or {}).get("percpu_usage") or []
                )
                if system_delta > 0 and cpu_delta >= 0 and online:
                    cpu_percent = round(cpu_delta / system_delta * online * 100.0, 2)
            except (TypeError, ZeroDivisionError):
                cpu_percent = None
            mem = raw.get("memory_stats") or {}
            usage = mem.get("usage")
            cache = (mem.get("stats") or {}).get("inactive_file")
            if isinstance(usage, int):
                memory_used = max(0, usage - cache) if isinstance(cache, int) else usage
        self._stats_cache[container_id] = (cpu_percent, memory_used)
        return (cpu_percent, memory_used)

    def _request_json(self, path: str) -> Any | None:
        try:
            connection: http.client.HTTPConnection = (
                self._factory() if self._factory else _UnixHTTPConnection(self._socket_path, self._timeout)
            )
        except OSError as exc:
            _log.debug("docker socket unavailable: %s", exc)
            return None
        try:
            connection.request("GET", path, headers={"Host": "docker", "Accept": "application/json"})
            response = connection.getresponse()
            raw = response.read()
            if response.status != 200:
                _log.debug("docker %s -> HTTP %s", path, response.status)
                return None
            return json.loads(raw)
        except (OSError, ValueError, http.client.HTTPException) as exc:
            _log.debug("docker request %s failed: %s", path, exc)
            return None
        finally:
            try:
                connection.close()
            except OSError:
                pass
