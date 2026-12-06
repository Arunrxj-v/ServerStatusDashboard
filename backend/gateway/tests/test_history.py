"""History: 10 s downsampling with an injected clock, clamping, ranges."""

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


class TestDownsampling:
    async def test_10s_resolution_latest_wins_per_bucket(self, env):
        agent_headers = await _agent_headers(env)
        # seven posts at 2 s cadence (the agent's real cadence) across 12 s
        for i, offset in enumerate(range(0, 14, 2)):
            env.app.state.clock = lambda offset=offset: TEST_BASE_TIME + timedelta(seconds=offset)
            payload = telemetry(sequence=2000 + i)
            payload["cpu"]["usage_percent"] = float(1000 + i)
            payload["network"]["rx_bytes_per_second"] = float(2000 + i)
            r = await env.client.post("/api/v1/telemetry", json=payload, headers=agent_headers)
            assert r.status_code == 200

        view = await _client_view(env)
        r = await env.client.get(
            "/api/v1/history/cpu", params={"node_id": "home-server", "minutes": 60}, headers=view
        )
        body = r.json()
        assert body["minutes"] == 60
        samples = body["samples"]
        # offsets 0,2,4,6,8 -> bucket :00 ; offsets 10,12 -> bucket :10
        assert len(samples) == 2
        assert samples[0]["t"] == "2026-12-06T17:00:00.000Z"
        assert samples[0]["v"] == 1004.0  # latest sample within the first bucket wins
        assert samples[1]["t"] == "2026-12-06T17:00:10.000Z"
        assert samples[1]["v"] == 1006.0

    async def test_network_series_has_rx_and_tx(self, env):
        agent_headers = await _agent_headers(env)
        env.app.state.clock = lambda: TEST_BASE_TIME
        payload = telemetry(sequence=1)
        payload["network"]["rx_bytes_per_second"] = 1234.5
        payload["network"]["tx_bytes_per_second"] = 987.5
        await env.client.post("/api/v1/telemetry", json=payload, headers=agent_headers)
        view = await _client_view(env)
        r = await env.client.get(
            "/api/v1/history/network", params={"node_id": "home-server", "minutes": 5}, headers=view
        )
        sample = r.json()["samples"][0]
        assert sample["rx"] == 1234.5
        assert sample["tx"] == 987.5

    async def test_null_metrics_stay_null(self, env):
        agent_headers = await _agent_headers(env)
        payload = telemetry(sequence=1, cpu={"usage_percent": None}, memory={"used_percent": None})
        await env.client.post("/api/v1/telemetry", json=payload, headers=agent_headers)
        view = await _client_view(env)
        r = await env.client.get(
            "/api/v1/history/memory", params={"node_id": "home-server", "minutes": 5}, headers=view
        )
        assert r.json()["samples"][0]["v"] is None


class TestClampingAndErrors:
    async def test_minutes_clamped_both_ways(self, env):
        agent_headers = await _agent_headers(env)
        await env.client.post("/api/v1/telemetry", json=telemetry(sequence=1), headers=agent_headers)
        view = await _client_view(env)

        low = await env.client.get(
            "/api/v1/history/cpu", params={"node_id": "home-server", "minutes": 1}, headers=view
        )
        assert low.json()["minutes"] == 5
        high = await env.client.get(
            "/api/v1/history/cpu", params={"node_id": "home-server", "minutes": 999999}, headers=view
        )
        assert high.json()["minutes"] == 4320

    async def test_unknown_node_404(self, env):
        view = await _client_view(env)
        r = await env.client.get(
            "/api/v1/history/cpu", params={"node_id": "ghost", "minutes": 60}, headers=view
        )
        assert r.status_code == 404
        assert r.json()["error"]["code"] == "NODE_NOT_FOUND"

    async def test_missing_node_id_param_422(self, env):
        view = await _client_view(env)
        r = await env.client.get("/api/v1/history/cpu", headers=view)
        assert r.status_code == 422
        assert r.json()["error"]["code"] == "VALIDATION_ERROR"
