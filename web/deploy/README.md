# Dashboard deployment kit

This directory deploys the existing dashboard against the existing gateway. It does not modify the
gateway, agents, Tailscale Serve, Funnel, Cloudflare, Docker or the Android app.

## One command

On the Ubuntu server, from the `web/` directory:

```bash
sudo ./deploy/deploy-dashboard.sh --source "$PWD"
```

If `dist/` is absent, the script builds it with Node >= 20.19/22.12 (Vite 7 requirement). Force a
rebuild with `--build`. A prebuilt `dist/` copied from a newer Node build is recommended; the BFF
itself runs on Node 20. It installs Node 20+ and
Nginx only if missing, creates a dedicated dashboard credential without printing it, installs the
systemd unit and loopback Nginx site, starts the dashboard, and runs runtime verification.

If Node 20+ is not already on root's `PATH`, the prerequisite script copies a runtime from
`NODE_SOURCE` (default `/home/admin/.node`) into
`/drive1/homelab-dashboard/runtime/node20`. Override it if your Node runtime lives elsewhere:

```bash
sudo NODE_SOURCE=/path/to/node20 ./deploy/install-prerequisites.sh
```

Tailscale is intentionally not changed. After reviewing `tailscale serve status`, the manual route is:

```bash
sudo tailscale serve --bg --https=8446 http://127.0.0.1:8670
```

Do not use Funnel. Do not change `:8445` or any existing route.

## Scripts

| Script | Purpose |
|---|---|
| `install-prerequisites.sh` | Installs/reuses Node 20+ and Nginx; removes Ubuntu's default public site only when installing Nginx. |
| `install-dashboard.sh` | Installs dashboard files, BFF systemd unit and loopback Nginx site. Refuses placeholder credentials. |
| `create-dashboard-credential.sh` | Creates the dedicated gateway client credential and writes the env file without printing the secret. |
| `deploy-dashboard.sh` | Runs the complete sequence and end-to-end verification. |
| `rollback-dashboard.sh` | Removes only dashboard resources; `--keep-tailscale` or `--purge` are optional. |

## Server paths

```text
Gateway:   /drive1/homelab-gateway
Database:  /drive1/homelab-gateway/data/gateway.sqlite
CLI:       /drive1/homelab-gateway/venv/bin/homelab-gateway
Dashboard: /drive1/homelab-dashboard
Env:       /etc/homelab-dashboard/env
```

## Rollback

```bash
sudo ./deploy/rollback-dashboard.sh                  # remove :8446, unit, site, dashboard credential
sudo ./deploy/rollback-dashboard.sh --keep-tailscale # if :8446 was never enabled
sudo ./deploy/rollback-dashboard.sh --purge          # also remove dashboard files/user
```

The gateway database, agent credentials, Android credential, monitoring agents, existing Tailscale
routes and Cloudflare configuration are never removed.
