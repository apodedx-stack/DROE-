"""Resource scheduler, hyperparameter auto-tuner, and OOM recovery planner.

Refuses jobs exceeding real hardware capacity, tracks active allocations, and
releases resources cleanly on completion, failure, or cancellation.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass, field
from typing import Any

from .resources import HardwareSnapshot


@dataclass
class ScheduledAllocation:
    job_id: str
    reserved_vram_gb: float
    reserved_ram_gb: float
    tuned_hyperparams: dict[str, Any]
    adjustments: list[str] = field(default_factory=list)


class ResourceRejectedError(Exception):
    """Raised when a job cannot fit safely within actual available resources."""

    def __init__(self, code: str, message_ar: str, message_en: str) -> None:
        super().__init__(message_en)
        self.code = code
        self.message_ar = message_ar
        self.message_en = message_en


def estimate_required_vram_gb(
    *,
    method: str,
    parameter_count_b: float | None,
    hyperparams: dict[str, Any],
) -> float:
    """Conservative VRAM estimate for text training jobs."""
    params_b = float(parameter_count_b) if parameter_count_b and parameter_count_b > 0 else 3.0
    precision = str(hyperparams.get("precision", "nf4")).lower()
    batch_size = max(1, int(hyperparams.get("batchSize", 1)))
    max_seq_len = max(128, int(hyperparams.get("maxSeqLen", 1024)))
    grad_ckpt = bool(hyperparams.get("gradientCheckpointing", True))

    if method == "full_finetune":
        base_factor = 14.0 if precision in {"bf16", "fp16"} else 16.0
    elif method == "lora":
        base_factor = 2.6 if precision in {"bf16", "fp16"} else 3.0
    elif method == "qlora":
        base_factor = 0.85
    else:
        base_factor = 2.0

    activation_gb = (0.65 if grad_ckpt else 1.8) * batch_size * (max_seq_len / 1024.0)
    overhead_gb = 1.5
    return round(params_b * base_factor + activation_gb + overhead_gb, 2)


def estimate_required_ram_gb(parameter_count_b: float | None) -> float:
    params_b = float(parameter_count_b) if parameter_count_b and parameter_count_b > 0 else 3.0
    return round(max(2.0, params_b * 1.4 + 2.0), 2)


def plan_oom_retry(
    hyperparams: dict[str, Any],
    *,
    attempt: int,
    max_retries: int,
) -> tuple[dict[str, Any] | None, str]:
    """Computes progressive OOM memory-reduction steps or stops cleanly."""
    if attempt >= max_retries:
        return None, "Reached maximum OOM retry limit; stopping job cleanly to prevent crash loop."

    tuned = dict(hyperparams)
    batch_size = max(1, int(tuned.get("batchSize", 1)))
    grad_accum = max(1, int(tuned.get("gradientAccumulationSteps", 1)))
    precision = str(tuned.get("precision", "bf16")).lower()
    max_seq_len = max(128, int(tuned.get("maxSeqLen", 1024)))
    grad_ckpt = bool(tuned.get("gradientCheckpointing", False))

    if not grad_ckpt:
        tuned["gradientCheckpointing"] = True
        return tuned, "OOM recovery: enabled gradientCheckpointing."
    if batch_size > 1:
        new_batch = max(1, batch_size // 2)
        tuned["batchSize"] = new_batch
        tuned["gradientAccumulationSteps"] = min(128, grad_accum * max(1, batch_size // new_batch))
        return tuned, f"OOM recovery: reduced batchSize {batch_size} -> {new_batch} and raised gradAccum."
    if precision != "nf4":
        tuned["precision"] = "nf4"
        return tuned, f"OOM recovery: switched precision {precision} -> nf4."
    if max_seq_len > 512:
        new_seq = max(512, max_seq_len // 2)
        tuned["maxSeqLen"] = new_seq
        return tuned, f"OOM recovery: reduced maxSeqLen {max_seq_len} -> {new_seq}."

    return None, "No further safe OOM reductions remain; aborting job cleanly."


class ResourceScheduler:
    """Thread-safe resource admission & reservation controller."""

    def __init__(
        self,
        *,
        vram_safety_ratio: float = 0.90,
        ram_safety_ratio: float = 0.85,
        max_concurrent_jobs: int = 1,
    ) -> None:
        self._vram_safety_ratio = vram_safety_ratio
        self._ram_safety_ratio = ram_safety_ratio
        self._max_concurrent_jobs = max(1, max_concurrent_jobs)
        self._lock = threading.Lock()
        self._allocations: dict[str, ScheduledAllocation] = {}

    @property
    def active_job_count(self) -> int:
        with self._lock:
            return len(self._allocations)

    def snapshot_allocations(self) -> dict[str, float]:
        with self._lock:
            return {
                "activeJobs": float(len(self._allocations)),
                "reservedVramGb": round(sum(a.reserved_vram_gb for a in self._allocations.values()), 2),
                "reservedRamGb": round(sum(a.reserved_ram_gb for a in self._allocations.values()), 2),
            }

    def try_allocate(
        self,
        *,
        job_id: str,
        method: str,
        hyperparams: dict[str, Any],
        hardware: HardwareSnapshot,
        parameter_count_b: float | None = None,
        allow_cpu_execution: bool = False,
    ) -> ScheduledAllocation:
        """Admits and reserves resources or raises ResourceRejectedError honestly."""
        with self._lock:
            if job_id in self._allocations:
                return self._allocations[job_id]

            if len(self._allocations) >= self._max_concurrent_jobs:
                raise ResourceRejectedError(
                    "WORKER_BUSY",
                    "العامل مشغول حالياً بمهمة تدريب نشطة أخرى.",
                    "Worker reached max_concurrent_jobs limit.",
                )

            tuned = dict(hyperparams)
            adjustments: list[str] = []

            if hardware.gpu_status == "gpu_detection_failed":
                raise ResourceRejectedError(
                    "GPU_DETECTION_FAILED",
                    f"فشل اكتشاف موارد GPU على العامل: {hardware.gpu_error or 'خطأ غير معروف'}",
                    f"GPU detection failed on worker: {hardware.gpu_error or 'unknown error'}",
                )

            reserved_vram = 0.0
            if hardware.gpu_status == "no_gpu_present":
                if not allow_cpu_execution:
                    raise ResourceRejectedError(
                        "NO_GPU_AVAILABLE",
                        "لا يوجد معالج رسوميات GPU متاح على هذا العامل لتنفيذ التدريب الفعلي.",
                        "No GPU detected on this worker; refusing real training job.",
                    )
            else:
                avail_vram = hardware.available_vram_gb or 0.0
                already_reserved_vram = sum(a.reserved_vram_gb for a in self._allocations.values())
                safety_cap = round(max(0.0, (avail_vram - already_reserved_vram) * self._vram_safety_ratio), 2)

                est = estimate_required_vram_gb(
                    method=method,
                    parameter_count_b=parameter_count_b,
                    hyperparams=tuned,
                )

                # Safe auto-tuning before rejecting
                if est > safety_cap and not bool(tuned.get("gradientCheckpointing", False)):
                    tuned["gradientCheckpointing"] = True
                    adjustments.append("enabled gradientCheckpointing")
                    est = estimate_required_vram_gb(
                        method=method,
                        parameter_count_b=parameter_count_b,
                        hyperparams=tuned,
                    )

                while est > safety_cap and int(tuned.get("batchSize", 1)) > 1:
                    old_b = int(tuned["batchSize"])
                    new_b = max(1, old_b // 2)
                    tuned["batchSize"] = new_b
                    tuned["gradientAccumulationSteps"] = min(
                        128, max(1, int(tuned.get("gradientAccumulationSteps", 1))) * (old_b // new_b)
                    )
                    adjustments.append(f"batchSize {old_b}->{new_b}")
                    est = estimate_required_vram_gb(
                        method=method,
                        parameter_count_b=parameter_count_b,
                        hyperparams=tuned,
                    )

                if est > safety_cap and method == "qlora" and str(tuned.get("precision", "")).lower() != "nf4":
                    tuned["precision"] = "nf4"
                    adjustments.append("precision->nf4")
                    est = estimate_required_vram_gb(
                        method=method,
                        parameter_count_b=parameter_count_b,
                        hyperparams=tuned,
                    )

                if est > safety_cap:
                    raise ResourceRejectedError(
                        "INSUFFICIENT_VRAM",
                        f"ذاكرة VRAM غير كافية: المطلوب التقديري {est:.1f}GB يتجاوز الحد الآمن {safety_cap:.1f}GB.",
                        f"Insufficient VRAM: estimated {est:.1f}GB exceeds safety cap {safety_cap:.1f}GB.",
                    )
                reserved_vram = est

            reserved_ram = estimate_required_ram_gb(parameter_count_b)
            if hardware.available_ram_gb is not None:
                already_reserved_ram = sum(a.reserved_ram_gb for a in self._allocations.values())
                ram_cap = round(max(0.0, (hardware.available_ram_gb - already_reserved_ram) * self._ram_safety_ratio), 2)
                if reserved_ram > ram_cap:
                    raise ResourceRejectedError(
                        "INSUFFICIENT_RAM",
                        f"ذاكرة RAM غير كافية: المطلوب التقديري {reserved_ram:.1f}GB يتجاوز الحد الآمن {ram_cap:.1f}GB.",
                        f"Insufficient RAM: estimated {reserved_ram:.1f}GB exceeds safety cap {ram_cap:.1f}GB.",
                    )

            alloc = ScheduledAllocation(
                job_id=job_id,
                reserved_vram_gb=reserved_vram,
                reserved_ram_gb=reserved_ram,
                tuned_hyperparams=tuned,
                adjustments=adjustments,
            )
            self._allocations[job_id] = alloc
            return alloc

    def release(self, job_id: str) -> None:
        with self._lock:
            self._allocations.pop(job_id, None)
