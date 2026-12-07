# Homelab Monitor Gateway

FastAPI gateway for the Homelab Monitor project: authentication (opaque
DB-backed tokens), telemetry ingest with replay protection, receipt-time status
engine, 10 s history, alert rules, WebSocket fan-out, and the admin CLI.

The canonical telemetry schema is **imported, not duplicated** — the gateway
depends on `backend/agent` (the `homelab-monitor-agent` package) as a uv path
dependency and validates payloads with its `app.models.TelemetryPayload`
(ADR-002).

## Quick start

```bash
cd backend/gateway
uv sync

# 1. create the database schema
uv run homelab-gateway migrate

# 2. create credentials (secret is printed ONCE, stored only as a scrypt hash)
uv run homelab-gateway create-credential --kind agent  --node-id home-server
uv run homelab-gateway create-credential --kind client --name pixel-tablet

# 3. run (binds 127.0.0.1:8666 by default; use HOMELAB_GATEWAY_BIND_HOST/PORT)
uv run homelab-gateway serve
```

Health probe: `GET /api/v1/health` → `{status, gateway_time, uptime_seconds}`
(unauthenticated, leak-free by design). All other routes require
`Authorization: Bearer <access_token>`.

## Configuration

Everything is environment-driven with the `HOMELAB_GATEWAY_` prefix
(`app/core/config.py`): `DB_PATH` (default `./data/gateway.sqlite`),
`BIND_HOST`/`BIND_PORT` (127.0.0.1:8666), `ONLINE_THRESHOLD_S` (15),
`DELAYED_THRESHOLD_S` (60), `HISTORY_RESOLUTION_S` (10), `RETENTION_DAYS` (30),
`PAYLOAD_MAX_BYTES` (256 KiB), `DOCS_ENABLED` (false),
`MIGRATE_ON_STARTUP` (false), alert thresholds, and the token-bucket rates.

## Layout

```
app/
  core/      config, scrypt/token security, rate limiter, error envelope, clock
  domain/    pure status logic (no framework imports)
  db/        SQLAlchemy 2 async models, session (WAL), repositories, migrations
  services/  auth (rotation + reuse detection), telemetry ingest, alerts,
             history, node status, WS broker
  api/       routes (auth, agents, telemetry, overview, nodes, history,
             alerts, health, ws) + dependency wiring
  cli.py     homelab-gateway: create/list/revoke-credential, migrate, serve
app/alembic/  migration scripts shipped INSIDE the package (env.py, template,
             versions/0001_initial) — located with importlib.resources so they
             work from editable installs, wheels and the Docker image
app/api/routes/docker.py  read-only Docker/Swarm views over agent snapshots
tests/       116 tests: fresh SQLite per test, schema via the migration,
             full-stack agent integration (real agent binary + real gateway),
             and a wheel-content packaging test
```

## Migrations

Migration files are package data; do not move them outside `app/alembic`.
`homelab-gateway migrate` and startup migration use
`importlib.resources.files("app.db").parent / "alembic"` (the `app.db`
subpackage is gateway-only and unambiguous even though the shared contract
agent also installs a top-level `app`).

## Tests

```bash
# The integration suite launches the real agent binary from its own venv:
(cd ../agent && uv sync)
uv run ruff check .
uv run pytest

# Non-editable wheel install + migrations in a fresh venv:
bash scripts/verify_wheel_install.sh
```

## Known limitations (per ADRs)

- Single process, in-memory WS fan-out and rate buckets (ADR-004/013);
  scale-out would require Redis/PostgreSQL.
- WS tickets and alert sustain counters live in process memory; a restart
  invalidates outstanding tickets and re-arms alert streaks.
- `homelab-gateway serve` disables uvicorn's access log (it would leak WS
  tickets via query strings); the app logs method+path+status itself.
