"""Agent registration/heartbeat and the telemetry ingest pipeline."""

from __future__ import annotations

import json

import pytest
from helpers import BOOT_A, BOOT_B, bearer, get_token, heartbeat_payload, register_payload, seed, telemetry


@pytest.fixture
async def agent_env(env):
    client_id, secret = await seed(env.app, "agent", node_id="home-server")
    pair = await get_token(env.client, client_id, secret)
    env.agent_headers = bearer(pair["access_token"])
    env.agent_client_id = client_id
    env.agent_secret = secret
    return env


class TestRegisterAndHeartbeat:
    async def test_register_then_heartbeat(self, agent_env):
        r = await agent_env.client.post(
            "/api/v1/agents/register", json=register_payload(), headers=agent_env.agent_headers
        )
        assert r.status_code == 200
        assert r.json()["node_id"] == "home-server"
        assert "received_at" in r.json()

        r = await agent_env.client.post(
            "/api/v1/agents/heartbeat", json=heartbeat_payload(), headers=agent_env.agent_headers
        )
        assert r.status_code == 200
        assert "received_at" in r.json()

        # the node is visible (unknown until telemetry arrives)
        client_id, secret = await seed(agent_env.app, "client")
        pair = await get_token(agent_env.client, client_id, secret)
        nodes = await agent_env.client.get("/api/v1/nodes", headers=bearer(pair["access_token"]))
        entry = nodes.json()["nodes"][0]
        assert entry["node_id"] == "home-server"
        assert entry["status"] == "unknown"
        assert entry["capabilities"] == ["cpu", "memory", "network"]
        assert entry["hostname"] == "home-server.local"

    async def test_register_is_idempotent_and_keeps_first_registered_at(self, agent_env):
        first = (
            await agent_env.client.post(
                "/api/v1/agents/register", json=register_payload(), headers=agent_env.agent_headers
            )
        ).json()
        second = await agent_env.client.post(
            "/api/v1/agents/register", json=register_payload(), headers=agent_env.agent_headers
        )
        assert second.status_code == 200

        from sqlalchemy import select

        from app.db.models import NodeRow

        async with agent_env.app.state.session_factory() as session:
            stmt = select(NodeRow).where(NodeRow.node_id == "home-server")
            row = (await session.execute(stmt)).scalar_one()
        assert row.registered_at.isoformat()[:19] == first["received_at"][:19]

    async def test_client_credential_cannot_register(self, env):
        client_id, secret = await seed(env.app, "client")
        pair = await get_token(env.client, client_id, secret)
        r = await env.client.post(
            "/api/v1/agents/register", json=register_payload(), headers=bearer(pair["access_token"])
        )
        assert r.status_code == 403


class TestIngest:
    async def test_telemetry_accepted_and_node_online(self, agent_env):
        r = await agent_env.client.post(
            "/api/v1/telemetry", json=telemetry(sequence=1001), headers=agent_env.agent_headers
        )
        assert r.status_code == 200
        receipt = r.json()
        assert receipt["node_id"] == "home-server"
        assert receipt["sequence"] == 1001
        # gateway receipt time, not the agent's claimed timestamp
        assert receipt["received_at"].endswith("Z")

        client_id, secret = await seed(agent_env.app, "client")
        pair = await get_token(agent_env.client, client_id, secret)
        nodes = await agent_env.client.get("/api/v1/nodes", headers=bearer(pair["access_token"]))
        entry = nodes.json()["nodes"][0]
        assert entry["status"] == "online"
        assert entry["freshness"] == "live"
        assert entry["age_seconds"] is not None and entry["age_seconds"] < 15

    async def test_telemetry_without_prior_registration_creates_node(self, env):
        client_id, secret = await seed(env.app, "agent", node_id="orphan-node")
        pair = await get_token(env.client, client_id, secret)
        r = await env.client.post(
            "/api/v1/telemetry",
            json=telemetry(node_id="orphan-node", sequence=1),
            headers=bearer(pair["access_token"]),
        )
        assert r.status_code == 200
        await env.client.get("/api/v1/nodes", headers=bearer(pair["access_token"]))
        # agent credentials can read nothing client-side, so check via a client cred
        cid, cs = await seed(env.app, "client")
        cp = await get_token(env.client, cid, cs)
        r = await env.client.get("/api/v1/nodes", headers=bearer(cp["access_token"]))
        assert [n["node_id"] for n in r.json()["nodes"]] == ["orphan-node"]

    async def test_sequence_duplicate_409(self, agent_env):
        headers = agent_env.agent_headers
        assert (
            await agent_env.client.post("/api/v1/telemetry", json=telemetry(sequence=100), headers=headers)
        ).status_code == 200
        replay = await agent_env.client.post(
            "/api/v1/telemetry", json=telemetry(sequence=100), headers=headers
        )
        assert replay.status_code == 409
        err = replay.json()["error"]
        assert err["code"] == "TELEMETRY_DUPLICATE"
        assert err["detail"]["last_sequence"] == 100

        lower = await agent_env.client.post(
            "/api/v1/telemetry", json=telemetry(sequence=99), headers=headers
        )
        assert lower.status_code == 409

        higher = await agent_env.client.post(
            "/api/v1/telemetry", json=telemetry(sequence=101), headers=headers
        )
        assert higher.status_code == 200

    async def test_new_boot_id_resets_sequence(self, agent_env):
        headers = agent_env.agent_headers
        assert (
            await agent_env.client.post(
                "/api/v1/telemetry", json=telemetry(sequence=5000, boot_id=BOOT_A), headers=headers
            )
        ).status_code == 200
        # a restarted agent restarts its sequence with a new boot_id
        r = await agent_env.client.post(
            "/api/v1/telemetry", json=telemetry(sequence=1, boot_id=BOOT_B), headers=headers
        )
        assert r.status_code == 200
        # and now sequence must again increase within THAT boot
        dup = await agent_env.client.post(
            "/api/v1/telemetry", json=telemetry(sequence=1, boot_id=BOOT_B), headers=headers
        )
        assert dup.status_code == 409

    async def test_null_boot_id_keeps_sequence_dedup(self, agent_env):
        headers = agent_env.agent_headers
        assert (
            await agent_env.client.post(
                "/api/v1/telemetry", json=telemetry(sequence=10, boot_id=None), headers=headers
            )
        ).status_code == 200
        r = await agent_env.client.post(
            "/api/v1/telemetry", json=telemetry(sequence=10, boot_id=None), headers=headers
        )
        assert r.status_code == 409

    async def test_node_mismatch_403_and_auto_revoke_after_five(self, env):
        client_id, secret = await seed(env.app, "agent", node_id="home-server")
        pair = await get_token(env.client, client_id, secret)
        headers = bearer(pair["access_token"])

        for i in range(4):
            r = await env.client.post(
                "/api/v1/telemetry",
                json=telemetry(node_id="intruder-node", sequence=i + 1),
                headers=headers,
            )
            assert r.status_code == 403
            err = r.json()["error"]
            assert err["code"] == "NODE_MISMATCH"
            assert err["detail"]["bound_node_id"] == "home-server"
            assert err["detail"]["credential_autorevoked"] is False

        # the 5th mismatch trips the auto-revoke
        r = await env.client.post(
            "/api/v1/telemetry", json=telemetry(node_id="intruder-node", sequence=99), headers=headers
        )
        assert r.status_code == 403
        assert r.json()["error"]["detail"]["credential_autorevoked"] is True

        # everything the credential could do is now dead
        r = await env.client.post(
            "/api/v1/telemetry", json=telemetry(node_id="home-server", sequence=1), headers=headers
        )
        assert r.status_code == 401

        from sqlalchemy import select

        from app.db.models import SecurityEventRow

        async with env.app.state.session_factory() as session:
            rows = list(
                (
                    await session.execute(
                        select(SecurityEventRow).where(SecurityEventRow.kind == "node_mismatch_auto_revoke")
                    )
                ).scalars()
            )
        assert len(rows) == 1
        assert rows[0].detail["attempted_node_id"] == "intruder-node"

    async def test_oversized_payload_413(self, agent_env):
        big = telemetry(sequence=2000)
        big["cpu"] = {"per_core": [1.0] * 70000}  # > 256 KiB serialized
        r = await agent_env.client.post(
            "/api/v1/telemetry", content=json.dumps(big).encode(), headers=agent_env.agent_headers
        )
        assert r.status_code == 413
        assert r.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"

    async def test_oversized_via_content_length_middleware(self, agent_env):
        # middleware rejects on the declared Content-Length alone
        r = await agent_env.client.post(
            "/api/v1/telemetry",
            content=b"x" * 300000,
            headers={**agent_env.agent_headers, "Content-Type": "application/json"},
        )
        assert r.status_code == 413

    async def test_malformed_json_422_envelope(self, agent_env):
        r = await agent_env.client.post(
            "/api/v1/telemetry", content=b"{ this is not json", headers=agent_env.agent_headers
        )
        assert r.status_code == 422
        assert r.json()["error"]["code"] == "VALIDATION_ERROR"

    async def test_invalid_field_422_with_field_detail(self, agent_env):
        bad = telemetry(sequence=1001)
        bad["cpu"] = {"usage_percent": "not-a-number"}
        r = await agent_env.client.post("/api/v1/telemetry", json=bad, headers=agent_env.agent_headers)
        assert r.status_code == 422
        err = r.json()["error"]
        assert err["code"] == "VALIDATION_ERROR"
        fields = [d["field"] for d in err["detail"]]
        assert "cpu.usage_percent" in fields

    async def test_extra_fields_rejected_by_strict_contract(self, agent_env):
        noisy = telemetry(sequence=1002)
        noisy["surprise_field"] = True
        r = await agent_env.client.post("/api/v1/telemetry", json=noisy, headers=agent_env.agent_headers)
        assert r.status_code == 422

    async def test_unsupported_schema_version_415(self, agent_env):
        future = telemetry(sequence=1003)
        future["schema_version"] = 2
        r = await agent_env.client.post("/api/v1/telemetry", json=future, headers=agent_env.agent_headers)
        assert r.status_code == 415
        assert r.json()["error"]["code"] == "UNSUPPORTED_SCHEMA"

    async def test_client_credential_cannot_post_telemetry(self, env):
        client_id, secret = await seed(env.app, "client")
        pair = await get_token(env.client, client_id, secret)
        r = await env.client.post(
            "/api/v1/telemetry", json=telemetry(), headers=bearer(pair["access_token"])
        )
        assert r.status_code == 403

    async def test_node_id_pattern_enforced(self, agent_env):
        bad = telemetry(node_id="Home Server!", sequence=1)
        r = await agent_env.client.post("/api/v1/telemetry", json=bad, headers=agent_env.agent_headers)
        assert r.status_code == 422

    async def test_degraded_via_collection_errors(self, agent_env):
        payload = telemetry(sequence=1004)
        payload["health"]["collection_errors"] = 3
        r = await agent_env.client.post("/api/v1/telemetry", json=payload, headers=agent_env.agent_headers)
        assert r.status_code == 200
        cid, cs = await seed(agent_env.app, "client")
        cp = await get_token(agent_env.client, cid, cs)
        r = await agent_env.client.get("/api/v1/nodes", headers=bearer(cp["access_token"]))
        assert r.json()["nodes"][0]["status"] == "degraded"
