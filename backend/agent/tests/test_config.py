"""Config precedence, fail-fast validation, and credential handling (case f)."""

import json
import os

import pytest
import yaml

from app.config import (
    AgentConfig,
    ConfigError,
    load_agent_config,
    redacted_dict,
    validate_for_runtime,
)


def _write_config(path, data: dict) -> None:
    path.write_text(yaml.safe_dump(data), encoding="utf-8")


def test_defaults_apply_without_yaml_or_env():
    config = load_agent_config(None, env={})
    assert config.agent.collection_interval_seconds == 2.0
    assert config.limits.max_processes == 30
    assert config.queue.max_pending == 300
    assert config.retry.base_delay_seconds == 1.0
    assert config.health.port == 9650
    assert config.client_id is None


def test_yaml_overrides_defaults(tmp_path):
    path = tmp_path / "config.yaml"
    _write_config(
        path,
        {
            "agent": {"node_id": "yaml-node", "collection_interval_seconds": 5},
            "limits": {"max_processes": 10},
        },
    )
    config = load_agent_config(path, env={})
    assert config.agent.node_id == "yaml-node"
    assert config.agent.collection_interval_seconds == 5
    assert config.limits.max_processes == 10
    assert config.queue.max_pending == 300  # untouched default


def test_env_overrides_yaml(tmp_path):
    path = tmp_path / "config.yaml"
    _write_config(path, {"agent": {"node_id": "yaml-node", "heartbeat_seconds": 20}})
    config = load_agent_config(
        path,
        env={
            "HOMELAB_AGENT_NODE_ID": "env-node",
            "HOMELAB_AGENT_HEARTBEAT_SECONDS": "45",
            "HOMELAB_AGENT_COLLECT_GPU": "false",
        },
    )
    assert config.agent.node_id == "env-node"
    assert config.agent.heartbeat_seconds == 45.0
    assert config.collection.gpu is False
    assert config.collection.memory is True  # untouched default


def test_env_skip_filesystems_comma_parsing(tmp_path):
    config = load_agent_config(None, env={"HOMELAB_AGENT_SKIP_FILESYSTEMS": " zfs, apfs ,"})
    assert config.limits.skip_filesystems == ["zfs", "apfs"]


def test_unknown_key_fails_fast(tmp_path):
    path = tmp_path / "config.yaml"
    _write_config(path, {"limits": {"max_processes": 10, "bogus": 1}})
    with pytest.raises(ConfigError) as excinfo:
        load_agent_config(path, env={})
    assert "unknown key 'bogus'" in str(excinfo.value)


def test_unknown_section_fails_fast(tmp_path):
    path = tmp_path / "config.yaml"
    _write_config(path, {"mystery": {"a": 1}})
    with pytest.raises(ConfigError) as excinfo:
        load_agent_config(path, env={})
    assert "mystery" in str(excinfo.value)


def test_bad_value_fails_fast(tmp_path):
    path = tmp_path / "config.yaml"
    _write_config(path, {"agent": {"collection_interval_seconds": "abc"}})
    with pytest.raises(ConfigError) as excinfo:
        load_agent_config(path, env={})
    assert "collection_interval_seconds" in str(excinfo.value)


def test_non_mapping_section_fails_fast(tmp_path):
    path = tmp_path / "config.yaml"
    _write_config(path, {"agent": 5})
    with pytest.raises(ConfigError):
        load_agent_config(path, env={})


def test_gateway_url_must_be_http_s(tmp_path):
    path = tmp_path / "config.yaml"
    _write_config(path, {"gateway": {"url": "ftp://home-server.example"}})
    with pytest.raises(ConfigError) as excinfo:
        load_agent_config(path, env={})
    assert "http(s)" in str(excinfo.value)


def test_gateway_plain_http_only_for_loopback(tmp_path):
    path = tmp_path / "config.yaml"
    _write_config(path, {"gateway": {"url": "http://home-server.example"}})
    with pytest.raises(ConfigError):
        load_agent_config(path, env={})
    _write_config(path, {"gateway": {"url": "http://127.0.0.1:8000"}})
    config = load_agent_config(path, env={})
    assert config.gateway.url == "http://127.0.0.1:8000"


def test_node_id_pattern_enforced():
    with pytest.raises(ConfigError):
        load_agent_config(None, env={"HOMELAB_AGENT_NODE_ID": "HP LAPTOP"})
    config = load_agent_config(None, env={"HOMELAB_AGENT_NODE_ID": "hp-laptop_2"})
    assert config.agent.node_id == "hp-laptop_2"


def test_credentials_never_come_from_yaml(tmp_path):
    path = tmp_path / "config.yaml"
    _write_config(path, {"security": {"client_id": "leaked"}})
    with pytest.raises(ConfigError) as excinfo:
        load_agent_config(path, env={})
    assert "unknown key 'client_id'" in str(excinfo.value)


def _write_credentials(path, client_id="file-client", client_secret="file-secret", mode=0o600):
    path.write_text(
        json.dumps({"client_id": client_id, "client_secret": client_secret}),
        encoding="utf-8",
    )
    os.chmod(path, mode)


def test_credentials_env_beats_file(tmp_path):
    credentials_file = tmp_path / "credentials"
    _write_credentials(credentials_file)
    config = load_agent_config(
        None,
        env={
            "HOMELAB_AGENT_CLIENT_ID": "env-client",
            "HOMELAB_AGENT_CLIENT_SECRET": "env-secret",
            "HOMELAB_AGENT_CREDENTIALS_FILE": str(credentials_file),
        },
    )
    assert config.client_id == "env-client"
    assert config.client_secret == "env-secret"
    assert config.credentials_from_env is True


def test_credentials_file_read_with_strict_mode(tmp_path, caplog):
    credentials_file = tmp_path / "credentials"
    _write_credentials(credentials_file)
    with caplog.at_level("WARNING"):
        config = load_agent_config(
            None, env={"HOMELAB_AGENT_CREDENTIALS_FILE": str(credentials_file)}
        )
    assert config.client_id == "file-client"
    assert config.client_secret == "file-secret"
    assert "0600" not in caplog.text  # no warning for a tight mode


def test_credentials_file_loose_mode_warns(tmp_path, caplog):
    credentials_file = tmp_path / "credentials"
    _write_credentials(credentials_file, mode=0o644)
    with caplog.at_level("WARNING"):
        config = load_agent_config(
            None, env={"HOMELAB_AGENT_CREDENTIALS_FILE": str(credentials_file)}
        )
    assert config.client_id == "file-client"
    assert "chmod 600" in caplog.text


def test_missing_credentials_file_is_not_fatal():
    config = load_agent_config(
        None, env={"HOMELAB_AGENT_CREDENTIALS_FILE": "/nonexistent/path/credentials"}
    )
    assert config.client_id is None


def test_credentials_env_requires_both_variables():
    with pytest.raises(ConfigError) as excinfo:
        load_agent_config(None, env={"HOMELAB_AGENT_CLIENT_ID": "only-id"})
    assert "together" in str(excinfo.value)


def test_invalid_credentials_file_fails_fast(tmp_path):
    credentials_file = tmp_path / "credentials"
    credentials_file.write_text("not-json", encoding="utf-8")
    os.chmod(credentials_file, 0o600)
    with pytest.raises(ConfigError) as excinfo:
        load_agent_config(
            None, env={"HOMELAB_AGENT_CREDENTIALS_FILE": str(credentials_file)}
        )
    assert "not valid JSON" in str(excinfo.value)


def test_deprecated_token_file_is_ignored_and_warned(tmp_path, caplog):
    old_token = tmp_path / "token"
    old_token.write_text("legacy-secret", encoding="utf-8")
    os.chmod(old_token, 0o600)
    path = tmp_path / "config.yaml"
    _write_config(path, {"security": {"token_file": str(old_token)}})
    with caplog.at_level("WARNING"):
        config = load_agent_config(path, env={})
    assert config.client_id is None
    assert "deprecated" in caplog.text
    assert "legacy-secret" not in caplog.text


def test_legacy_token_env_is_ignored_with_warning(tmp_path, caplog):
    with caplog.at_level("WARNING"):
        config = load_agent_config(
            None,
            env={
                "HOMELAB_AGENT_TOKEN": "legacy-secret",
                "HOMELAB_AGENT_CLIENT_ID": "client",
                "HOMELAB_AGENT_CLIENT_SECRET": "secret",
            },
        )
    assert config.client_id == "client"
    assert "deprecated" in caplog.text
    assert "legacy-secret" not in caplog.text


def test_runtime_validation_requires_identity_and_credentials():
    config = load_agent_config(None, env={})
    with pytest.raises(ConfigError):
        validate_for_runtime(config)
    config = load_agent_config(
        None,
        env={
            "HOMELAB_AGENT_NODE_ID": "ok-node",
            "HOMELAB_AGENT_GATEWAY_URL": "https://gw.example",
        },
    )
    with pytest.raises(ConfigError) as excinfo:
        validate_for_runtime(config)
    assert "client credential" in str(excinfo.value)
    config = load_agent_config(
        None,
        env={
            "HOMELAB_AGENT_NODE_ID": "ok-node",
            "HOMELAB_AGENT_GATEWAY_URL": "https://gw.example",
            "HOMELAB_AGENT_CLIENT_ID": "agent-x",
            "HOMELAB_AGENT_CLIENT_SECRET": "secret",
        },
    )
    validate_for_runtime(config)


def test_refresh_skew_must_be_sane():
    with pytest.raises(ConfigError):
        load_agent_config(None, env={"HOMELAB_AGENT_REFRESH_SKEW_SECONDS": "-1"})


def test_hostname_auto_resolves(base_config):
    base_config.agent.hostname = "auto"
    assert base_config.resolved_hostname()  # machine hostname, non-empty
    base_config.agent.hostname = "my-override"
    assert base_config.resolved_hostname() == "my-override"


def test_redacted_dict_hides_client_secret(base_config):
    data = redacted_dict(base_config)
    assert data["client_secret"] == "<redacted>"
    assert "unit-test-secret" not in str(data)


def test_extra_env_forbids_unknown_keys_nowhere_needed():
    # Sanity: a fully-default AgentConfig is constructible and consistent.
    config = AgentConfig()
    assert config.security.verify_tls is True
