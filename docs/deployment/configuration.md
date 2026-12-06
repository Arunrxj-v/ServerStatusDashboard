# Configuration Reference

## Gateway environment (`HOMELAB_GATEWAY_*`, file `/etc/homelab/gateway/env`)

| Variable | Default | Meaning |
|---|---|---|
| `HOMELAB_GATEWAY_DB_PATH` | `./data/gateway.sqlite` | SQLite database file |
| `HOMELAB_GATEWAY_BIND_HOST` | `127.0.0.1` | Listen address (never 0.0.0.0 on a public host) |
| `HOMELAB_GATEWAY_BIND_PORT` | `8666` | Listen port |
| `HOMELAB_GATEWAY_MIGRATE_ON_STARTUP` | `false` | Run Alembic migrations at boot |
| `HOMELAB_GATEWAY_DOCS_ENABLED` | `false` | Expose `/docs` + OpenAPI |
| `HOMELAB_GATEWAY_ONLINE_THRESHOLD_S` | `15` | Freshness: live boundary |
| `HOMELAB_GATEWAY_DELAYED_THRESHOLD_S` | `60` | Freshness: delayed boundary; beyond = offline |
| `HOMELAB_GATEWAY_RETENTION_DAYS` | `30` | History/security-event retention |
| `HOMELAB_GATEWAY_HISTORY_RESOLUTION_S` | `10` | History downsampling bucket |
| `HOMELAB_GATEWAY_ACCESS_TOKEN_TTL_S` | `900` | Access token lifetime |
| `HOMELAB_GATEWAY_REFRESH_TOKEN_TTL_S` | `2592000` | Refresh token lifetime (30 d) |
| `HOMELAB_GATEWAY_WS_TICKET_TTL_S` | `30` | Single-use WS ticket lifetime |
| `HOMELAB_GATEWAY_PAYLOAD_MAX_BYTES` | `262144` | Telemetry payload cap (256 KiB) |
| `HOMELAB_GATEWAY_ALERT_CPU_PERCENT` | `90` | CPU alert threshold |
| `HOMELAB_GATEWAY_ALERT_MEMORY_PERCENT` | `90` | Memory alert threshold |
| `HOMELAB_GATEWAY_ALERT_DISK_PERCENT` | `90` | Any-mount disk alert threshold |
| `HOMELAB_GATEWAY_ALERT_TEMPERATURE_C` | `85` | Temperature alert threshold |

## Agent (`/etc/homelab/agent/config.yaml` + environment)

| Key | Default | Meaning |
|---|---|---|
| `agent.node_id` | `home-server` | Contract node id (`^[a-z0-9][a-z0-9._-]{0,63}$`) |
| `agent.hostname` | `auto` | Display hostname; `auto` = machine hostname |
| `agent.collection_interval_seconds` | `2` | Sampling cadence |
| `agent.heartbeat_seconds` | `30` | Heartbeat cadence |
| `gateway.url` | — | Gateway base URL (must match the credential's server) |
| `gateway.timeout_seconds` | `5` | HTTP timeout |
| `collection.*` | `true` | Per-collector toggles (cpu, memory, disk, network, temperatures, processes, gpu, docker, ollama) |
| `limits.max_processes` | `30` | Process top-N cap |
| `limits.process_refresh_seconds` | `5` | Full process scan cadence |
| `limits.max_payload_bytes` | `262144` | Compaction threshold |
| `security.verify_tls` | `true` | NEVER disable against a real gateway |
| `security.token_file` | `/etc/homelab/agent/token` | Mode 0600 token file |
| `queue.max_pending` | `300` | Bounded outbound queue (drop-oldest) |
| `retry.base_delay_seconds` / `max_delay_seconds` / `multiplier` / `jitter_fraction` | `1` / `60` / `2` / `0.25` | Exponential backoff with jitter |
| `health.enabled` / `bind` / `port` | `true` / `127.0.0.1` / `9650` | Loopback self-health endpoint |

Environment overrides: `HOMELAB_AGENT_TOKEN` (token), `HOMELAB_LOG_LEVEL`.

## Credential lifecycle

| Action | Command |
|---|---|
| Create | `homelab-gateway create-credential --kind agent --node-id X` / `--kind client --name Y` |
| List | `homelab-gateway list-credentials` |
| Revoke | `homelab-gateway revoke-credential --client-id <id>` |
| Rotate agent token | revoke (cuts the old credential) then create a new one; write the new token to `/etc/homelab/agent/token`; the agent adopts it on the next 401 re-read (no restart needed) |
| Rotate client | revoke then create; re-enter in app Settings |

Refresh tokens rotate on every use; reuse of a consumed refresh token revokes
ALL tokens for that credential and logs a security event.

## Tailscale

```bash
sudo tailscale serve --bg 8666        # TLS termination for the gateway
sudo tailscale serve status          # verify
```

Agents and the phone must be on the same tailnet; nothing is exposed publicly.
