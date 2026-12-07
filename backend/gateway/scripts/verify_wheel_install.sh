#!/usr/bin/env bash
# Verify the gateway in a NON-EDITABLE wheel installation, end to end:
#   build both wheels -> fresh venv -> install -> run migrations -> assert schema.
#
# This is the layout used by deploy/install-gateway.sh and the Docker image.
# Requires: uv, python3 >= 3.11, network access for dependencies.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GATEWAY_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_DIR="$(cd "$GATEWAY_DIR/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "== building wheels =="
uv build --wheel --out-dir "$TMP/wheels" "$REPO_DIR/backend/agent" >/dev/null
uv build --wheel --out-dir "$TMP/wheels" "$REPO_DIR/backend/gateway" >/dev/null
ls -1 "$TMP/wheels"

echo "== creating fresh venv and installing (non-editable) =="
python3 -m venv "$TMP/venv"
"$TMP/venv/bin/pip" install --quiet --upgrade pip
# Install both wheels together: the gateway depends on homelab-monitor-agent.
"$TMP/venv/bin/pip" install --quiet \
  "$TMP"/wheels/homelab_monitor_agent-*.whl \
  "$TMP"/wheels/homelab_gateway-*.whl

# Prove it is a real installation, not a source checkout.
INSTALLED_APP="$("$TMP/venv/bin/python" -c 'import app, pathlib; print(pathlib.Path(app.__file__).resolve())')"
echo "installed app package: $INSTALLED_APP"
case "$INSTALLED_APP" in
  *"/site-packages/app/__init__.py") ;;
  *) echo "ERROR: app did not resolve to site-packages: $INSTALLED_APP" >&2; exit 1 ;;
esac

echo "== running migrations from the installed package =="
export HOMELAB_GATEWAY_DB_PATH="$TMP/gateway.sqlite"
"$TMP/venv/bin/homelab-gateway" migrate

"$TMP/venv/bin/python" - "$TMP/gateway.sqlite" <<'PY'
import sqlite3
import sys

connection = sqlite3.connect(sys.argv[1])
tables = {row[0] for row in connection.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table'"
)}
required = {
    "alembic_version", "credentials", "tokens", "nodes", "node_snapshots",
    "history_samples", "alerts", "security_events",
}
missing = required - tables
if missing:
    raise SystemExit(f"missing tables after migration: {sorted(missing)}")
revision = connection.execute("SELECT version_num FROM alembic_version").fetchone()
if revision is None:
    raise SystemExit("alembic_version is empty")
print("schema OK at revision", revision[0])
PY

echo "== checking the CLI entry point =="
"$TMP/venv/bin/homelab-gateway" --help >/dev/null
echo "WHEEL INSTALL VERIFICATION OK"
