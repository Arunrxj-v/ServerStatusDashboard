"""Configuration loading: YAML, env overrides, validation, secret handling."""

from pathlib import Path

import pytest

from app.config import (
    ConfigError,
    load_agent_config,
    redacted_dict,
    validate_for_runtime,
)

YAML_BASIC = """
agent:
  node_id: hp-laptop
  collection_interval_seconds: 3
gateway:
  url: https://home-server.tailnet.example
  timeout_seconds: 4
limits:
  max_processes: 10
"""


def test_defaults_without_yaml():
    config = load_agent_config(None, env={})
    assert config.agent.collection_interval_seconds == 2.0
    assert config.collection.cpu is True
    assert config.collection.ollama is True
    assert config.security.token is None


def test_yaml_load(tmp_path: Path):
    path = tmp_path / "config.yaml"
    path.write_text(YAML_BASIC)
    config = load_agent_config(path, env={})
    assert config.agent.node_id == "hp-laptop"
    assert config.agent.collection_interval_seconds == 3.0
    assert config.gateway.url == "https://home-server.tailnet.example"
    assert config.gateway.timeout_seconds == 4.0
    assert config.limits.max_processes == 10


def test_env_overrides_yaml(tmp_path: Path):
    path = tmp_path / "config.yaml"
    path.write_text(YAML_BASIC)
    env = {"HOMELAB_AGENT_NODE_ID": "home-server", "HOMELAB_AGENT_MAX_PROCESSES": "20"}
    config = load_agent_config(path, env=env)
    assert config.agent.node_id == "home-server"
    assert config.limits.max_processes == 20


def test_env_boolean_coercion():
    env = {"HOMELAB_AGENT_VERIFY_TLS": "false", "HOMELAB_AGENT_COLLECT_GPU": "0"}
    config = load_agent_config(None, env=env)
    assert config.security.verify_tls is False
    assert config.collection.gpu is False


def test_invalid_boolean_raises():
    with pytest.raises(ConfigError):
        load_agent_config(None, env={"HOMELAB_AGENT_VERIFY_TLS": "maybe"})


def test_invalid_node_id_rejected():
    with pytest.raises(ConfigError):
        load_agent_config(None, env={"HOMELAB_AGENT_NODE_ID": "HP Laptop"})


def test_interval_lower_bound():
    with pytest.raises(ConfigError):
        load_agent_config(None, env={"HOMELAB_AGENT_COLLECTION_INTERVAL_SECONDS": "0.1"})


def test_unknown_yaml_keys_are_ignored(tmp_path: Path):
    path = tmp_path / "config.yaml"
    path.write_text("agent:\n  node_id: x\n  typo_key: 1\nbogus_section: {}\n")
    config = load_agent_config(path, env={})
    assert config.agent.node_id == "x"


def test_token_file(tmp_path: Path):
    token_path = tmp_path / "token"
    token_path.write_text("file-secret\n")
    config = load_agent_config(
        None,
        env={"HOMELAB_AGENT_TOKEN_FILE": str(token_path)},
    )
    assert config.security.token == "file-secret"


def test_runtime_validation_requires_node_id():
    config = load_agent_config(None, env={})
    with pytest.raises(ConfigError):
        validate_for_runtime(config)


def test_runtime_validation_requires_https(tmp_path: Path):
    config = load_agent_config(
        None,
        env={"HOMELAB_AGENT_NODE_ID": "n", "HOMELAB_AGENT_GATEWAY_URL": "http://gw.example"},
    )
    with pytest.raises(ConfigError, match="HTTPS"):
        validate_for_runtime(config)


def test_runtime_validation_allows_local_http():
    config = load_agent_config(
        None,
        env={
            "HOMELAB_AGENT_NODE_ID": "n",
            "HOMELAB_AGENT_GATEWAY_URL": "http://127.0.0.1:8000",
            "HOMELAB_AGENT_TOKEN": "t",
        },
    )
    validate_for_runtime(config)


def test_runtime_requires_token_when_auth_enabled():
    config = load_agent_config(
        None,
        env={
            "HOMELAB_AGENT_NODE_ID": "n",
            "HOMELAB_AGENT_GATEWAY_URL": "https://gw.example",
        },
    )
    with pytest.raises(ConfigError, match="token"):
        validate_for_runtime(config)


def test_redacted_dict_hides_token(base_config):
    data = redacted_dict(base_config)
    assert data["security"]["token"] == "<redacted>"
