"""GPU collectors: NVIDIA CSV parsing, AMD sysfs, Intel honesty policy."""

import subprocess

from app.collectors import gpu as gpu_mod
from app.collectors.gpu import GpuCollector

NVIDIA_CSV = "0, NVIDIA GeForce RTX 3060, 37, 42, 2048, 12288, 105.2\n"


def test_nvidia_parsed(monkeypatch):
    monkeypatch.setattr(gpu_mod.shutil, "which", lambda name: "/usr/bin/nvidia-smi")
    monkeypatch.setattr(
        gpu_mod.subprocess,
        "run",
        lambda args, **kwargs: subprocess.CompletedProcess(args, 0, stdout=NVIDIA_CSV),
    )
    gpus = GpuCollector().collect()
    assert len(gpus) == 1
    gpu = gpus[0]
    assert gpu.vendor == "nvidia"
    assert gpu.model == "NVIDIA GeForce RTX 3060"
    assert gpu.utilization_percent == 37.0
    assert gpu.temperature_celsius == 42.0
    assert gpu.memory_used_bytes == 2048 * 1048576
    assert gpu.memory_total_bytes == 12288 * 1048576
    assert gpu.power_watts == 105.2


def test_nvidia_na_values_are_none(monkeypatch):
    monkeypatch.setattr(gpu_mod.shutil, "which", lambda name: "/usr/bin/nvidia-smi")
    csv_line = "0, GPU X, [N/A], [N/A], 0, 4096, [N/A]\n"
    monkeypatch.setattr(
        gpu_mod.subprocess,
        "run",
        lambda args, **kwargs: subprocess.CompletedProcess(args, 0, stdout=csv_line),
    )
    gpus = GpuCollector().collect()
    assert gpus[0].utilization_percent is None
    assert gpus[0].temperature_celsius is None
    assert gpus[0].power_watts is None


def test_no_nvidia_binary_is_not_an_error(monkeypatch):
    monkeypatch.setattr(gpu_mod.shutil, "which", lambda name: None)
    gpus = GpuCollector(drm_base="/nonexistent").collect()
    assert gpus == []


def _make_amd_card(base):
    device = base / "card0" / "device"
    (device / "hwmon" / "hwmon0").mkdir(parents=True)
    (device / "vendor").write_text("0x1002")
    (device / "product_name").write_text("AMD Radeon RX 5600 XT")
    (device / "gpu_busy_percent").write_text("37")
    (device / "mem_info_vram_used").write_text("1000000000")
    (device / "mem_info_vram_total").write_text("6000000000")
    (device / "hwmon" / "hwmon0" / "temp1_input").write_text("55000")
    (device / "hwmon" / "hwmon0" / "power1_average").write_text("75000000")


def test_amd_sysfs_parsed(monkeypatch, tmp_path):
    monkeypatch.setattr(gpu_mod.shutil, "which", lambda name: None)
    _make_amd_card(tmp_path)
    gpus = GpuCollector(drm_base=str(tmp_path), refresh_seconds=1).collect()
    assert len(gpus) == 1
    gpu = gpus[0]
    assert gpu.vendor == "amd"
    assert gpu.model == "AMD Radeon RX 5600 XT"
    assert gpu.utilization_percent == 37.0
    assert gpu.temperature_celsius == 55.0
    assert gpu.memory_used_bytes == 1_000_000_000
    assert gpu.memory_total_bytes == 6_000_000_000
    assert gpu.power_watts == 75.0


def test_unmeasurable_intel_card_omitted(monkeypatch, tmp_path):
    monkeypatch.setattr(gpu_mod.shutil, "which", lambda name: None)
    device = tmp_path / "card0" / "device"
    device.mkdir(parents=True)
    (device / "vendor").write_text("0x8086")  # Intel, but nothing readable
    gpus = GpuCollector(drm_base=str(tmp_path)).collect()
    assert gpus == []
