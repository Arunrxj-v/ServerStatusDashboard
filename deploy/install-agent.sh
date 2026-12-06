#!/usr/bin/env bash
# Homelab Monitor agent installer (Ubuntu Server).
#
# Idempotent: safe to re-run. --dry-run prints every planned action without
# touching the system. Real mode needs root (sudo).
#
# Usage:
#   sudo ./install-agent.sh --node-id hp-laptop \
#        --gateway-url https://home-server.<tailnet>.ts.net \
#        [--repo-dir /path/to/repo] [--docker-group] [--dry-run]
set -euo pipefail

SERVICE_USER="homelab-agent"
ETC_DIR="/etc/homelab/agent"
INSTALL_DIR="/opt/homelab-agent"
STATE_DIR="/var/lib/homelab-agent"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
NODE_ID=""
GATEWAY_URL=""
DOCKER_GROUP=0
DRY_RUN=0

usage() { sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; }
log() { printf '\033[1;34m[install-agent]\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[install-agent] ERROR:\033[0m %s\n' "$*" >&2; exit 1; }

run() {
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '  DRY-RUN would run: %s\n' "$*"
  else
    "$@"
  fi
}

while [ $# -gt 0 ]; do
  case "$1" in
    --node-id) NODE_ID="${2:-}"; shift 2 ;;
    --gateway-url) GATEWAY_URL="${2:-}"; shift 2 ;;
    --repo-dir) REPO_DIR="${2:-}"; shift 2 ;;
    --docker-group) DOCKER_GROUP=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) fail "unknown argument: $1" ;;
  esac
done

[ -n "$NODE_ID" ] || fail "--node-id is required (e.g. home-server, hp-laptop)"
[ -n "$GATEWAY_URL" ] || fail "--gateway-url is required (https://... tailnet URL)"
case "$NODE_ID" in *[!a-z0-9._-]*) fail "--node-id must match ^[a-z0-9][a-z0-9._-]{0,63}\$" ;; esac
case "$GATEWAY_URL" in http://*|https://*) ;; *) fail "--gateway-url must start with http(s)://" ;; esac
[ -f "$REPO_DIR/backend/agent/requirements.txt" ] || fail "requirements.txt not found under $REPO_DIR/backend/agent (use --repo-dir)"
if [ "$DRY_RUN" -eq 0 ] && [ "$(id -u)" -ne 0 ]; then fail "run as root (sudo) or use --dry-run"; fi

log "node-id: $NODE_ID"
log "gateway: $GATEWAY_URL"
log "repo:    $REPO_DIR"

# 1. system user -------------------------------------------------------------
if id "$SERVICE_USER" >/dev/null 2>&1; then
  log "user $SERVICE_USER exists"
else
  run useradd --system --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"
fi

# 2. packages ------------------------------------------------------------------
MISSING_PKGS=""
for pkg in python3-venv python3-pip; do
  if ! dpkg -s "$pkg" >/dev/null 2>&1; then MISSING_PKGS="$MISSING_PKGS $pkg"; fi
done
if [ -n "$MISSING_PKGS" ]; then
  run apt-get update -qq
  # shellcheck disable=SC2086
  run apt-get install -y -qq $MISSING_PKGS
else
  log "python3 packages present"
fi

# 3. directories ----------------------------------------------------------------
run install -d -m 0750 -o root -g "$SERVICE_USER" "$ETC_DIR"
run install -d -m 0750 -o "$SERVICE_USER" -g "$SERVICE_USER" "$INSTALL_DIR"
run install -d -m 0700 -o "$SERVICE_USER" -g "$SERVICE_USER" "$STATE_DIR"

# 4. venv + package -------------------------------------------------------------
if [ ! -x "$INSTALL_DIR/venv/bin/python" ]; then
  run python3 -m venv "$INSTALL_DIR/venv"
fi
run "$INSTALL_DIR/venv/bin/pip" install --no-cache-dir --quiet --upgrade pip
run "$INSTALL_DIR/venv/bin/pip" install --no-cache-dir --quiet \
  -r "$REPO_DIR/backend/agent/requirements.txt"
# The agent package itself (entry point homelab-agent) goes on top of the pins.
run "$INSTALL_DIR/venv/bin/pip" install --no-cache-dir --quiet --no-deps "$REPO_DIR/backend/agent"

# 5. config + token -------------------------------------------------------------
if [ -f "$ETC_DIR/config.yaml" ]; then
  log "config exists, preserving: $ETC_DIR/config.yaml"
  run sed -i "s#^  url: .*#  url: $GATEWAY_URL#" "$ETC_DIR/config.yaml"
  run sed -i "s#^  node_id: .*#  node_id: $NODE_ID#" "$ETC_DIR/config.yaml"
else
  run install -m 0640 -o root -g "$SERVICE_USER" "$SCRIPT_DIR/agent/config.yaml" "$ETC_DIR/config.yaml"
  run sed -i "s#^  url: .*#  url: $GATEWAY_URL#" "$ETC_DIR/config.yaml"
  run sed -i "s#^  node_id: .*#  node_id: $NODE_ID#" "$ETC_DIR/config.yaml"
fi

if [ -s "$ETC_DIR/token" ]; then
  log "token exists, preserving: $ETC_DIR/token"
elif [ "$DRY_RUN" -eq 1 ]; then
  log "DRY-RUN would prompt for the agent token -> $ETC_DIR/token (0600)"
else
  printf 'Paste the agent token from `homelab-gateway create-credential --kind agent --node-id %s`: ' "$NODE_ID"
  read -r -s TOKEN
  printf '\n'
  [ -n "$TOKEN" ] || fail "empty token"
  umask 077
  printf '%s\n' "$TOKEN" > "$ETC_DIR/token"
  unset TOKEN
  log "token written (mode 0600)"
fi

# 6. docker access (optional, loud warning) --------------------------------------
if [ "$DOCKER_GROUP" -eq 1 ]; then
  log "WARNING: membership in the docker group is equivalent to root on this machine."
  log "WARNING: prefer the read-only socket proxy (deploy/docker-socket-proxy.md)."
  run usermod -aG docker "$SERVICE_USER"
fi

# 7. systemd ----------------------------------------------------------------------
run install -m 0644 "$SCRIPT_DIR/agent/homelab-agent.service" /etc/systemd/system/homelab-agent.service
run systemctl daemon-reload
run systemctl enable homelab-agent.service
run systemctl restart homelab-agent.service

# 8. verify -------------------------------------------------------------------------
if [ "$DRY_RUN" -eq 1 ]; then
  log "DRY-RUN complete: no changes were made"
  exit 0
fi
sleep 3
systemctl is-active --quiet homelab-agent.service \
  || fail "service failed to start: journalctl -u homelab-agent -n 50"
if command -v curl >/dev/null 2>&1 && curl -fsS --max-time 3 http://127.0.0.1:9650/healthz >/dev/null; then
  log "agent healthy: http://127.0.0.1:9650/healthz"
else
  log "WARNING: healthz not reachable yet; check: journalctl -u homelab-agent -f"
fi
log "done. The agent reports within ~10s; verify on the gateway: GET /api/v1/nodes"
