# Troubleshooting

## Agent not reporting

```bash
systemctl status homelab-agent
curl -s http://127.0.0.1:9650/healthz | python3 -m json.tool
journalctl -u homelab-agent -n 100 --no-pager
```

| Symptom | Cause / fix |
|---|---|
| `401` in logs | Wrong/rotated token. Write the new token to `/etc/homelab/agent/token`; the agent adopts it on the next retry (no restart needed). |
| `connection refused` / TLS errors | Gateway down or URL wrong. `curl -v <gateway>/api/v1/health` from the agent host. |
| Certificate verify failed | `tailscale serve` not configured, or agent `verify_tls` misconfigured. Never disable TLS. |
| `403 NODE_MISMATCH` | The token belongs to another node id. Recreate the credential for this `node_id`. |
| `409 TELEMETRY_DUPLICATE` | Sequence replay (clock/agent restart anomaly). Usually self-heals on the next agent restart. |
| Node shows `degraded` | A collector is failing (`health.collection_errors` > 0). Check the journal for the collector warning. |
| Docker section missing | Agent has no Docker socket access. See `deploy/docker-socket-proxy.md`. |

## Gateway problems

```bash
systemctl status homelab-gateway
journalctl -u homelab-gateway -n 100 --no-pager
curl -s http://127.0.0.1:8666/api/v1/health
```

| Symptom | Cause / fix |
|---|---|
| `401` from app | Expired/revoked client credential. Re-enter ID/secret in Settings. |
| Refresh keeps failing | Credential revoked (possibly by refresh-token reuse detection). Create a new client credential. |
| `database is locked` | Another process using the DB (e.g. manual sqlite3 shell). Close it. |
| 429 responses | Rate limit hit (120/min default). `Retry-After` header tells you when. |

## Widget shows stale data

1. The freshness footer is truthful by design: `stale` = no successful update
   for over 60 s. Check, in order:
2. Is Tailscale connected on the phone?
3. Is the monitoring service running? App → Settings (state chip).
4. Android 15+: the `dataSync` foreground service has a ~6 h/day budget; the
   widget then falls back to WorkManager (15-minute system minimum).
5. Battery optimization: on many OEM builds (Samsung/Xiaomi/OnePlus) you must
   exempt the app: Settings → Apps → Homelab Monitor → Battery → Unrestricted.
   WorkManager periodic work is also battery-coordinated and can be deferred.

## Docker permissions

`permission denied while trying to connect to the Docker daemon socket`:
the agent user cannot read `/var/run/docker.sock`. Preferred fix: socket proxy
(`deploy/docker-socket-proxy.md`). Alternative: `usermod -aG docker homelab-agent`
+ restart the service (remember: docker group ≈ root).

## Clock skew

Freshness is computed from gateway receipt time, so a skewed agent clock does
not corrupt status. But replay windows and TLS need roughly correct clocks:
`timedatectl status`; enable `systemd-timesyncd` if unsynchronized.

## Tailscale

```bash
tailscale status
tailscale ping home-server
sudo tailscale serve status
```
