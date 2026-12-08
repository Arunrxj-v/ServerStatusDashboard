#!/usr/bin/env bash
# Homelab Monitor dashboard — privileged prerequisites.
#
# Installs only the two missing runtime prerequisites:
#   - Node.js >= 20, preferably copied from an existing local runtime into
#     /drive1/homelab-dashboard/runtime/node20;
#   - Nginx, with the Ubuntu default public site removed.
#
# It does NOT touch the gateway, agents, Tailscale, Funnel, Cloudflare, Docker,
# the Android app, or any existing Nginx site other than Ubuntu's default.
#
# Usage:
#   sudo ./install-prerequisites.sh
#   sudo NODE_SOURCE=/home/admin/.node ./install-prerequisites.sh
#
set -euo pipefail

INSTALL_ROOT="/drive1/homelab-dashboard"
RUNTIME_DIR="$INSTALL_ROOT/runtime"
NODE_ROOT="$RUNTIME_DIR/node20"
PATHS_FILE="$RUNTIME_DIR/paths.env"
NODE_SOURCE="${NODE_SOURCE:-/home/admin/.node}"

log() { printf '\033[1;34m[prerequisites]\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[prerequisites] ERROR:\033[0m %s\n' "$*" >&2; exit 1; }

case "${1:-}" in
  -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  "") ;;
  *) fail "unknown argument: $1" ;;
esac

[ "$(id -u)" -eq 0 ] || fail "run as root (sudo)"
findmnt /drive1 >/dev/null 2>&1 || fail "/drive1 is not a mounted filesystem"
install -d -m 0755 -o root -g root "$INSTALL_ROOT"
install -d -m 0755 -o root -g root "$RUNTIME_DIR"

# ---------------------------------------------------------------------------
# Node.js
# ---------------------------------------------------------------------------
node_major() {
  "$1" -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0
}

NODE_BIN=""
NPM_BIN=""
if [ -x "$NODE_ROOT/bin/node" ] && [ "$(node_major "$NODE_ROOT/bin/node")" -ge 20 ]; then
  NODE_BIN="$NODE_ROOT/bin/node"
  NPM_BIN="$NODE_ROOT/bin/npm"
  log "using existing dashboard Node runtime: $("$NODE_BIN" -v)"
elif command -v node >/dev/null 2>&1 && [ "$(node_major "$(command -v node)")" -ge 20 ]; then
  NODE_BIN="$(readlink -f "$(command -v node)")"
  NPM_BIN="$(command -v npm || true)"
  [ -n "$NPM_BIN" ] || fail "node is present but npm is missing"
  log "using system Node runtime: $("$NODE_BIN" -v)"
else
  [ -x "$NODE_SOURCE/bin/node" ] || fail "Node.js >= 20 not found; set NODE_SOURCE to a Node 20+ runtime (tried $NODE_SOURCE)"
  log "copying Node runtime from $NODE_SOURCE to $NODE_ROOT"
  rm -rf "$NODE_ROOT"
  install -d -m 0755 -o root -g root "$NODE_ROOT"
  cp -a "$NODE_SOURCE/." "$NODE_ROOT/"
  chown -R root:root "$NODE_ROOT"
  chmod -R a+rX "$NODE_ROOT"
  NODE_BIN="$NODE_ROOT/bin/node"
  NPM_BIN="$NODE_ROOT/bin/npm"
fi

[ -x "$NODE_BIN" ] || fail "Node binary is not executable: $NODE_BIN"
[ -e "$NPM_BIN" ] || fail "npm binary not found: $NPM_BIN"
NODE_MAJOR="$(node_major "$NODE_BIN")"
[ "$NODE_MAJOR" -ge 20 ] || fail "Node.js >= 20 required (found $("$NODE_BIN" -v))"
PATH="$(dirname "$NODE_BIN"):$PATH" "$NPM_BIN" --version >/dev/null \
  || fail "npm is not runnable with $NODE_BIN"

TMP_PATHS="$(mktemp)"
printf 'NODE_BIN=%s\nNPM_BIN=%s\n' "$NODE_BIN" "$NPM_BIN" > "$TMP_PATHS"
install -m 0644 -o root -g root "$TMP_PATHS" "$PATHS_FILE"
rm -f "$TMP_PATHS"
log "Node $("$NODE_BIN" -v), npm $(PATH="$(dirname "$NODE_BIN"):$PATH" "$NPM_BIN" --version)"

# ---------------------------------------------------------------------------
# Nginx
# ---------------------------------------------------------------------------
NGINX_BIN="$(command -v nginx || true)"
if [ -z "$NGINX_BIN" ] && [ -x /usr/sbin/nginx ]; then NGINX_BIN=/usr/sbin/nginx; fi
if [ -n "$NGINX_BIN" ]; then
  log "nginx already installed: $("$NGINX_BIN" -v 2>&1)"
else
  log "installing nginx"
  command -v apt-get >/dev/null 2>&1 || fail "apt-get is required to install nginx"
  POLICY="/usr/sbin/policy-rc.d"
  CREATED_POLICY=0
  cleanup_policy() {
    if [ "$CREATED_POLICY" -eq 1 ]; then rm -f "$POLICY"; fi
  }
  trap cleanup_policy EXIT
  if [ ! -e "$POLICY" ]; then
    printf '#!/bin/sh\nexit 101\n' > "$POLICY"
    chmod 0755 "$POLICY"
    CREATED_POLICY=1
  fi
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y --no-install-recommends nginx
  if [ "$CREATED_POLICY" -eq 1 ]; then rm -f "$POLICY"; CREATED_POLICY=0; fi
  trap - EXIT
  # The package may have started the default site before policy-rc.d applied.
  systemctl stop nginx 2>/dev/null || true
  rm -f /etc/nginx/sites-enabled/default
  log "nginx installed; default site removed"
fi

NGINX_BIN="$(command -v nginx || true)"
if [ -z "$NGINX_BIN" ] && [ -x /usr/sbin/nginx ]; then NGINX_BIN=/usr/sbin/nginx; fi
[ -n "$NGINX_BIN" ] || fail "nginx binary not found after installation"
[ -f /etc/nginx/nginx.conf ] || fail "/etc/nginx/nginx.conf is missing"
grep -Eq 'include[[:space:]]+/etc/nginx/conf.d/\*\.conf' /etc/nginx/nginx.conf \
  || fail "nginx does not include /etc/nginx/conf.d/*.conf"
id www-data >/dev/null 2>&1 || fail "www-data user is missing (nginx package incomplete)"
"$NGINX_BIN" -t || fail "nginx configuration test failed after prerequisites"

log "prerequisites ready"
log "  NODE_BIN=$NODE_BIN"
log "  NPM_BIN=$NPM_BIN"
log "  paths file=$PATHS_FILE"
log "next: run deploy-dashboard.sh (it installs the dashboard site and starts nginx)"
