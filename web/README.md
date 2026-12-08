# Homelab Monitor — Web Dashboard

A private, responsive web dashboard for the existing Homelab Monitor gateway. It reuses the
FastAPI gateway, SQLite telemetry, both agents and the WebSocket monitor feed. It does not create a
second telemetry store or a second authentication system.

## Architecture

```
Browser (tailnet only)
  │  HTTPS via Tailscale Serve
  ▼
Nginx 127.0.0.1:8670  ── static dist/ + /api + /ws proxy
  │
  ▼
Dashboard BFF 127.0.0.1:8671  (Node/Express, server-side client credential)
  │  Bearer access token, server-side only
  ▼
Existing FastAPI gateway 127.0.0.1:8666
  │
  ├── SQLite latest snapshots + 10 s history + alerts
  ├── Home Server agent
  └── HP Laptop agent
```

The Android app and its two Glance widgets continue to use the same gateway independently.

## Authentication

The browser never receives the gateway client secret, access token or refresh token.

1. The BFF holds a dedicated `--kind client` credential in `/etc/homelab-dashboard/env`.
2. `POST /api/session` exchanges it with the gateway and stores the resulting token pair in an
   in-memory server-side session.
3. The browser receives only an opaque, `HttpOnly`, `SameSite=Strict` session cookie (`Secure` in
   production).
4. The BFF refreshes rotating tokens server-side and proxies only allowlisted read-only routes.
5. Sessions have an idle TTL and an independent absolute lifetime. Logout, revocation and expiry
   destroy the server-side session and close any WebSocket belonging to it.
6. A process restart logs sessions out; the user reconnects. No tokens are persisted to disk.

No client secret is ever placed in a `VITE_*` variable, browser storage or the built bundle.

**Authorization boundary.** The dashboard deliberately has no separate user account system: anyone
who can reach the tailnet service and pass the browser CSRF/origin checks can connect using the
dedicated server-side credential. Tailscale ACLs are therefore the outer authorization layer. Keep
the `:8446` route limited to the devices/users that should see infrastructure telemetry, and do not
share the tailnet or the dashboard credential. If you need per-user identity, put an authenticating
reverse proxy in front of `127.0.0.1:8670` (for example Tailscale identity-aware proxy or an SSO
gateway); the dashboard itself remains read-only either way.

The BFF also rejects state-changing requests that lack an `Origin` header, uses an
`HttpOnly`/`SameSite=Strict` cookie, limits WebSocket connections per session, rejects client
WebSocket frames, and closes slow consumers instead of buffering without bound.

## Routes reused

```
GET /api/v1/health
GET /api/v1/overview
GET /api/v1/nodes
GET /api/v1/nodes/{id}
GET /api/v1/nodes/{id}/{cpu|memory|disk|network|processes|hardware}
GET /api/v1/history/{cpu|memory|network}
GET /api/v1/alerts?state=open|all
GET /api/v1/docker/{nodes|services|containers}
WS  /api/v1/ws/monitor?ticket=...
```

The BFF does not proxy `POST /telemetry`, agent routes, auth routes or any write/admin endpoint.
The dashboard is read-only.

## Frontend

- React 19 + TypeScript + Vite.
- Tailwind CSS with the Android app’s dark navy design tokens.
- Recharts for responsive historical charts.
- Lucide icons.
- React Router with direct URL support.
- TanStack Query for REST caching/fallback polling.
- One shared WebSocket for live updates, exponential-backoff reconnects, and a single data layer.

Pages: Overview, Machines, Machine Detail, Analytics, Processes, Docker, Alerts, Settings.

Honesty rules:

- `null` is rendered as `n/a`, never as zero.
- Freshness is computed from gateway receipt time and extended by local elapsed time; stale data is
  never labelled LIVE.
- Temperature/storage history is not exposed by the gateway and is shown as unavailable rather than
  fabricated.
- A 7-day history request may be clamped by the gateway (default 4320 minutes / 3 days); the UI
  reports the range actually returned.
- Alerts and Docker are read-only; no acknowledgement, resolution, container control or shell
  action exists.

## Local development

Prerequisites: Node.js >= 20, the gateway venv, and a local test gateway.

```bash
cd web
npm install
npm run build
```

Start the BFF with a local gateway and a dedicated test client credential:

```bash
export HOMELAB_GATEWAY_URL=http://127.0.0.1:18666
export HOMELAB_WEB_CLIENT_ID=client-...
export HOMELAB_WEB_CLIENT_SECRET=...
export HOMELAB_ALLOWED_ORIGINS=http://127.0.0.1:8670,http://127.0.0.1:5173
export HOMELAB_COOKIE_SECURE=false
export HOMELAB_PUBLIC_GATEWAY_URL=https://server.tailda589d.ts.net:8445
export PORT=8671
npm start
```

Then either:

```bash
npm run dev       # Vite on 127.0.0.1:5173, proxies /api and /ws to the BFF
```

or run the production build through Vite preview:

```bash
npm run preview   # 127.0.0.1:8670, proxies to BFF
```

## Tests

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run check:bundle
```

The suite (43 tests) covers formatting/freshness honesty, API client errors and unauthorized
events, machine cards, login configuration, gateway URL validation, session idle/absolute expiry and
revocation, BFF auth/CSRF/read-only allowlist/token refresh/session rotation, and the WebSocket
proxy including logout revocation.

With a running dashboard and seeded gateway telemetry:

```bash
npx playwright install chromium
DASHBOARD_URL=http://127.0.0.1:8670 npm run verify:ui
```

It checks login, Overview, Machines, Machine Detail, Analytics, Processes, Docker, Alerts, Settings,
the shared WebSocket, charts, desktop/mobile overflow, console errors, cookie flags and browser
storage. The chart check needs at least one real history sample in the requested range.

The server-side verifier checks the real Nginx/BFF/gateway path, including login/logout, both
registered nodes, static assets, read-only routes, WebSocket `hello`, and logout socket revocation:

```bash
sudo -u homelab-dashboard \
  /drive1/homelab-dashboard/runtime/node20/bin/node \
  /drive1/homelab-dashboard/app/verify-deployment.mjs
```

## Server deployment

The server kit is under `deploy/`:

- `install-prerequisites.sh` — installs only Node 20+ and Nginx, with no default public site.
- `install-dashboard.sh` — installs static files, BFF, systemd unit and loopback Nginx site.
- `create-dashboard-credential.sh` — creates the dedicated dashboard credential without printing it.
- `deploy-dashboard.sh` — runs the complete sequence, then verifies the deployed dashboard.
- `rollback-dashboard.sh` — removes only dashboard-specific resources.

```bash
cd web
sudo ./deploy/deploy-dashboard.sh --source "$PWD"
```

The deployment does **not** change Tailscale Serve, Funnel, Cloudflare, the gateway, agents or the
Android app. The Tailscale `:8446` route remains a manual, approved step. See
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the full runbook, verification and rollback.
