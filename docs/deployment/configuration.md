# Configuration Reference

## Gateway environment (`HOMELAB_GATEWAY_*`, file `/etc/homelab/gateway/env`)

**Runtime:** Python **>= 3.11** (Ubuntu 24.04 ships 3.12). The installer refuses
older interpreters.

| Variable | Default | Meaning |
|---|---|---|
| `HOMELAB_GATEWAY_DB_PATH` | `./data/gateway.sqlite` | SQLite database file (absolute path in systemd) |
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

No secret is supplied via the gateway environment. Credentials and token
hashes live in SQLite; the database directory is the sensitive asset.

### Migrations

Migration scripts ship inside the `app` package (`app/alembic`) and are found
with package-resource discovery, so the same command works from an editable
checkout, a non-editable wheel, and the Docker image:

```bash
HOMELAB_GATEWAY_DB_PATH=/var/lib/homelab-gateway/data/gateway.sqlite \
  /opt/homelab-gateway/venv/bin/homelab-gateway migrate
```

`MIGRATE_ON_STARTUP=true` runs the same upgrade during startup (the installer
also runs it once explicitly).

## Agent (`/etc/homelab/agent/config.yaml` + environment)

| Key | Default | Meaning |
|---|---|---|
| `agent.node_id` | `home-server` | Contract node id (`^[a-z0-9][a-z0-9._-]{0,63}$`), must match the credential binding |
| `agent.hostname` | `auto` | Display hostname; `auto` = machine hostname |
| `agent.collection_interval_seconds` | `2` | Sampling cadence |
| `agent.heartbeat_seconds` | `30` | Heartbeat cadence |
| `gateway.url` | — | Gateway base URL (HTTPS tailnet URL) |
| `gateway.timeout_seconds` | `5` | HTTP timeout |
| `collection.*` | `true` | Per-collector toggles (cpu, memory, disk, network, temperatures, processes, gpu, docker, ollama) |
| `limits.max_processes` | `30` | Process top-N cap |
| `limits.process_refresh_seconds` | `5` | Full process scan cadence |
| `limits.max_payload_bytes` | `262144` | Compaction threshold |
| `security.verify_tls` | `true` | NEVER disable against a real gateway |
| `security.credentials_file` | `/etc/homelab/agent/credentials` | JSON `{client_id, client_secret}`, mode 0600, owned by the service user |
| `security.token_state_file` | `/var/lib/homelab-agent/tokens.json` | Rotated access/refresh token pair, mode 0600 |
| `security.refresh_skew_seconds` | `60` | Refresh proactively this long before expiry |
| `queue.max_pending` | `300` | Bounded outbound queue (drop-oldest) |
| `retry.*` | `1/60/2/0.25` | Base/max/multiplier/jitter for exponential backoff |
| `health.enabled`/`bind`/`port` | `true`/`127.0.0.1`/`9650` | Loopback self-health endpoint |

Environment overrides: `HOMELAB_AGENT_CLIENT_ID` + `HOMELAB_AGENT_CLIENT_SECRET`
(both required together; they take precedence over the credentials file),
`HOMELAB_AGENT_CREDENTIALS_FILE`, `HOMELAB_AGENT_TOKEN_STATE_FILE`,
`HOMELAB_AGENT_REFRESH_SKEW_SECONDS`, `HOMELAB_LOG_LEVEL`, plus the existing
`HOMELAB_AGENT_*` overrides for the YAML keys.

**Deprecated:** `security.token_file` and `HOMELAB_AGENT_TOKEN` are accepted
but ignored with a warning. The old static-bearer model cannot outlive the
gateway's 15-minute access tokens.

## Authentication lifecycle (agent)

1. Read the client credential from the environment or the 0600 credentials file.
2. `POST /api/v1/auth/token` → access token (15 min by default) + refresh token.
3. Use the access token as `Authorization: Bearer …`; refresh proactively when
   it is within `refresh_skew_seconds` of expiry (rotating refresh token).
4. On a 401: force one refresh and retry the request once. If the refresh is
   rejected, exchange the client credential again (the credential survives
   token revocation).
5. Persist rotated tokens atomically to `token_state_file` before continuing.
6. If the credential itself is rejected (revoked/wrong), `auth_state` becomes
   `rejected`, retries back off, and the credentials file is re-read on every
   attempt so an operator rotation is picked up without a restart.

The agent never logs the client secret, tokens, or authorization headers, and
TLS verification is controlled only by `security.verify_tls` (default true).

## Credential lifecycle

| Action | Command |
|---|---|
| Create agent | `homelab-gateway create-credential --kind agent --node-id <node>` |
| Create client | `homelab-gateway create-credential --kind client --name <label>` |
| List | `homelab-gateway list-credentials` |
| Revoke | `homelab-gateway revoke-credential --client-id <id>` |

Run these against the live database (`HOMELAB_GATEWAY_DB_PATH`) on the gateway
host. The secret is printed once; only a scrypt hash is stored. Access tokens
are opaque, DB-backed, revocable; refresh tokens rotate on every use. Reuse of
a consumed refresh token revokes **all tokens of that credential** and logs a
`refresh_reuse` security event — the credential itself remains usable, so a
client can recover by exchanging it again. Revoking a credential also destroys
its tokens and is final.

## Tailscale

```bash
sudo tailscale serve --bg 8666        # TLS termination for the gateway
sudo tailscale serve status          # verify
```

Agents and the phone must be on the same tailnet; nothing is exposed publicly.
Use the `https://<dns>` URL in the Android app **without** `:8666`.
