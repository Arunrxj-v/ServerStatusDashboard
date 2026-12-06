#!/usr/bin/env bash
# Restore a Homelab Monitor gateway database from a backup made by backup.sh.
#
# Usage: sudo ./restore.sh --from /var/backups/homelab/gateway-YYYY....sqlite
#
# Order matters: stop gateway -> verify backup integrity -> move current DB
# aside (never delete: renamed with a .pre-restore suffix) -> copy -> start.
set -euo pipefail

DB_PATH="${HOMELAB_GATEWAY_DB_PATH:-/var/lib/homelab-gateway/data/gateway.sqlite}"
FROM=""
while [ $# -gt 0 ]; do
  case "$1" in
    --from) FROM="${2:-}"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done
[ -n "$FROM" ] || { echo "--from <backup.sqlite> is required" >&2; exit 2; }
[ -f "$FROM" ] || { echo "backup not found: $FROM" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || { echo "run as root (sudo)" >&2; exit 1; }

command -v sqlite3 >/dev/null || { echo "sqlite3 CLI required" >&2; exit 1; }
sqlite3 "$FROM" "PRAGMA integrity_check;" | grep -qx "ok" || { echo "backup integrity check FAILED" >&2; exit 1; }

echo "stopping homelab-gateway..."
systemctl stop homelab-gateway.service || true

if [ -f "$DB_PATH" ]; then
  SIDE="$DB_PATH.pre-restore-$(date -u +%Y%m%dT%H%M%SZ)"
  mv "$DB_PATH" "$SIDE"
  rm -f "$DB_PATH-wal" "$DB_PATH-shm"
  echo "current database moved to: $SIDE"
fi

install -m 0600 -o homelab-gateway -g homelab-gateway "$FROM" "$DB_PATH"

echo "starting homelab-gateway..."
systemctl start homelab-gateway.service
sleep 3
systemctl is-active --quiet homelab-gateway.service || { echo "gateway failed to start: journalctl -u homelab-gateway -n 50" >&2; exit 1; }
echo "restore complete; verify: curl -fsS http://127.0.0.1:8666/api/v1/health"
