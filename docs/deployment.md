# Deployment Overview

This top-level page used to describe an early Phase-1 agent deployment with a
static token and a `deployment/scripts/` layout that no longer exists. The
authoritative, current runbooks are:

- **[Ubuntu installation](deployment/ubuntu-installation.md)** — gateway +
  agents, credentials, Tailscale Serve, verification, rotation/revocation.
- **[Configuration](deployment/configuration.md)** — every gateway/agent setting
  and the authentication lifecycle.
- **[Troubleshooting](deployment/troubleshooting.md)** — symptom → fix.
- **[Backup & restore](deployment/backup-restore.md)**.
- **[Android build](deployment/android-build.md)**.

Summary of the current model:

- Gateway on the **home server**, Python **>= 3.11**, SQLite, bound to
  `127.0.0.1:8666`, TLS terminated by `tailscale serve`. Installer:
  `deploy/install-gateway.sh` (migrations ship inside the wheel).
- Agents on **both** Ubuntu machines (22.04/24.04, Python >= 3.10), installed
  with `deploy/install-agent.sh`. Each agent authenticates with its own
  `client_id`/`client_secret` (issued by `homelab-gateway create-credential
  --kind agent --node-id <id>`), exchanges them for access/refresh tokens, and
  rotates/persists tokens automatically. There is no static bearer token.
- The Android app uses a separate `--kind client` credential.
- Never expose `8666` publicly; only the tailnet + HTTPS via `tailscale serve`.
