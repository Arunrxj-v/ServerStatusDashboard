# Canonical Telemetry Contract — schema version 1

This is the authoritative, cross-language specification of the telemetry payload.
The normative Python implementation lives in `backend/agent/app/models/telemetry.py`
(strict Pydantic v2, `extra="forbid"`). The gateway imports those models directly.
The mobile app and the Android widget implement against this document.

**Honesty policy (applies to every field everywhere):** a metric that the hardware,
kernel, or permissions do not support is `null`. Never `0`, never fabricated, never
simulated. Consumers must treat `null` as "unavailable" and render it as such.

## Units (mandatory everywhere)

| Quantity | Unit |
|---|---|
| Memory / storage / VRAM | bytes (int) |
| Network counters | bytes (int) |
| Throughput | bytes per second (float) |
| Temperatures | degrees Celsius (float) |
| CPU / GPU / disk utilization | percent 0–100 (float) |
| Timestamps | ISO-8601 UTC with `Z`, e.g. `2026-12-06T16:30:00Z` |
| Uptime, intervals | seconds |
| Sequence numbers | monotonically increasing int per agent boot |

## Envelope

```
POST /api/v1/telemetry          (agent bearer token)
{
  "schema_version": 1,
  "node_id": "home-server",          // ^[a-z0-9][a-z0-9._-]{0,63}$, must equal the credential's bound node_id
  "sequence": 1001,                  // monotonic per boot_id
  "boot_id": "b6f7f5c2-1d4e-4f6a-9a2b-3c4d5e6f7a8b",  // UUID4 generated at agent start
  "timestamp": "2026-12-06T16:30:00Z",  // agent wall clock at collection
  "uptime_seconds": 86400,
  "cpu": {...}, "memory": {...}, "network": {...},
  "storage": [...], "temperatures": [...], "fans": [...], "gpu": [...],
  "process_summary": {...}, "system": {...},
  "docker": {...}, "ollama": {...}, "health": {...}
}
```

Response (always gateway receipt time — the ONLY clock the gateway trusts):

```
{"received_at": "2026-12-06T16:30:00.123Z", "node_id": "home-server", "sequence": 1001}
```

Duplicate and replay handling: the gateway tracks `(node_id, boot_id) -> last accepted
sequence`. `sequence <= last accepted` for a known `boot_id` is rejected with
`409 TELEMETRY_DUPLICATE`. A new `boot_id` resets the expectation (agent restart).
`schema_version != 1` is rejected with `415 UNSUPPORTED_SCHEMA`.

## cpu — `CpuMetrics` (all fields nullable)

| Field | Type | Meaning |
|---|---|---|
| `model_name` | string | e.g. "AMD Ryzen 3 3200G" (from /proc/cpuinfo; discovered, never assumed) |
| `architecture` | string | e.g. "x86_64" |
| `logical_cores` | int | logical CPU count |
| `physical_cores` | int | physical cores where discoverable |
| `usage_percent` | float | overall utilization 0–100 over the sampling interval |
| `per_core` | float[] | one value per logical core, same order as /proc/stat |
| `frequency_mhz` / `frequency_min_mhz` / `frequency_max_mhz` | float | current/min/max scaling frequency |
| `load_average` | float[3] | 1m, 5m, 15m |
| `temperature_celsius` | float | best single CPU temperature reading if any sensor exists |
| `times` | object | `{user, system, idle, iowait}` percent of measured ticks |

## memory — `MemoryMetrics`

| Field | Meaning |
|---|---|
| `total_bytes`, `used_bytes`, `available_bytes`, `free_bytes` | used = total − available (the htop "used", not free−based) |
| `cached_bytes`, `buffers_bytes` | kernel caches |
| `used_percent` | (total − available) / total × 100 — primary memory-pressure metric |
| `swap_total_bytes`, `swap_used_bytes`, `swap_percent` | swap; `swap_percent` null when swap_total is 0 |

## network — `NetworkMetrics` (object, NOT a bare array)

| Field | Meaning |
|---|---|
| `rx_bytes_total`, `tx_bytes_total` | cumulative across non-loopback interfaces |
| `rx_bytes_per_second`, `tx_bytes_per_second` | aggregate rates over sampling interval |
| `interfaces[]` | per interface: `name`, `is_loopback`, `is_tailscale`, `status_up`, `ipv4_addresses[]`, `ipv6_addresses[]`, `rx_bytes`, `tx_bytes`, `rx_bytes_per_second`, `tx_bytes_per_second`, `packets_rx`, `packets_tx`, `errors_rx`, `errors_tx`, `drops_rx`, `drops_tx` |

`is_tailscale` is true for Tailscale interfaces (typically `tailscale0`, or any
interface carrying a 100.64.0.0/10 CGNAT address).

## storage[] — `StorageDeviceMetrics` (one entry per mounted filesystem)

`device`, `model`, `mount_point`, `filesystem_type`, `device_capacity_bytes`,
`total_bytes`, `used_bytes`, `free_bytes`, `used_percent`, `read_bytes_total`,
`write_bytes_total`, `read_ops_total`, `write_ops_total`, `read_bytes_per_second`,
`write_bytes_per_second`, `io_utilization_percent`.

I/O rates are computed from deltas of cumulative counters over the sampling interval.
`used_percent` is the primary disk-pressure metric.

## temperatures[] — `TemperatureReading`: `{label, celsius, source}`

`source` is one of `lm-sensors`, `hwmon`, `thermal`. `fans[]` — `FanReading`:
`{label, rpm}`.

## gpu[] — `GpuMetrics`

`vendor`, `model`, `index`, `uuid`, `pci_bus_id`, `integrated`, `pcie_generation`,
`pcie_width`, `pcie_rx_bytes_per_second`, `pcie_tx_bytes_per_second`,
`utilization_percent`, `memory_utilization_percent`, `temperature_celsius`,
`fan_speed_percent`, `power_watts`, `power_limit_watts`, `graphics_clock_mhz`,
`memory_clock_mhz`, `memory_used_bytes`, `memory_total_bytes`, `processes[]`.

Discovered dynamically (amdgpu via sysfs, Intel integrated via sysfs, NVIDIA via
`nvidia-smi --query-gpu=...` with fixed arguments and no shell). `[]` or null
entries when no GPU is exposed. Additive fields are optional/nullable; `integrated`
defaults to false. Discrete GPUs are listed before integrated ones.

PCIe throughput is KB/s from NVML and is converted to bytes/s (`KB/s * 1024`).
NVML enrichment is best effort: unavailable fields stay null, never zero.

### gpu[].processes[] — `GpuProcess`

`pid`, `name`, `username`, `type` (`"C"` compute / `"G"` graphics / null),
`gpu_utilization_percent`, `memory_used_bytes`, `cpu_percent`, `memory_percent`.
Only process names are collected — never command lines, arguments, or environments.
NVIDIA compute processes are mapped by GPU UUID through
`nvidia-smi --query-compute-apps=pid,gpu_uuid,process_name,used_memory`; psutil
enriches CPU/RAM/user and NVML enriches per-process GPU utilization when available.

## process_summary — `ProcessSummary`

`total_processes`, `collected_at`, `top_cpu[]`, `top_memory[]` — each
`ProcessRecord`: `{pid, name, username, cpu_percent, memory_rss_bytes,
memory_percent, status, num_threads, create_time}`. No command lines, no
environment, no arguments are collected (secret hygiene). Agents cap the lists
(default 30) and refresh the process scan on a slower cadence (default 5 s) while
sending the cached result on the fast tick.

## system — `SystemInfo`

`hostname`, `distribution`, `distribution_version`, `kernel`, `architecture`,
`uptime_seconds`, `boot_time` (epoch), `logged_in_users`, `reboot_required`.

## docker — `DockerInfo` (optional; null when the agent has no Docker access)

| Field | Meaning |
|---|---|
| `available` | false when the socket is absent/unreadable — never an error state |
| `engine_version` | Docker Engine version |
| `swarm_node_id`, `swarm_node_state` | Swarm node identity and state |
| `node_role` | `manager` \| `worker` \| null |
| `node_availability` | `active` \| `drain` \| `pause` \| null |
| `manager_status` | `leader` \| `reachable` \| null |
| `containers[]` | `{id, name, image, state, status, created, health, restart_count, cpu_percent, memory_used_bytes}` |
| `services[]` | manager only: `{id, name, image, mode, desired_replicas, running_replicas}` |

Node availability and container health are independent facts; consumers must not
conflate them. Container CPU/memory come from a cached `docker stats --no-stream`
scan on a slow cadence and may be null between scans.

## ollama — `OllamaInfo` (optional; null when disabled)

`available`, `version`, `models[]` (`{name, size_bytes}` — installed models),
`loaded[]` (`{name, size_bytes, vram_bytes, expires_at}` — models in memory),
`error`. Ollama is probed over localhost HTTP only. Not installed = `available: false`
with null error. Core monitoring never depends on it.

## health — `AgentHealth` (agent self-report)

`agent_version`, `clock_synchronized`, `collection_errors`, `collector_timings_ms`,
`queue_depth`, `dropped_payloads`, `send_failures`, `last_send_ok`, `last_send_error`.
A non-zero `collection_errors` alongside fresh telemetry marks the node **degraded**.

## Registration and heartbeat

`POST /api/v1/agents/register` — `RegistrationPayload`:
`{node_id, hostname, agent_version, schema_version, capabilities[], system}`.

`POST /api/v1/agents/heartbeat` — `HeartbeatPayload`:
`{node_id, timestamp, sequence, state}` with `state` ∈ `starting|running|degraded|stopping`.

## Freshness (mandatory)

The gateway computes every node's age from **gateway receipt time**, never from the
agent's claimed timestamp. Widget and app display `last_telemetry_at` (receipt time)
and a freshness bucket: `live` (≤ 15 s), `delayed` (≤ 60 s), `stale` (> 60 s).
Statuses exposed to clients: `online`, `delayed`, `offline`, `degraded`, `unknown`.
Stale data must always be visually distinguishable from live data.
