# Telemetry & Agent API Contract (schema version 1)

This document defines the wire contract between the Linux agents and the
FastAPI gateway. The gateway (Phase 2) must implement exactly this contract;
the mobile API consumed by Flutter is specified separately and must remain
stable even if storage later migrates to PostgreSQL/TimescaleDB.

## Transport & security

- All traffic is HTTPS with certificate verification, over Tailscale only.
- The gateway is never exposed to the public internet.
- Plain HTTP is permitted only for `localhost` (development).

### Authentication

Every agent request carries:

| Header | Value |
|---|---|
| `Authorization` | `Bearer <per-node credential>` |
| `X-HL-Node` | node id, e.g. `home-server` |
| `X-HL-Timestamp` | unix seconds (replay window checked gateway-side) |
| `X-HL-Nonce` | random 64-bit hex, single-use per node |
| `X-HL-Signature` | `HMAC-SHA256(secret, "<timestamp>.<nonce>.<sha256(body)>")` |

The signature covers the timestamp, nonce and SHA-256 body digest, so a
captured request cannot be replayed outside the timestamp window and cannot
be modified in flight. Tokens are per-node, rotatable and revocable.

### Error semantics

| HTTP | Meaning | Agent behavior |
|---|---|---|
| 200/201/202 | accepted | continue |
| 409 (register) | already registered | treat as success |
| 401/403 | bad credentials | **fatal** — stop, do not retry forever |
| 400/404/415/422 | contract rejection | drop the payload (retrying cannot help) |
| 429/5xx | overloaded/unavailable | retry with exponential backoff + jitter |

## Agent endpoints (gateway implements)

### `POST /api/v1/agents/register`

Sent once at startup, retried with backoff until it succeeds. Idempotent.

```json
{
  "node_id": "hp-laptop",
  "hostname": "hp-laptop",
  "agent_version": "0.1.0",
  "schema_version": 1,
  "capabilities": ["cpu", "memory", "disk", "network", "temperatures",
                   "processes", "gpu", "docker", "ollama"],
  "system": { "hostname": "hp-laptop", "kernel": "6.8.0-49-generic", "...": "..." }
}
```

The gateway verifies that the node id is authorized and belongs to the
authenticated machine. Hostnames and IPs alone are not identity.

### `POST /api/v1/telemetry`

The telemetry payload (below). Responses use the error semantics above.

### `POST /api/v1/agents/heartbeat`

Lightweight liveness, sent on `agent.heartbeat_seconds` (default 30 s)
independently of telemetry.

```json
{ "node_id": "hp-laptop", "timestamp": "2026-12-06T16:30:00Z",
  "sequence": 12345, "state": "running" }
```

### `POST /api/v1/agents/status`

Best-effort state report, e.g. `{"state": "stopped"}` during graceful
shutdown. Delivery is not guaranteed (network may already be down).

## Telemetry payload

All numeric fields that hardware, kernel or permissions cannot provide are
**`null`, never `0`**. The gateway, Flutter app and widget must treat `null`
as "unavailable" and must never display it as a live zero.

```json
{
  "schema_version": 1,
  "node_id": "hp-laptop",
  "sequence": 12345,
  "boot_id": "3830633f-12b2-4882-8828-748ba5820b73",
  "timestamp": "2026-12-06T16:30:00Z",
  "uptime_seconds": 86400,
  "cpu": {
    "model_name": "AMD Ryzen 3 3200G",
    "architecture": "x86_64",
    "logical_cores": 4,
    "physical_cores": 2,
    "usage_percent": 34.2,
    "per_core": [28.0, 41.0, 33.0, 35.0],
    "frequency_mhz": 3200.0,
    "load_average": [1.2, 1.4, 1.1],
    "temperature_celsius": 58.0,
    "times": { "user": 12.1, "system": 4.0, "idle": 81.9, "iowait": 2.0 }
  },
  "memory": {
    "total_bytes": 17179869184,
    "used_bytes": 12348030976,
    "available_bytes": 4831838208,
    "swap_total_bytes": 2147483648,
    "swap_used_bytes": 0,
    "used_percent": 71.9
  },
  "network": {
    "rx_bytes_total": 123456789,
    "tx_bytes_total": 987654321,
    "rx_bytes_per_second": 8388608.0,
    "tx_bytes_per_second": 1048576.0,
    "interfaces": [
      {
        "name": "tailscale0", "is_loopback": false, "is_tailscale": true,
        "status_up": true, "ipv4_addresses": ["100.101.5.7"],
        "rx_bytes_per_second": 250000.0, "tx_bytes_per_second": 90000.0
      }
    ]
  },
  "storage": [
    {
      "device": "/dev/sda1", "model": "Samsung SSD 860", "mount_point": "/",
      "filesystem_type": "ext4", "total_bytes": 500107862016,
      "used_percent": 41.2, "read_bytes_per_second": 120000.0,
      "io_utilization_percent": 4.0
    }
  ],
  "temperatures": [
    { "label": "Package id 0", "celsius": 58.0, "source": "lm-sensors" }
  ],
  "fans": [{ "label": "fan1", "rpm": 1734.0 }],
  "gpu": null,
  "process_summary": {
    "total_processes": 145,
    "collected_at": "2026-12-06T16:29:58Z",
    "top_cpu": [
      { "pid": 1234, "name": "python", "username": "ubuntu", "cpu_percent": 22.5,
        "memory_rss_bytes": 524288000, "memory_percent": 12.5, "status": "running",
        "num_threads": 8, "create_time": 1796500000.0 }
    ],
    "top_memory": []
  },
  "system": {
    "hostname": "hp-laptop", "distribution": "Ubuntu 22.04.5 LTS",
    "kernel": "6.8.0-49-generic", "uptime_seconds": 86400,
    "reboot_required": false
  },
  "docker": {
    "available": true, "engine_version": "24.0.7",
    "swarm_node_state": "active", "node_role": "worker",
    "containers": [{ "id": "abcdef123456", "name": "nginx", "state": "running",
                     "status": "Up 2 hours (healthy)", "health": "healthy" }],
    "services": null
  },
  "ollama": { "available": false, "version": null, "models": null, "loaded": null, "error": null },
  "health": {
    "agent_version": "0.1.0", "clock_synchronized": true,
    "collection_errors": 0, "queue_depth": 0, "dropped_payloads": 0,
    "send_failures": 0, "last_send_ok": "2026-12-06T16:29:59Z"
  }
}
```

### Field semantics the gateway must enforce

- **`sequence`** — strictly increasing per `(node_id, boot_id)`. Reject
  stale (lower or equal) sequences. This drops duplicates and out-of-order
  retries.
- **`boot_id`** — UUID per agent process. A new `boot_id` resets the
  sequence expectation; payloads signed under a previous boot cannot be
  replayed against the new one.
- **`timestamp`** — ISO-8601 UTC with `Z`. Gateway compares against its own
  clock for staleness; the machine's self-reported clock alone is never
  trusted for online/offline decisions.
- **`schema_version`** — must equal a known version; otherwise 422.
- **Oversized payloads** (> `max_payload_bytes`, default 256 KiB) are
  trimmed by the agent (process lists dropped first) and may be rejected
  gateway-side.
- **`process_summary.collected_at`** — process records are refreshed every
  `process_refresh_seconds` (default 5 s), not every payload. The gateway
  must expose this capture time, not pretend the records are 2 s fresh.

### Docker fields

- `node_role`, `node_availability`, `manager_status`, `services` are only
  populated on manager nodes (they require manager-only API calls).
- `restart_count`, `cpu_percent`, `memory_used_bytes` per container are
  `null` from the agent: they require per-container `inspect`/`stats` calls
  and are owned by the gateway's restricted Docker proxy so that agent
  collection stays lightweight.

### Ollama fields

`ollama.available: false` with `error: null` simply means "Ollama is not
installed/running here" — it is never an alert condition.
