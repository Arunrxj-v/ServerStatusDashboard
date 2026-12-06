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
                parsed.append(
                    DockerContainerInfo(
                        id=str(item.get("Id", ""))[:12] or "unknown",
                        name=str(names[0]).lstrip("/") if names else None,
                        image=item.get("Image"),
                        state=item.get("State"),
                        status=item.get("Status"),
                        created=item.get("Created"),
                        health=_parse_health(item.get("Status")),
                        # restart_count / cpu_percent / memory_used_bytes need
                        # per-container inspect+stats calls; the gateway's
                        # restricted Docker proxy owns those (docs/security.md).
                        restart_count=None,
                        cpu_percent=None,
                        memory_used_bytes=None,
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
        """Swarm services as visible to a manager (read-only /services)."""
        raw = self._request_json("/services")
        if not isinstance(raw, list):
            return None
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
            parsed.append(
                DockerServiceInfo(
                    id=str(item.get("ID", ""))[:12] or "unknown",
                    name=spec.get("Name") or str(item.get("ID", ""))[:12],
                    image=container_spec.get("Image"),
                    mode=mode,
                    desired_replicas=desired,
                    # Running replicas require /tasks aggregation — owned by
                    # the gateway's Docker proxy, not by every agent.
                    running_replicas=None,
                )
            )
        return sorted(parsed, key=lambda s: (s.name or ""))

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
