# Web Dashboard Deployment

The dashboard is deployed independently from the gateway. It does not change the gateway port,
gateway database, agents, Docker, Cloudflare, the Android app, or existing Tailscale routes.

## Architecture

```text
Browser (tailnet only)
  │ HTTPS via Tailscale Serve :8446 (manual approval step)
  ▼
Nginx 127.0.0.1:8670 — static dist/ + /api + /ws
  ▼
Dashboard BFF 127.0.0.1:8671 — server-side dashboard client credential
  ▼
Existing gateway 127.0.0.1:8666
  ├── /drive1/homelab-gateway/data/gateway.sqlite
  ├── home-server agent
  └── hp-laptop agent
```

The browser never receives the gateway client secret, access token or refresh token. The BFF holds
a dedicated `--kind client` credential and gives the browser only an opaque `HttpOnly`,
`SameSite=Strict` session cookie (`Secure` in production).

## Server paths

This deployment targets the actual server layout:

```text
Gateway install:   /drive1/homelab-gateway
Gateway database:  /drive1/homelab-gateway/data/gateway.sqlite
Gateway CLI:       /drive1/homelab-gateway/venv/bin/homelab-gateway
Gateway service:   homelab-gateway.service
Gateway local:     http://127.0.0.1:8666
Dashboard root:    /drive1/homelab-dashboard
Dashboard app:     /drive1/homelab-dashboard/app
Dashboard static:  /drive1/homelab-dashboard/dist
Dashboard env:     /etc/homelab-dashboard/env
Dashboard service: homelab-dashboard-bff.service
Nginx site:        /etc/nginx/conf.d/homelab-dashboard.conf
```

Do not use `/opt/homelab-gateway` or `/var/lib/homelab-gateway` on this server.

## 1. Preflight

Run read-only checks first:

```bash
hostname
lsb_release -a
findmnt /drive1
df -h /drive1
systemctl is-active homelab-gateway
curl -fsS http://127.0.0.1:8666/api/v1/health
ss -ltnp | grep -E ':(8443|8444|8445|8446|8666|8670|8671|10000)\b' || true
tailscale serve status
```

Expected:

- `/drive1` mounted and has free space.
- Gateway healthy on `127.0.0.1:8666`; existing `:8445` route untouched.
- Ports `8670` and `8671` free, or owned by an existing dashboard install.
- Port `8446` free.
- Nginx may be absent; the prerequisite script installs it.
- Node.js may be absent system-wide; the prerequisite script reuses a local Node 20 runtime or
  installs one under `/drive1/homelab-dashboard/runtime/node20`.
- No dashboard Funnel route.

## 2. One-command deployment

Copy the `web/` directory to the server, or run from a checkout. As root:

```bash
cd /path/to/web
sudo ./deploy/deploy-dashboard.sh --source "$PWD"
```

If `dist/` is absent, the script builds it on the server. Vite 7 requires Node >= 20.19 or >= 22.12;
the deploy script refuses to build on an older Node and asks for a prebuilt `dist/`. To force a
rebuild:

```bash
sudo ./deploy/deploy-dashboard.sh --source "$PWD" --build
```

A prebuilt `dist/` copied from a newer Node build is recommended. The Node 20 runtime used by the
BFF is sufficient to run the server even when it is too old for Vite.

The script:

1. Verifies `/drive1`, the gateway health and the local agent.
2. Refuses to continue if `8670`/`8671` belong to an unrelated service.
3. Installs only Node 20+ and Nginx if missing.
4. Builds the frontend if `dist/index.html` is absent.
5. Installs the dashboard app, static files, systemd unit and loopback Nginx site.
6. Creates a dedicated dashboard client credential and writes it to
   `/etc/homelab-dashboard/env` without printing the secret.
7. Starts the BFF and Nginx.
8. Runs the end-to-end verifier.

It does **not** run Tailscale Serve, enable Funnel, or modify Cloudflare.

### Node and Nginx prerequisites

`deploy/install-prerequisites.sh` is called automatically. It is safe to review and run separately:

```bash
sudo ./deploy/install-prerequisites.sh
```

- If Node.js >= 20 is already on root's `PATH`, it uses it.
- Otherwise it copies a Node 20+ runtime from `NODE_SOURCE` (default `/home/admin/.node`) into
  `/drive1/homelab-dashboard/runtime/node20` and records absolute paths in
  `/drive1/homelab-dashboard/runtime/paths.env`.
- If Nginx is missing, it installs the Ubuntu package, prevents the default public site from
  starting, removes `/etc/nginx/sites-enabled/default`, and leaves Nginx stopped for the installer.
- If Nginx already exists, existing sites are left untouched.

The installer accepts explicit absolute paths:

```bash
sudo NODE_BIN=/drive1/homelab-dashboard/runtime/node20/bin/node \
     NPM_BIN=/drive1/homelab-dashboard/runtime/node20/bin/npm \
     ./deploy/install-dashboard.sh --source "$PWD"
```

## 3. Dedicated credential

The one-command deployment creates it automatically. To run this step separately after the first
installer pass:

```bash
sudo ./deploy/create-dashboard-credential.sh
```

The script:

- runs the existing gateway CLI as the `homelab-gateway` user;
- creates a new `--kind client --name web-dashboard` credential;
- captures the secret without printing it;
- writes `/etc/homelab-dashboard/env` with mode `0640`, owner `root`, group
  `homelab-dashboard`;
- preserves an already-configured env file;
- never lists, modifies or revokes agent/Android credentials.

Manual equivalent, if you prefer to handle the secret yourself:

```bash
sudo -u homelab-gateway \
  HOMELAB_GATEWAY_DB_PATH=/drive1/homelab-gateway/data/gateway.sqlite \
  /drive1/homelab-gateway/venv/bin/homelab-gateway \
  create-credential --kind client --name web-dashboard
```

Then place the values only in `/etc/homelab-dashboard/env`. Never put them in Git, a Vite variable,
a shell history you keep, or the browser.

## 4. Verification

The deployment runs:

```bash
sudo -u homelab-dashboard \
  /drive1/homelab-dashboard/runtime/node20/bin/node \
  /drive1/homelab-dashboard/app/verify-deployment.mjs
```

It verifies:

- gateway health and dashboard login;
- session cookie is `HttpOnly`, `SameSite=Strict`, and `Secure`;
- both registered nodes appear when the gateway has them;
- machine-detail endpoints return 200;
- CPU history, alerts and Docker endpoints return 200;
- static index and every `/assets/` file return 200;
- no token material in HTML/JS assets;
- the BFF rejects telemetry POST and auth routes;
- the shared WebSocket receives `hello` and a follow-up frame;
- logout closes the socket with code `1008`;
- the old cookie is unauthenticated afterward.

Manual checks:

```bash
curl -fsS http://127.0.0.1:8671/healthz
curl -fsS http://127.0.0.1:8670/healthz
curl -fsS http://127.0.0.1:8670/api/session
curl -fsS http://127.0.0.1:8670/ | grep -q 'id="root"' && echo static-ok
sudo -u www-data test -r /drive1/homelab-dashboard/dist/index.html && echo readable
ss -ltn | grep -E ':(8670|8671)\b'
sudo journalctl -u homelab-dashboard-bff -n 50 --no-pager
sudo tail -n 50 /var/log/nginx/homelab-dashboard.error.log
```

The session response must contain `"configured":true`. The dashboard ports must be bound to
`127.0.0.1` only.

## 5. Tailscale integration — manual approval required

The deployment does **not** change Tailscale Serve. Inspect the current routes:

```bash
sudo tailscale serve status
```

Confirm the existing routes remain:

```text
:8445  gateway
:8444
:8443
Funnel :443 and :10000
```

Then, only after approval, add the private dashboard route:

```bash
sudo tailscale serve --bg --https=8446 http://127.0.0.1:8670
sudo tailscale serve status
```

Dashboard URL:

```text
https://server.tailda589d.ts.net:8446
```

Do **not** use `tailscale funnel`. Do not change `:8445`, the Funnel routes, Cloudflare, or the
gateway.

The Nginx CSP pins `connect-src` to `wss://server.tailda589d.ts.net:8446` plus
`ws://127.0.0.1:8670`. If the hostname or private HTTPS port changes, update the CSP and
`HOMELAB_ALLOWED_ORIGINS` together.

## 6. Rollback

Remove only dashboard-specific resources:

```bash
# Default: remove :8446, BFF unit, Nginx site and dedicated dashboard credential.
sudo ./deploy/rollback-dashboard.sh

# If :8446 was never enabled:
sudo ./deploy/rollback-dashboard.sh --keep-tailscale

# Also remove dashboard files and the dashboard service user:
sudo ./deploy/rollback-dashboard.sh --purge
```

The rollback script:

- removes only the `:8446` route, never `:8445`, `:8443`, `:8444`, Funnel or Cloudflare;
- stops and removes `homelab-dashboard-bff.service`;
- removes only `/etc/nginx/conf.d/homelab-dashboard.conf`;
- revokes only the client ID recorded in `/etc/homelab-dashboard/env`;
- leaves `/drive1/homelab-gateway`, the gateway database, gateway/agent credentials, agents,
  Docker, the Android app and all other routes untouched;
- verifies the gateway health afterward.

## 7. Operational notes

- BFF sessions are in memory: a restart requires the browser to reconnect. No token is persisted.
- Sessions have an idle TTL and an independent absolute TTL. Logout closes the session's WebSocket.
- Tailscale ACLs are the authorization boundary; the dashboard has no separate user accounts.
- The dashboard uses one dedicated gateway client credential. Do not reuse the Android or agent
  credentials.
- Rotate the dashboard credential with the gateway CLI if it is exposed; update
  `/etc/homelab-dashboard/env` and restart the BFF.
- The gateway rate-limits the shared credential (default 120 requests/min). The dashboard uses the
  WebSocket for live data and a configurable 10–30 second REST fallback (default 15).
- The dashboard is read-only by construction. The BFF allowlist rejects POSTs, agent routes, auth
  routes and arbitrary proxy paths.
