"""Node status/overview/section routes, including stale statuses via injected clock."""

from __future__ import annotations

from datetime import timedelta

from helpers import TEST_BASE_TIME, bearer, get_token, seed, telemetry

from app.services.node_status_service import _gpu_summary


async def _client_view(env):
    cid, secret = await seed(env.app, "client")
    pair = await get_token(env.client, cid, secret)
    return bearer(pair["access_token"])


async def _agent_headers(env):
    cid, secret = await seed(env.app, "agent", node_id="home-server")
    pair = await get_token(env.client, cid, secret)
    return bearer(pair["access_token"])


class TestOverview:
    async def test_empty_overview(self, env):
        headers = await _client_view(env)
        r = await env.client.get("/api/v1/overview", headers=headers)
        assert r.status_code == 200
        body = r.json()
        assert body["cluster"] == {
            "swarm": False,
            "manager_count": 0,
            "node_count": 0,
            "nodes_ready": 0,
        }
        assert body["nodes"] == []
        assert body["gateway_time"].endswith("Z")

    async def test_overview_surfaces_metrics_and_docker(self, env):
        headers = await _agent_headers(env)
        payload = telemetry(sequence=1001)
        payload["docker"] = {
            "available": True,
            "engine_version": "27.0",
            "node_role": "manager",
            "manager_status": "leader",
            "swarm_node_state": "ready",
            "containers": [],
        }
        payload["ollama"] = {"available": True, "version": "0.5"}
        payload["temperatures"] = [{"label": "CPU", "celsius": 62.0, "source": "hwmon"}]
        payload["gpu"] = [
            {
                "vendor": "nvidia",
                "model": "NVIDIA GeForce GTX 1050",
                "utilization_percent": 25.0,
                "temperature_celsius": 47.0,
                "memory_used_bytes": 3_145_728,
                "memory_total_bytes": 4_294_967_296,
                "power_watts": None,
            },
            {"vendor": "nvidia", "model": "NVIDIA GeForce RTX 3060"},
        ]
        r = await env.client.post("/api/v1/telemetry", json=payload, headers=headers)
        assert r.status_code == 200

        view = await _client_view(env)
        r = await env.client.get("/api/v1/overview", headers=view)
        body = r.json()
        assert body["cluster"] == {
            "swarm": True,
            "manager_count": 1,
            "node_count": 1,
            "nodes_ready": 1,
        }
        entry = body["nodes"][0]
        assert entry["cpu_percent"] == 12.5
        assert entry["memory_used_percent"] == 42.0
        assert entry["temperature_celsius"] == 45.0  # cpu.temperature_celsius wins over sensors
        assert entry["rx_bytes_per_second"] == 1024.0
        assert entry["tx_bytes_per_second"] == 512.0
        assert entry["uptime_seconds"] == 86400
        assert entry["docker_node_role"] == "manager"
        assert entry["ollama_available"] is True
        assert entry["status"] == "online"
        assert entry["gpu_count"] == 2
        assert entry["gpu_vendor"] == "nvidia"
        assert entry["gpu_model"] == "NVIDIA GeForce GTX 1050"
        assert entry["gpu_utilization_percent"] == 25.0
        assert entry["gpu_temperature_celsius"] == 47.0
        assert entry["gpu_memory_used_bytes"] == 3_145_728
        assert entry["gpu_memory_total_bytes"] == 4_294_967_296
        assert entry["gpu_power_watts"] is None

    async def test_overview_without_gpu_uses_zero_and_nulls(self, env):
        headers = await _agent_headers(env)
        await env.client.post("/api/v1/telemetry", json=telemetry(sequence=1002), headers=headers)
        view = await _client_view(env)
        entry = (await env.client.get("/api/v1/overview", headers=view)).json()["nodes"][0]
        assert entry["gpu_count"] == 0
        assert entry["gpu_vendor"] is None
        assert entry["gpu_model"] is None
        assert entry["gpu_utilization_percent"] is None
        assert entry["gpu_temperature_celsius"] is None
        assert entry["gpu_memory_used_bytes"] is None
        assert entry["gpu_memory_total_bytes"] is None
        assert entry["gpu_power_watts"] is None


def test_gpu_summary_tolerates_malformed_payload():
    assert _gpu_summary({"gpu": "not-a-list"})["gpu_count"] == 0
    assert _gpu_summary({"gpu": [None]})["gpu_count"] == 0
    summary = _gpu_summary(
        {
            "gpu": [
                None,
                {
                    "vendor": 7,
                    "model": "",
                    "utilization_percent": True,
                    "temperature_celsius": float("nan"),
                },
            ]
        }
    )
    assert summary["gpu_count"] == 1
    assert summary["gpu_vendor"] is None
    assert summary["gpu_model"] is None
    assert summary["gpu_utilization_percent"] is None
    assert summary["gpu_temperature_celsius"] is None


class TestNodeRoutes:
    async def test_list_and_detail(self, env):
        agent_headers = await _agent_headers(env)
        await env.client.post("/api/v1/telemetry", json=telemetry(sequence=1), headers=agent_headers)
        view = await _client_view(env)

        r = await env.client.get("/api/v1/nodes", headers=view)
        body = r.json()
        assert set(body) == {"received_at", "nodes"}
        entry = body["nodes"][0]
        assert set(entry) == {
            "node_id",
            "hostname",
            "status",
            "freshness",
            "registered_at",
            "last_telemetry_at",
            "age_seconds",
            "agent_version",
            "capabilities",
        }
        assert entry["agent_version"] == "0.1.0"

        r = await env.client.get("/api/v1/nodes/home-server", headers=view)
        detail = r.json()
        assert detail["snapshot"]["cpu"]["usage_percent"] == 12.5

    async def test_unknown_node_404(self, env):
        view = await _client_view(env)
        r = await env.client.get("/api/v1/nodes/ghost", headers=view)
        assert r.status_code == 404
        assert r.json()["error"]["code"] == "NODE_NOT_FOUND"

    async def test_sections_passthrough_and_null_honesty(self, env):
        agent_headers = await _agent_headers(env)
        payload = telemetry(sequence=1)
        payload["storage"] = [
            {
                "device": "/dev/sda1",
                "mount_point": "/",
                "used_percent": 71.5,
                "total_bytes": 1024**3,
                "read_bytes_per_second": 10.0,
                "write_bytes_per_second": 20.0,
            }
        ]
        payload["process_summary"] = {
            "total_processes": 120,
            "collected_at": "2026-12-06T16:29:55Z",
            "top_cpu": [{"pid": 42, "name": "python3", "cpu_percent": 9.9, "memory_rss_bytes": 100}],
        }
        payload["gpu"] = [{"vendor": "amd", "model": "RADON", "utilization_percent": None}]
        await env.client.post("/api/v1/telemetry", json=payload, headers=agent_headers)
        view = await _client_view(env)

        r = await env.client.get("/api/v1/nodes/home-server/cpu", headers=view)
        assert r.json()["cpu"]["per_core"] == [10.0, 15.0]
        r = await env.client.get("/api/v1/nodes/home-server/memory", headers=view)
        assert r.json()["memory"]["used_percent"] == 42.0
        r = await env.client.get("/api/v1/nodes/home-server/disk", headers=view)
        assert r.json()["devices"][0]["mount_point"] == "/"
        r = await env.client.get("/api/v1/nodes/home-server/network", headers=view)
        net = r.json()
        assert net["interfaces"] == []
        assert net["totals"]["rx_bytes_per_second"] == 1024.0
        r = await env.client.get("/api/v1/nodes/home-server/processes", headers=view)
        ps = r.json()
        assert ps["collected_at"] == "2026-12-06T16:29:55Z"
        assert ps["process_summary"]["top_cpu"][0]["pid"] == 42
        r = await env.client.get("/api/v1/nodes/home-server/hardware", headers=view)
        hw = r.json()
        assert hw["gpu"][0]["utilization_percent"] is None  # honest null
        assert hw["system"]["hostname"] == "home-server.local"

    async def test_sections_are_null_before_first_telemetry(self, env):
        agent_headers = await _agent_headers(env)
        await env.client.post(
            "/api/v1/agents/register",
            json={"node_id": "home-server", "hostname": "h", "agent_version": "0.1.0", "schema_version": 1},
            headers=agent_headers,
        )
        view = await _client_view(env)
        r = await env.client.get("/api/v1/nodes/home-server/cpu", headers=view)
        assert r.status_code == 200
        assert r.json()["cpu"] is None
        r = await env.client.get("/api/v1/nodes/home-server", headers=view)
        assert r.json()["snapshot"] is None


class TestStaleStatusesViaInjectedClock:
    async def test_delayed_then_offline_through_the_api(self, env):
        agent_headers = await _agent_headers(env)
        # receipt stamped at the frozen base time so ages below are deterministic
        env.app.state.clock = lambda: TEST_BASE_TIME
        r = await env.client.post("/api/v1/telemetry", json=telemetry(sequence=1), headers=agent_headers)
        assert r.status_code == 200
        view = await _client_view(env)

        env.app.state.clock = lambda: TEST_BASE_TIME + timedelta(seconds=30)
        r = await env.client.get("/api/v1/nodes", headers=view)
        entry = r.json()["nodes"][0]
        assert (entry["status"], entry["freshness"]) == ("delayed", "delayed")

        env.app.state.clock = lambda: TEST_BASE_TIME + timedelta(seconds=75)
        r = await env.client.get("/api/v1/nodes", headers=view)
        entry = r.json()["nodes"][0]
        assert (entry["status"], entry["freshness"]) == ("offline", "stale")
