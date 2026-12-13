# Gateway API Contract — v1

Base URL: the gateway host as reachable over the tailnet, e.g.
`https://home-server.<tailnet>.ts.net`. All timestamps ISO-8601 UTC. All responses
JSON. Every authenticated route requires `Authorization: Bearer <access_token>`.

## Authentication model

Two credential kinds, both created on the gateway host with the admin CLI:

```
homelab-gateway create-credential --kind agent  --node-id home-server
homelab-gateway create-credential --kind client --name pixel-tablet
homelab-gateway list-credentials
homelab-gateway revoke-credential --client-id <id>
```

The CLI prints `client_id` and a generated `client_secret` **once**; secrets are
stored only as scrypt hashes. Agent credentials are permanently bound to one
`node_id`; the gateway rejects telemetry whose `node_id` differs from the
credential's binding (403 `NODE_MISMATCH`).

### Endpoints

```
POST /api/v1/auth/token     {client_id, client_secret}
  -> 200 {access_token, refresh_token, token_type: "bearer", expires_in: 900}
     401 INVALID_CREDENTIALS     429 rate limited (Retry-After header)

POST /api/v1/auth/refresh   {refresh_token}
  -> 200 new {access_token, refresh_token, expires_in}   (rotating: old refresh is consumed)
     401 INVALID_REFRESH — reuse of a consumed refresh token revokes ALL tokens
           of that credential (reuse detection) and logs a security event.

POST /api/v1/auth/ws-ticket   (Bearer access token; client credentials only)
  -> 200 {ticket, expires_in: 30}   single-use, 30s TTL
```

Access tokens: opaque 256-bit values, DB-backed, 15-minute TTL, revocable.
Refresh tokens: 30-day TTL, rotating on every use.

## Agent routes (agent credentials only)

```
POST /api/v1/agents/register   body: RegistrationPayload
POST /api/v1/agents/heartbeat  body: HeartbeatPayload -> {received_at}
POST /api/v1/telemetry         body: TelemetryPayload -> {received_at, node_id, sequence}
```

Rejections: `409 TELEMETRY_DUPLICATE` (replayed sequence for a known boot_id),
`415 UNSUPPORTED_SCHEMA`, `403 NODE_MISMATCH`, `413 PAYLOAD_TOO_LARGE` (> 256 KiB),
`422` validation errors with field detail.

## Client routes (client credentials)

```
GET /api/v1/overview
  {gateway_time, cluster: {swarm: bool, manager_count, node_count, nodes_ready},
   nodes: [{node_id, hostname, status, freshness, last_telemetry_at, age_seconds,
            cpu_percent, memory_used_percent, temperature_celsius,
            rx_bytes_per_second, tx_bytes_per_second, uptime_seconds,
            docker_node_role, ollama_available,
            gpu_count, gpu_vendor, gpu_model, gpu_utilization_percent,
            gpu_temperature_celsius, gpu_memory_used_bytes,
            gpu_memory_total_bytes, gpu_power_watts}]}

GPU summary fields come from the first entry of the latest `gpu[]` payload;
`gpu_count` is the number of reported GPUs (0 when none). Scalar GPU fields
are null when unavailable.

GET /api/v1/nodes                 -> {received_at, nodes: [NodeStatus]}
GET /api/v1/nodes/{node_id}       -> NodeStatus + {snapshot: TelemetryPayload|null}
GET /api/v1/nodes/{id}/cpu        -> latest cpu metrics + per-core
GET /api/v1/nodes/{id}/memory     -> latest memory metrics
GET /api/v1/nodes/{id}/disk       -> {devices: [StorageDeviceMetrics]}
GET /api/v1/nodes/{id}/network    -> {interfaces: [...], totals: {...}}
GET /api/v1/nodes/{id}/processes  -> {process_summary: {...}, collected_at}
GET /api/v1/nodes/{id}/hardware   -> {system, temperatures, fans,
                                       gpu: [GpuMetrics with optional
                                       PCIe/clocks/processes fields]}

GET /api/v1/docker/nodes      -> swarm nodes seen by agents, availability, role
GET /api/v1/docker/services   -> services with desired/running replicas (manager data)
GET /api/v1/docker/containers -> containers across both machines, health, restarts

GET /api/v1/history/cpu?node_id=&minutes=60      -> {samples: [{t, v}]}, v=usage_percent
GET /api/v1/history/memory?node_id=&minutes=60   -> {samples: [{t, v}]}, v=used_percent
GET /api/v1/history/network?node_id=&minutes=60 -> {samples: [{t, rx, tx}]} bytes/sec

GET /api/v1/alerts?state=open|all -> {alerts: [{id, node_id, rule, severity,
      state: open|resolved, opened_at, resolved_at, details}]}

GET /api/v1/health          (no auth; for uptime probes only — returns no metrics)
  -> {status: "ok", gateway_time, uptime_seconds}
```

`minutes` clamps to [5, 4320] (3 days max resolution is 10 s samples; retention 30 d).

`NodeStatus`: `{node_id, hostname, status: online|delayed|offline|degraded|unknown,
freshness: live|delayed|stale, registered_at, last_telemetry_at, age_seconds,
agent_version, capabilities}`.

## WebSocket

```
WS /api/v1/ws/monitor?ticket=<one-time ticket>
```

Server sends on accept: `{"type":"hello","gateway_time":"...","nodes":[NodeStatus]}`
then pushes on every accepted telemetry:

```
{"type":"snapshot","received_at":"...","node_id":"...",
 "status":"online","snapshot":{ ...TelemetryPayload }}
{"type":"status","nodes":[NodeStatus]}          // on status transitions
{"type":"alert","alert":{...}}                  // on alert open/resolve
```

Outbound per-client queue is bounded (32); on overflow the server closes with 1013.
No history replay; clients fetching `GET /nodes` for the full picture on connect.

## Errors (uniform envelope)

```
{"error": {"code": "NODE_MISMATCH", "message": "...", "detail": {...}}}
```

with correct 4xx/5xx status codes; `RequestValidationError` from FastAPI is remapped
into the same envelope (`code: "VALIDATION_ERROR"`).

## Rate limits (in-process token buckets)

| Route class | Limit |
|---|---|
| `auth/token`, `auth/refresh` | 10/min per source address |
| `auth/ws-ticket` | 30/min per credential |
| `telemetry`, `heartbeat` | 120/min per credential |
| everything else | 120/min per credential |

429 responses carry `Retry-After`.

## Non-goals

No admin REST API (the CLI runs on the gateway host with filesystem access by
design); no user management; no write access to Docker from the API, ever.
