#!/usr/bin/env bash
# Consistent SQLite backup of the Homelab Monitor gateway database.
#
# Runs on the gateway host. Uses the sqlite3 .backup command, which is safe
# with WAL mode and a live gateway (no service stop needed).
#
# Usage: sudo ./backup.sh [--dest /var/backups/homelab]
#
# SECURITY: agent/client tokens and secrets are NOT in this backup by design?
# They ARE in the DB (hashed) — treat the backup as sensitive: it contains
# hashed credentials and every metric ever stored. chmod 0600 is enforced.
# Credentials/token state stored OUTSIDE the DB
# (/etc/homelab/agent/credentials, /var/lib/homelab-agent/tokens.json) are
# NOT included: back them up separately (pass/vault), never in this tar.
set -euo pipefail

DB_PATH="${HOMELAB_GATEWAY_DB_PATH:-/var/lib/homelab-gateway/data/gateway.sqlite}"
DEST="/var/backups/homelab"
while [ $# -gt 0 ]; do
  case "$1" in
    --dest) DEST="${2:-}"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done

[ -f "$DB_PATH" ] || { echo "database not found: $DB_PATH" >&2; exit 1; }
command -v sqlite3 >/dev/null || { echo "sqlite3 CLI required (apt install sqlite3)" >&2; exit 1; }
umask 077
mkdir -p "$DEST"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$DEST/gateway-$STAMP.sqlite"

sqlite3 "$DB_PATH" ".backup '$OUT'"
sqlite3 "$OUT" "PRAGMA integrity_check;" | grep -qx "ok" || { echo "integrity check FAILED on $OUT" >&2; rm -f "$OUT"; exit 1; }
chmod 0600 "$OUT"
echo "backup ok: $OUT ($(du -h "$OUT" | cut -f1))"
echo "retention: keeping the 14 newest backups"
ls -1t "$DEST"/gateway-*.sqlite 2>/dev/null | tail -n +15 | xargs -r rm -f --
