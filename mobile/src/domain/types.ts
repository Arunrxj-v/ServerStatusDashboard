/**
 * TypeScript mirrors of docs/contracts/telemetry-v1.md and
 * docs/contracts/api-v1.md.
 *
 * Honesty policy (contract, mandatory): a metric that the hardware, kernel,
 * or permissions do not support is `null` — never 0, never fabricated.
 * Every metric field below is therefore nullable. Consumers must treat null
 * as "unavailable" and render it as such ("n/a").
 *
 * Units (mandatory everywhere): bytes (int) for memory/storage/VRAM, bytes per
 * second (float) for throughput, degrees Celsius for temperatures, percent
 * 0–100 for utilization, ISO-8601 UTC strings for timestamps, seconds for
 * uptime/intervals.
 */

// ---------------------------------------------------------------------------
// Shared enums
// ---------------------------------------------------------------------------

export type NodeStatusValue = 'online' | 'delayed' | 'offline' | 'degraded' | 'unknown';

/** Gateway freshness buckets, computed from receipt time only (ADR-005). */
export type FreshnessValue = 'live' | 'delayed' | 'stale';

export type MetricSeverityValue = 'healthy' | 'warning' | 'critical';

export type DockerNodeRole = 'manager' | 'worker';
export type DockerNodeAvailability = 'active' | 'drain' | 'pause';
export type DockerManagerStatus = 'leader' | 'reachable';

// ---------------------------------------------------------------------------
// Gateway API payloads (client routes, docs/contracts/api-v1.md)
// ---------------------------------------------------------------------------

/** `GET /api/v1/nodes/{node_id}` base shape + list item of `GET /nodes`. */
export interface NodeStatus {
  node_id: string;
  hostname: string | null;
  status: NodeStatusValue;
  freshness: FreshnessValue | null;
  registered_at: string | null;
  /** Gateway receipt time of the last accepted telemetry payload. */
  last_telemetry_at: string | null;
  age_seconds: number | null;
  agent_version: string | null;
  capabilities: string[] | null;
}

/** Node row of `GET /api/v1/overview`. */
export interface OverviewNode {
  node_id: string;
  hostname: string | null;
  status: NodeStatusValue;
  freshness: FreshnessValue | null;
  last_telemetry_at: string | null;
  age_seconds: number | null;
  cpu_percent: number | null;
  memory_used_percent: number | null;
  temperature_celsius: number | null;
  rx_bytes_per_second: number | null;
  tx_bytes_per_second: number | null;
  uptime_seconds: number | null;
  docker_node_role: DockerNodeRole | null;
  ollama_available: boolean | null;
}

export interface OverviewCluster {
  swarm: boolean | null;
  manager_count: number | null;
  node_count: number | null;
  nodes_ready: number | null;
}

export interface OverviewResponse {
  gateway_time: string;
  cluster: OverviewCluster;
  nodes: OverviewNode[];
}

export interface NodesResponse {
  received_at: string | null;
  nodes: NodeStatus[];
}

/** `GET /api/v1/nodes/{node_id}` — NodeStatus + latest snapshot. */
export interface NodeDetail extends NodeStatus {
  snapshot: TelemetryPayload | null;
}

export interface ProcessesResponse {
  process_summary: ProcessSummary | null;
  collected_at: string | null;
}

export interface HardwareResponse {
  system: SystemInfo | null;
  temperatures: TemperatureReading[] | null;
  fans: FanReading[] | null;
  gpu: GpuMetrics[] | null;
}

/** `GET /api/v1/health` — no auth, uptime probes only. */
export interface HealthResponse {
  status: string;
  gateway_time: string | null;
  uptime_seconds: number | null;
}

// ---------------------------------------------------------------------------
// Docker aggregate routes
// ---------------------------------------------------------------------------

/** `GET /api/v1/docker/nodes` row: a swarm node as seen by its agent. */
export interface DockerSwarmNode {
  node_id: string | null;
  hostname: string | null;
  swarm_node_id: string | null;
  swarm_node_state: string | null;
  node_role: DockerNodeRole | null;
  node_availability: DockerNodeAvailability | null;
  manager_status: DockerManagerStatus | null;
  engine_version: string | null;
}

export interface DockerNodesResponse {
  nodes: DockerSwarmNode[];
}

/** `GET /api/v1/docker/services` row (manager data). */
export interface DockerServiceInfo {
  id: string | null;
  name: string | null;
  image: string | null;
  mode: string | null;
  desired_replicas: number | null;
  running_replicas: number | null;
}

export interface DockerServicesResponse {
  services: DockerServiceInfo[];
}

/** `GET /api/v1/docker/containers` row: container tagged with its node. */
export interface DockerContainerInfo extends DockerContainer {
  node_id: string | null;
}

export interface DockerContainersResponse {
  containers: DockerContainerInfo[];
}

// ---------------------------------------------------------------------------
// History routes (`minutes` clamps to [5, 4320] — 3 days max)
// ---------------------------------------------------------------------------

/**
 * `t` may arrive as an ISO-8601 string or an epoch (seconds or ms) depending
 * on gateway serialization; always run it through `parseTimestamp` in
 * domain/format.ts before display.
 */
export interface HistorySample {
  t: string | number;
  /** usage_percent (cpu) or used_percent (memory). */
  v: number | null;
}

export interface NetworkHistorySample {
  t: string | number;
  rx: number | null;
  tx: number | null;
}

export interface HistoryResponse {
  samples: HistorySample[];
}

export interface NetworkHistoryResponse {
  samples: NetworkHistorySample[];
}

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------

export interface Alert {
  id: string;
  node_id: string | null;
  rule: string;
  /** Gateway-defined rule severity, e.g. "critical" | "warning" | "info". */
  severity: string | null;
  state: 'open' | 'resolved' | string | null;
  opened_at: string | null;
  resolved_at: string | null;
  details: string | null;
}

export interface AlertsResponse {
  alerts: Alert[];
}

// ---------------------------------------------------------------------------
// Auth (docs/contracts/api-v1.md)
// ---------------------------------------------------------------------------

export interface AuthTokenResponse {
  access_token: string;
  refresh_token: string;
  token_type: string | null;
  /** Access tokens live 900 s (15 min). */
  expires_in: number;
}

/** Uniform error envelope: {"error": {"code", "message", "detail"}}. */
export interface ApiErrorEnvelope {
  error?: {
    code?: string;
    message?: string;
    detail?: unknown;
  } | null;
}

// ---------------------------------------------------------------------------
// Telemetry payload sections (docs/contracts/telemetry-v1.md) — all fields
// nullable per the honesty policy.
// ---------------------------------------------------------------------------

export interface CpuTimes {
  user: number | null;
  system: number | null;
  idle: number | null;
  iowait: number | null;
}

export interface CpuMetrics {
  model_name: string | null;
  architecture: string | null;
  logical_cores: number | null;
  physical_cores: number | null;
  /** Overall utilization 0–100 over the sampling interval. */
  usage_percent: number | null;
  /** One value per logical core, /proc/stat order. */
  per_core: number[] | null;
  frequency_mhz: number | null;
  frequency_min_mhz: number | null;
  frequency_max_mhz: number | null;
  /** 1m, 5m, 15m. */
  load_average: number[] | null;
  temperature_celsius: number | null;
  times: CpuTimes | null;
}

export interface MemoryMetrics {
  total_bytes: number | null;
  /** total − available (the htop "used"). */
  used_bytes: number | null;
  available_bytes: number | null;
  free_bytes: number | null;
  cached_bytes: number | null;
  buffers_bytes: number | null;
  /** Primary memory-pressure metric: (total − available) / total × 100. */
  used_percent: number | null;
  swap_total_bytes: number | null;
  swap_used_bytes: number | null;
  /** Null when swap_total is 0. */
  swap_percent: number | null;
}

export interface NetworkInterfaceMetrics {
  name: string;
  is_loopback: boolean | null;
  is_tailscale: boolean | null;
  status_up: boolean | null;
  ipv4_addresses: string[] | null;
  ipv6_addresses: string[] | null;
  rx_bytes: number | null;
  tx_bytes: number | null;
  rx_bytes_per_second: number | null;
  tx_bytes_per_second: number | null;
  packets_rx: number | null;
  packets_tx: number | null;
  errors_rx: number | null;
  errors_tx: number | null;
  drops_rx: number | null;
  drops_tx: number | null;
}

export interface NetworkMetrics {
  /** Cumulative across non-loopback interfaces. */
  rx_bytes_total: number | null;
  tx_bytes_total: number | null;
  rx_bytes_per_second: number | null;
  tx_bytes_per_second: number | null;
  interfaces: NetworkInterfaceMetrics[] | null;
}

/** One entry per mounted filesystem. */
export interface StorageDeviceMetrics {
  device: string | null;
  model: string | null;
  mount_point: string | null;
  filesystem_type: string | null;
  device_capacity_bytes: number | null;
  total_bytes: number | null;
  used_bytes: number | null;
  free_bytes: number | null;
  /** Primary disk-pressure metric. */
  used_percent: number | null;
  read_bytes_total: number | null;
  write_bytes_total: number | null;
  read_ops_total: number | null;
  write_ops_total: number | null;
  read_bytes_per_second: number | null;
  write_bytes_per_second: number | null;
  io_utilization_percent: number | null;
}

export type TemperatureSource = 'lm-sensors' | 'hwmon' | 'thermal' | (string & {});

export interface TemperatureReading {
  label: string | null;
  celsius: number | null;
  source: TemperatureSource | null;
}

export interface FanReading {
  label: string | null;
  rpm: number | null;
}

export interface GpuMetrics {
  vendor: string | null;
  model: string | null;
  utilization_percent: number | null;
  temperature_celsius: number | null;
  memory_used_bytes: number | null;
  memory_total_bytes: number | null;
  power_watts: number | null;
}

export interface ProcessRecord {
  pid: number;
  name: string | null;
  username: string | null;
  cpu_percent: number | null;
  memory_rss_bytes: number | null;
  memory_percent: number | null;
  status: string | null;
  num_threads: number | null;
  create_time: number | null;
}

export interface ProcessSummary {
  total_processes: number | null;
  collected_at: string | null;
  /** Agents cap the lists (default 30). */
  top_cpu: ProcessRecord[] | null;
  top_memory: ProcessRecord[] | null;
}

export interface SystemInfo {
  hostname: string | null;
  distribution: string | null;
  distribution_version: string | null;
  kernel: string | null;
  architecture: string | null;
  uptime_seconds: number | null;
  /** Epoch. */
  boot_time: number | null;
  logged_in_users: number | null;
  reboot_required: boolean | null;
}

export interface DockerContainer {
  id: string | null;
  name: string | null;
  image: string | null;
  state: string | null;
  status: string | null;
  created: string | null;
  /** Container health is independent of node availability. */
  health: string | null;
  restart_count: number | null;
  /** From a cached docker stats scan; may be null between scans. */
  cpu_percent: number | null;
  memory_used_bytes: number | null;
}

export interface DockerService {
  id: string | null;
  name: string | null;
  image: string | null;
  mode: string | null;
  desired_replicas: number | null;
  running_replicas: number | null;
}

/** Null when the agent has no Docker access — never an error state. */
export interface DockerInfo {
  available: boolean | null;
  engine_version: string | null;
  swarm_node_id: string | null;
  swarm_node_state: string | null;
  node_role: DockerNodeRole | null;
  node_availability: DockerNodeAvailability | null;
  manager_status: DockerManagerStatus | null;
  containers: DockerContainer[] | null;
  /** Manager only. */
  services: DockerService[] | null;
}

export interface OllamaModel {
  name: string | null;
  size_bytes: number | null;
}

export interface OllamaLoadedModel {
  name: string | null;
  size_bytes: number | null;
  vram_bytes: number | null;
  expires_at: string | null;
}

/** Null when disabled; `available: false` + null error when not installed. */
export interface OllamaInfo {
  available: boolean | null;
  version: string | null;
  models: OllamaModel[] | null;
  loaded: OllamaLoadedModel[] | null;
  error: string | null;
}

/** Agent self-report. Non-zero collection_errors + fresh telemetry = degraded. */
export interface AgentHealth {
  agent_version: string | null;
  clock_synchronized: boolean | null;
  collection_errors: number | null;
  collector_timings_ms: Record<string, number> | null;
  queue_depth: number | null;
  dropped_payloads: number | null;
  send_failures: number | null;
  last_send_ok: string | null;
  last_send_error: string | null;
}

/** Full agent envelope (schema version 1). */
export interface TelemetryPayload {
  schema_version: number;
  node_id: string;
  sequence: number | null;
  boot_id: string | null;
  /** Agent wall clock — advisory only; receipt time is authoritative. */
  timestamp: string | null;
  uptime_seconds: number | null;
  cpu: CpuMetrics | null;
  memory: MemoryMetrics | null;
  network: NetworkMetrics | null;
  storage: StorageDeviceMetrics[] | null;
  temperatures: TemperatureReading[] | null;
  fans: FanReading[] | null;
  gpu: GpuMetrics[] | null;
  process_summary: ProcessSummary | null;
  system: SystemInfo | null;
  docker: DockerInfo | null;
  ollama: OllamaInfo | null;
  health: AgentHealth | null;
}
