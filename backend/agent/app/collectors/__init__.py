"""Metric collectors. Each collector returns models from app.models.telemetry
and never lets a hardware/kernel limitation crash the agent."""

from app.collectors.cpu import CpuCollector
from app.collectors.disk import DiskCollector
from app.collectors.docker import DockerCollector
from app.collectors.gpu import GpuCollector
from app.collectors.memory import MemoryCollector
from app.collectors.network import NetworkCollector
from app.collectors.ollama import OllamaCollector
from app.collectors.processes import ProcessCollector
from app.collectors.system import SystemInfoCollector
from app.collectors.temperature import TemperatureCollector, TemperatureSnapshot, pick_cpu_temperature

__all__ = [
    "CpuCollector",
    "DiskCollector",
    "DockerCollector",
    "GpuCollector",
    "MemoryCollector",
    "NetworkCollector",
    "OllamaCollector",
    "ProcessCollector",
    "SystemInfoCollector",
    "TemperatureCollector",
    "TemperatureSnapshot",
    "pick_cpu_temperature",
]
