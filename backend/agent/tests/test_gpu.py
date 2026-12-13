"""GPU collector: nvidia-smi GPU/process parsing, Intel sysfs, NVML, caching."""

from pathlib import Path
from types import SimpleNamespace

from app.collectors.base import CollectorContext
from app.collectors.gpu import _NVIDIA_ARGS, _NVIDIA_PROCESS_ARGS, GpuCollector
from app.config import LimitsSection

_GPU_UUID = "GPU-11111111-2222-3333-4444-555555555555"
_GPU_UUID_2 = "GPU-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"

_GPU_ROW = (
    "0,GPU-11111111-2222-3333-4444-555555555555,NVIDIA GeForce GTX 1050,"
    "00000000:01:00.0,3,16,1392,3504,25,40,66,45,20.5,75.0,4096,2931"
)
_GPU_ROW_2 = (
    "1,GPU-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee,NVIDIA GeForce RTX 3060,"
    "00000000:02:00.0,4,16,780,7001,7,12,45,30,18.2,170.0,12288,512"
)
_PROCESS_ROW = f"1234,{_GPU_UUID},python3.12,2048"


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


def _intel_tree(tmp_path, pci_id="0x3e9b"):
    device = tmp_path / "drm" / "card0" / "device"
    _write(device / "vendor", "0x8086\n")
    _write(device / "device", pci_id + "\n")


def _ctx(clock=None):
    return CollectorContext(limits=LimitsSection(), monotonic=clock or (lambda: 100.0))


def _collector(tmp_path, *, gpu_rows="", process_rows="", reader=None, nvml=False):
    async def gpu_query(binary):
        assert binary == "/usr/bin/nvidia-smi"
        return gpu_rows

    async def process_query(binary):
        return process_rows

    return GpuCollector(
        drm_base=tmp_path / "drm",
        which=lambda binary: "/usr/bin/nvidia-smi",
        nvidia_query=gpu_query,
        nvidia_process_query=process_query,
        process_reader=reader or (lambda pid: None),
        nvml=nvml,
    )


async def test_no_gpu_interfaces_yields_empty_list(tmp_path):
    collector = GpuCollector(
        drm_base=tmp_path / "drm", which=lambda binary: None, nvml=False
    )
    assert await collector.collect(_ctx()) == []


async def test_amdgpu_parsed_from_sysfs(tmp_path):
    _amd_tree(tmp_path)
    collector = GpuCollector(drm_base=tmp_path / "drm", which=lambda binary: None, nvml=False)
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


async def test_intel_integrated_from_sysfs(tmp_path):
    _intel_tree(tmp_path)
    collector = GpuCollector(drm_base=tmp_path / "drm", which=lambda binary: None, nvml=False)
    gpus = await collector.collect(_ctx())
    assert len(gpus) == 1
    gpu = gpus[0]
    assert gpu.vendor == "intel"
    assert gpu.model == "Intel UHD Graphics 630"
    assert gpu.integrated is True
    assert gpu.utilization_percent is None
    assert gpu.memory_total_bytes is None


async def test_intel_unknown_id_uses_fallback(tmp_path):
    _intel_tree(tmp_path, pci_id="0x9999")
    collector = GpuCollector(drm_base=tmp_path / "drm", which=lambda binary: None, nvml=False)
    gpus = await collector.collect(_ctx())
    assert gpus[0].model == "Intel integrated graphics"


async def test_nvidia_queries_use_fixed_arguments():
    assert _NVIDIA_ARGS[0] == (
        "--query-gpu=index,uuid,name,pci.bus_id,pcie.link.gen.current,"
        "pcie.link.width.current,clocks.current.graphics,clocks.current.memory,"
        "utilization.gpu,utilization.memory,temperature.gpu,fan.speed,power.draw,"
        "power.limit,memory.total,memory.used"
    )
    assert _NVIDIA_ARGS[1] == "--format=csv,noheader,nounits"
    assert _NVIDIA_PROCESS_ARGS == [
        "--query-compute-apps=pid,gpu_uuid,process_name,used_memory",
        "--format=csv,noheader,nounits",
    ]


async def test_nvidia_full_fields_and_process_mapping(tmp_path):
    def reader(pid):
        assert pid == 1234
        return {
            "name": "python3",
            "username": "arun",
            "cpu_percent": 12.34,
            "memory_percent": 0.5,
        }

    collector = _collector(
        tmp_path, gpu_rows=_GPU_ROW, process_rows=_PROCESS_ROW, reader=reader
    )
    gpus = await collector.collect(_ctx())
    assert len(gpus) == 1
    gpu = gpus[0]
    assert gpu.vendor == "nvidia"
    assert gpu.index == 0
    assert gpu.uuid == _GPU_UUID
    assert gpu.model == "NVIDIA GeForce GTX 1050"
    assert gpu.pci_bus_id == "00000000:01:00.0"
    assert gpu.integrated is False
    assert gpu.pcie_generation == 3
    assert gpu.pcie_width == 16
    assert gpu.graphics_clock_mhz == 1392.0
    assert gpu.memory_clock_mhz == 3504.0
    assert gpu.utilization_percent == 25.0
    assert gpu.memory_utilization_percent == 40.0
    assert gpu.temperature_celsius == 66.0
    assert gpu.fan_speed_percent == 45.0
    assert gpu.power_watts == 20.5
    assert gpu.power_limit_watts == 75.0
    assert gpu.memory_total_bytes == 4096 * 1048576
    assert gpu.memory_used_bytes == 2931 * 1048576
    assert gpu.processes is not None
    assert len(gpu.processes) == 1
    process = gpu.processes[0]
    assert process.pid == 1234
    assert process.name == "python3"
    assert process.username == "arun"
    assert process.type == "C"
    assert process.memory_used_bytes == 2048 * 1048576
    assert process.cpu_percent == 12.34
    assert process.memory_percent == 0.5


async def test_nvidia_na_and_not_supported_are_null(tmp_path):
    row = (
        "1,GPU-x,NVIDIA GeForce GTX 1050,00000000:01:00.0,[N/A],[Not Supported],"
        "[N/A],[N/A],[N/A],[N/A],[N/A],[N/A],[N/A],[N/A],4096,1024"
    )
    collector = _collector(tmp_path, gpu_rows=row)
    gpus = await collector.collect(_ctx())
    gpu = gpus[0]
    assert gpu.index == 1
    assert gpu.model == "NVIDIA GeForce GTX 1050"
    assert gpu.pcie_generation is None
    assert gpu.pcie_width is None
    assert gpu.graphics_clock_mhz is None
    assert gpu.utilization_percent is None
    assert gpu.memory_utilization_percent is None
    assert gpu.temperature_celsius is None
    assert gpu.fan_speed_percent is None
    assert gpu.power_watts is None
    assert gpu.power_limit_watts is None
    assert gpu.memory_total_bytes == 4096 * 1048576
    assert gpu.memory_used_bytes == 1024 * 1048576
    assert gpu.processes == []


async def test_nvidia_multiple_gpus_and_processes(tmp_path):
    process_rows = f"9999,{_GPU_UUID_2},train.py,512"
    collector = _collector(
        tmp_path,
        gpu_rows=f"{_GPU_ROW}\n{_GPU_ROW_2}",
        process_rows=process_rows,
        reader=lambda pid: {"name": "trainer", "username": "arun"},
    )
    gpus = await collector.collect(_ctx())
    assert [gpu.index for gpu in gpus] == [0, 1]
    assert [gpu.uuid for gpu in gpus] == [_GPU_UUID, _GPU_UUID_2]
    assert gpus[0].processes == []
    assert [process.pid for process in gpus[1].processes or []] == [9999]


async def test_nvidia_process_reader_failure_keeps_gpu(tmp_path):
    def reader(pid):
        raise RuntimeError("vanished")

    collector = _collector(
        tmp_path, gpu_rows=_GPU_ROW, process_rows=_PROCESS_ROW, reader=reader
    )
    gpus = await collector.collect(_ctx())
    assert len(gpus) == 1
    assert gpus[0].processes is not None
    assert gpus[0].processes[0].pid == 1234
    assert gpus[0].processes[0].name == "python3.12"  # nvidia-smi name survives
    assert gpus[0].processes[0].username is None


async def test_nvml_enrichment_pcie_and_process_util(tmp_path):
    class FakeNvml:
        NVML_PCIE_UTIL_RX_BYTES = 1
        NVML_PCIE_UTIL_TX_BYTES = 0

        def __init__(self):
            self.initialized = 0

        def nvmlInit(self):
            self.initialized += 1

        def nvmlDeviceGetHandleByUUID(self, uuid):
            assert uuid == _GPU_UUID
            return "handle"

        def nvmlDeviceGetPcieThroughput(self, handle, counter):
            return 1000 if counter == 1 else 500

        def nvmlDeviceGetProcessUtilization(self, handle, timestamp):
            assert handle == "handle"
            return [SimpleNamespace(pid=1234, smUtil=42.5)]

    nvml = FakeNvml()
    collector = _collector(
        tmp_path, gpu_rows=_GPU_ROW, process_rows=_PROCESS_ROW, nvml=nvml
    )
    gpus = await collector.collect(_ctx())
    gpu = gpus[0]
    assert gpu.pcie_rx_bytes_per_second == 1000 * 1024.0
    assert gpu.pcie_tx_bytes_per_second == 500 * 1024.0
    assert gpu.processes is not None
    assert gpu.processes[0].gpu_utilization_percent == 42.5
    assert nvml.initialized == 1


async def test_nvml_failure_leaves_fields_null(tmp_path):
    class BrokenNvml:
        def nvmlInit(self):
            raise RuntimeError("no driver")

    collector = _collector(tmp_path, gpu_rows=_GPU_ROW, nvml=BrokenNvml())
    gpus = await collector.collect(_ctx())
    assert gpus[0].pcie_rx_bytes_per_second is None
    assert gpus[0].pcie_tx_bytes_per_second is None


async def test_nvidia_empty_output_yields_empty(tmp_path):
    collector = _collector(tmp_path, gpu_rows="  \n")
    assert await collector.collect(_ctx()) == []


async def test_nvidia_malformed_lines_are_ignored(tmp_path):
    collector = _collector(tmp_path, gpu_rows="not enough, fields\n" + _GPU_ROW)
    gpus = await collector.collect(_ctx())
    assert len(gpus) == 1
    assert gpus[0].model == "NVIDIA GeForce GTX 1050"


async def test_nvidia_query_failure_yields_empty(tmp_path):
    async def query(binary):
        return None

    collector = GpuCollector(
        drm_base=tmp_path / "drm",
        which=lambda binary: "/usr/bin/nvidia-smi",
        nvidia_query=query,
        nvml=False,
    )
    assert await collector.collect(_ctx()) == []


async def test_nvidia_query_exception_is_isolated(tmp_path):
    async def query(binary):
        raise RuntimeError("driver exploded")

    collector = GpuCollector(
        drm_base=tmp_path / "drm",
        which=lambda binary: "/usr/bin/nvidia-smi",
        nvidia_query=query,
        nvml=False,
    )
    assert await collector.collect(_ctx()) == []


async def test_discrete_gpus_order_before_intel(tmp_path):
    _write(tmp_path / "drm" / "card0" / "device" / "vendor", "0x8086\n")
    _write(tmp_path / "drm" / "card0" / "device" / "device", "0x3e9b\n")
    collector = _collector(tmp_path, gpu_rows=_GPU_ROW)
    gpus = await collector.collect(_ctx())
    assert [gpu.vendor for gpu in gpus] == ["nvidia", "intel"]


async def test_results_cached_within_refresh_window(tmp_path):
    _amd_tree(tmp_path)
    calls = {"count": 0}

    def read_text(path):
        calls["count"] += 1
        try:
            return path.read_text(encoding="utf-8").strip()
        except OSError:
            return None

    collector = GpuCollector(
        drm_base=tmp_path / "drm",
        which=lambda binary: None,
        read_text=read_text,
        nvml=False,
    )
    first = await collector.collect(_ctx())
    second = await collector.collect(_ctx())  # static clock: still within refresh
    assert second is first
    baseline = calls["count"]
    await collector.collect(_ctx())
    assert calls["count"] == baseline  # served from cache, no re-read
