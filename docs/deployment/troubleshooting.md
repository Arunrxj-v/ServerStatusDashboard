# Troubleshooting

## Agent not reporting

```bash
systemctl status homelab-agent
curl -s http://127.0.0.1:9650/healthz | python3 -m json.tool
journalctl -u homelab-agent -n 100 --no-pager
```

`/healthz` includes `auth_state` (`ok`, `rejected`, `unavailable`, `unknown`)
alongside send counters.

| Symptom | Cause / fix |
|---|---|
| `auth_state: rejected` | The gateway rejected the client credential (wrong/revoked). Create a new agent credential and atomically replace `/etc/homelab/agent/credentials` (0600, owner `homelab-agent`); the agent adopts it without a restart. Or re-run the installer with `--force-credentials`. |
| `auth_state: unavailable` | Gateway unreachable / 5xx / rate-limited. The agent retries with exponential backoff; check Tailscale and `curl https://<dns>/api/v1/health`. |
| `no client credential was found` at startup | `/etc/homelab/agent/credentials` is missing/unreadable. Verify owner `homelab-agent`, mode 0600, and valid JSON `{"client_id":…,"client_secret":…}`. `--check-config` reports this. |
| `credentials file has mode 0644` warning | `sudo chmod 600 /etc/homelab/agent/credentials` and ensure the service user owns it. |
| `token state file is corrupt` warning | Harmless: the agent discards it and re-exchanges the credential. If it persists, verify `/var/lib/homelab-agent` is writable by `homelab-agent` and has 0700 mode. |
| `401`/`403` after a credential rotation | Use the new `client_id` **and** `client_secret` together; a partial update is rejected. `403 NODE_MISMATCH` means the credential is bound to a different `node_id` — create it with the correct `--node-id`. |
| `401 INVALID_REFRESH` once, then recovery | A rotated refresh token was reused (e.g. the process crashed before the atomic save). The gateway revoked the token pair; the agent exchanges the credential again automatically. A `refresh_reuse` security event is recorded. |
| `connection refused` / TLS errors | Gateway down or URL wrong. `curl -v <gateway>/api/v1/health` from the agent host. |
| Certificate verify failed | `tailscale serve` not configured, DNS/tailnet mismatch, or `verify_tls` misconfigured. Never disable TLS verification. |
| Node shows `degraded` | A collector is failing (`health.collection_errors` > 0). Check the journal for the collector warning. |
| Docker section missing | Agent has no Docker socket access. See `deploy/docker-socket-proxy.md`. |
| `409 TELEMETRY_DUPLICATE` | Sequence replay (clock/agent restart anomaly). Usually self-heals on the next agent restart. |

## Gateway problems

```bash
systemctl status homelab-gateway
journalctl -u homelab-gateway -n 100 --no-pager
curl -s http://127.0.0.1:8666/api/v1/health
```

| Symptom | Cause / fix |
|---|---|
| Installer stops at `python3` / `requires >= 3.11` | Gateway host needs Python 3.11+. Ubuntu 24.04 has 3.12; on 22.04 install 3.11+ and run `sudo HOMELAB_PYTHON=python3.12 deploy/install-gateway.sh`. |
| `homelab-gateway migrate` reports a missing Alembic path | You are running an old build before the packaging fix. Reinstall from the current tree (migrations now ship inside the `app` package). Verify with `backend/gateway/scripts/verify_wheel_install.sh`. |
| `401` from app | Expired/revoked client credential. Re-enter ID/secret in Settings. Repeated failures can hit the 10/min auth rate limit. |
| Refresh keeps failing | Credential revoked (possibly by refresh-token reuse detection). Create a new client credential. |
| `database is locked` | Another process is using the SQLite file (e.g. a manual `sqlite3` shell). Close it; WAL + busy timeout handle normal concurrency. |
| 429 responses | Rate limit hit (120/min default). `Retry-After` tells you when; the agent honors it. |
| `/docs` is 404 | Intentional: `DOCS_ENABLED=false` by default. |
| Service starts but no nodes | Agents not installed/authenticated yet, or their `auth_state` is not `ok`. Check each agent's `/healthz` and journal. |

## Widget shows stale data

1. The freshness footer is truthful by design: `stale` = no successful update
   for over 60 s. Check, in order:
2. Is Tailscale connected on the phone?
3. Is the monitoring service running? App → Settings (state chip).
4. Android 15/16: the `dataSync` foreground service has a ~6 h/day budget; the
   widget then falls back to WorkManager (15-minute system minimum).
5. Battery optimization: on many OEM builds (Samsung/Xiaomi/OnePlus/Oppo) you
   must exempt the app: Settings → Apps → Homelab Monitor → Battery →
   Unrestricted. WorkManager periodic work is also battery-coordinated and can
   be deferred.

## Docker permissions

`permission denied while trying to connect to the Docker daemon socket`:
the agent user cannot read `/var/run/docker.sock`. Preferred fix: socket proxy
(`deploy/docker-socket-proxy.md`). Alternative: `usermod -aG docker homelab-agent`
+ restart the service (remember: docker group ≈ root).

## Clock skew

Freshness is computed from gateway receipt time, so a skewed agent clock does
not corrupt status. Token expiry and TLS do need roughly correct clocks:
`timedatectl status`; enable `systemd-timesyncd` if unsynchronized.

## Tailscale

```bash
tailscale status
tailscale ping home-server
sudo tailscale serve status
```
