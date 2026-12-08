# Homelab Monitor

Private, monitoring-only observability for a two-node Ubuntu homelab
(Ryzen home server + HP laptop, Docker Swarm, Tailscale), with a
glassmorphism React Native app and a **native Android home-screen widget** as
the primary interface.

**Status:** agent, gateway, React Native app, native widget/service and the
private web dashboard are implemented; backend, web and Android test suites are
green. Deployment to the two Ubuntu hosts and final on-device acceptance remain
(see [`docs/implementation-status.md`](docs/implementation-status.md)).

```text
Android app + Glance widget (Tailscale HTTPS)
        |  client credential → access/refresh tokens; REST + WS
FastAPI gateway (home server, SQLite, Tailscale Serve)
        |  per-node credentials → access/refresh tokens; telemetry 2 s
home-server agent  +  hp-laptop agent (systemd, /proc /sys)
```

## Repository layout

```text
backend/
  agent/               Linux agent (Python 3.10+)
    app/               collectors, scheduler, transport, auth, credentials, config
    tests/             174 tests (no root, no real Linux required)
  gateway/             FastAPI gateway (Python 3.11+)
    app/               api, services, domain, db, auth, ws
    app/alembic/       migrations shipped inside the wheel
    tests/             116 tests incl. full-stack agent integration + packaging
    scripts/           verify_wheel_install.sh (non-editable install proof)
mobile/                React Native 0.88 + native Kotlin (widget, FGS, worker)
web/                   private React/Vite dashboard + server-side BFF + deploy/
deploy/                installers, systemd units, compose, backup/restore
docs/                  architecture, ADRs, contracts, deployment, security, tests
.github/workflows/     CI: Python, JS, Android, wheel install, security scans
```

## Quick start

Full runbooks: [`docs/deployment/ubuntu-installation.md`](docs/deployment/ubuntu-installation.md).

1. **Gateway** (home server, Python ≥ 3.11):

   ```bash
   sudo deploy/install-gateway.sh
   # create one agent credential per node and one client credential for the phone:
   sudo -u homelab-gateway env HOMELAB_GATEWAY_DB_PATH=/drive1/homelab-gateway/data/gateway.sqlite \
     /drive1/homelab-gateway/venv/bin/homelab-gateway create-credential --kind agent --node-id home-server
   # ... --node-id hp-laptop, and --kind client --name oppo-reno-13
   sudo tailscale serve --bg 8666
   ```

2. **Agents** (both machines, Python ≥ 3.10):

   ```bash
   sudo deploy/install-agent.sh --node-id home-server \
     --client-id <agent-client-id> --gateway-url https://<dns>
   # paste the one-time client_secret at the hidden prompt
   ```

   The agent exchanges the client credential for short-lived access tokens and
   rotating refresh tokens, persists them atomically (0600) and recovers from
   credential rotation without a restart. There is no static bearer token.

3. **Web dashboard** (home server, private tailnet only):

   ```bash
   cd web
   sudo ./deploy/deploy-dashboard.sh --source "$PWD"
   # after local verification and approval only:
   # sudo tailscale serve --bg --https=8446 http://127.0.0.1:8670
   ```

   See [`web/docs/DEPLOYMENT.md`](web/docs/DEPLOYMENT.md). The dashboard uses a
   server-side BFF, an HttpOnly session cookie and a read-only gateway proxy; no
   client secret reaches the browser.

4. **Android**: build/install the debug APK, enter the gateway URL
   (`https://<dns>`, no port) and the `--kind client` credential in Settings →
   Save & Test, grant notifications, start the monitoring service, add the
   widget. See [`docs/deployment/android-build.md`](docs/deployment/android-build.md).

## Development

```bash
# agent (Python 3.10+)
cd backend/agent && uv sync && uv run pytest && uv run ruff check .

# gateway (Python 3.11+)
cd backend/gateway && uv sync && uv run pytest && uv run ruff check .

# non-editable wheel + migrations proof
bash backend/gateway/scripts/verify_wheel_install.sh

# mobile
cd mobile && npx tsc --noEmit && npm test -- --ci
cd android && ./gradlew test assembleDebug
```

## Design principles

1. The Android widget is the primary product experience and a real launcher
   AppWidget (Jetpack Glance), never an in-app simulation.
2. Missing hardware information is honest: **unavailable is `null`, never
   zero**, and the first sample after startup is never reported as a valid rate.
3. Stale information is never presented as live — freshness comes from gateway
   receipt time.
4. Security before connectivity: tailnet-only exposure, TLS verification on,
   per-node credentials, rotating tokens, read-only Docker access, no shell
   execution, no unauthenticated monitoring endpoints.

## Documentation

| Document | Contents |
|---|---|
| [`docs/architecture.md`](docs/architecture.md) | current system design, data flow, failure modes |
| [`docs/architecture-decisions.md`](docs/architecture-decisions.md) | ADRs (auth, tokens, Android FGS, packaging, Docker) |
| [`docs/contracts/telemetry-v1.md`](docs/contracts/telemetry-v1.md) | canonical telemetry schema |
| [`docs/contracts/api-v1.md`](docs/contracts/api-v1.md) | REST/WS/auth contract |
| [`docs/contracts/android-bridge.md`](docs/contracts/android-bridge.md) | native bridge, widget, FGS |
| [`docs/deployment/`](docs/deployment/) | installation, configuration, troubleshooting, backup, Android |
| [`docs/security/`](docs/security/) | threat model, audit, remediation |
| [`docs/testing/`](docs/testing/) | test plan, results, limitations |
| [`web/README.md`](web/README.md) | web dashboard architecture, auth, tests, security |
| [`web/docs/DEPLOYMENT.md`](web/docs/DEPLOYMENT.md) | isolated Nginx/BFF deployment, Tailscale route, rollback |
