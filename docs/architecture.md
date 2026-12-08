# Homelab Monitor — Architecture

## System overview

```
┌──────────────── Ubuntu: home-server ────────────────┐   ┌──────── Ubuntu: hp-laptop ────────┐
│  homelab-agent (systemd, host-level)                │   │  homelab-agent (systemd, host)     │
│   collectors: /proc /sys psutil hwmon amdgpu        │   │   same collectors                 │
│   docker (read-only swarm manager view)             │   │   docker (worker view)            │
│   ollama (localhost)                                │   │                                   │
└───────────────┬─────────────────────────────────────┘   └──────────────┬────────────────────┘
                │  Tailscale. Agent client credential → access/refresh    │
                │  tokens (rotating, 0600 state file) → telemetry 2 s     │
                ▼                                                        ▼
┌─────────────── Ubuntu: home-server — FastAPI gateway ───────────────────────────────────┐
│  auth (opaque tokens, rotating refresh, reuse revocation, ws tickets)                     │
│  ingest (strict schema, node binding, boot_id+sequence dedupe, receipt time)              │
│  status engine (online/delayed/offline/degraded/unknown) · alerts · history (10 s/30 d)  │
│  SQLite (SQLAlchemy 2 async + Alembic, migrations inside the package) · WS fan-out        │
│  admin CLI (credential create/list/revoke, migrate, serve)                                │
└───────────────┬─────────────────────────────────────────────────────────────────────────┘
                │  Tailscale HTTPS via `tailscale serve`; client credential
                ▼
┌─────────────── Android: React Native app + native Kotlin ───────────────────────────────┐
│  RN screens (8) · TanStack Query polling · Keychain · design system                      │
│  MonitoringService (dataSync FGS): own token pair → WS → validate → DataStore → widget   │
│  HomeServerWidget + HpLaptopWidget (Glance): one node each, honest freshness             │
│  MonitoringWorker (WorkManager 15 min) · WidgetFreshnessWorker · BootReceiver            │
└──────────────────────────────────────────────────────────────────────────────────────────┘

┌─────────────── Web: private Tailscale dashboard ─────────────────────────────────────────┐
│  React/Vite frontend + Nginx 127.0.0.1:8670                                              │
│  Dashboard BFF 127.0.0.1:8671: server-side client credential, HttpOnly sessions,          │
│  allowlisted read-only REST proxy, single WebSocket proxy                                 │
│  Tailscale Serve :8446 (proposed, not enabled by the implementation)                      │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

## Components

| Component | Path | Status |
|---|---|---|
| Shared telemetry contract | `backend/agent/app/models/` | Implemented (schema v1, strict) |
| Linux agent | `backend/agent/app/` | Implemented, 174 tests |
| FastAPI gateway | `backend/gateway/app/` | Implemented, 116 tests (incl. full-stack integration) |
| Migration scripts | `backend/gateway/app/alembic/` | Shipped in the package; wheel verified |
| React Native app | `mobile/src/` | Implemented, 100 Jest tests, `tsc` clean |
| Native Android | `mobile/android/` | Implemented; 55 JVM tests; APK builds |
| Deployment/CI | `deploy/`, `.github/workflows/` | Installers, units, compose, backups, CI |

## Agent design

- **Collectors** (`app/collectors/`) are isolated: a failing or missing sensor
  nulls only its section and increments `health.collection_errors`. CPU, memory,
  storage, network, processes, system, temperatures/fans, GPU, Docker, Ollama.
  Docker is GET-only against the Engine API; no shell, no SSH.
- **Scheduler** (`app/scheduler.py`): 2 s drift-aware loop, monotonic sequence,
  one `boot_id` per process, bounded drop-oldest outbound queue, sender and
  heartbeat tasks, graceful SIGTERM shutdown, systemd watchdog pings.
- **Credentials** (`app/credentials.py`): `client_id`/`client_secret` from env
  or a 0600 JSON file owned by the service user. Never in YAML.
- **Authentication** (`app/auth.py`): exchanges the credential for access +
  refresh tokens, refreshes proactively within `refresh_skew_seconds`, retries
  one 401 after a forced refresh, falls back to a full exchange when a refresh
  is rejected, persists rotated tokens atomically (0600), re-reads a rotated
  credentials file without a restart. No secret/token is ever logged.
- **Transport** (`app/transport.py`): httpx client (TLS verified), bearer access
  token, exponential backoff with jitter, bounded per-request attempts, honors
  `Retry-After`, drops permanent 4xx rejections. Registration and heartbeat are
  independent of telemetry.
- **Health** (`GET 127.0.0.1:9650/healthz`): queue depth, drops, send counters,
  `auth_state`, clock sync, collector timings. Loopback only.

## Gateway design

- **API** (`app/api/`): FastAPI routes; dependencies enforce credential kind
  (agent vs client), bearer auth, and per-credential/address rate limits.
- **Services** (`app/services/`): auth (scrypt secrets, opaque SHA-256 token
  hashes, 15-min access, 30-day rotating refresh, reuse→revoke-all), telemetry
  ingest (strict parse, node binding, 5-mismatch auto-revoke, boot_id+sequence
  dedupe, receipt timestamp), status, history (10 s downsampling, 30 d), alerts,
  WS broker (bound queue 32, 1013 on overflow).
- **Domain** (`app/domain/`): pure status/freshness logic, framework-free.
- **DB** (`app/db/`): SQLAlchemy 2 async + aiosqlite (WAL, FK, busy timeout),
  repositories; Alembic migrations ship in `app/alembic` and are located with
  `importlib.resources` (works editable, wheel, Docker).
- **Auth surface**: `POST /api/v1/auth/token`, `/refresh`, `/ws-ticket`;
  `WS /api/v1/ws/monitor?ticket=…`; `/api/v1/health` and `/` are the only
  unauthenticated endpoints (health leaks only status/time/uptime). Docs are
  disabled by default; there is no HTTP admin API — the CLI runs on the host.

## Android design

- RN UI: 8 screens (Overview, Machines, Machine Detail, Processes, Docker,
  Analytics, Alerts, Settings, Diagnostics), TanStack Query polling, Zustand,
  Keychain, Victory XL charts.
- Native service: user-enabled `dataSync` FGS, own client-credential token pair
  (AES/GCM via AndroidKeyStore), WS with polling fallback, backoff, honest
  state, `onTimeout` → WorkManager fallback before stopping.
- Widget: Jetpack Glance, both machines, three responsive layouts, empty/live/
  stale/offline/gateway-unreachable states, manual refresh (one-shot worker),
  tap-to-open. Renders from persisted DataStore snapshots after process death.
- Credential consumers are independent (RN app and service each exchange the
  client credential), so refresh rotation cannot trigger reuse detection across
  consumers.

## Data flow

1. Agent samples every 2 s → strict payload (null-honest) → token-authenticated
   POST. Outages buffer in a bounded queue (drop-oldest); auth failures back off
   and re-read the credentials file.
2. Gateway re-validates, checks the credential's node binding, rejects
   duplicate/replayed sequences for the same boot, stamps receipt time, updates
   the latest snapshot, appends 10 s history, evaluates alerts, broadcasts.
3. Freshness is computed from gateway receipt time only: live ≤ 15 s,
   delayed ≤ 60 s, stale/offline beyond. Clients display it explicitly.
4. Android polls REST in-app; the native service maintains the WS for the widget
   and writes snapshots to DataStore; both recompute freshness at render time.

## Failure modes

| Failure | Behavior |
|---|---|
| Gateway down | collection continues; bounded queue (300 ≈ 10 min); oldest dropped and counted; exponential backoff |
| Credential rejected/revoked | `auth_state=rejected`, backoff, no crash loop; credentials-file rotation is adopted without restart |
| Refresh rejected (rotation/reuse) | one full credential exchange recovers the token pair; gateway logs `refresh_reuse` and revokes the old pair |
| Access token expired | proactive refresh; one forced refresh after a 401 |
| Sensor missing | section null, counted as a collection error; never fabricated |
| Clock step | `health.clock_synchronized=false`; freshness still uses gateway receipt time |
| Docker socket unreadable | `docker.available=false`; not an error |
| Ollama absent | `ollama.available=false`; never an alert |
| FGS budget exhausted | WorkManager fallback; widget shows its true last update |

## Deployment topology

- Gateway: home server, systemd, loopback `127.0.0.1:8666`, SQLite on
  `/drive1/homelab-gateway`, TLS via `tailscale serve`, tailnet only.
- Agents: host-level systemd on both machines, dedicated non-root user,
  credentials/token state 0600, optional read-only Docker proxy.
- Android: sideloaded APK; app and widget on the phone's tailnet.

See `docs/architecture-decisions.md`, `docs/contracts/`, and
`docs/dependency-map.md` for the binding decisions and contracts.
