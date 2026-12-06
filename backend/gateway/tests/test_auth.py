"""Auth flows: token issue, refresh rotation, reuse revocation, expiry, ws tickets."""

from __future__ import annotations

import pytest
from helpers import TEST_BASE_TIME, get_token, seed


def _error(r) -> dict:
    return r.json()["error"]


async def _client_creds(env) -> tuple[str, str]:
    return await seed(env.app, "client", name="tablet")


async def _agent_creds(env) -> tuple[str, str]:
    return await seed(env.app, "agent", node_id="home-server")


class TestTokenIssue:
    async def test_happy_path(self, env):
        client_id, secret = await _client_creds(env)
        r = await env.client.post(
            "/api/v1/auth/token", json={"client_id": client_id, "client_secret": secret}
        )
        assert r.status_code == 200
        body = r.json()
        assert body["token_type"] == "bearer"
        assert body["expires_in"] == 900
        assert r.headers["content-type"].startswith("application/json")
        # the access token actually works on an authenticated route
        headers = {"Authorization": f"Bearer {body['access_token']}"}
        nodes = await env.client.get("/api/v1/nodes", headers=headers)
        assert nodes.status_code == 200

    async def test_wrong_secret_401_envelope(self, env):
        client_id, _ = await _client_creds(env)
        r = await env.client.post(
            "/api/v1/auth/token", json={"client_id": client_id, "client_secret": "wrong-secret"}
        )
        assert r.status_code == 401
        assert _error(r)["code"] == "INVALID_CREDENTIALS"

    async def test_unknown_client_id_401(self, env):
        r = await env.client.post(
            "/api/v1/auth/token", json={"client_id": "ghost-1", "client_secret": "whatever"}
        )
        assert r.status_code == 401
        assert _error(r)["code"] == "INVALID_CREDENTIALS"

    async def test_missing_body_is_validation_error(self, env):
        r = await env.client.post("/api/v1/auth/token", json={})
        assert r.status_code == 422
        assert _error(r)["code"] == "VALIDATION_ERROR"


class TestRefresh:
    async def test_rotation_issues_new_tokens(self, env):
        client_id, secret = await _client_creds(env)
        pair = await get_token(env.client, client_id, secret)
        r = await env.client.post("/api/v1/auth/refresh", json={"refresh_token": pair["refresh_token"]})
        assert r.status_code == 200
        rotated = r.json()
        assert rotated["access_token"] != pair["access_token"]
        assert rotated["refresh_token"] != pair["refresh_token"]
        # the rotated pair is usable
        nodes = await env.client.get(
            "/api/v1/nodes", headers={"Authorization": f"Bearer {rotated['access_token']}"}
        )
        assert nodes.status_code == 200

    async def test_reuse_revokes_credential_wide_and_logs_security_event(self, env):
        client_id, secret = await _client_creds(env)
        pair = await get_token(env.client, client_id, secret)
        rotated = (
            await env.client.post("/api/v1/auth/refresh", json={"refresh_token": pair["refresh_token"]})
        ).json()

        # REUSE of the consumed refresh token
        r = await env.client.post("/api/v1/auth/refresh", json={"refresh_token": pair["refresh_token"]})
        assert r.status_code == 401
        assert _error(r)["code"] == "INVALID_REFRESH"

        # ALL tokens of the credential are dead: the rotated pair included
        dead = await env.client.get(
            "/api/v1/nodes", headers={"Authorization": f"Bearer {rotated['access_token']}"}
        )
        assert dead.status_code == 401
        dead_refresh = await env.client.post(
            "/api/v1/auth/refresh", json={"refresh_token": rotated["refresh_token"]}
        )
        assert dead_refresh.status_code == 401

        # the security event was persisted
        from app.db.models import SecurityEventRow

        async with env.app.state.session_factory() as session:
            from sqlalchemy import select

            stmt = select(SecurityEventRow).where(SecurityEventRow.kind == "refresh_reuse")
            events = list((await session.execute(stmt)).scalars())
        assert len(events) == 1
        assert events[0].detail["client_id"] == client_id

        # the credential itself survives: the operator can re-authenticate
        fresh = await env.client.post(
            "/api/v1/auth/token", json={"client_id": client_id, "client_secret": secret}
        )
        assert fresh.status_code == 200

    async def test_garbage_refresh_token_401(self, env):
        r = await env.client.post("/api/v1/auth/refresh", json={"refresh_token": "nonsense"})
        assert r.status_code == 401
        assert _error(r)["code"] == "INVALID_REFRESH"

    async def test_access_token_cannot_be_used_as_refresh(self, env):
        client_id, secret = await _client_creds(env)
        pair = await get_token(env.client, client_id, secret)
        r = await env.client.post("/api/v1/auth/refresh", json={"refresh_token": pair["access_token"]})
        assert r.status_code == 401
        assert _error(r)["code"] == "INVALID_REFRESH"


class TestExpiryAndRevocation:
    async def test_expired_access_token_401(self, build_env):
        async with build_env(access_token_ttl_s=0) as env:
            client_id, secret = await seed(env.app, "client")
            pair = await get_token(env.client, client_id, secret)
            r = await env.client.get(
                "/api/v1/nodes", headers={"Authorization": f"Bearer {pair['access_token']}"}
            )
            assert r.status_code == 401
            assert r.json()["error"]["code"] == "UNAUTHORIZED"

    async def test_no_bearer_header_401(self, env):
        r = await env.client.get("/api/v1/nodes")
        assert r.status_code == 401
        assert r.json()["error"]["code"] == "UNAUTHORIZED"

    async def test_malformed_bearer_401(self, env):
        r = await env.client.get("/api/v1/nodes", headers={"Authorization": "Token abc"})
        assert r.status_code == 401

    async def test_revoked_credential_401_at_auth(self, env):
        from app.db.repositories import Repositories
        from app.services.auth_service import AuthService

        client_id, secret = await _client_creds(env)
        async with env.app.state.session_factory() as session:
            repos = Repositories.for_session(session)
            row = await repos.credentials.get_by_client_id(client_id)
            await AuthService(repos, env.app.state.settings).revoke_credential(row.id, TEST_BASE_TIME)
        r = await env.client.post(
            "/api/v1/auth/token", json={"client_id": client_id, "client_secret": secret}
        )
        assert r.status_code == 401
        assert r.json()["error"]["code"] == "INVALID_CREDENTIALS"


class TestWsTickets:
    async def test_ticket_flow(self, env):
        client_id, secret = await _client_creds(env)
        pair = await get_token(env.client, client_id, secret)
        ws_headers = {"Authorization": f"Bearer {pair['access_token']}"}
        r = await env.client.post("/api/v1/auth/ws-ticket", headers=ws_headers)
        assert r.status_code == 200
        body = r.json()
        assert set(body) == {"ticket", "expires_in"}
        assert body["expires_in"] == 30

    async def test_agent_credential_cannot_get_ticket(self, env):
        client_id, secret = await _agent_creds(env)
        pair = await get_token(env.client, client_id, secret)
        ws_headers = {"Authorization": f"Bearer {pair['access_token']}"}
        r = await env.client.post("/api/v1/auth/ws-ticket", headers=ws_headers)
        assert r.status_code == 403
        assert r.json()["error"]["code"] == "INVALID_CREDENTIAL_KIND"

    async def test_ticket_requires_auth(self, env):
        r = await env.client.post("/api/v1/auth/ws-ticket")
        assert r.status_code == 401


@pytest.mark.parametrize("route", ["/api/v1/nodes", "/api/v1/overview", "/api/v1/alerts"])
async def test_client_routes_require_auth(env, route):
    r = await env.client.get(route)
    assert r.status_code == 401


async def test_agent_credential_cannot_use_client_routes(env):
    client_id, secret = await _agent_creds(env)
    pair = await get_token(env.client, client_id, secret)
    r = await env.client.get("/api/v1/nodes", headers={"Authorization": f"Bearer {pair['access_token']}"})
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "INVALID_CREDENTIAL_KIND"
