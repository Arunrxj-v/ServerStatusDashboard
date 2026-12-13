#!/usr/bin/env bash
# Homelab Monitor agent installer (Ubuntu 22.04 / 24.04).
#
# Idempotent: safe to re-run. --dry-run prints every planned action without
# touching the system. Real mode needs root (sudo).
#
# Usage:
#   sudo ./install-agent.sh --node-id hp-laptop \
#        --gateway-url https://home-server.<tailnet>.ts.net \
#        --client-id agent-xxxxxxxxxxxx \
#        [--client-secret-file /root/hp-laptop.secret] \
#        [--repo-dir /opt/homelab-monitor] [--docker-group] [--dry-run] \
#        [--force-credentials]
#
# The client credential comes from the gateway host:
#   homelab-gateway create-credential --kind agent --node-id <node-id>
# The secret is read from a file or prompted (hidden); it is NEVER accepted as
# a command-line argument (which would leak through the process table) and is
# never echoed or logged.
set -euo pipefail

SERVICE_USER="homelab-agent"
ETC_DIR="/etc/homelab/agent"
INSTALL_DIR="/opt/homelab-agent"
STATE_DIR="/var/lib/homelab-agent"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
NODE_ID=""
GATEWAY_URL=""
CLIENT_ID=""
CLIENT_SECRET_FILE=""
DOCKER_GROUP=0
DRY_RUN=0
FORCE_CREDENTIALS=0
TMP_CRED=""
trap '[ -z "$TMP_CRED" ] || rm -f "$TMP_CRED"' EXIT

usage() { sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; }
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
    --client-id) CLIENT_ID="${2:-}"; shift 2 ;;
    --client-secret-file) CLIENT_SECRET_FILE="${2:-}"; shift 2 ;;
    --repo-dir) REPO_DIR="${2:-}"; shift 2 ;;
    --docker-group) DOCKER_GROUP=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --force-credentials) FORCE_CREDENTIALS=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) fail "unknown argument: $1" ;;
  esac
done

[ -n "$NODE_ID" ] || fail "--node-id is required (e.g. home-server, hp-laptop)"
[ -n "$GATEWAY_URL" ] || fail "--gateway-url is required (https://... tailnet URL)"
[ -n "$CLIENT_ID" ] || fail "--client-id is required (from create-credential --kind agent)"
case "$NODE_ID" in *[!a-z0-9._-]*) fail "--node-id must match ^[a-z0-9][a-z0-9._-]{0,63}\$" ;; esac
case "$GATEWAY_URL" in http://*|https://*) ;; *) fail "--gateway-url must start with http(s)://" ;; esac
[ -f "$REPO_DIR/backend/agent/requirements.txt" ] || fail "requirements.txt not found under $REPO_DIR/backend/agent (use --repo-dir)"
if [ "$DRY_RUN" -eq 0 ] && [ "$(id -u)" -ne 0 ]; then fail "run as root (sudo) or use --dry-run"; fi
if [ -n "$CLIENT_SECRET_FILE" ] && [ ! -r "$CLIENT_SECRET_FILE" ]; then
  fail "client secret file not readable: $CLIENT_SECRET_FILE"
fi

log "node-id:  $NODE_ID"
log "gateway:  $GATEWAY_URL"
log "client:   $CLIENT_ID"
log "repo:     $REPO_DIR"

# 0. GPU discovery -------------------------------------------------------------
# The agent discovers GPUs dynamically; collection.gpu merely opts out. Detect
# the two supported backends so a GPU host is not left with an old config that
# predates the gpu toggle. An explicit `gpu: false` is always preserved.
GPU_KIND=""
if command -v nvidia-smi >/dev/null 2>&1; then
  GPU_KIND="nvidia (nvidia-smi)"
else
  for vendor_file in /sys/class/drm/card*/device/vendor; do
    if [ -r "$vendor_file" ] && [ "$(cat "$vendor_file")" = "0x1002" ]; then
      GPU_KIND="amd (sysfs)"
      break
    fi
  done
fi
if [ -n "$GPU_KIND" ]; then
  log "GPU detected: $GPU_KIND; collection.gpu defaults to enabled"
else
  log "no supported GPU detected; GPU collection will stay empty (not an error)"
fi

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

# 5. config ----------------------------------------------------------------------
if [ -f "$ETC_DIR/config.yaml" ]; then
  log "config exists, preserving collection/retry settings: $ETC_DIR/config.yaml"
  run sed -i "s#^  url: .*#  url: $GATEWAY_URL#" "$ETC_DIR/config.yaml"
  run sed -i "s#^  node_id: .*#  node_id: $NODE_ID#" "$ETC_DIR/config.yaml"
  # Migrate the deprecated static-token setting to the credential/token-state model.
  run sed -i '/^  token_file:/d' "$ETC_DIR/config.yaml"
  if ! grep -q '^  credentials_file:' "$ETC_DIR/config.yaml"; then
    run sed -i "/^security:/a\\  credentials_file: $ETC_DIR/credentials" "$ETC_DIR/config.yaml"
  fi
  if ! grep -q '^  token_state_file:' "$ETC_DIR/config.yaml"; then
    run sed -i "/^security:/a\\  token_state_file: $STATE_DIR/tokens.json" "$ETC_DIR/config.yaml"
  fi
else
  run install -m 0640 -o root -g "$SERVICE_USER" "$SCRIPT_DIR/agent/config.yaml" "$ETC_DIR/config.yaml"
  run sed -i "s#^  url: .*#  url: $GATEWAY_URL#" "$ETC_DIR/config.yaml"
  run sed -i "s#^  node_id: .*#  node_id: $NODE_ID#" "$ETC_DIR/config.yaml"
fi

# Older configs predate the gpu toggle. Adding the default is safe on hosts
# without a GPU: the collector reports no entries instead of failing.
if ! grep -q '^  gpu:' "$ETC_DIR/config.yaml"; then
  run sed -i "/^collection:/a\\  gpu: true" "$ETC_DIR/config.yaml"
  log "added collection.gpu: true to $ETC_DIR/config.yaml"
fi
if [ -n "$GPU_KIND" ] && grep -qEi '^  gpu:[[:space:]]*(false|no|off|0)[[:space:]]*$' "$ETC_DIR/config.yaml"; then
  log "WARNING: GPU detected but collection.gpu is disabled in $ETC_DIR/config.yaml"
fi

# 6. client credential -----------------------------------------------------------
CRED_FILE="$ETC_DIR/credentials"
if [ -s "$CRED_FILE" ] && [ "$FORCE_CREDENTIALS" -eq 0 ]; then
  log "credentials exist, preserving: $CRED_FILE (use --force-credentials to replace)"
elif [ "$DRY_RUN" -eq 1 ]; then
  log "DRY-RUN would write credentials (0600, $SERVICE_USER) to $CRED_FILE"
else
  if [ -n "$CLIENT_SECRET_FILE" ]; then
    # Strip CR/LF so a CRLF-encoded secret file still yields the exact secret.
    SECRET="$(tr -d '\r\n' < "$CLIENT_SECRET_FILE")"
  else
    printf 'Paste the client_secret for %s (input hidden): ' "$CLIENT_ID"
    read -r -s SECRET
    printf '\n'
  fi
  [ -n "${SECRET:-}" ] || fail "empty client secret"
  umask 077
  TMP_CRED="$(mktemp "$ETC_DIR/.credentials.XXXXXX")"
  # The secret travels on stdin, never in argv (which is visible in ps).
  printf '%s' "$SECRET" | python3 -c '
import json, sys
client_id = sys.argv[1]
secret = sys.stdin.read().strip()
print(json.dumps({"client_id": client_id, "client_secret": secret}))
' "$CLIENT_ID" > "$TMP_CRED"
  install -m 0600 -o "$SERVICE_USER" -g "$SERVICE_USER" "$TMP_CRED" "$CRED_FILE"
  rm -f "$TMP_CRED"
  TMP_CRED=""
  unset SECRET
  log "client credential written (0600, owner $SERVICE_USER)"
fi

if [ -e "$ETC_DIR/token" ]; then
  log "WARNING: $ETC_DIR/token is the deprecated static-token file; it is no longer read."
fi

# 7. docker access (optional, loud warning) --------------------------------------
if [ "$DOCKER_GROUP" -eq 1 ]; then
  log "WARNING: membership in the docker group is equivalent to root on this machine."
  log "WARNING: prefer the read-only socket proxy (deploy/docker-socket-proxy.md)."
  run usermod -aG docker "$SERVICE_USER"
fi

# 8. systemd ----------------------------------------------------------------------
run install -m 0644 "$SCRIPT_DIR/agent/homelab-agent.service" /etc/systemd/system/homelab-agent.service
run systemctl daemon-reload
run systemctl enable homelab-agent.service

# Verify the service account can actually read its secret before starting.
if [ "$DRY_RUN" -eq 0 ]; then
  sudo -u "$SERVICE_USER" test -r "$CRED_FILE" \
    || fail "$SERVICE_USER cannot read $CRED_FILE (check owner/mode)"
fi
run systemctl restart homelab-agent.service

# 9. verify -------------------------------------------------------------------------
if [ "$DRY_RUN" -eq 1 ]; then
  log "DRY-RUN complete: no changes were made"
  exit 0
fi
sleep 3
systemctl is-active --quiet homelab-agent.service \
  || fail "service failed to start: journalctl -u homelab-agent -n 50"
HEALTH="$(curl -fsS --max-time 3 http://127.0.0.1:9650/healthz 2>/dev/null || true)"
if [ -n "$HEALTH" ]; then
  AUTH_STATE="$(printf '%s' "$HEALTH" | python3 -c '
import json, sys
try:
    print(json.load(sys.stdin).get("auth_state", "unknown"))
except Exception:
    print("unknown")
' 2>/dev/null || echo unknown)"
  case "$AUTH_STATE" in
    ok) log "agent healthy and authenticated: http://127.0.0.1:9650/healthz" ;;
    rejected) fail "gateway rejected the client credential. Verify --client-id/secret, then re-run with --force-credentials" ;;
    *) log "WARNING: auth_state=$AUTH_STATE (gateway unreachable?). The agent keeps retrying with backoff." ;;
  esac
else
  log "WARNING: healthz not reachable yet; check: journalctl -u homelab-agent -f"
fi
log "done. Verify on the gateway: GET /api/v1/nodes"
