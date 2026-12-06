"""Docker collector: read-only socket client, swarm role, graceful unavailability."""

import json

from app.collectors.docker import DockerCollector

VERSION = {"Version": "24.0.7", "ApiVersion": "1.43"}
INFO = {
    "Swarm": {
        "LocalNodeState": "active",
        "NodeID": "not-a-real-node-id",
        "ControlAvailable": True,
    }
}
NODES = [
    {
        "ID": "not-a-real-node-id",
        "Spec": {"Availability": "active"},
        "ManagerStatus": {"Leader": True, "Reachability": "reachable"},
    }
]
SERVICES = [
    {
        "ID": "service12345678",
        "Spec": {
            "Name": "web",
            "Mode": {"Replicated": {"Replicas": 3}},
            "TaskTemplate": {"ContainerSpec": {"Image": "nginx:latest"}},
        },
    },
    {
        "ID": "global0000000000",
        "Spec": {
            "Name": "agent",
            "Mode": {"Global": {}},
            "TaskTemplate": {"ContainerSpec": {"Image": "monitor-agent:1"}},
        },
    },
]
TASKS = [
    {"ServiceID": "service12345678", "DesiredState": "running"},
    {"ServiceID": "service12345678", "DesiredState": "running"},
    {"ServiceID": "service12345678", "DesiredState": "shutdown"},
    {"ServiceID": "global0000000000", "DesiredState": "running"},
]
STATS = {
    "cpu_stats": {"cpu_usage": {"total_usage": 300}, "system_cpu_usage": 1300, "online_cpus": 2},
    "precpu_stats": {"cpu_usage": {"total_usage": 100}, "system_cpu_usage": 1000},
    "memory_stats": {"usage": 50_000_000, "stats": {"inactive_file": 10_000_000}},
}
CONTAINERS = [
    {"Id": "abcdef1234567890", "Names": ["/nginx"], "Image": "nginx:latest", "State": "running",
     "Status": "Up 2 hours (healthy)", "Created": 1700000000},
    {"Id": "0123456789abcdef", "Names": ["/redis"], "Image": "redis:7", "State": "exited",
     "Status": "Exited (0) 5 minutes ago", "Created": 1700000001},
]


class FakeResponse:
    def __init__(self, status, body):
        self.status = status
        self._body = body

    def read(self):
        return self._body


class FakeConnection:
    """Shares one script list across instances (each request makes a new connection)."""

    def __init__(self, script):
        self._script = script
        self._current = None

    def request(self, method, path, headers=None):
        self._current = self._script.pop(0)

    def getresponse(self):
        status, obj = self._current
        return FakeResponse(status, json.dumps(obj).encode())

    def close(self):
        pass


def test_docker_inventory_parsed():
    script = [
        (200, VERSION),
        (200, INFO),
        (200, CONTAINERS),
        (200, NODES),
        (200, SERVICES),
        (200, TASKS),
        (200, STATS),
    ]
    collector = DockerCollector(connection_factory=lambda: FakeConnection(script))
    info = collector.collect()

    assert info.available is True
    assert info.engine_version == "24.0.7"
    assert info.swarm_node_state == "active"
    assert info.node_role == "manager"
    assert info.node_availability == "active"
    assert info.manager_status == "leader"
    assert len(info.containers) == 2
    names = [c.name for c in info.containers]
    assert names == ["nginx", "redis"]
    assert info.containers[0].id == "abcdef123456"
    assert info.containers[0].state == "running"
    assert info.containers[0].health == "healthy"
    assert info.containers[1].health is None  # no healthcheck -> null
    # Point-in-time stats: (300-100)/(1300-1000) * 2 cpus * 100 = 133.33%
    assert info.containers[0].cpu_percent == 133.33
    assert info.containers[0].memory_used_bytes == 40_000_000  # usage - inactive_file
    # Stats are scanned once per cadence: the second container reuses the cache.
    assert info.containers[1].cpu_percent is None


def test_services_parsed_on_manager():
    script = [(200, VERSION), (200, INFO), (200, []), (200, NODES), (200, SERVICES), (200, TASKS)]
    collector = DockerCollector(connection_factory=lambda: FakeConnection(script))
    info = collector.collect()
    assert [s.name for s in info.services] == ["agent", "web"]
    web = info.services[1]
    assert web.mode == "replicated"
    assert web.desired_replicas == 3
    assert web.running_replicas == 2  # /tasks aggregation: 2 running of 3 desired
    agent = info.services[0]
    assert agent.mode == "global"
    assert agent.image == "monitor-agent:1"


def test_worker_does_not_query_swarm_endpoints():
    info_only = dict(INFO)
    info_only["Swarm"] = {"LocalNodeState": "active", "NodeID": "x", "ControlAvailable": False}
    requested = []

    class RecordingConnection(FakeConnection):
        def request(self, method, path, headers=None):
            requested.append(path)
            super().request(method, path, headers=headers)

    script = [(200, VERSION), (200, info_only), (200, [])]
    collector = DockerCollector(
        connection_factory=lambda: RecordingConnection(script)
    )
    info = collector.collect()
    assert info.node_role == "worker"
    assert info.services is None
    assert info.node_availability is None
    assert all("/nodes" not in p and "/services" not in p for p in requested)


def test_worker_role():
    info_only = dict(INFO)
    info_only["Swarm"] = {"LocalNodeState": "active", "NodeID": "x", "ControlAvailable": False}
    script = [(200, VERSION), (200, info_only), (200, [])]
    collector = DockerCollector(connection_factory=lambda: FakeConnection(script))
    info = collector.collect()
    assert info.node_role == "worker"


def test_unavailable_socket_reports_false():
    def broken_factory():
        raise FileNotFoundError("no socket")

    collector = DockerCollector(connection_factory=broken_factory)
    info = collector.collect()
    assert info.available is False
    assert info.engine_version is None
    assert info.node_role is None


def test_http_error_is_unavailable():
    script = [(500, {"message": "boom"})] * 3
    collector = DockerCollector(connection_factory=lambda: FakeConnection(script))
    info = collector.collect()
    assert info.available is False


def test_read_only_endpoints_only():
    """The collector must only ever GET /version, /info, /containers, /nodes, /services."""
    requested = []

    class RecordingConnection(FakeConnection):
        def request(self, method, path, headers=None):
            requested.append((method, path))
            super().request(method, path, headers=headers)

    script = [
        (200, VERSION),
        (200, INFO),
        (200, CONTAINERS),
        (200, NODES),
        (200, SERVICES),
        (200, TASKS),
        (200, STATS),
    ]
    collector = DockerCollector(connection_factory=lambda: RecordingConnection(script))
    collector.collect()
    assert all(method == "GET" for method, _ in requested)
    allowed = ("/version", "/info", "/containers", "/nodes", "/services", "/tasks")
    assert all(p.startswith(allowed) for _, p in requested)
