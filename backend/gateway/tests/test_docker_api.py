"""Docker/Swarm routes: auth, aggregation, degraded flag, freshness, empty DB.

Seeded snapshots exercise both a manager (services + containers) and a worker
(containers only), plus a node whose agent has no Docker access at all.
"""

from __future__ import annotations

from datetime import timedelta

from helpers import TEST_BASE_TIME, bearer, get_token, seed, telemetry


async def _client_view(env):
    cid, secret = await seed(env.app, "client")
    pair = await get_token(env.client, cid, secret)
    return bearer(pair["access_token"])


async def _agent(env, node_id: str) -> dict[str, str]:
    cid, secret = await seed(env.app, "agent", node_id=node_id)
    pair = await get_token(env.client, cid, secret)
    return bearer(pair["access_token"])


def _docker_payload(node_id: str, *, manager: bool, sequence: int = 1) -> dict:
    return telemetry(
        node_id=node_id,
        sequence=sequence,
        docker={
            "available": True,
            "engine_version": "27.5.1",
            "swarm_node_id": f"swarm-{node_id}",
            "swarm_node_state": "ready",
            "node_role": "manager" if manager else "worker",
            "node_availability": "active",
            "manager_status": "leader" if manager else None,
            "containers": [
                {
                    "id": f"c-{node_id}-1",
                    "name": "nginx.1",
                    "image": "nginx:latest",
                    "state": "running",
                    "status": "Up 2 hours",
                    "health": "healthy",
                    "restart_count": 0,
                },
                {
                    "id": f"c-{node_id}-2",
                    "name": "crashed",
                    "image": "app:1",
                    "state": "exited",
                    "status": "Exited (1)",
                    "health": None,
                    "restart_count": 4,
                },
            ],
            "services": (
                [
                    {
                        "id": "svc-1",
                        "name": "web",
                        "image": "nginx:latest",
                        "mode": "replicated",
                        "desired_replicas": 2,
                        "running_replicas": 1,
                    },
                    {
                        "id": "svc-2",
                        "name": "db",
                        "image": "postgres:16",
                        "mode": "replicated",
                        "desired_replicas": 1,
                        "running_replicas": 1,
                    },
                ]
                if manager
                else None
            ),
        },
    )


async def _ingest(env, headers: dict[str, str], payload: dict) -> None:
    r = await env.client.post("/api/v1/telemetry", json=payload, headers=headers)
    assert r.status_code == 200, r.text


class TestDockerAuth:
    async def test_all_routes_require_client_token(self, env):
        for path in ("/api/v1/docker/nodes", "/api/v1/docker/services", "/api/v1/docker/containers"):
            r = await env.client.get(path)
            assert r.status_code == 401, path
            assert r.json()["error"]["code"] == "UNAUTHORIZED"


class TestDockerNodes:
    async def test_empty_database(self, env):
        headers = await _client_view(env)
        r = await env.client.get("/api/v1/docker/nodes", headers=headers)
        assert r.status_code == 200
        body = r.json()
        assert body["nodes"] == []
        assert body["cluster"] == {"manager_count": 0, "node_count": 0, "nodes_reporting": 0}
        assert body["received_at"].endswith("Z")

    async def test_manager_worker_and_no_docker_node(self, env):
        manager = await _agent(env, "home-server")
        worker = await _agent(env, "hp-laptop")
        await _ingest(env, manager, _docker_payload("home-server", manager=True))
        await _ingest(env, worker, _docker_payload("hp-laptop", manager=False))

        headers = await _client_view(env)
        body = (await env.client.get("/api/v1/docker/nodes", headers=headers)).json()
        by_id = {n["node_id"]: n for n in body["nodes"]}
        assert by_id["home-server"]["node_role"] == "manager"
        assert by_id["home-server"]["containers_running"] == 1
        assert by_id["home-server"]["containers_total"] == 2
        assert by_id["hp-laptop"]["node_role"] == "worker"
        assert by_id["hp-laptop"]["manager_status"] is None
        # Fresh ingest -> fresh data.
        assert by_id["home-server"]["freshness"] == "live"
        assert body["cluster"]["manager_count"] == 1
        assert body["cluster"]["node_count"] == 2

    async def test_docker_unavailable_is_null_honest(self, env):
        headers_agent = await _agent(env, "home-server")
        # Telemetry without any docker section: agent has no Docker access.
        await _ingest(env, headers_agent, telemetry(node_id="home-server", sequence=1))
        headers = await _client_view(env)
        body = (await env.client.get("/api/v1/docker/nodes", headers=headers)).json()
        node = body["nodes"][0]
        assert node["available"] is False
        assert node["engine_version"] is None
        assert node["containers_total"] == 0
        assert body["cluster"]["nodes_reporting"] == 0

    async def test_stale_freshness_from_receipt_time(self, env):
        env.app.state.clock = lambda: TEST_BASE_TIME
        headers_agent = await _agent(env, "home-server")
        await _ingest(env, headers_agent, _docker_payload("home-server", manager=True))
        env.app.state.clock = lambda: TEST_BASE_TIME + timedelta(seconds=120)
        headers = await _client_view(env)
        body = (await env.client.get("/api/v1/docker/nodes", headers=headers)).json()
        assert body["nodes"][0]["freshness"] == "stale"


class TestDockerServices:
    async def test_services_aggregated_from_manager_with_degraded_flag(self, env):
        manager = await _agent(env, "home-server")
        worker = await _agent(env, "hp-laptop")
        await _ingest(env, manager, _docker_payload("home-server", manager=True))
        await _ingest(env, worker, _docker_payload("hp-laptop", manager=False))

        headers = await _client_view(env)
        body = (await env.client.get("/api/v1/docker/services", headers=headers)).json()
        services = {s["name"]: s for s in body["services"]}
        assert set(services) == {"web", "db"}  # worker contributes nothing
        assert services["web"]["degraded"] is True  # 1 running < 2 desired
        assert services["db"]["degraded"] is False
        assert services["web"]["node_id"] == "home-server"
        assert services["web"]["freshness"] == "live"

    async def test_no_services_when_no_manager(self, env):
        worker = await _agent(env, "hp-laptop")
        await _ingest(env, worker, _docker_payload("hp-laptop", manager=False))
        headers = await _client_view(env)
        body = (await env.client.get("/api/v1/docker/services", headers=headers)).json()
        assert body["services"] == []


class TestDockerContainers:
    async def test_containers_flat_with_node_id(self, env):
        manager = await _agent(env, "home-server")
        worker = await _agent(env, "hp-laptop")
        await _ingest(env, manager, _docker_payload("home-server", manager=True))
        await _ingest(env, worker, _docker_payload("hp-laptop", manager=False))

        headers = await _client_view(env)
        body = (await env.client.get("/api/v1/docker/containers", headers=headers)).json()
        assert len(body["containers"]) == 4
        assert {c["node_id"] for c in body["containers"]} == {"home-server", "hp-laptop"}
        crashed = [c for c in body["containers"] if c["name"] == "crashed"]
        assert len(crashed) == 2
        assert all(c["restart_count"] == 4 for c in crashed)
        # Health and availability stay independent: container exited, node live.
        assert all(c["freshness"] == "live" for c in body["containers"])
