#!/usr/bin/env bash
# Homelab Monitor dashboard — dashboard-only rollback.
#
# Default behavior removes:
#   - the dashboard-specific Tailscale Serve :8446 route (if present);
#   - the dashboard BFF systemd unit;
#   - the dashboard Nginx site;
#   - the dedicated dashboard gateway credential recorded in the dashboard env.
#
# It never deletes /drive1/homelab-gateway, the gateway database, gateway/agent
# credentials, the Android app, other Tailscale routes or Cloudflare config.
#
# Usage:
#   sudo ./rollback-dashboard.sh
#   sudo ./rollback-dashboard.sh --keep-tailscale
#   sudo ./rollback-dashboard.sh --purge
#
set -euo pipefail

INSTALL_ROOT="/drive1/homelab-dashboard"
ETC_DIR="/etc/homelab-dashboard"
ENV_FILE="$ETC_DIR/env"
UNIT_FILE="/etc/systemd/system/homelab-dashboard-bff.service"
NGINX_CONF="/etc/nginx/conf.d/homelab-dashboard.conf"
GATEWAY_CLI="/drive1/homelab-gateway/venv/bin/homelab-gateway"
GATEWAY_DB="/drive1/homelab-gateway/data/gateway.sqlite"
SERVICE_USER="homelab-dashboard"
REMOVE_TAILSCALE=1
PURGE=0

log() { printf '\033[1;34m[rollback]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[rollback] WARNING:\033[0m %s\n' "$*" >&2; }
fail() { printf '\033[1;31m[rollback] ERROR:\033[0m %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --keep-tailscale) REMOVE_TAILSCALE=0; shift ;;
    --purge) PURGE=1; shift ;;
    -h|--help) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) fail "unknown argument: $1" ;;
  esac
done

[ "$(id -u)" -eq 0 ] || fail "run as root (sudo)"

if [ "$REMOVE_TAILSCALE" -eq 1 ]; then
  if command -v tailscale >/dev/null 2>&1; then
    TAILSCALE_JSON="$(tailscale serve status --json 2>/dev/null || true)"
    if grep -q '"8446"' <<<"$TAILSCALE_JSON"; then
      log "removing the dashboard-specific Tailscale :8446 route"
      tailscale serve --https=8446 off
    else
      log "no Tailscale :8446 route present"
    fi
    log "remaining Tailscale routes:"
    tailscale serve status || true
  else
    warn "tailscale command not found; no route removed"
  fi
else
  log "keeping Tailscale routes (--keep-tailscale)"
fi

log "stopping and removing the dashboard BFF service"
systemctl disable --now homelab-dashboard-bff.service 2>/dev/null || true
rm -f "$UNIT_FILE"
systemctl daemon-reload

if [ -f "$NGINX_CONF" ]; then
  log "removing the dashboard Nginx site"
  rm -f "$NGINX_CONF"
  NGINX_BIN="$(command -v nginx || true)"
  if [ -z "$NGINX_BIN" ] && [ -x /usr/sbin/nginx ]; then NGINX_BIN=/usr/sbin/nginx; fi
  if [ -n "$NGINX_BIN" ]; then
    "$NGINX_BIN" -t || fail "nginx configuration test failed after removing the dashboard site"
    if systemctl is-active --quiet nginx; then
      systemctl reload nginx || fail "could not reload nginx"
    fi
  fi
fi

CLIENT_ID=""
if [ -f "$ENV_FILE" ]; then
  CLIENT_ID="$(awk 'index($0, "HOMELAB_WEB_CLIENT_ID=") == 1 { print substr($0, length("HOMELAB_WEB_CLIENT_ID=") + 1); exit }' "$ENV_FILE" | tr -d '[:space:]')"
fi
if [ -n "$CLIENT_ID" ] && [ "$CLIENT_ID" != "client-replace-me" ]; then
  if [ -x "$GATEWAY_CLI" ] && [ -f "$GATEWAY_DB" ]; then
    log "revoking only the dedicated dashboard credential"
    sudo -u homelab-gateway env HOMELAB_GATEWAY_DB_PATH="$GATEWAY_DB" \
      "$GATEWAY_CLI" revoke-credential --client-id "$CLIENT_ID" \
      || warn "could not revoke dashboard credential; inspect list-credentials manually"
  else
    warn "gateway CLI or database missing; dashboard credential not revoked"
  fi
else
  log "no dedicated dashboard credential recorded in $ENV_FILE"
fi

if [ "$PURGE" -eq 1 ]; then
  log "purging dashboard-only files and service user"
  rm -rf "$INSTALL_ROOT" "$ETC_DIR"
  if id "$SERVICE_USER" >/dev/null 2>&1; then
    userdel "$SERVICE_USER" || warn "could not remove user $SERVICE_USER"
  fi
else
  log "dashboard files kept at $INSTALL_ROOT and $ETC_DIR (use --purge to remove)"
fi

log "verifying the existing gateway is still healthy"
curl -fsS --max-time 5 http://127.0.0.1:8666/api/v1/health >/dev/null \
  || fail "gateway health check failed after rollback"
systemctl is-active --quiet homelab-gateway \
  || fail "homelab-gateway.service is not active after rollback"
log "gateway and existing services were not modified"
log "dashboard rollback complete"
