"""TelemetryCollector orchestration: error isolation, CPU temp injection, honesty."""


from app.collector import TelemetryCollector
from app.collectors.temperature import TemperatureSnapshot
from app.config import CollectionSection
from app.models.telemetry import (
    CpuMetrics,
    MemoryMetrics,
    SystemInfo,
    TemperatureReading,
)


class BrokenCollector:
    def collect(self):
        raise RuntimeError("sensor exploded")


class OkMemory:
    def collect(self):
        return MemoryMetrics(total_bytes=100, available_bytes=40, used_percent=60.0)


class OkSystem:
    def collect(self):
        return SystemInfo(hostname="test-node", uptime_seconds=42)


class EmptyGpu:
    def collect(self):
        return []


class CpuStub:
    def collect(self):
        return CpuMetrics(logical_cores=4)


class TempsStub:
    def collect(self):
        return TemperatureSnapshot(
            temperatures=[
                TemperatureReading(label="Package id 0", celsius=46.5, source="hwmon"),
                TemperatureReading(label="NVDrive", celsius=52.0, source="hwmon"),
            ],
            fans=[],
        )


def _config(base_config) -> None:
    base_config.collection = CollectionSection(
        cpu=True, memory=True, disk=False, network=False, temperatures=True,
        processes=False, gpu=True, docker=False, ollama=False,
    )


def test_failing_collector_is_isolated(base_config):
    _config(base_config)
    collector = TelemetryCollector(
        base_config,
        overrides={
            "memory": lambda: BrokenCollector(),
            "system": lambda: OkSystem(),
        },
    )
    payload = collector.collect()
    assert payload.memory is None
    assert payload.system.hostname == "test-node"
    assert payload.uptime_seconds == 42
    assert payload.health.collection_errors == 1
    assert "memory" in payload.health.collector_timings_ms


def test_cpu_temperature_injected_from_readings(base_config):
    _config(base_config)
    collector = TelemetryCollector(
        base_config,
        overrides={
            "cpu": lambda: CpuStub(),
            "temperatures": lambda: TempsStub(),
            "system": lambda: OkSystem(),
        },
    )
    payload = collector.collect()
    assert payload.cpu.temperature_celsius == 46.5
    assert payload.temperatures is not None and len(payload.temperatures) == 2
    assert payload.fans is None  # empty fan list -> null


def test_empty_gpu_list_becomes_null(base_config):
    _config(base_config)
    collector = TelemetryCollector(
        base_config,
        overrides={
            "gpu": lambda: EmptyGpu(),
            "system": lambda: OkSystem(),
        },
    )
    payload = collector.collect()
    assert payload.gpu is None


def test_sequences_advance(base_config):
    _config(base_config)
    collector = TelemetryCollector(
        base_config, overrides={"system": lambda: OkSystem()}
    )
    first = collector.collect()
    second = collector.collect()
    assert first.sequence == 1
    assert second.sequence == 2
    assert first.node_id == "test-node"


def test_disabled_collectors_are_absent(base_config):
    base_config.collection = CollectionSection(
        cpu=False, memory=False, disk=False, network=False, temperatures=False,
        processes=False, gpu=False, docker=False, ollama=False,
    )
    collector = TelemetryCollector(base_config, overrides={"system": lambda: OkSystem()})
    payload = collector.collect()
    assert payload.cpu is None
    assert payload.memory is None
    assert payload.temperatures is None
    assert payload.docker is None
    assert payload.system is not None


def test_node_id_defaults_to_local_when_unconfigured(base_config):
    base_config.agent.node_id = None
    base_config.collection = CollectionSection(
        cpu=False, memory=False, disk=False, network=False, temperatures=False,
        processes=False, gpu=False, docker=False, ollama=False,
    )
    collector = TelemetryCollector(base_config, overrides={"system": lambda: OkSystem()})
    assert collector.collect().node_id == "local"


def test_boot_id_is_stable_per_agent_process(base_config):
    _config(base_config)
    collector = TelemetryCollector(base_config, overrides={"system": lambda: OkSystem()})
    first = collector.collect()
    second = collector.collect()
    assert first.boot_id is not None
    assert first.boot_id == second.boot_id
    # A new collector instance (agent restart) gets a new boot identity.
    other = TelemetryCollector(base_config, overrides={"system": lambda: OkSystem()})
    assert other.collect().boot_id != first.boot_id


def test_ollama_section_wired(base_config):
    base_config.collection = CollectionSection(
        cpu=False, memory=False, disk=False, network=False, temperatures=False,
        processes=False, gpu=False, docker=False, ollama=True,
    )

    class OllamaStub:
        def collect(self):
            from app.models.telemetry import OllamaInfo

            return OllamaInfo(available=False)

    collector = TelemetryCollector(
        base_config,
        overrides={"ollama": lambda: OllamaStub(), "system": lambda: OkSystem()},
    )
    payload = collector.collect()
    assert payload.ollama is not None
    assert payload.ollama.available is False
