"""GPU collector: amdgpu sysfs, nvidia-smi parsing, honest empty list on macOS."""

from pathlib import Path

from app.collectors.base import CollectorContext
from app.collectors.gpu import _NVIDIA_ARGS, GpuCollector
from app.config import LimitsSection


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def _amd_tree(tmp_path, vendor="0x1002", busy="42", temp="55000", power="120000000"):
    device = tmp_path / "drm" / "card0" / "device"
    _write(device / "vendor", vendor + "\n")
    _write(device / "gpu_busy_percent", busy + "\n")
    _write(device / "product_name", "Radeon RX 6600\n")
    _write(device / "mem_info_vram_used", "1000\n")
    _write(device / "mem_info_vram_total", "8000\n")
    if temp is not None:
        _write(device / "hwmon" / "hwmon0" / "temp1_input", temp + "\n")
    if power is not None:
        _write(device / "hwmon" / "hwmon0" / "power1_average", power + "\n")


def _ctx(clock=None):
    return CollectorContext(limits=LimitsSection(), monotonic=clock or (lambda: 100.0))


async def test_no_gpu_interfaces_yields_empty_list(tmp_path):
    # macOS dev machine: no drm tree, no nvidia-smi -> [], never fabricated.
    collector = GpuCollector(drm_base=tmp_path / "drm", which=lambda binary: None)
    assert await collector.collect(_ctx()) == []


async def test_amdgpu_parsed_from_sysfs(tmp_path):
    _amd_tree(tmp_path)
    collector = GpuCollector(drm_base=tmp_path / "drm", which=lambda binary: None)
    gpus = await collector.collect(_ctx())
    assert len(gpus) == 1
    gpu = gpus[0]
    assert gpu.vendor == "amd"
    assert gpu.model == "Radeon RX 6600"
    assert gpu.utilization_percent == 42.0
    assert gpu.temperature_celsius == 55.0
    assert gpu.memory_used_bytes == 1000
    assert gpu.memory_total_bytes == 8000
    assert gpu.power_watts == 120.0


async def test_non_amd_vendor_ignored(tmp_path):
    _amd_tree(tmp_path, vendor="0x8086")  # Intel iGPU: outside this collector's scope
    collector = GpuCollector(drm_base=tmp_path / "drm", which=lambda binary: None)
    assert await collector.collect(_ctx()) == []


async def test_nvidia_query_uses_fixed_arguments():
    assert _NVIDIA_ARGS == [
        "--query-gpu=name,utilization.gpu,temperature.gpu,memory.total,memory.used,power.draw",
        "--format=csv,noheader,nounits",
    ]


async def test_nvidia_parsed_from_fixed_query_output(tmp_path):
    async def query(binary):
        assert binary == "/usr/bin/nvidia-smi"
        return (
            "NVIDIA GeForce RTX 3060, 35, 60, 12000, 6000, 115.5\n"
            "NVIDIA GeForce RTX 3060, [Not Supported], 61, 12000, 6100, [Not Supported]\n"
        )

    collector = GpuCollector(drm_base=tmp_path / "drm", which=lambda binary: "/usr/bin/nvidia-smi",
                             nvidia_query=query)
    gpus = await collector.collect(_ctx())
    assert [gpu.vendor for gpu in gpus] == ["nvidia", "nvidia"]
    first, second = gpus
    assert first.model == "NVIDIA GeForce RTX 3060"
    assert first.utilization_percent == 35.0
    assert first.temperature_celsius == 60.0
    assert first.memory_used_bytes == 6000 * 1048576
    assert first.memory_total_bytes == 12000 * 1048576
    assert first.power_watts == 115.5
    assert second.utilization_percent is None  # "[Not Supported]" -> null
    assert second.power_watts is None


async def test_nvidia_na_temperature_and_power_become_null(tmp_path):
    """GTX 1050 Mobile on this laptop reports power.draw as [N/A]."""

    async def query(binary):
        return "NVIDIA GeForce GTX 1050, 25, [N/A], 4096, 2931, [N/A]\n"

    collector = GpuCollector(drm_base=tmp_path / "drm", which=lambda binary: "/usr/bin/nvidia-smi",
                             nvidia_query=query)
    gpus = await collector.collect(_ctx())
    assert len(gpus) == 1
    gpu = gpus[0]
    assert gpu.vendor == "nvidia"
    assert gpu.model == "NVIDIA GeForce GTX 1050"
    assert gpu.utilization_percent == 25.0
    assert gpu.temperature_celsius is None
    assert gpu.memory_used_bytes == 2931 * 1048576
    assert gpu.memory_total_bytes == 4096 * 1048576
    assert gpu.power_watts is None


async def test_nvidia_multiple_gpus_are_separate_entries(tmp_path):
    async def query(binary):
        return (
            "NVIDIA GeForce GTX 1050, 25, 66, 4096, 2931, [N/A]\n"
            "NVIDIA GeForce RTX 3060, 7, 45, 12288, 512, 18.2\n"
        )

    collector = GpuCollector(drm_base=tmp_path / "drm", which=lambda binary: "/usr/bin/nvidia-smi",
                             nvidia_query=query)
    gpus = await collector.collect(_ctx())
    assert [gpu.model for gpu in gpus] == ["NVIDIA GeForce GTX 1050", "NVIDIA GeForce RTX 3060"]
    assert gpus[0].memory_total_bytes == 4096 * 1048576
    assert gpus[1].memory_total_bytes == 12288 * 1048576
    assert gpus[1].power_watts == 18.2


async def test_nvidia_empty_output_yields_empty(tmp_path):
    async def query(binary):
        return "  \n"

    collector = GpuCollector(drm_base=tmp_path / "drm", which=lambda binary: "/usr/bin/nvidia-smi",
                             nvidia_query=query)
    assert await collector.collect(_ctx()) == []


async def test_nvidia_malformed_lines_are_ignored(tmp_path):
    async def query(binary):
        return "not enough, fields\nNVIDIA GeForce RTX 3060, 7, 45, 12288, 512, 18.2\n"

    collector = GpuCollector(drm_base=tmp_path / "drm", which=lambda binary: "/usr/bin/nvidia-smi",
                             nvidia_query=query)
    gpus = await collector.collect(_ctx())
    assert len(gpus) == 1
    assert gpus[0].model == "NVIDIA GeForce RTX 3060"


async def test_nvidia_query_failure_yields_empty(tmp_path):
    async def query(binary):
        return None

    collector = GpuCollector(drm_base=tmp_path / "drm", which=lambda binary: "/usr/bin/nvidia-smi",
                             nvidia_query=query)
    assert await collector.collect(_ctx()) == []


async def test_nvidia_query_exception_is_isolated(tmp_path):
    async def query(binary):
        raise RuntimeError("driver exploded")

    collector = GpuCollector(drm_base=tmp_path / "drm", which=lambda binary: "/usr/bin/nvidia-smi",
                             nvidia_query=query)
    assert await collector.collect(_ctx()) == []


async def test_results_cached_within_refresh_window(tmp_path):
    _amd_tree(tmp_path)
    calls = {"count": 0}

    def read_text(path):
        calls["count"] += 1
        try:
            return path.read_text(encoding="utf-8").strip()
        except OSError:
            return None

    collector = GpuCollector(drm_base=tmp_path / "drm", which=lambda binary: None, read_text=read_text)
    first = await collector.collect(_ctx())
    second = await collector.collect(_ctx())  # static clock: still within refresh
    assert second is first
    baseline = calls["count"]
    await collector.collect(_ctx())
    assert calls["count"] == baseline  # served from cache, no re-read
