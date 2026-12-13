"""Pydantic models for the Homelab telemetry contract (schema version 1).

Honesty policy: a metric that the hardware, kernel, or permissions do not
support is ``None`` — never ``0`` and never a fabricated value. Consumers
(gateway, app, widget) must treat ``None`` as "unavailable".
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field

from app import TELEMETRY_SCHEMA_VERSION


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CpuTimesPercent(_StrictModel):
    """CPU time breakdown as a percentage of all measured ticks (nice folded into user)."""

    user: float | None = None
    system: float | None = None
    idle: float | None = None
    iowait: float | None = None


class CpuMetrics(_StrictModel):
    model_name: str | None = None
    architecture: str | None = None
    logical_cores: int | None = None
    physical_cores: int | None = None
    usage_percent: float | None = None
    per_core: list[float] | None = None
    frequency_mhz: float | None = None
    frequency_min_mhz: float | None = None
    frequency_max_mhz: float | None = None
    load_average: list[float] | None = None
    temperature_celsius: float | None = None
    times: CpuTimesPercent | None = None


class MemoryMetrics(_StrictModel):
    """used_percent is the primary memory-pressure metric: (total - available) / total."""

    total_bytes: int | None = None
    used_bytes: int | None = None
    available_bytes: int | None = None
    free_bytes: int | None = None
    cached_bytes: int | None = None
    buffers_bytes: int | None = None
    used_percent: float | None = None
    swap_total_bytes: int | None = None
    swap_used_bytes: int | None = None
    swap_percent: float | None = None


class NetworkInterfaceMetrics(_StrictModel):
    name: str
    is_loopback: bool
    is_tailscale: bool
    status_up: bool | None = None
    ipv4_addresses: list[str] | None = None
    ipv6_addresses: list[str] | None = None
    rx_bytes: int | None = None
    tx_bytes: int | None = None
    rx_bytes_per_second: float | None = None
    tx_bytes_per_second: float | None = None
    packets_rx: int | None = None
    packets_tx: int | None = None
    errors_rx: int | None = None
    errors_tx: int | None = None
    drops_rx: int | None = None
    drops_tx: int | None = None


class NetworkMetrics(_StrictModel):
    """Totals aggregate all non-loopback interfaces (the Tailscale interface counts)."""

    rx_bytes_total: int | None = None
    tx_bytes_total: int | None = None
    rx_bytes_per_second: float | None = None
    tx_bytes_per_second: float | None = None
    interfaces: list[NetworkInterfaceMetrics] | None = None


class StorageDeviceMetrics(_StrictModel):
    """One entry per mounted filesystem. Device-level I/O counters are shared by partitions."""

    device: str | None = None
    model: str | None = None
    mount_point: str | None = None
    filesystem_type: str | None = None
    device_capacity_bytes: int | None = None
    total_bytes: int | None = None
    used_bytes: int | None = None
    free_bytes: int | None = None
    used_percent: float | None = None
    read_bytes_total: int | None = None
    write_bytes_total: int | None = None
    read_ops_total: int | None = None
    write_ops_total: int | None = None
    read_bytes_per_second: float | None = None
    write_bytes_per_second: float | None = None
    io_utilization_percent: float | None = None


class GpuProcess(_StrictModel):
    """One compute process on a GPU. Names only: no cmdline/environment."""

    pid: int = Field(ge=0)
    name: str | None = None
    username: str | None = None
    type: str | None = None  # "C" compute / "G" graphics; null when unknown
    gpu_utilization_percent: float | None = None
    memory_used_bytes: int | None = None
    cpu_percent: float | None = None
    memory_percent: float | None = None


class GpuMetrics(_StrictModel):
    vendor: str
    model: str | None = None
    index: int | None = None
    uuid: str | None = None
    pci_bus_id: str | None = None
    integrated: bool = False
    pcie_generation: int | None = None
    pcie_width: int | None = None
    pcie_rx_bytes_per_second: float | None = None
    pcie_tx_bytes_per_second: float | None = None
    utilization_percent: float | None = None
    memory_utilization_percent: float | None = None
    temperature_celsius: float | None = None
    fan_speed_percent: float | None = None
    power_watts: float | None = None
    power_limit_watts: float | None = None
    graphics_clock_mhz: float | None = None
    memory_clock_mhz: float | None = None
    memory_used_bytes: int | None = None
    memory_total_bytes: int | None = None
    processes: list[GpuProcess] | None = None


class TemperatureReading(_StrictModel):
    label: str
    celsius: float
    source: str  # "lm-sensors" | "hwmon" | "thermal"


class FanReading(_StrictModel):
    label: str
    rpm: float


class ProcessRecord(_StrictModel):
    """htop-style process record. No command line, environment, or secrets are collected."""

    pid: int = Field(ge=0)
    name: str | None = None
    username: str | None = None
    cpu_percent: float | None = None
    memory_rss_bytes: int | None = None
    memory_percent: float | None = None
    status: str | None = None
    num_threads: int | None = None
    create_time: float | None = None


class ProcessSummary(_StrictModel):
    total_processes: int | None = None
    collected_at: str | None = None
    top_cpu: list[ProcessRecord] = Field(default_factory=list)
    top_memory: list[ProcessRecord] = Field(default_factory=list)


class SystemInfo(_StrictModel):
    hostname: str | None = None
    distribution: str | None = None
    distribution_version: str | None = None
    kernel: str | None = None
    architecture: str | None = None
    uptime_seconds: int | None = None
    boot_time: float | None = None
    logged_in_users: int | None = None
    reboot_required: bool | None = None


class DockerContainerInfo(_StrictModel):
    id: str
    name: str | None = None
    image: str | None = None
    state: str | None = None
    status: str | None = None
    created: int | None = None
    health: str | None = None  # "healthy" | "unhealthy" | "starting" | None when no healthcheck
    restart_count: int | None = None
    cpu_percent: float | None = None
    memory_used_bytes: int | None = None


class DockerServiceInfo(_StrictModel):
    """Swarm service as reported by a manager node. Workers cannot list services."""

    id: str
    name: str
    image: str | None = None
    mode: str | None = None  # "replicated" | "global" | None
    desired_replicas: int | None = None
    running_replicas: int | None = None


class DockerInfo(_StrictModel):
    available: bool
    engine_version: str | None = None
    swarm_node_id: str | None = None
    swarm_node_state: str | None = None
    node_role: str | None = None  # "manager" | "worker" | None
    node_availability: str | None = None  # "active" | "drain" | "pause" | None
    manager_status: str | None = None  # "leader" | "reachable" | None
    containers: list[DockerContainerInfo] | None = None
    services: list[DockerServiceInfo] | None = None


class OllamaModelInfo(_StrictModel):
    """An installed model as reported by Ollama's /api/tags."""

    name: str
    size_bytes: int | None = None


class OllamaLoadedModel(_StrictModel):
    """A model currently loaded into memory as reported by Ollama's /api/ps."""

    name: str
    size_bytes: int | None = None
    vram_bytes: int | None = None
    expires_at: str | None = None


class OllamaInfo(_StrictModel):
    """Ollama is optional. ``available: false`` with a null error means simply
    "not installed/running on this machine" and is never an alert condition."""

    available: bool
    version: str | None = None
    models: list[OllamaModelInfo] | None = None
    loaded: list[OllamaLoadedModel] | None = None
    error: str | None = None


class AgentHealth(_StrictModel):
    agent_version: str
    clock_synchronized: bool | None = None
    collection_errors: int = 0
    collector_timings_ms: dict[str, float] = Field(default_factory=dict)
    queue_depth: int = 0
    dropped_payloads: int = 0
    send_failures: int = 0
    last_send_ok: str | None = None
    last_send_error: str | None = None


class TelemetryPayload(_StrictModel):
    schema_version: int = TELEMETRY_SCHEMA_VERSION
    node_id: str = Field(pattern=r"^[a-z0-9][a-z0-9._-]{0,63}$")
    sequence: int = Field(ge=0)
    boot_id: str | None = Field(
        default=None,
        pattern=r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
        description="Agent boot UUID. The gateway tracks (node_id, boot_id) -> last accepted "
        "sequence; a new boot_id resets the sequence expectation, defeating replays "
        "of payloads from a previous agent process.",
    )
    timestamp: str
    uptime_seconds: int | None = None
    cpu: CpuMetrics | None = None
    memory: MemoryMetrics | None = None
    network: NetworkMetrics | None = None
    storage: list[StorageDeviceMetrics] | None = None
    temperatures: list[TemperatureReading] | None = None
    fans: list[FanReading] | None = None
    gpu: list[GpuMetrics] | None = None
    process_summary: ProcessSummary | None = None
    system: SystemInfo | None = None
    docker: DockerInfo | None = None
    ollama: OllamaInfo | None = None
    health: AgentHealth | None = None


class RegistrationPayload(_StrictModel):
    node_id: str = Field(pattern=r"^[a-z0-9][a-z0-9._-]{0,63}$")
    hostname: str | None = None
    agent_version: str
    schema_version: int = TELEMETRY_SCHEMA_VERSION
    capabilities: list[str] = Field(default_factory=list)
    system: SystemInfo | None = None


class HeartbeatPayload(_StrictModel):
    node_id: str = Field(pattern=r"^[a-z0-9][a-z0-9._-]{0,63}$")
    timestamp: str
    sequence: int | None = None
    state: str = "running"
