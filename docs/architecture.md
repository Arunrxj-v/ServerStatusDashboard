# Architecture

Homelab Monitor is a private, monitoring-only observability system for a
two-node Ubuntu homelab (a Ryzen-based home server and an HP laptop) that
runs a Docker Swarm cluster over Tailscale, with an Android app and a native
home-screen widget as the primary interface.

```text
                  ANDROID PHONE
                       |
             +---------------------+
             |  Flutter Application|   detailed monitoring, charts, settings
             +----------+----------+
                        |  MethodChannel
             +----------v----------+
             | Android Monitoring   |   foreground service, Glance widget
             | Foreground Service   |
             +----------+----------+
                        |  Tailscale, HTTPS + WebSocket
             +----------v----------+
             | HOME SERVER          |
             |  FastAPI Gateway     |   auth, aggregation, alerts, history
             |  SQLite              |
             +----------+----------+
                        |  Tailscale, HTTPS (agent-initiated pushes)
               +--------+--------+
               |                 |
        +------v------+   +------v------+
        | HOME SERVER |   | HP LAPTOP   |
        |   Agent      |   |   Agent     |   psutil, /proc, /sys, lm-sensors,
        +-------------+   +-------------+   Docker Engine API (read-only)
```

## Collection model: agent-initiated telemetry

Machines push telemetry to the gateway; the gateway never reaches into the
nodes. This means:

- no SSH credentials to manage,
- no inbound ports on the nodes,
- each node's collection is independent — a dead gateway never stops local
  collection (payloads queue boundedly),
- disconnected nodes are detected by absence of telemetry, not by failed
  polls.

The home server runs the same agent as the laptop; the only extra component
on the home server is the gateway process itself.

## Honesty policy

A metric that hardware, kernel or permissions cannot provide is reported as
`null`, never `0` and never a fabricated value. Derived rates (CPU %,
network B/s, disk B/s, process CPU %) are `null` until a baseline exists —
the first sample after startup is never presented as a valid rate. The
gateway, the app and the widget must never render stale data as live.

## Component inventory (implementation status)

| Component | Path | Status |
|---|---|---|
| Linux monitoring agent | `backend/agent` | **implemented, tested (Phase 1)** |
| FastAPI gateway | `backend/gateway` | not started (Phase 2) |
| Flutter application | `mobile` | not started (Phase 3) |
| Glance widget + service | `mobile/android` | not started (Phases 4-5) |
| Docker/alert engine | gateway | not started (Phase 6) |

## Agent design (Phase 1 — implemented)

- **Collectors** (`app/collectors/`) are isolated: a failing or missing
  sensor never takes down the agent, it just nulls its section and counts
  an error. Collectors: cpu, memory, disk, network, temperature, gpu,
  processes, system, docker, ollama.
- **Telemetry contract** (`app/models/telemetry.py`): Pydantic v2 models,
  strict (`extra="forbid"`), schema version 1, `boot_id` for replay defense.
- **Transport** (`app/transport/`): httpx client, HMAC-signed requests
  (timestamp + nonce + body digest), bearer credentials, typed error
  classes (authentication vs. permanent rejection vs. retryable).
- **Scheduler** (`app/scheduler.py`): drift-corrected collection loop,
  bounded queue, exponential backoff with jitter, oldest-first flush so the
  gateway sees increasing sequences, heartbeats, systemd watchdog pings.
- **Reliability**: graceful SIGTERM shutdown, structured JSON logging,
  localhost health endpoint (`127.0.0.1:9650/health`), clock-step
  detection, bounded payload sizes with process-list trimming.
- **Read-only by design**: the agent only ever collects. The Docker
  collector issues only GET requests to the local Engine API; there is no
  shell execution, no SSH, no process control.

## Data flow

1. Agent collects every 2 s (configurable) regardless of gateway state.
2. Payload is serialized once; if it exceeds the size limit the process
   lists are trimmed (totals kept).
3. Queued payloads from an outage are flushed oldest-first, then the
   current payload, keeping sequence order monotonic.
4. The gateway validates the signature, node identity, sequence and
   timestamp window, then updates `latest_metrics`, persists history and
   broadcasts to WebSocket clients (Phase 2).

## Failure modes

| Failure | Behavior |
|---|---|
| Gateway down | collection continues; bounded queue (default 300 payloads / 10 min); oldest dropped and counted |
| Credentials rejected | fatal exit code 2 (no infinite retry) |
| Sensor missing | section is null; never zero; health counts collection errors |
| Clock step | `health.clock_synchronized: false` |
| Docker socket unreadable | `docker.available: false` |
| Ollama absent | `ollama.available: false`, no error — not an alert |
| Process access denied | that process is skipped |
