#!/usr/bin/env bash
# Homelab Monitor dashboard installer (Ubuntu home server).
#
# Idempotent and isolated: it does NOT touch the gateway, agents, Tailscale
# Serve, Funnel, Cloudflare, Docker or the Android app. It installs the built
# frontend, the BFF service, and a loopback-only Nginx site.
#
# Usage:
#   sudo NODE_BIN=/usr/local/bin/node NPM_BIN=/usr/local/bin/npm \
#     ./install-dashboard.sh --source /drive1/homelab-monitor/web [--dry-run]
#
# NODE_BIN/NPM_BIN may be omitted when they are already on root's PATH.
# --skip-deps reuses an existing production node_modules tree.
#
set -euo pipefail

SERVICE_USER="homelab-dashboard"
INSTALL_ROOT="/drive1/homelab-dashboard"
APP_DIR="$INSTALL_ROOT/app"
DIST_DIR="$INSTALL_ROOT/dist"
LOG_DIR="$INSTALL_ROOT/logs"
ETC_DIR="/etc/homelab-dashboard"
NGINX_CONF="/etc/nginx/conf.d/homelab-dashboard.conf"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
DRY_RUN=0
SKIP_DEPS=0

log() { printf '\033[1;34m[install-dashboard]\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[install-dashboard] ERROR:\033[0m %s\n' "$*" >&2; exit 1; }
run() {
  if [ "$DRY_RUN" -eq 1 ]; then printf '  DRY-RUN would run: %s\n' "$*"; else "$@"; fi
}

while [ $# -gt 0 ]; do
  case "$1" in
    --source) SOURCE_DIR="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --skip-deps) SKIP_DEPS=1; shift ;;
    -h|--help) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) fail "unknown argument: $1" ;;
  esac
done

[ -f "$SOURCE_DIR/package.json" ] || fail "web package not found at $SOURCE_DIR"
[ -f "$SOURCE_DIR/dist/index.html" ] || fail "dist/index.html missing — run npm run build first"
[ -f "$SOURCE_DIR/server/index.mjs" ] || fail "BFF server missing at $SOURCE_DIR/server"

NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
[ -n "$NODE_BIN" ] || fail "Node.js >= 20 not found; pass NODE_BIN=/absolute/path/to/node"
NODE_BIN="$(readlink -f "$NODE_BIN")"
[ -x "$NODE_BIN" ] || fail "Node binary is not executable: $NODE_BIN"
NODE_MAJOR="$("$NODE_BIN" -p "process.versions.node.split('.')[0]")"
[ "$NODE_MAJOR" -ge 20 ] || fail "Node.js >= 20 required (found $("$NODE_BIN" -v))"

NPM_BIN="${NPM_BIN:-$(command -v npm || true)}"
[ -n "$NPM_BIN" ] || fail "npm not found; pass NPM_BIN=/absolute/path/to/npm"
[ -e "$NPM_BIN" ] || fail "npm binary not found: $NPM_BIN"

NGINX_BIN="$(command -v nginx || true)"
if [ -z "$NGINX_BIN" ] && [ -x /usr/sbin/nginx ]; then NGINX_BIN=/usr/sbin/nginx; fi
[ -n "$NGINX_BIN" ] || fail "nginx is required"
if [ "$DRY_RUN" -eq 0 ] && [ "$(id -u)" -ne 0 ]; then fail "run as root (sudo) or use --dry-run"; fi

SS_OUTPUT="$(ss -ltn 2>/dev/null || true)"
if grep -qE ':(8670|8671)\b' <<<"$SS_OUTPUT"; then
  log "port 8670/8671 already in use; assuming an existing dashboard install."
  log "verify the owner before continuing: ss -ltnp | grep -E ':(8670|8671)'"
fi

if id "$SERVICE_USER" >/dev/null 2>&1; then log "user exists"; else
  run useradd --system --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"
fi

run install -d -m 0755 -o root -g root "$INSTALL_ROOT"
run install -d -m 0750 -o root -g "$SERVICE_USER" "$APP_DIR"
run install -d -m 0755 -o root -g root "$DIST_DIR"
run install -d -m 0755 -o root -g root "$LOG_DIR"
run install -d -m 0750 -o root -g "$SERVICE_USER" "$ETC_DIR"

# App: source + production dependencies only. No dev server in production.
run rm -rf "$APP_DIR/server"
run cp -a "$SOURCE_DIR/server" "$APP_DIR/server"
run find "$APP_DIR/server" -name '*.test.mjs' -delete
run cp -a "$SOURCE_DIR/package.json" "$SOURCE_DIR/package-lock.json" "$APP_DIR/"
if [ -f "$SOURCE_DIR/README.md" ]; then run cp -a "$SOURCE_DIR/README.md" "$APP_DIR/README.md"; fi
if [ "$SKIP_DEPS" -eq 1 ]; then
  [ -d "$APP_DIR/node_modules" ] || fail "--skip-deps requested but $APP_DIR/node_modules is missing"
  log "reusing existing production dependencies"
elif [ "$DRY_RUN" -eq 0 ]; then
  (cd "$APP_DIR" && PATH="$(dirname "$NODE_BIN"):$PATH" "$NPM_BIN" ci --omit=dev --ignore-scripts --no-audit --no-fund)
else
  log "DRY-RUN would run: (cd $APP_DIR && PATH=$(dirname "$NODE_BIN"):$PATH $NPM_BIN ci --omit=dev --ignore-scripts)"
fi

# Runtime verifier (no development dependencies).
run cp -a "$SOURCE_DIR/scripts/verify-deployment.mjs" "$APP_DIR/verify-deployment.mjs"

# Static build. Nginx workers run as www-data, so the install root must be
# traversable and the static tree readable without group membership.
run rm -rf "$DIST_DIR"
run cp -a "$SOURCE_DIR/dist/." "$DIST_DIR/"
run chown -R root:root "$DIST_DIR"
run chmod -R a+rX "$DIST_DIR"

# Environment file: preserve an existing one (it contains the credential).
if [ -f "$ETC_DIR/env" ]; then
  log "env exists, preserving: $ETC_DIR/env"
else
  run install -m 0640 -o root -g "$SERVICE_USER" "$SCRIPT_DIR/env.example" "$ETC_DIR/env"
  log "created $ETC_DIR/env — edit it with the dedicated web client credential"
fi

UNIT_RENDERED="$(mktemp)"
sed "s|@NODE_BIN@|$NODE_BIN|g" "$SCRIPT_DIR/homelab-dashboard-bff.service" > "$UNIT_RENDERED"
run install -m 0644 "$UNIT_RENDERED" /etc/systemd/system/homelab-dashboard-bff.service
rm -f "$UNIT_RENDERED"
run install -m 0644 "$SCRIPT_DIR/nginx-homelab-dashboard.conf" "$NGINX_CONF"
run systemctl daemon-reload

env_value() {
  local key="$1"
  awk -v key="$key" 'index($0, key "=") == 1 { print substr($0, length(key) + 2); exit }' \
    "$ETC_DIR/env" | sed -e 's/[[:space:]]*$//' -e 's/^"//' -e 's/"$//'
}

if [ "$DRY_RUN" -eq 0 ]; then
  WEB_ID="$(env_value HOMELAB_WEB_CLIENT_ID)"
  WEB_SECRET="$(env_value HOMELAB_WEB_CLIENT_SECRET)"
  case "$WEB_ID" in
    ""|client-replace-me)
      log "stopping before start: set HOMELAB_WEB_CLIENT_ID in $ETC_DIR/env"
      log "then rerun this installer to enable and health-check the services."
      exit 0
      ;;
  esac
  case "$WEB_SECRET" in
    ""|replace-me-once)
      log "stopping before start: set HOMELAB_WEB_CLIENT_SECRET in $ETC_DIR/env"
      log "then rerun this installer to enable and health-check the services."
      exit 0
      ;;
  esac
fi

if [ "$DRY_RUN" -eq 0 ]; then
  "$NGINX_BIN" -t || fail "nginx configuration test failed; no reload performed"
  systemctl enable homelab-dashboard-bff.service \
    || fail "could not enable homelab-dashboard-bff.service"
  systemctl restart homelab-dashboard-bff.service \
    || fail "could not start homelab-dashboard-bff.service: journalctl -u homelab-dashboard-bff -n 50"
  systemctl enable nginx || fail "could not enable nginx"
  if systemctl is-active --quiet nginx; then
    systemctl reload nginx || fail "could not reload nginx"
  else
    systemctl start nginx || fail "could not start nginx"
  fi
  sleep 2
  systemctl is-active --quiet homelab-dashboard-bff.service \
    || fail "BFF service is not active: journalctl -u homelab-dashboard-bff -n 50"
  curl -fsS --max-time 5 http://127.0.0.1:8671/healthz >/dev/null \
    || fail "BFF health check failed: journalctl -u homelab-dashboard-bff -n 50"
  curl -fsS --max-time 5 http://127.0.0.1:8670/healthz >/dev/null \
    || fail "Nginx health check failed: tail -n 50 /var/log/nginx/homelab-dashboard.error.log"
  INDEX_HTML="$(curl -fsS --max-time 5 http://127.0.0.1:8670/)" \
    || fail "Nginx could not serve the dashboard index"
  grep -q 'id="root"' <<<"$INDEX_HTML" \
    || fail "Nginx cannot serve dist/index.html; check /drive1/homelab-dashboard permissions"
  SESSION_JSON="$(curl -fsS --max-time 5 http://127.0.0.1:8670/api/session)" \
    || fail "Dashboard session probe failed through Nginx"
  case "$SESSION_JSON" in
    *'"configured":true'*) ;;
    *) fail "Dashboard BFF has no gateway credential; edit $ETC_DIR/env and restart" ;;
  esac
  if id www-data >/dev/null 2>&1; then
    sudo -u www-data test -r "$DIST_DIR/index.html" \
      || fail "www-data cannot read $DIST_DIR/index.html; Nginx will return 403"
  fi
  SS_OUTPUT="$(ss -ltn 2>/dev/null || true)"
  NON_LOOPBACK="$(grep -E ':867[01]\b' <<<"$SS_OUTPUT" | grep -v '127\.0\.0\.1:' || true)"
  [ -z "$NON_LOOPBACK" ] \
    || fail "dashboard ports are not bound to loopback only; inspect ss -ltnp"
  log "dashboard healthy on 127.0.0.1:8670 (BFF 127.0.0.1:8671)"
else
  log "DRY-RUN complete: no changes were made"
fi

log "next, review then enable the private Tailscale route (NOT run by this script):"
log "  sudo tailscale serve status"
log "  sudo tailscale serve --bg --https=8446 http://127.0.0.1:8670"
log "then open https://server.tailda589d.ts.net:8446 from a tailnet device."
