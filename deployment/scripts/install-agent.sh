#!/usr/bin/env bash
# Install the Homelab Monitor agent on an Ubuntu node.
#
# Usage (from the repository root, as root):
#   sudo ./deployment/scripts/install-agent.sh <node-id> [config-file]
#
#   node-id     "home-server" or "hp-laptop" (selects the default config)
#   config-file optional path to a custom config.yaml
#
# Idempotent: re-running updates the code but never overwrites an existing
# /etc/homelab/agent/config.yaml or token.

set -euo pipefail

die() { echo "ERROR: $*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "run as root (sudo)"
command -v python3 >/dev/null || die "python3 not found"
NODE_ID="${1:-}"
CONFIG_FILE="${2:-}"
[[ -n "$NODE_ID" ]] || die "usage: $0 <node-id> [config-file]"
[[ -d backend/agent/app ]] || die "run from the repository root"

REPO_DIR=$(pwd)
INSTALL_DIR=/opt/homelab-agent
CONFIG_DIR=/etc/homelab/agent
SERVICE_USER=homelab-agent
VENV="$INSTALL_DIR/venv"

echo "==> Installing OS dependencies (python3-venv, lm-sensors, curl)"
if command -v apt-get >/dev/null; then
    apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq python3 python3-venv lm-sensors curl >/dev/null
    echo "    Note: run 'sudo sensors-detect' interactively if sensors report nothing."
else
    echo "    apt-get not found; assuming python3-venv and lm-sensors are present."
fi

echo "==> Creating service account $SERVICE_USER"
if ! id "$SERVICE_USER" >/dev/null 2>&1; then
    useradd --system --home-dir "$INSTALL_DIR" --shell /usr/sbin/nologin "$SERVICE_USER"
fi

echo "==> Installing agent code to $INSTALL_DIR"
mkdir -p "$INSTALL_DIR"
cp -R backend/agent/app "$INSTALL_DIR/"
cp backend/agent/pyproject.toml backend/agent/requirements.txt backend/agent/config.yaml "$INSTALL_DIR/"

echo "==> Creating virtualenv"
python3 -m venv "$VENV"
"$VENV/bin/pip" install --quiet --upgrade pip
"$VENV/bin/pip" install --quiet "$INSTALL_DIR"

echo "==> Installing configuration"
mkdir -p "$CONFIG_DIR"
if [[ -f "$CONFIG_DIR/config.yaml" ]]; then
    echo "    $CONFIG_DIR/config.yaml exists; leaving it untouched."
else
    if [[ -n "$CONFIG_FILE" ]]; then
        cp "$CONFIG_FILE" "$CONFIG_DIR/config.yaml"
    elif [[ -f "deployment/configs/agent.$NODE_ID.yaml" ]]; then
        cp "deployment/configs/agent.$NODE_ID.yaml" "$CONFIG_DIR/config.yaml"
    else
        die "no deployment/configs/agent.$NODE_ID.yaml and no config file given"
    fi
fi

echo "==> Provisioning agent token"
if [[ ! -f "$CONFIG_DIR/token" ]]; then
    TOKEN=$(openssl rand -hex 32 2>/dev/null || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
    printf '%s\n' "$TOKEN" > "$CONFIG_DIR/token"
    chmod 0600 "$CONFIG_DIR/token"
    echo "    Generated a new token. Register it on the gateway for node '$NODE_ID'."
else
    echo "    $CONFIG_DIR/token exists; leaving it untouched."
fi
chown "$SERVICE_USER:$SERVICE_USER" "$CONFIG_DIR/token"

chown -R "$SERVICE_USER:$SERVICE_USER" "$INSTALL_DIR"

echo "==> Installing systemd unit"
cp deployment/systemd/homelab-agent.service /etc/systemd/system/homelab-agent.service
systemctl daemon-reload
systemctl enable --now homelab-agent

echo
echo "Agent installed."
echo "  status:   systemctl status homelab-agent"
echo "  logs:     journalctl -u homelab-agent -f"
echo "  health:   curl http://127.0.0.1:9650/health"
echo "  one-shot: sudo -u $SERVICE_USER HOMELAB_AGENT_CONFIG=$CONFIG_DIR/config.yaml \\"
echo "            $VENV/bin/homelab-agent --once"
