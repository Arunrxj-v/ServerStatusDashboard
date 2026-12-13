/**
 * Types mirror the actual gateway contract (docs/contracts/api-v1.md and
 * telemetry-v1.md). Every metric is nullable: null means unavailable, never 0.
 */

export type NodeStatusValue = 'online' | 'delayed' | 'offline' | 'degraded' | 'unknown';
export type FreshnessValue = 'live' | 'delayed' | 'stale';
export type MetricSeverity = 'healthy' | 'warning' | 'critical' | 'unknown';

export interface NodeStatus {
  node_id: string;
  hostname: string | null;
  status: NodeStatusValue;
  freshness: FreshnessValue | null;
  registered_at: string | null;
  last_telemetry_at: string | null;
  age_seconds: number | null;
  agent_version: string | null;
  capabilities: string[] | null;
}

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
  docker_node_role: string | null;
  ollama_available: boolean | null;
  gpu_count: number;
  gpu_vendor: string | null;
  gpu_model: string | null;
  gpu_utilization_percent: number | null;
  gpu_temperature_celsius: number | null;
  gpu_memory_used_bytes: number | null;
  gpu_memory_total_bytes: number | null;
  gpu_power_watts: number | null;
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

export interface CpuMetrics {
  model_name: string | null;
  architecture: string | null;
  logical_cores: number | null;
  physical_cores: number | null;
  usage_percent: number | null;
  per_core: number[] | null;
  frequency_mhz: number | null;
  frequency_min_mhz: number | null;
  frequency_max_mhz: number | null;
  load_average: number[] | null;
  temperature_celsius: number | null;
  times: Record<string, number | null> | null;
}

export interface MemoryMetrics {
  total_bytes: number | null;
  used_bytes: number | null;
  available_bytes: number | null;
  free_bytes: number | null;
  cached_bytes: number | null;
  buffers_bytes: number | null;
  used_percent: number | null;
  swap_total_bytes: number | null;
  swap_used_bytes: number | null;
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
  rx_bytes_total: number | null;
  tx_bytes_total: number | null;
  rx_bytes_per_second: number | null;
  tx_bytes_per_second: number | null;
  interfaces: NetworkInterfaceMetrics[] | null;
}

export interface StorageDeviceMetrics {
  device: string | null;
  model: string | null;
  mount_point: string | null;
  filesystem_type: string | null;
  device_capacity_bytes: number | null;
  total_bytes: number | null;
  used_bytes: number | null;
  free_bytes: number | null;
  used_percent: number | null;
  read_bytes_total: number | null;
  write_bytes_total: number | null;
  read_bytes_per_second: number | null;
  write_bytes_per_second: number | null;
  io_utilization_percent: number | null;
}

export interface TemperatureReading {
  label: string | null;
  celsius: number | null;
  source: string | null;
}

export interface FanReading {
  label: string | null;
  rpm: number | null;
}

export interface GpuProcess {
  pid: number;
  name: string | null;
  username: string | null;
  type: string | null;
  gpu_utilization_percent: number | null;
  memory_used_bytes: number | null;
  cpu_percent: number | null;
  memory_percent: number | null;
}

export interface GpuMetrics {
  vendor: string | null;
  model: string | null;
  index: number | null;
  uuid: string | null;
  pci_bus_id: string | null;
  integrated: boolean;
  pcie_generation: number | null;
  pcie_width: number | null;
  pcie_rx_bytes_per_second: number | null;
  pcie_tx_bytes_per_second: number | null;
  utilization_percent: number | null;
  memory_utilization_percent: number | null;
  temperature_celsius: number | null;
  fan_speed_percent: number | null;
  power_watts: number | null;
  power_limit_watts: number | null;
  graphics_clock_mhz: number | null;
  memory_clock_mhz: number | null;
  memory_used_bytes: number | null;
  memory_total_bytes: number | null;
  processes: GpuProcess[] | null;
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
  created: number | string | null;
  health: string | null;
  restart_count: number | null;
  cpu_percent: number | null;
  memory_used_bytes: number | null;
}

export interface DockerInfo {
  available: boolean | null;
  engine_version: string | null;
  swarm_node_id: string | null;
  swarm_node_state: string | null;
  node_role: string | null;
  node_availability: string | null;
  manager_status: string | null;
  containers: DockerContainer[] | null;
  services: DockerService[] | null;
}

export interface DockerService {
  id: string | null;
  name: string | null;
  image: string | null;
  mode: string | null;
  desired_replicas: number | null;
  running_replicas: number | null;
}

export interface OllamaModel {
  name: string | null;
  size_bytes: number | null;
}

export interface OllamaInfo {
  available: boolean | null;
  version: string | null;
  models: OllamaModel[] | null;
  loaded: OllamaModel[] | null;
  error: string | null;
}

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

export interface TelemetryPayload {
  schema_version: number;
  node_id: string;
  sequence: number | null;
  boot_id: string | null;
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

export interface NodeDetail extends NodeStatus {
  snapshot: TelemetryPayload | null;
}

export interface ProcessesResponse {
  received_at: string | null;
  node_id: string;
  process_summary: ProcessSummary | null;
  collected_at: string | null;
}

export interface HistorySample {
  t: string;
  v: number | null;
}

export interface NetworkHistorySample {
  t: string;
  rx: number | null;
  tx: number | null;
}

export interface HistoryResponse {
  node_id: string;
  minutes: number;
  samples: HistorySample[];
}

export interface NetworkHistoryResponse {
  node_id: string;
  minutes: number;
  samples: NetworkHistorySample[];
}

export interface Alert {
  id: number;
  node_id: string | null;
  rule: string;
  severity: string | null;
  state: 'open' | 'resolved' | string;
  opened_at: string | null;
  resolved_at: string | null;
  details: Record<string, unknown> | null;
}

export interface AlertsResponse {
  alerts: Alert[];
}

export interface DockerNode {
  node_id: string;
  hostname: string | null;
  freshness: FreshnessValue | null;
  last_telemetry_at: string | null;
  available: boolean;
  engine_version: string | null;
  swarm_node_state: string | null;
  node_role: string | null;
  node_availability: string | null;
  manager_status: string | null;
  containers_running: number;
  containers_total: number;
}

export interface DockerNodesResponse {
  received_at: string;
  cluster: {
    manager_count: number;
    node_count: number;
    nodes_reporting: number;
  };
  nodes: DockerNode[];
}

export interface DockerServiceRow {
  node_id: string;
  freshness: FreshnessValue | null;
  id: string;
  name: string | null;
  image: string | null;
  mode: string | null;
  desired_replicas: number | null;
  running_replicas: number | null;
  degraded: boolean;
}

export interface DockerServicesResponse {
  received_at: string;
  services: DockerServiceRow[];
}

export interface DockerContainerRow extends DockerContainer {
  node_id: string;
  freshness: FreshnessValue | null;
}

export interface DockerContainersResponse {
  received_at: string;
  containers: DockerContainerRow[];
}

export interface HealthResponse {
  status: string;
  gateway_time: string;
  uptime_seconds: number;
}

export interface SessionInfo {
  authenticated: boolean;
  configured: boolean;
  expiresAt?: string;
  sessionTtlSeconds?: number;
  gatewayUrl?: string | null;
}

export type WsFrame =
  | { type: 'hello'; gateway_time: string; nodes: NodeStatus[] }
  | {
      type: 'snapshot';
      received_at: string;
      node_id: string;
      status: NodeStatusValue;
      snapshot: TelemetryPayload;
    }
  | { type: 'status'; nodes: NodeStatus[] }
  | { type: 'alert'; alert: Alert };

export interface ApiErrorEnvelope {
  error?: {
    code?: string;
    message?: string;
    detail?: unknown;
  } | null;
}
