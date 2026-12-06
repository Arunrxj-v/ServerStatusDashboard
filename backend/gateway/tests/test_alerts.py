"""Alert rules: open-on-sustain, resolve-on-clear, node_offline via the tick."""

from __future__ import annotations

from datetime import timedelta

from helpers import TEST_BASE_TIME, bearer, get_token, seed, telemetry


async def _agent_headers(env):
    cid, secret = await seed(env.app, "agent", node_id="home-server")
    pair = await get_token(env.client, cid, secret)
    return bearer(pair["access_token"])


async def _client_view(env):
    cid, secret = await seed(env.app, "client")
    pair = await get_token(env.client, cid, secret)
    return bearer(pair["access_token"])


async def _post(env, headers, payload, offset_s=0):
    env.app.state.clock = lambda offset_s=offset_s: TEST_BASE_TIME + timedelta(seconds=offset_s)
    r = await env.client.post("/api/v1/telemetry", json=payload, headers=headers)
    assert r.status_code == 200, r.text


class TestSustainedRules:
    async def test_cpu_high_needs_three_consecutive(self, env):
        headers = await _agent_headers(env)
        view = await _client_view(env)

        hot = {"usage_percent": 95.0}
        await _post(env, headers, telemetry(sequence=1, cpu=hot), 0)
        await _post(env, headers, telemetry(sequence=2, cpu=hot), 2)
        r = await env.client.get("/api/v1/alerts", headers=view)
        assert r.json()["alerts"] == []  # two samples are not enough

        await _post(env, headers, telemetry(sequence=3, cpu=hot), 4)
        r = await env.client.get("/api/v1/alerts", headers=view)
        alerts = r.json()["alerts"]
        assert len(alerts) == 1
        alert = alerts[0]
        assert alert["rule"] == "cpu_high"
        assert alert["state"] == "open"
        assert alert["severity"] == "warning"
        assert alert["details"]["value"] == 95.0
        assert alert["opened_at"].endswith("Z")
        assert alert["resolved_at"] is None

        # a single good sample resolves it
        await _post(env, headers, telemetry(sequence=4, cpu={"usage_percent": 30.0}), 6)
        r = await env.client.get("/api/v1/alerts?state=all", headers=view)
        assert [(a["rule"], a["state"]) for a in r.json()["alerts"]] == [("cpu_high", "resolved")]
        r = await env.client.get("/api/v1/alerts", headers=view)
        assert r.json()["alerts"] == []

    async def test_streak_break_resets_sustain_counter(self, env):
        headers = await _agent_headers(env)
        view = await _client_view(env)
        hot = {"usage_percent": 95.0}

        await _post(env, headers, telemetry(sequence=1, cpu=hot), 0)
        await _post(env, headers, telemetry(sequence=2, cpu=hot), 2)
        await _post(env, headers, telemetry(sequence=3, cpu={"usage_percent": 12.0}), 4)  # reset
        await _post(env, headers, telemetry(sequence=4, cpu=hot), 6)
        await _post(env, headers, telemetry(sequence=5, cpu=hot), 8)
        r = await env.client.get("/api/v1/alerts", headers=view)
        assert r.json()["alerts"] == []  # never reached 3 consecutive

    async def test_memory_high_three_samples(self, env):
        headers = await _agent_headers(env)
        view = await _client_view(env)
        for i in range(3):
            payload = telemetry(sequence=i + 1)
            payload["memory"]["used_percent"] = 94.0
            await _post(env, headers, payload, i * 2)
        r = await env.client.get("/api/v1/alerts", headers=view)
        assert [a["rule"] for a in r.json()["alerts"]] == ["memory_high"]

    async def test_disk_high_needs_five_samples_any_mount(self, env):
        headers = await _agent_headers(env)
        view = await _client_view(env)
        full_mount = [{"mount_point": "/data", "used_percent": 96.0}]
        for i in range(4):
            await _post(env, headers, telemetry(sequence=i + 1, storage=full_mount), i * 2)
        r = await env.client.get("/api/v1/alerts", headers=view)
        assert r.json()["alerts"] == []  # four are not enough

        await _post(env, headers, telemetry(sequence=5, storage=full_mount), 8)
        r = await env.client.get("/api/v1/alerts", headers=view)
        alert = r.json()["alerts"][0]
        assert alert["rule"] == "disk_high"
        assert alert["details"]["mount_point"] == "/data"

    async def test_temperature_high_is_immediate(self, env):
        headers = await _agent_headers(env)
        view = await _client_view(env)
        hot = [{"label": "CPU", "celsius": 91.0, "source": "hwmon"}]
        await _post(env, headers, telemetry(sequence=1, temperatures=hot), 0)
        r = await env.client.get("/api/v1/alerts", headers=view)
        assert [a["rule"] for a in r.json()["alerts"]] == ["temperature_high"]
        assert r.json()["alerts"][0]["details"]["label"] == "CPU"


class TestNodeOffline:
    async def test_offline_opens_on_tick_and_resolves_on_telemetry(self, env):
        headers = await _agent_headers(env)
        view = await _client_view(env)
        from app.main import alert_tick

        await _post(env, headers, telemetry(sequence=1), 0)

        # nothing while fresh
        await alert_tick(env.app)
        r = await env.client.get("/api/v1/alerts", headers=view)
        assert r.json()["alerts"] == []

        # 2 minutes later the alert-engine tick opens node_offline
        env.app.state.clock = lambda: TEST_BASE_TIME + timedelta(seconds=120)
        await alert_tick(env.app)
        r = await env.client.get("/api/v1/alerts", headers=view)
        alerts = r.json()["alerts"]
        assert len(alerts) == 1
        assert alerts[0]["rule"] == "node_offline"
        assert alerts[0]["severity"] == "critical"
        assert alerts[0]["details"]["age_seconds"] == 120.0

        # telemetry resumes -> resolved on ingest, without waiting for a tick
        await _post(env, headers, telemetry(sequence=2), 122)
        r = await env.client.get("/api/v1/alerts", headers=view)
        assert r.json()["alerts"] == []

    async def test_never_seen_node_never_alerts_offline(self, env):
        headers = await _agent_headers(env)
        view = await _client_view(env)
        from app.main import alert_tick

        # register only; no telemetry ever
        await env.client.post(
            "/api/v1/agents/register",
            json={
                "node_id": "home-server",
                "hostname": "h",
                "agent_version": "0.1.0",
                "schema_version": 1,
            },
            headers=headers,
        )
        env.app.state.clock = lambda: TEST_BASE_TIME + timedelta(hours=1)
        await alert_tick(env.app)
        r = await env.client.get("/api/v1/alerts", headers=view)
        assert r.json()["alerts"] == []
