#!/usr/bin/env bash
# Homelab Monitor dashboard — one-command server deployment.
#
# This is the reviewed wrapper for the existing dashboard implementation. It:
#   1. checks /drive1, the gateway, ports and local services;
#   2. installs only Node 20+ and Nginx prerequisites;
#   3. builds the frontend if dist/ is absent;
#   4. installs the dashboard files, systemd unit and loopback Nginx site;
#   5. creates a dedicated dashboard client credential without printing it;
#   6. starts the dashboard and runs runtime verification.
#
# It never changes Tailscale Serve, Funnel, Cloudflare, the gateway, agents,
# Docker, the Android app, or any existing Nginx site.
#
# Usage:
#   sudo ./deploy-dashboard.sh --source /path/to/web
#   sudo ./deploy-dashboard.sh --source /path/to/web --build
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
INSTALL_ROOT="/drive1/homelab-dashboard"
APP_DIR="$INSTALL_ROOT/app"
PATHS_FILE="$INSTALL_ROOT/runtime/paths.env"
DASHBOARD_URL="http://127.0.0.1:8670"
DASHBOARD_ORIGIN="http://127.0.0.1:8670"
EXPECTED_NODES="${EXPECTED_NODES:-home-server,hp-laptop}"
BUILD=0

log() { printf '\033[1;34m[deploy]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[deploy] WARNING:\033[0m %s\n' "$*" >&2; }
fail() { printf '\033[1;31m[deploy] ERROR:\033[0m %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --source) SOURCE_DIR="${2:-}"; shift 2 ;;
    --build) BUILD=1; shift ;;
    -h|--help) sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) fail "unknown argument: $1" ;;
  esac
done

[ "$(id -u)" -eq 0 ] || fail "run as root (sudo)"
[ -f "$SOURCE_DIR/package.json" ] || fail "web package not found at $SOURCE_DIR"
[ -f "$SOURCE_DIR/package-lock.json" ] || fail "package-lock.json not found at $SOURCE_DIR"
findmnt /drive1 >/dev/null 2>&1 || fail "/drive1 is not a mounted filesystem"

log "checking the existing gateway"
curl -fsS --max-time 5 http://127.0.0.1:8666/api/v1/health >/dev/null \
  || fail "gateway health check failed on 127.0.0.1:8666"
systemctl is-active --quiet homelab-gateway \
  || fail "homelab-gateway.service is not active"
if ! systemctl is-active --quiet homelab-agent; then
  warn "homelab-agent.service is not active on this host; telemetry may be stale"
fi

SS_OUTPUT="$(ss -ltn 2>/dev/null || true)"
for port in 8670 8671; do
  if grep -qE ":${port}\\b" <<<"$SS_OUTPUT"; then
    if systemctl is-active --quiet homelab-dashboard-bff.service \
      || [ -f /etc/nginx/conf.d/homelab-dashboard.conf ]; then
      log "port $port belongs to an existing dashboard install; continuing"
    else
      fail "port $port is already in use by another service"
    fi
  fi
done

log "installing/reusing Node.js and Nginx prerequisites"
"$SCRIPT_DIR/install-prerequisites.sh"
[ -f "$PATHS_FILE" ] || fail "prerequisite paths file missing: $PATHS_FILE"
# shellcheck disable=SC1090
. "$PATHS_FILE"
[ -x "$NODE_BIN" ] || fail "NODE_BIN is not executable: $NODE_BIN"
[ -e "$NPM_BIN" ] || fail "NPM_BIN is missing: $NPM_BIN"

node_supports_vite() {
  "$NODE_BIN" -e '
    const [major, minor] = process.versions.node.split(".").map(Number);
    process.exit((major > 22 || (major === 22 && minor >= 12) || (major === 20 && minor >= 19)) ? 0 : 1);
  '
}

if [ "$BUILD" -eq 1 ] || [ ! -f "$SOURCE_DIR/dist/index.html" ]; then
  if ! node_supports_vite; then
    fail "dist/index.html is missing and Node $("$NODE_BIN" -v) is too old for Vite 7; build web/dist on Node >=20.19/22.12 and copy it, or install a newer Node"
  fi
  log "building the production frontend"
  (
    cd "$SOURCE_DIR"
    PATH="$(dirname "$NODE_BIN"):$PATH" "$NPM_BIN" ci --no-audit --no-fund
    PATH="$(dirname "$NODE_BIN"):$PATH" "$NPM_BIN" run build
    PATH="$(dirname "$NODE_BIN"):$PATH" "$NPM_BIN" run check:bundle
  ) || fail "frontend build or bundle scan failed"
fi

log "installing dashboard files and preparing the environment"
NODE_BIN="$NODE_BIN" NPM_BIN="$NPM_BIN" \
  "$SCRIPT_DIR/install-dashboard.sh" --source "$SOURCE_DIR"

log "creating the dedicated dashboard credential"
"$SCRIPT_DIR/create-dashboard-credential.sh"

log "starting the dashboard and running health checks"
NODE_BIN="$NODE_BIN" NPM_BIN="$NPM_BIN" \
  "$SCRIPT_DIR/install-dashboard.sh" --source "$SOURCE_DIR" --skip-deps

log "running end-to-end dashboard verification"
sudo -u homelab-dashboard env \
  APP_DIR="$APP_DIR" \
  DASHBOARD_URL="$DASHBOARD_URL" \
  DASHBOARD_ORIGIN="$DASHBOARD_ORIGIN" \
  EXPECTED_NODES="$EXPECTED_NODES" \
  "$NODE_BIN" "$APP_DIR/verify-deployment.mjs" \
  || fail "runtime verification failed; inspect the JSON above and journalctl -u homelab-dashboard-bff"

log "dashboard is deployed and verified on $DASHBOARD_URL"
log "Tailscale Serve was NOT changed."
if command -v tailscale >/dev/null 2>&1; then
  TAILSCALE_JSON="$(tailscale serve status --json 2>/dev/null || true)"
  if grep -q '"8446"' <<<"$TAILSCALE_JSON"; then
    warn "a :8446 route already exists; inspect it before adding another"
  else
    log "port 8446 is currently unused."
  fi
else
  warn "tailscale command not found; inspect Tailscale routes manually"
fi
log "proposed private tailnet route (review and run manually):"
log "  sudo tailscale serve --bg --https=8446 http://127.0.0.1:8670"
log "do not use Funnel; do not change :8445 or any existing route."
log "rollback: sudo $SCRIPT_DIR/rollback-dashboard.sh"
