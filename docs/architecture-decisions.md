# Architecture Decision Records

## ADR-001 — Extend the existing repository layout
**Decision:** keep `backend/agent` (existing partial work with a strong v1 contract)
and grow the monorepo: `backend/gateway`, `mobile` (React Native CLI project),
`docs`, `deploy`, `.github`. **Rationale:** reconnaissance found a partially built
agent whose contract was already strict and honest-null; replacing it would destroy
user work. **Alternatives rejected:** new top-level `contracts` package (churn),
rewriting models (duplication).

## ADR-002 — Single-source telemetry contract
**Decision:** the normative schema lives in `backend/agent/app/models/telemetry.py`;
the gateway installs the agent package as a library dependency (`uv` path dep) and
imports `app.models` — zero schema duplication. Mobile consumers implement against
`docs/contracts/telemetry-v1.md`. Additive optional fields stay within schema v1
(agents/gateway ship together); any breaking change bumps `schema_version` and the
gateway rejects mismatches with `415`.

## ADR-003 — Opaque DB-backed tokens, not JWT
**Decision:** access/refresh tokens are random 256-bit opaque strings stored hashed
(SHA-256) with expiry; secrets hashed with stdlib scrypt. **Rationale:** instant
revocation and refresh-reuse detection need server state; JWT revocation requires
extra infrastructure. Refresh tokens rotate on every use; reuse revokes the entire
credential's tokens and logs a security event.

## ADR-004 — SQLite + SQLAlchemy 2 async + Alembic
**Decision:** SQLite via aiosqlite for v1, WAL mode, single gateway process.
**Limitation documented:** one writer at a time is acceptable at 0.5 telemetry
posts/sec; multi-process scale-out would need PostgreSQL — out of scope, noted in
known limitations.

## ADR-005 — Freshness is computed from gateway receipt time only
**Decision:** agent timestamps are advisory; every status/age/freshness value
derives from the gateway's own clock at receipt. Clients (app + widget) recompute
freshness locally from `received_at`/receipt epoch at render time, so stale data is
never presented as live even when updates stop.

## ADR-006 — Replay/duplicate protection via (node_id, boot_id, sequence)
**Decision:** agents generate a UUID `boot_id` per process start and a monotonic
sequence; the gateway rejects `sequence <= last` for a known boot_id (`409`) and
resets the expectation on new boot_ids. Wall-clock drift is monitored agent-side
(`ClockMonitor`) and reported via health.

## ADR-007 — WebSocket auth with one-time tickets
**Decision:** WS clients first POST `/api/v1/auth/ws-ticket` (Bearer) and connect
with a single-use 30 s ticket as a query param. **Rationale:** long-lived bearer
tokens in query strings leak via logs/proxies; tickets burn on use. Bounded
per-client outbound queues (32); overflow closes 1013.

## ADR-008 — Android FGS type `dataSync`, honest about limits
**Decision:** `foregroundServiceType="dataSync"` (network polling is data movement),
targetSdk 36 / compileSdk 37 (RN 0.88 template defaults), explicit user start only,
no boot auto-start, notification truthful state, `onTimeout` handling schedules the
WorkManager fallback **before** the system stops the service. Android 15+'s ~6 h/day
dataSync budget is documented in Settings UI text and docs. We do NOT use
`specialUse`/`connectedDevice` to dodge restrictions. WorkManager fallback:
15-minute periodic (system minimum) + expedited one-shots for manual refresh.
Manufacturer battery-management caveats documented for the user.

## ADR-009 — Read-only Docker, gateway never touches Docker
**Decision:** Docker collection happens agent-side via the docker SDK (or
`docker.sock` read-only). The gateway and mobile clients never receive raw Docker
socket access. Recommended hardening: `tecnativa/docker-socket-proxy` on the
manager; documented alternative is `docker` group membership for the agent's
dedicated user (with the equivalence-to-root risk stated in the security docs).

## ADR-010 — Ollama is optional localhost discovery
**Decision:** agents probe `127.0.0.1:11434` (configurable) for `/api/version`,
`/api/tags`, `/api/ps`. Missing Ollama is `available: false`, never an error or
alert. Inference metrics are NOT fabricated — only what Ollama exposes.

## ADR-011 — TLS via `tailscale serve`
**Decision:** recommended deployment terminates TLS with `tailscale serve`
(valid certs inside the tailnet, zero PKI maintenance). Plain HTTP on the tailnet
interface is a documented degraded mode (WireGuard encrypts transport, but app
credentials would cross it in the clear and TLS verification would be disabled —
so the agent and app default to `verify_tls: true` and refuse downgrade silently).

## ADR-012 — In-app live data via REST polling; WS reserved for the widget service
**Decision:** the RN app polls REST every 5 s (TanStack Query) — simpler, robust
to backgrounding; the native service maintains the WS for widget freshness.
**Rejected:** duplicate WS stack in JS (complexity, no user-visible gain at 5 s).

## ADR-013 — In-process rate limiting
**Decision:** token-bucket limiter in gateway memory, keyed per credential or
source address. No Redis dependency for a single-process gateway.

## ADR-014 — History: latest-snapshot table + 10 s downsampled series, 30 d retention
**Decision:** one `node_snapshots` row per node (latest full payload as JSON) +
`history_samples` rows at 10 s resolution pruned nightly to 30 days. **Rejected:**
storing every 2 s sample (~43k rows/day/node) — useless density for the charts.

## ADR-015 — No shells in collectors
**Decision:** collectors read `/proc`, `/sys`, psutil APIs, the docker SDK, and
localhost HTTP. The single sanctioned external binary is `nvidia-smi` with fixed
arguments via argv list (no `shell=True`) for NVIDIA GPUs; sysfs is preferred
(amdgpu) where present.

## ADR-016 — React Native CLI (bare), not Expo, not Flutter
**Decision:** bare RN + TypeScript per requirements; native widget demands real
Gradle integration. Charts: Victory Native XL (Skia) — actively maintained.

## ADR-017 — Lockfiles committed, dependencies pinned
Python via `uv` (`uv.lock` per package); JS via `package-lock.json`; Android via
Gradle version catalogs from the RN template + pinned androidx additions.

## ADR-018 — Agent authenticates with client credentials (no static bearer token)
**Decision:** agents exchange `client_id` + `client_secret` at
`POST /api/v1/auth/token`, keep the resulting access token in memory, refresh
proactively with the rotating refresh token, and persist the pair atomically in
`security.token_state_file` (0600). A 401 forces one refresh + retry; a rejected
refresh falls back to a full credential exchange (the credential survives token
revocation). Credentials come from env or `security.credentials_file` (0600);
the deprecated `security.token_file`/`HOMELAB_AGENT_TOKEN` are ignored with a
warning. **Rationale:** the gateway's access tokens live 15 minutes; a static
bearer secret can never work, and sending the client secret as a bearer is both
broken and a credential-handling anti-pattern. **Alternative rejected:** a
systemd timer minting tokens (fragile, undocumentable, explicitly out of scope).
See ADR-003 for the gateway token model.

## ADR-019 — Alembic scripts ship inside the gateway package
**Decision:** migration scripts live at `app/alembic`, are listed as package
modules/data in `pyproject.toml`, and are resolved with
`importlib.resources.files("app.db").parent / "alembic"` (anchored to the
gateway-only `app.db` package, because the shared agent also installs a
top-level `app`). **Rationale:** the earlier source-relative path broke every
non-editable install (installer, Docker, wheels). **Verified by:** the gateway
test suite (editable), `tests/test_packaging.py` (wheel contents), and
`scripts/verify_wheel_install.sh` (fresh venv + migrations + schema).
