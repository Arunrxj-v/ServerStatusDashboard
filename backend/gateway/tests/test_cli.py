"""Admin CLI round-trips: create, list, revoke, migrate."""

from __future__ import annotations

import re
from pathlib import Path

import sqlalchemy as sa

from app import cli
from app.core.config import Settings
from app.db.migrations import run_migrations
from app.main import create_app


def _test_client(application):
    from starlette.testclient import TestClient  # deferred (pytest filter handles the warning)

    return TestClient(application)


def _run(args: list[str]) -> int:
    return cli.main(args)


def _parse_credential_output(output: str) -> tuple[str, str]:
    client_id = re.search(r"client_id:\s+(\S+)", output).group(1)
    secret = re.search(r"client_secret:\s+(\S+)", output).group(1)
    return client_id, secret


class TestCreateCredential:
    def test_create_agent_requires_node_id(self, db_path, monkeypatch, capsys):
        monkeypatch.setenv("HOMELAB_GATEWAY_DB_PATH", db_path)
        assert _run(["create-credential", "--kind", "agent"]) == 1
        assert "node-id" in capsys.readouterr().err

    def test_create_client_rejects_node_id(self, db_path, monkeypatch, capsys):
        monkeypatch.setenv("HOMELAB_GATEWAY_DB_PATH", db_path)
        assert _run(["create-credential", "--kind", "client", "--node-id", "x"]) == 1

    def test_create_agent_prints_secret_once(self, db_path, monkeypatch, capsys):
        monkeypatch.setenv("HOMELAB_GATEWAY_DB_PATH", db_path)
        assert _run(["create-credential", "--kind", "agent", "--node-id", "home-server"]) == 0
        out = capsys.readouterr().out
        client_id, secret = _parse_credential_output(out)
        assert client_id.startswith("agent-")
        assert "shown ONCE" in out

        # the secret is stored ONLY as a scrypt hash
        engine = sa.create_engine(f"sqlite:///{db_path}")
        with engine.connect() as conn:
            row = conn.execute(
                sa.text("SELECT secret_salt, secret_hash FROM credentials WHERE client_id=:cid"),
                {"cid": client_id},
            ).one()
        assert secret not in row.secret_hash
        assert len(bytes.fromhex(row.secret_hash)) == 32
        engine.dispose()

    def test_created_secret_authenticates_via_api(self, db_path, monkeypatch, capsys, settings):
        monkeypatch.setenv("HOMELAB_GATEWAY_DB_PATH", db_path)
        assert _run(["create-credential", "--kind", "agent", "--node-id", "home-server"]) == 0
        client_id, secret = _parse_credential_output(capsys.readouterr().out)

        application = create_app(Settings(db_path=db_path))
        with _test_client(application) as c:
            r = c.post("/api/v1/auth/token", json={"client_id": client_id, "client_secret": secret})
            assert r.status_code == 200
            token = r.json()["access_token"]
            r = c.post(
                "/api/v1/telemetry",
                json={
                    "schema_version": 1,
                    "node_id": "home-server",
                    "sequence": 1,
                    "timestamp": "2026-12-06T16:30:00Z",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
            assert r.status_code == 200


class TestListAndRevoke:
    def test_list_shows_credentials(self, db_path, monkeypatch, capsys):
        monkeypatch.setenv("HOMELAB_GATEWAY_DB_PATH", db_path)
        assert _run(["create-credential", "--kind", "agent", "--node-id", "home-server"]) == 0
        cid_agent, _ = _parse_credential_output(capsys.readouterr().out)
        assert _run(["create-credential", "--kind", "client", "--name", "tablet"]) == 0
        cid_client, _ = _parse_credential_output(capsys.readouterr().out)

        assert _run(["list-credentials"]) == 0
        listing = capsys.readouterr().out
        assert cid_agent in listing
        assert cid_client in listing
        assert "home-server" in listing
        assert "tablet" in listing

    def test_revoke_round_trip(self, db_path, monkeypatch, capsys):
        monkeypatch.setenv("HOMELAB_GATEWAY_DB_PATH", db_path)
        assert _run(["create-credential", "--kind", "client", "--name", "tablet"]) == 0
        client_id, secret = _parse_credential_output(capsys.readouterr().out)

        application = create_app(Settings(db_path=db_path))
        with _test_client(application) as c:
            pair = c.post(
                "/api/v1/auth/token", json={"client_id": client_id, "client_secret": secret}
            ).json()
            assert "access_token" in pair

        assert _run(["revoke-credential", "--client-id", client_id]) == 0
        assert "revoked" in capsys.readouterr().out

        with _test_client(application) as c:
            r = c.post("/api/v1/auth/token", json={"client_id": client_id, "client_secret": secret})
            assert r.status_code == 401
            # already-issued tokens are dead too
            r = c.get("/api/v1/nodes", headers={"Authorization": f"Bearer {pair['access_token']}"})
            assert r.status_code == 401

        # revoking twice is a no-op, not an error
        assert _run(["revoke-credential", "--client-id", client_id]) == 0

    def test_revoke_unknown_client_fails_cleanly(self, db_path, monkeypatch, capsys):
        monkeypatch.setenv("HOMELAB_GATEWAY_DB_PATH", db_path)
        run_migrations(db_path)
        assert _run(["revoke-credential", "--client-id", "ghost"]) == 1
        assert "no credential" in capsys.readouterr().err


class TestMigrate:
    def test_migrate_creates_schema(self, db_path, monkeypatch, capsys):
        monkeypatch.setenv("HOMELAB_GATEWAY_DB_PATH", db_path)
        assert _run(["migrate"]) == 0
        assert "head" in capsys.readouterr().out
        engine = sa.create_engine(f"sqlite:///{db_path}")
        tables = sa.inspect(engine).get_table_names()
        expected = {
            "alembic_version",
            "alerts",
            "credentials",
            "history_samples",
            "node_snapshots",
            "nodes",
            "security_events",
            "tokens",
        }
        assert expected == set(tables)
        engine.dispose()

    def test_migrate_is_idempotent(self, db_path, monkeypatch):
        monkeypatch.setenv("HOMELAB_GATEWAY_DB_PATH", db_path)
        assert _run(["migrate"]) == 0
        assert _run(["migrate"]) == 0
        assert Path(db_path).exists()
