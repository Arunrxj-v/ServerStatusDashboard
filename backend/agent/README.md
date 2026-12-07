# Homelab Monitor — Linux Agent

Host-level monitoring agent for Ubuntu servers. Collects CPU, memory, network,
storage, processes, temperatures, GPU, Docker and Ollama every 2 seconds and
POSTs a `TelemetryPayload` (schema v1) to the gateway over the tailnet. Runs as
a `Type=notify` systemd service; every metric the hardware or permissions do
not support is reported as `null` — never zero, never fabricated.

## Layout

```
app/
  main.py        entrypoint: CLI, logging, signals, /healthz, systemd notify
  __main__.py    python -m app
  config.py      typed config: defaults < config.yaml < environment
  credentials.py client_id/client_secret loading (env or 0600 JSON file)
  auth.py        token lifecycle: exchange, proactive refresh, rotation, persistence
  retry.py       shared exponential backoff policy
  scheduler.py   asyncio orchestration: tick, bounded queue, sender, heartbeat
  transport.py   httpx: register/heartbeat/telemetry, backoff, 401 refresh
  collectors/    one module per section; async collect(ctx), injectable readers
    base.py      CollectorContext + RateSampler (priming semantics)
    cpu, memory, network, storage, processes, system, temperature, gpu
    docker.py, ollama.py   (loaded lazily)
  models/        architect-owned telemetry contract (do not edit)
tests/           pytest + pytest-asyncio; no root, no real Linux required
```

## Local development (macOS is fine)

```bash
cd backend/agent
uv sync                                   # creates .venv with dev extras
uv run homelab-agent --once               # one payload, JSON to stdout, exit 0
uv run ruff check .
uv run pytest
```

`--once` is the fastest way to validate the agent on a real server: it runs
every enabled collector once, prints the exact payload that would be sent,
and needs no credentials or network. On a machine without sensors (a dev
laptop) the unavailable sections are simply `null` — the honest-null path the
test suite exercises.

## CLI

```
homelab-agent [--config PATH] [--once] [--check-config] [--print-config]
              [--log-level LEVEL] [--version]
```

- `--config PATH` — config file; default search order: `/etc/homelab/agent/config.yaml`,
  then `./config.yaml`, then built-in defaults.
- `--once` — collect one payload, print JSON, exit 0 (no network, no credentials).
- `--check-config` — validate the whole runtime configuration, including a
  readable client credential, and exit 0/2 (no network exchange).
- `--print-config` — resolved config with the client secret redacted.
- `--log-level` — default `INFO`; the `HOMELAB_LOG_LEVEL` env var sets the
  default when the flag is absent. Logs are structured JSON on stdout.

## Authentication

The agent is a normal OAuth-style client; it never sends its `client_secret`
as a bearer token.

1. Load `client_id`/`client_secret` from `HOMELAB_AGENT_CLIENT_ID` +
   `HOMELAB_AGENT_CLIENT_SECRET` or from `security.credentials_file`
   (JSON `{"client_id": "...", "client_secret": "..."}`, mode 0600, owned by
   the service user).
2. `POST /api/v1/auth/token` → access + refresh tokens (access TTL is 15 min).
3. Refresh proactively within `security.refresh_skew_seconds` (default 60) of
   expiry; every refresh rotates the refresh token, which is persisted
   atomically to `security.token_state_file` (mode 0600).
4. On a 401: force one refresh, retry once. If the refresh is rejected (expired,
   reused, or all tokens revoked), exchange the client credential again — the
   credential itself survives token revocation.
5. If the credential is rejected/revoked, `auth_state` becomes `rejected`,
   retries back off exponentially, and the credentials file is re-read on each
   attempt so an operator rotation is adopted without a restart.

Secrets and tokens never appear in logs. TLS verification follows
`security.verify_tls` (default true) and is never disabled by code.

## Configuration

`config.yaml` (see the repo copy for the full annotated example):

| Section | Keys (defaults) | Notes |
|---|---|---|
| `agent` | `node_id`, `hostname: auto`, `collection_interval_seconds: 2`, `heartbeat_seconds: 30` | `node_id` must match the credential binding and `^[a-z0-9][a-z0-9._-]{0,63}$` |
| `gateway` | `url`, `timeout_seconds: 5` | must be http(s); plain HTTP only for localhost |
| `collection` | `cpu, memory, disk, network, temperatures, processes, gpu, docker, ollama` | feature flags; `disk` drives the storage section |
| `limits` | `max_processes: 30`, `process_refresh_seconds: 5`, `max_payload_bytes: 262144`, `skip_filesystems` | standard Linux pseudo-fs skip list |
| `security` | `authentication_enabled: true`, `verify_tls: true`, `credentials_file`, `token_state_file`, `refresh_skew_seconds: 60` | credentials never go in YAML; the files are 0600 |
| `queue` | `max_pending: 300`, `flush_burst: 10` | outbound queue is bounded; overflow drops the OLDEST payload |
| `retry` | `base_delay_seconds: 1`, `max_delay_seconds: 60`, `multiplier: 2`, `jitter_fraction: 0.25` | exponential backoff with jitter |
| `health` | `enabled: true`, `bind: 127.0.0.1`, `port: 9650` | loopback-only agent self-health (`GET /healthz`) |

Precedence: built-in defaults < `config.yaml` < environment variables
(`HOMELAB_AGENT_*`; e.g. `HOMELAB_AGENT_NODE_ID`, `HOMELAB_AGENT_GATEWAY_URL`,
`HOMELAB_AGENT_CLIENT_ID`, `HOMELAB_AGENT_CLIENT_SECRET`,
`HOMELAB_AGENT_COLLECT_DOCKER=false`). Unknown keys and bad values abort
startup with a clear message.

`security.token_file` and `HOMELAB_AGENT_TOKEN` are deprecated and ignored
(with a warning): a static bearer token cannot outlive the gateway's access
tokens, so the client-credential exchange above replaced them.

`GET /healthz` (localhost only) returns the agent's own state: uptime, queue
depth, dropped payloads, send failures, `auth_state`, last successful send,
clock sync, and per-collector timings. It is not a system-metrics endpoint.

## Behavior worth knowing

- **Priming:** rates (network, disk I/O, per-process CPU) are never computed
  from an unknown baseline; the first sample after startup reports `null`.
- **Isolation:** a failing collector nulls only its own section, increments
  `health.collection_errors`, and never kills the tick; the heartbeat flips to
  `degraded`.
- **Outage:** sends back off exponentially with jitter while a bounded queue
  (drop-oldest) keeps memory flat; recovery flushes newest-first.
- **Auth failure:** one refresh per 401, then CRITICAL (rate-limited to once a
  minute) with backoff; credentials-file rotation recovers without a restart.
- **Oversize:** payloads over `limits.max_payload_bytes` drop their process
  lists before sending (the gateway rejects > 256 KiB with 413).
- **Optional collectors:** docker/ollama are imported lazily; a missing module
  logs one warning and the section stays `null`.

## systemd notes

Deploy as `Type=notify` with `WatchdogSec=30` (the agent pings the watchdog on
every tick and sends `READY=1`/`STOPPING=1`). See the deployment docs under
`docs/deployment/` for the unit file, the dedicated non-root user, and the
Docker socket proxy recommendation.
