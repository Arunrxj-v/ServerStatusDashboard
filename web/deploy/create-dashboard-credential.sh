#!/usr/bin/env bash
# Create the dedicated dashboard client credential and store it without
# printing the secret.
#
# Requires the first installer pass to have created:
#   /etc/homelab-dashboard/env and the homelab-dashboard user.
#
# It never revokes or modifies existing agent/Android credentials. If the env
# file already contains a non-placeholder credential, it leaves it untouched.
#
# Usage:
#   sudo ./create-dashboard-credential.sh
#
set -euo pipefail
umask 077

ENV_FILE="/etc/homelab-dashboard/env"
SERVICE_USER="homelab-dashboard"
GATEWAY_CLI="/drive1/homelab-gateway/venv/bin/homelab-gateway"
GATEWAY_DB="/drive1/homelab-gateway/data/gateway.sqlite"

log() { printf '\033[1;34m[credential]\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[credential] ERROR:\033[0m %s\n' "$*" >&2; exit 1; }

case "${1:-}" in
  -h|--help) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  "") ;;
  *) fail "unknown argument: $1" ;;
esac

[ "$(id -u)" -eq 0 ] || fail "run as root (sudo)"
[ -f "$ENV_FILE" ] || fail "$ENV_FILE is missing; run install-dashboard.sh once first"
id "$SERVICE_USER" >/dev/null 2>&1 || fail "user $SERVICE_USER is missing; run install-dashboard.sh once first"
[ -x "$GATEWAY_CLI" ] || fail "gateway CLI not executable: $GATEWAY_CLI"
[ -f "$GATEWAY_DB" ] || fail "gateway database not found: $GATEWAY_DB"

env_value() {
  local key="$1"
  awk -v key="$key" 'index($0, key "=") == 1 { print substr($0, length(key) + 2); exit }' \
    "$ENV_FILE" | sed -e 's/[[:space:]]*$//' -e 's/^"//' -e 's/"$//'
}

CURRENT_ID="$(env_value HOMELAB_WEB_CLIENT_ID)"
CURRENT_SECRET="$(env_value HOMELAB_WEB_CLIENT_SECRET)"
case "$CURRENT_ID" in
  ""|client-replace-me) CURRENT_ID="" ;;
esac
case "$CURRENT_SECRET" in
  ""|replace-me-once) CURRENT_SECRET="" ;;
esac
if [ -n "$CURRENT_ID" ] && [ -n "$CURRENT_SECRET" ]; then
  log "$ENV_FILE already contains a dashboard credential; preserving it"
  exit 0
fi

log "creating a dedicated client credential on the existing gateway"
CREDENTIAL_OUTPUT="$(
  sudo -u homelab-gateway env HOMELAB_GATEWAY_DB_PATH="$GATEWAY_DB" \
    "$GATEWAY_CLI" create-credential --kind client --name web-dashboard
)"
CLIENT_ID="$(printf '%s\n' "$CREDENTIAL_OUTPUT" | sed -n 's/^[[:space:]]*client_id:[[:space:]]*//p' | head -n 1)"
CLIENT_SECRET="$(printf '%s\n' "$CREDENTIAL_OUTPUT" | sed -n 's/^[[:space:]]*client_secret:[[:space:]]*//p' | head -n 1)"
unset CREDENTIAL_OUTPUT
[ -n "$CLIENT_ID" ] || fail "gateway did not return a client_id; credential was not written"
[ -n "$CLIENT_SECRET" ] || fail "gateway did not return a client_secret; credential was not written"

TMP_ENV="$(mktemp)"
awk -v id="$CLIENT_ID" -v secret="$CLIENT_SECRET" '
  /^HOMELAB_WEB_CLIENT_ID=/ { print "HOMELAB_WEB_CLIENT_ID=" id; next }
  /^HOMELAB_WEB_CLIENT_SECRET=/ { print "HOMELAB_WEB_CLIENT_SECRET=" secret; next }
  { print }
' "$ENV_FILE" > "$TMP_ENV"

install -m 0640 -o root -g "$SERVICE_USER" "$TMP_ENV" "$ENV_FILE"
rm -f "$TMP_ENV"
unset CLIENT_SECRET

# Verify the file is configured without revealing the values.
CHECK_ID="$(env_value HOMELAB_WEB_CLIENT_ID)"
CHECK_SECRET="$(env_value HOMELAB_WEB_CLIENT_SECRET)"
[ -n "$CHECK_ID" ] && [ -n "$CHECK_SECRET" ] || fail "credential write verification failed"
log "dashboard credential stored in $ENV_FILE (mode 0640 root:$SERVICE_USER)"
log "existing agent and Android credentials were not touched"
