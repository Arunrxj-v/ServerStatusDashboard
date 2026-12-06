"""Packaging & architecture guards.

1. `app.models` must resolve to the AGENT's canonical contract package
   (single-source schema, ADR-002) despite both projects using top-level `app`.
2. The domain layer must stay pure (no FastAPI/SQLAlchemy imports).
"""

from __future__ import annotations

import app.models.telemetry as telemetry

import app


def test_app_models_resolves_to_agent_contract():
    source = telemetry.__file__
    # the agent is installed as a wheel/editable dependency, NOT copied into
    # the gateway tree — so the resolved path must live outside backend/gateway.
    assert "site-packages" in source or "/backend/agent/" in source.replace("\\", "/"), (
        f"app.models resolved to an unexpected location: {source}"
    )
    # the contract stays strict (extra="forbid") and versioned
    assert telemetry.TelemetryPayload.model_config.get("extra") == "forbid"


def test_gateway_and_agent_packages_do_not_collide():
    # whichever app/__init__ won the top-level name, the mirrored constant must exist
    assert app.TELEMETRY_SCHEMA_VERSION == 1
    # and the canonical payload validates through it
    payload = telemetry.TelemetryPayload.model_validate(
        {
            "schema_version": 1,
            "node_id": "guard-node",
            "sequence": 1,
            "timestamp": "2026-12-06T16:30:00Z",
        }
    )
    assert payload.schema_version == 1


def test_domain_layer_is_pure():
    """The domain module must import nothing outside the standard library."""
    import ast
    import pathlib
    import sys

    import app.domain.status as status_module

    tree = ast.parse(pathlib.Path(status_module.__file__).read_text())
    roots = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            roots.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
            roots.add(node.module.split(".")[0])

    stdlib = sys.stdlib_module_names
    non_std = sorted(roots - set(stdlib))
    assert non_std == [], f"domain/status.py imports non-stdlib modules: {non_std}"



def test_secrets_are_never_stored_plaintext():
    """The models expose no column that could hold a raw secret or token."""
    from app.db import models

    credential_columns = {c.name for c in models.CredentialRow.__table__.columns}
    assert "secret" not in credential_columns
    assert "secret_hash" in credential_columns
    token_columns = {c.name for c in models.TokenRow.__table__.columns}
    assert "token" not in token_columns
    assert "token_hash" in token_columns
