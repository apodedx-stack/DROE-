"""Honest hardware resource discovery (CPU, RAM, disk, GPU, VRAM).

Explicitly distinguishes:
- `no_gpu_present`: no NVIDIA GPU device/tooling found on this host
- `gpu_detection_failed`: GPU tooling/query exists but returned an error or timeout
- `gpu_detected`: real GPU name and VRAM measured from hardware query
"""

from __future__ import annotations

import os
import shutil
import subprocess
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Callable, Literal

GpuProbeStatus = Literal["gpu_detected", "no_gpu_present", "gpu_detection_failed"]


@dataclass(frozen=True)
class GpuInfo:
    index: int
    name: str
    total_vram_gb: float
    free_vram_gb: float


@dataclass(frozen=True)
class HardwareSnapshot:
    cpu_count: int
    total_ram_gb: float | None
    available_ram_gb: float | None
    disk_free_gb: float | None
    gpu_status: GpuProbeStatus
    gpu_model: str | None
    total_vram_gb: float | None
    available_vram_gb: float | None
    gpu_error: str | None
    gpus: tuple[GpuInfo, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        payload = asdict(self)
        payload["gpus"] = [asdict(g) for g in self.gpus]
        return payload


def _read_linux_meminfo() -> tuple[float | None, float | None]:
    meminfo = Path("/proc/meminfo")
    if not meminfo.exists():
        return None, None
    total_kb: int | None = None
    avail_kb: int | None = None
    try:
        for line in meminfo.read_text(encoding="utf-8", errors="ignore").splitlines():
            if line.startswith("MemTotal:"):
                total_kb = int(line.split()[1])
            elif line.startswith("MemAvailable:"):
                avail_kb = int(line.split()[1])
    except (OSError, ValueError, IndexError):
        return None, None
    total_gb = round(total_kb / (1024 * 1024), 2) if total_kb is not None else None
    avail_gb = round(avail_kb / (1024 * 1024), 2) if avail_kb is not None else None
    return total_gb, avail_gb


def _read_disk_free_gb(data_dir: Path) -> float | None:
    try:
        target = data_dir if data_dir.exists() else data_dir.parent
        usage = shutil.disk_usage(target)
        return round(usage.free / (1024**3), 2)
    except OSError:
        return None


def _parse_nvidia_smi_output(stdout: str) -> list[GpuInfo]:
    gpus: list[GpuInfo] = []
    for idx, line in enumerate(stdout.strip().splitlines()):
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 3:
            continue
        name = parts[0]
        try:
            total_mib = float(parts[1])
            free_mib = float(parts[2])
        except ValueError:
            continue
        if total_mib <= 0:
            continue
        gpus.append(
            GpuInfo(
                index=idx,
                name=name,
                total_vram_gb=round(total_mib / 1024.0, 2),
                free_vram_gb=round(max(0.0, free_mib) / 1024.0, 2),
            )
        )
    return gpus


def probe_gpu_via_nvidia_smi(
    *,
    which_fn: Callable[[str], str | None] = shutil.which,
    run_fn: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
) -> tuple[GpuProbeStatus, tuple[GpuInfo, ...], str | None]:
    """Probes NVIDIA GPU using nvidia-smi without assuming a GPU is installed."""
    binary = which_fn("nvidia-smi")
    if not binary:
        # Check if NVIDIA device node exists despite missing CLI -> detection failure
        if Path("/dev/nvidia0").exists():
            return (
                "gpu_detection_failed",
                (),
                "GPU device node /dev/nvidia0 exists but nvidia-smi is missing.",
            )
        return ("no_gpu_present", (), None)

    try:
        proc = run_fn(
            [
                binary,
                "--query-gpu=name,memory.total,memory.free",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return ("gpu_detection_failed", (), "nvidia-smi timed out after 5 seconds.")
    except OSError as exc:
        return ("gpu_detection_failed", (), f"Failed to execute nvidia-smi: {exc}")

    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or "").strip()[:300]
        return (
            "gpu_detection_failed",
            (),
            f"nvidia-smi exited with code {proc.returncode}: {err or 'unknown error'}",
        )

    gpus = _parse_nvidia_smi_output(proc.stdout or "")
    if not gpus:
        return ("no_gpu_present", (), None)
    return ("gpu_detected", tuple(gpus), None)


def discover_hardware(
    data_dir: Path,
    *,
    gpu_probe_fn: Callable[[], tuple[GpuProbeStatus, tuple[GpuInfo, ...], str | None]] | None = None,
) -> HardwareSnapshot:
    """Collects actual CPU, RAM, disk, and GPU metrics from the current host."""
    cpu_count = os.cpu_count() or 1
    total_ram_gb, available_ram_gb = _read_linux_meminfo()
    disk_free_gb = _read_disk_free_gb(data_dir)

    probe_fn = gpu_probe_fn or probe_gpu_via_nvidia_smi
    gpu_status, gpus, gpu_error = probe_fn()

    if gpu_status == "gpu_detected" and gpus:
        best = max(gpus, key=lambda g: g.free_vram_gb)
        gpu_model: str | None = best.name
        total_vram_gb: float | None = round(sum(g.total_vram_gb for g in gpus), 2)
        available_vram_gb: float | None = round(best.free_vram_gb, 2)
    else:
        gpu_model = None
        total_vram_gb = None
        available_vram_gb = None

    return HardwareSnapshot(
        cpu_count=cpu_count,
        total_ram_gb=total_ram_gb,
        available_ram_gb=available_ram_gb,
        disk_free_gb=disk_free_gb,
        gpu_status=gpu_status,
        gpu_model=gpu_model,
        total_vram_gb=total_vram_gb,
        available_vram_gb=available_vram_gb,
        gpu_error=gpu_error,
        gpus=gpus,
    )
