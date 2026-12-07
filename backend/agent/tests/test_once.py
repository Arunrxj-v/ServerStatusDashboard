"""CLI: --once prints a contract-valid payload (case j); --check-config validates."""

import json
import sys
import uuid

import pytest
import yaml

from app.main import main
from app.models.telemetry import TelemetryPayload


@pytest.fixture()
def config_file(tmp_path):
    path = tmp_path / "config.yaml"
    path.write_text(
        yaml.safe_dump(
            {
                "agent": {"node_id": "once-node", "hostname": "auto"},
                "gateway": {"url": "https://home-server.tailnet.example"},
            }
        ),
        encoding="utf-8",
    )
    return path


def test_once_prints_valid_telemetry(config_file, capsys, monkeypatch):
    monkeypatch.chdir("/tmp")  # never pick up a stray ./config.yaml
    code = main(["--once", "--config", str(config_file), "--log-level", "ERROR"])
    assert code == 0
    payload = TelemetryPayload.model_validate(json.loads(capsys.readouterr().out))

    assert payload.schema_version == 1
    assert payload.node_id == "once-node"
    assert payload.sequence == 1
    parsed = uuid.UUID(payload.boot_id)
    assert parsed.version == 4
    assert payload.timestamp.endswith("Z")
    assert payload.health is not None
    # Real collection ran on this machine (macOS dev): psutil-backed sections
    # are populated honestly...
    assert payload.memory is not None and payload.memory.total_bytes
    assert payload.cpu is not None and payload.cpu.usage_percent is not None
    assert payload.process_summary is not None and payload.process_summary.total_processes
    assert payload.system is not None and payload.system.uptime_seconds is not None
    # ...and sections this hardware cannot expose degrade to null, never 0.
    if sys.platform == "darwin":
        assert payload.temperatures is None
        assert payload.gpu is None
        assert payload.fans is None
        assert payload.cpu.model_name is None
        assert payload.system.reboot_required is False  # check ran, found no flag file


def test_once_rejects_missing_node_id(tmp_path, capsys):
    path = tmp_path / "config.yaml"
    path.write_text(yaml.safe_dump({"gateway": {"url": "https://x.example"}}), encoding="utf-8")
    code = main(["--once", "--config", str(path)])
    assert code == 2


def test_check_config_ok(config_file, monkeypatch, capsys):
    monkeypatch.setenv("HOMELAB_AGENT_CLIENT_ID", "agent-once")
    monkeypatch.setenv("HOMELAB_AGENT_CLIENT_SECRET", "check-secret")
    code = main(["--check-config", "--config", str(config_file)])
    assert code == 0
    assert "configuration OK" in capsys.readouterr().out


def test_check_config_fails_without_credentials(config_file, monkeypatch):
    for name in ("HOMELAB_AGENT_CLIENT_ID", "HOMELAB_AGENT_CLIENT_SECRET", "HOMELAB_AGENT_TOKEN"):
        monkeypatch.delenv(name, raising=False)
    code = main(["--check-config", "--config", str(config_file)])
    assert code == 2


def test_check_config_fails_on_bad_node_id(tmp_path):
    path = tmp_path / "config.yaml"
    path.write_text(
        yaml.safe_dump(
            {"agent": {"node_id": "Not Valid"}, "gateway": {"url": "https://x.example"}}
        ),
        encoding="utf-8",
    )
    code = main(["--check-config", "--config", str(path)])
    assert code == 2


def test_bad_config_file_exits_2(tmp_path):
    path = tmp_path / "config.yaml"
    path.write_text(":::: not yaml [", encoding="utf-8")
    code = main(["--once", "--config", str(path)])
    assert code == 2


def test_print_config_redacts_secrets(config_file, monkeypatch, capsys):
    monkeypatch.setenv("HOMELAB_AGENT_CLIENT_ID", "agent-once")
    monkeypatch.setenv("HOMELAB_AGENT_CLIENT_SECRET", "super-secret-value")
    code = main(["--print-config", "--config", str(config_file)])
    assert code == 0
    out = capsys.readouterr().out
    assert "super-secret-value" not in out
    assert "<redacted>" in out


# ------------------------------------------------------------- registration
def test_capabilities_are_section_names(base_config):
    from app.main import _capabilities

    capabilities = _capabilities(base_config)
    assert "storage" in capabilities  # the `disk` flag maps to the storage section
    assert "temperatures" in capabilities
    assert "system" in capabilities  # always collected
    assert "docker" in capabilities
    base_config.collection.docker = False
    assert "docker" not in _capabilities(base_config)


async def test_registration_payload_shape(base_config):
    from app.main import _registration_payload

    registration = await _registration_payload(base_config)
    assert registration.schema_version == 1
    assert registration.node_id == "test-node"
    assert registration.agent_version
    assert registration.system is not None and registration.system.hostname
    assert "storage" in registration.capabilities
