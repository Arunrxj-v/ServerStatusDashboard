"""Unauthenticated liveness: /api/v1/health must be leak-free."""


async def test_health_unauthenticated_and_leak_free(env):
    r = await env.client.get("/api/v1/health")
    assert r.status_code == 200
    body = r.json()
    # EXACTLY the contract keys — no metrics, no node list, no version dump
    assert set(body) == {"status", "gateway_time", "uptime_seconds"}
    assert body["status"] == "ok"
    assert body["gateway_time"].endswith("Z")
    assert isinstance(body["uptime_seconds"], float)
    serialized = r.text
    for forbidden in ("node", "cpu", "memory", "credential", "token", "alert", "sql", "db"):
        assert forbidden not in serialized.lower()


async def test_health_works_even_with_garbage_auth(env):
    r = await env.client.get(
        "/api/v1/health", headers={"Authorization": "Bearer not-a-real-token"}
    )
    assert r.status_code == 200


async def test_root_liveness(env):
    r = await env.client.get("/")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


async def test_docs_disabled_by_default(env):
    r = await env.client.get("/docs")
    assert r.status_code == 404
    r = await env.client.get("/openapi.json")
    assert r.status_code == 404
