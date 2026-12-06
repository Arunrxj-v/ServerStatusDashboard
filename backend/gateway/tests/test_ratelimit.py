"""Rate limiting: 429 + Retry-After per the api-v1 token buckets."""

from __future__ import annotations

from helpers import bearer, get_token, seed, telemetry


class TestAuthRateLimit:
    async def test_token_route_10_per_minute_per_address(self, env):
        client_id, secret = await seed(env.app, "client")
        codes = []
        for _ in range(11):
            r = await env.client.post(
                "/api/v1/auth/token", json={"client_id": client_id, "client_secret": secret}
            )
            codes.append(r.status_code)
        assert codes[:10] == [200] * 10
        assert codes[10] == 429

    async def test_429_carries_retry_after_and_envelope(self, env):
        client_id, secret = await seed(env.app, "client")
        for _ in range(10):
            await env.client.post(
                "/api/v1/auth/token", json={"client_id": client_id, "client_secret": secret}
            )
        r = await env.client.post(
            "/api/v1/auth/token", json={"client_id": client_id, "client_secret": secret}
        )
        assert r.status_code == 429
        assert r.json()["error"]["code"] == "RATE_LIMITED"
        retry_after = r.headers.get("retry-after")
        assert retry_after is not None and int(retry_after) >= 1

    async def test_refresh_route_shares_the_auth_budget(self, env):
        """token and refresh are one route class (10/min per source address)."""
        client_id, secret = await seed(env.app, "client")
        for _ in range(10):
            await env.client.post(
                "/api/v1/auth/token", json={"client_id": client_id, "client_secret": secret}
            )
        r = await env.client.post("/api/v1/auth/refresh", json={"refresh_token": "anything"})
        assert r.status_code == 429


class TestCredentialRateLimit:
    async def test_telemetry_limit_is_per_credential(self, build_env):
        """120/min is production config; a small limit keeps the test deterministic.

        A token bucket refills while 120 real ingests execute, so the exact
        request index that trips it is timing-dependent — here we verify the
        per-credential semantics with a 3/min limit instead.
        """
        async with build_env(telemetry_rate_per_min=3) as env:
            agent_cid, agent_secret = await seed(env.app, "agent", node_id="home-server")
            other_cid, other_secret = await seed(env.app, "agent", node_id="other-node")
            agent_pair = await get_token(env.client, agent_cid, agent_secret)
            other_pair = await get_token(env.client, other_cid, other_secret)
            agent_headers = bearer(agent_pair["access_token"])
            other_headers = bearer(other_pair["access_token"])

            for seq in (1, 2, 3):
                r = await env.client.post(
                    "/api/v1/telemetry",
                    json=telemetry(node_id="home-server", sequence=seq),
                    headers=agent_headers,
                )
                assert r.status_code == 200

            r = await env.client.post(
                "/api/v1/telemetry",
                json=telemetry(node_id="home-server", sequence=999),
                headers=agent_headers,
            )
            assert r.status_code == 429
            assert r.json()["error"]["code"] == "RATE_LIMITED"
            assert int(r.headers["retry-after"]) >= 1

            # buckets are per-credential: the other agent is unaffected
            r = await env.client.post(
                "/api/v1/telemetry",
                json=telemetry(node_id="other-node", sequence=1),
                headers=other_headers,
            )
            assert r.status_code == 200

    async def test_ws_ticket_30_per_minute(self, env):
        client_id, secret = await seed(env.app, "client")
        pair = await get_token(env.client, client_id, secret)
        headers = bearer(pair["access_token"])
        for _ in range(30):
            r = await env.client.post("/api/v1/auth/ws-ticket", headers=headers)
            assert r.status_code == 200
        r = await env.client.post("/api/v1/auth/ws-ticket", headers=headers)
        assert r.status_code == 429
