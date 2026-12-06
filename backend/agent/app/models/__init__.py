"""Telemetry contract models (schema version 1)."""

from app.models.telemetry import (  # noqa: F401
    AgentHealth,
    CpuMetrics,
    CpuTimesPercent,
    DockerContainerInfo,
    DockerInfo,
    FanReading,
    GpuMetrics,
    HeartbeatPayload,
    MemoryMetrics,
    NetworkInterfaceMetrics,
    NetworkMetrics,
    ProcessRecord,
    ProcessSummary,
    RegistrationPayload,
    StorageDeviceMetrics,
    SystemInfo,
    TelemetryPayload,
    TemperatureReading,
)
