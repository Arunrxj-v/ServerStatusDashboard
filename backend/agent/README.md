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
  scheduler.py   asyncio orchestration: tick, bounded queue, sender, heartbeat
  transport.py   httpx.AsyncClient: register/heartbeat/telemetry, backoff, 401 reload
  collectors/    one module per section; async collect(ctx), injectable readers
    base.py      CollectorContext + RateSampler (priming semantics)
    cpu, memory, network, storage, processes, system, temperature, gpu
    docker.py, ollama.py   (owned by the Docker/Ollama agent, loaded lazily)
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
and touches nothing else. On a machine without sensors (a dev laptop) the
unavailable sections are simply `null` — that is the honest-null path the test
suite exercises.

## CLI

```
homelab-agent [--config PATH] [--once] [--check-config] [--print-config]
              [--log-level LEVEL] [--version]
```

- `--config PATH` — config file; default search order: `/etc/homelab/agent/config.yaml`,
  then `./config.yaml`, then built-in defaults.
- `--once` — collect one payload, print JSON, exit 0 (no network).
- `--check-config` — validate everything (including the token) and exit 0/2.
- `--print-config` — resolved config with the token redacted.
- `--log-level` — default `INFO`; the `HOMELAB_LOG_LEVEL` env var sets the
  default when the flag is absent. Logs are structured JSON on stdout.

## Configuration

`config.yaml` (see the repo copy for the full annotated example):

| Section | Keys (defaults) | Notes |
|---|---|---|
| `agent` | `node_id`, `hostname: auto`, `collection_interval_seconds: 2`, `heartbeat_seconds: 30` | `hostname: auto` resolves at startup; `node_id` must match `^[a-z0-9][a-z0-9._-]{0,63}$` |
| `gateway` | `url`, `timeout_seconds: 5` | must be http(s); plain HTTP only for localhost |
| `collection` | `cpu, memory, disk, network, temperatures, processes, gpu, docker, ollama` | feature flags; `disk` drives the storage section |
| `limits` | `max_processes: 30`, `process_refresh_seconds: 5`, `max_payload_bytes: 262144`, `skip_filesystems` | the skip list defaults to the standard Linux pseudo set + macOS devfs |
| `security` | `authentication_enabled: true`, `verify_tls: true`, `token_file` | credentials never go in YAML — use `HOMELAB_AGENT_TOKEN` or the 0600-mode token file |
| `queue` | `max_pending: 300`, `flush_burst: 10` | outbound queue is bounded; overflow drops the OLDEST payload |
| `retry` | `base_delay_seconds: 1`, `max_delay_seconds: 60`, `multiplier: 2`, `jitter_fraction: 0.25` | exponential backoff with jitter |
| `health` | `enabled: true`, `bind: 127.0.0.1`, `port: 9650` | loopback-only agent self-health (`GET /healthz`) |

Precedence: built-in defaults < `config.yaml` < environment variables
(`HOMELAB_AGENT_*`; e.g. `HOMELAB_AGENT_NODE_ID`, `HOMELAB_AGENT_GATEWAY_URL`,
`HOMELAB_AGENT_COLLECT_DOCKER=false`). Unknown keys and bad values abort
startup with a clear message.

`GET /healthz` (localhost only) returns the agent's own state: uptime, queue
depth, dropped payloads, send failures, last successful send, clock sync, and
per-collector timings. It is not a system-metrics endpoint.

## Behavior worth knowing

- **Priming:** rates (network, disk I/O, per-process CPU) are never computed
  from an unknown baseline; the first sample after startup reports `null`.
- **Isolation:** a failing collector nulls only its own section, increments
  `health.collection_errors`, and never kills the tick; the heartbeat flips to
  `degraded`.
- **Outage:** sends back off exponentially with jitter while a bounded queue
  (drop-oldest) keeps memory flat; recovery flushes newest-first.
- **401:** the token file is re-read on rejection; a rotated token is adopted
  automatically, an unchanged one logs CRITICAL (rate-limited to once a minute).
- **Oversize:** payloads over `limits.max_payload_bytes` drop their process
  lists before sending (the gateway rejects > 256 KiB with 413).
- **Optional collectors:** docker/ollama are imported lazily; a missing module
  logs one warning and the section stays `null`.

## systemd notes

Deploy as `Type=notify` with `WatchdogSec=30` (the agent pings the watchdog on
every tick and sends `READY=1`/`STOPPING=1`). See the deployment docs under
`docs/deployment/` for the unit file, the dedicated non-root user, and the
Docker socket proxy recommendation.
