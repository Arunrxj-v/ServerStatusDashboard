#!/usr/bin/env bash
# Homelab Monitor gateway installer (Ubuntu Server, run on the home server).
#
# Idempotent. --dry-run prints planned actions without touching the system.
#
# Usage:
#   sudo ./install-gateway.sh [--repo-dir /path/to/repo] [--dry-run] [--compose]
#
# Default: native systemd install. --compose only prints the docker compose path.
# Requires Python >= 3.11 (the gateway's minimum). Ubuntu 24.04 ships 3.12;
# Ubuntu 22.04 ships 3.10, so set HOMELAB_PYTHON=python3.11/3.12 if installed.
set -euo pipefail

SERVICE_USER="homelab-gateway"
ETC_DIR="/etc/homelab/gateway"
INSTALL_DIR="/opt/homelab-gateway"
STATE_DIR="/var/lib/homelab-gateway"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
DRY_RUN=0
COMPOSE=0
PYTHON_BIN=""

log() { printf '\033[1;34m[install-gateway]\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[install-gateway] ERROR:\033[0m %s\n' "$*" >&2; exit 1; }
run() {
  if [ "$DRY_RUN" -eq 1 ]; then printf '  DRY-RUN would run: %s\n' "$*"; else "$@"; fi
}

while [ $# -gt 0 ]; do
  case "$1" in
    --repo-dir) REPO_DIR="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --compose) COMPOSE=1; shift ;;
    -h|--help) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) fail "unknown argument: $1" ;;
  esac
done

[ -f "$REPO_DIR/backend/gateway/pyproject.toml" ] || fail "gateway project not found under $REPO_DIR (use --repo-dir)"
if [ "$COMPOSE" -eq 1 ]; then
  log "Docker Compose deployment: see deploy/docker-compose.gateway.yml"
  log "  docker compose -f deploy/docker-compose.gateway.yml up -d --build"
  exit 0
fi
if [ "$DRY_RUN" -eq 0 ] && [ "$(id -u)" -ne 0 ]; then fail "run as root (sudo) or use --dry-run"; fi

# The gateway requires Python >= 3.11 (see backend/gateway/pyproject.toml).
if [ -n "${HOMELAB_PYTHON:-}" ]; then
  PYTHON_BIN="$HOMELAB_PYTHON"
  "$PYTHON_BIN" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)' \
    || fail "$PYTHON_BIN is older than Python 3.11"
else
  for candidate in python3.12 python3.11 python3; do
    if command -v "$candidate" >/dev/null 2>&1 \
       && "$candidate" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)' 2>/dev/null; then
      PYTHON_BIN="$candidate"
      break
    fi
  done
  [ -n "$PYTHON_BIN" ] || fail "Python >= 3.11 is required for the gateway. Ubuntu 24.04 ships it; on 22.04 install python3.11+ or set HOMELAB_PYTHON."
fi
log "python: $PYTHON_BIN ($("$PYTHON_BIN" -c 'import sys; print(".".join(map(str, sys.version_info[:3])))'))"

if id "$SERVICE_USER" >/dev/null 2>&1; then log "user exists"; else
  run useradd --system --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"
fi

MISSING_PKGS=""
for pkg in python3-venv python3-pip; do
  dpkg -s "$pkg" >/dev/null 2>&1 || MISSING_PKGS="$MISSING_PKGS $pkg"
done
if [ -n "$MISSING_PKGS" ]; then
  run apt-get update -qq
  # shellcheck disable=SC2086
  run apt-get install -y -qq $MISSING_PKGS
fi

run install -d -m 0750 -o root -g "$SERVICE_USER" "$ETC_DIR"
run install -d -m 0750 -o "$SERVICE_USER" -g "$SERVICE_USER" "$INSTALL_DIR"
run install -d -m 0700 -o "$SERVICE_USER" -g "$SERVICE_USER" "$STATE_DIR/data"

if [ ! -x "$INSTALL_DIR/venv/bin/python" ]; then
  run "$PYTHON_BIN" -m venv "$INSTALL_DIR/venv"
fi
run "$INSTALL_DIR/venv/bin/pip" install --no-cache-dir --quiet --upgrade pip
# Gateway depends on the agent package by path (shared telemetry contract),
# so install the agent first, then the gateway from the repo tree.
run "$INSTALL_DIR/venv/bin/pip" install --no-cache-dir --quiet "$REPO_DIR/backend/agent"
run "$INSTALL_DIR/venv/bin/pip" install --no-cache-dir --quiet "$REPO_DIR/backend/gateway"

if [ -f "$ETC_DIR/env" ]; then
  log "env exists, preserving: $ETC_DIR/env"
else
  run install -m 0640 -o root -g "$SERVICE_USER" "$SCRIPT_DIR/gateway/env.example" "$ETC_DIR/env"
fi

run install -m 0644 "$SCRIPT_DIR/gateway/homelab-gateway.service" /etc/systemd/system/homelab-gateway.service
run systemctl daemon-reload

# Migration must run as the service user with the real DB path.
DB_PATH="$STATE_DIR/data/gateway.sqlite"
if [ "$DRY_RUN" -eq 1 ]; then
  log "DRY-RUN would migrate database at $DB_PATH"
else
  sudo -u "$SERVICE_USER" env \
    HOMELAB_GATEWAY_DB_PATH="$DB_PATH" \
    "$INSTALL_DIR/venv/bin/homelab-gateway" migrate
fi

run systemctl enable homelab-gateway.service
run systemctl restart homelab-gateway.service

if [ "$DRY_RUN" -eq 1 ]; then log "DRY-RUN complete: no changes were made"; exit 0; fi
sleep 3
systemctl is-active --quiet homelab-gateway.service \
  || fail "gateway failed to start: journalctl -u homelab-gateway -n 50"
PORT=$(grep -o 'BIND_PORT=[0-9]*' "$ETC_DIR/env" | cut -d= -f2 || true)
PORT="${PORT:-8666}"
if curl -fsS --max-time 5 "http://127.0.0.1:${PORT}/api/v1/health"; then
  log "gateway healthy on 127.0.0.1:${PORT}"
else
  fail "health check failed: journalctl -u homelab-gateway -n 50"
fi
log "next: create credentials with"
log "  sudo -u $SERVICE_USER HOMELAB_GATEWAY_DB_PATH=$DB_PATH $INSTALL_DIR/venv/bin/homelab-gateway create-credential --kind agent --node-id home-server"
log "  sudo -u $SERVICE_USER HOMELAB_GATEWAY_DB_PATH=$DB_PATH $INSTALL_DIR/venv/bin/homelab-gateway create-credential --kind agent --node-id hp-laptop"
log "  sudo -u $SERVICE_USER HOMELAB_GATEWAY_DB_PATH=$DB_PATH $INSTALL_DIR/venv/bin/homelab-gateway create-credential --kind client --name phone"
log "then expose TLS: sudo tailscale serve --bg ${PORT}"
