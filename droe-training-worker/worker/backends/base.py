"""Base contract for pluggable modality training backends + full checkpoint manifests.

Checkpoint manifest tracks & SHA-256-verifies ALL resumable state files:
- Model/adapter weights
- Optimizer state
- Scheduler state
- RNG state (Python / PyTorch CPU / CUDA)
- Dataloader cursor, global step, epoch, loss, and exact training hyperparams
"""

from __future__ import annotations

import json
import os
import threading
import time
from abc import ABC, abstractmethod
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Callable

from ..security import SecurityError, assert_safe_sha256, resolve_safe_path
from ..storage import verify_file_sha256


class BackendError(Exception):
    def __init__(
        self,
        code: str,
        message_ar: str,
        message_en: str,
        *,
        is_oom: bool = False,
        retryable: bool = False,
    ) -> None:
        super().__init__(message_en)
        self.code = code
        self.message_ar = message_ar
        self.message_en = message_en
        self.is_oom = is_oom
        self.retryable = retryable


@dataclass(frozen=True)
class CheckpointManifest:
    job_id: str
    step: int
    epoch: float
    loss: float | None
    dataloader_cursor: int
    method: str
    base_model_id: str
    base_model_revision: str
    weights_file: str
    weights_sha256: str
    optimizer_state_file: str | None
    scheduler_state_file: str | None
    rng_state_file: str | None
    hyperparams: dict[str, Any]
    saved_at_ms: int
    optimizer_state_sha256: str | None = None
    scheduler_state_sha256: str | None = None
    rng_state_sha256: str | None = None
    dataset_sha256: str | None = None


@dataclass(frozen=True)
class TrainingRunResult:
    artifact_path: Path
    artifact_sha256: str
    artifact_size_bytes: int
    final_step: int
    final_loss: float | None
    checkpoint_uri: str | None = None
    optimizer_state_uri: str | None = None
    scheduler_state_uri: str | None = None
    dataloader_cursor: int = 0
    metadata_path: Path | None = None


def save_checkpoint_manifest(
    checkpoint_dir: Path,
    manifest: CheckpointManifest,
) -> Path:
    """Writes a durable checkpoint manifest atomically."""
    checkpoint_dir.mkdir(parents=True, exist_ok=True)
    target = checkpoint_dir / "checkpoint_manifest.json"
    tmp = checkpoint_dir / f".checkpoint_manifest.tmp-{os.getpid()}-{threading.get_ident()}"
    with tmp.open("w", encoding="utf-8") as fh:
        json.dump(asdict(manifest), fh, ensure_ascii=False, indent=2)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, target)
    return target


def _verify_sidecar(
    checkpoint_dir: Path,
    filename: str | None,
    expected_sha256: str | None,
    label: str,
) -> str | None:
    if filename is None:
        return None
    clean_name = str(filename).strip()
    if not clean_name:
        return None
    file_path = resolve_safe_path(checkpoint_dir, clean_name)
    if not file_path.exists():
        raise BackendError(
            f"CHECKPOINT_{label.upper()}_MISSING",
            f"ملف حالة {label} غير موجود في نقطة الحفظ.",
            f"Checkpoint {label} file '{clean_name}' is missing.",
        )
    if expected_sha256:
        verified_sha = assert_safe_sha256(expected_sha256, f"{label}_sha256")
        try:
            verify_file_sha256(file_path, verified_sha)
        except SecurityError as exc:
            raise BackendError(
                f"CHECKPOINT_{label.upper()}_INTEGRITY_FAILED",
                f"فشل التحقق من بصمة SHA-256 لملف {label}.",
                exc.message,
            ) from exc
        return verified_sha
    return None


def load_checkpoint_manifest(checkpoint_dir: Path) -> CheckpointManifest:
    """Loads and SHA-256-verifies weights and every present checkpoint sidecar file."""
    manifest_path = checkpoint_dir / "checkpoint_manifest.json"
    if not manifest_path.exists():
        raise BackendError(
            "CHECKPOINT_MISSING",
            "ملف وصف نقطة الحفظ (checkpoint_manifest.json) غير موجود.",
            "Checkpoint manifest is missing.",
        )
    try:
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise BackendError(
            "CHECKPOINT_CORRUPT",
            "تعذر قراءة ملف نقطة الحفظ.",
            f"Failed to parse checkpoint manifest: {exc}",
        ) from exc

    weights_file = str(raw.get("weights_file", "")).strip()
    weights_sha = assert_safe_sha256(str(raw.get("weights_sha256", "")), "weights_sha256")
    weights_path = resolve_safe_path(checkpoint_dir, weights_file)
    if not weights_path.exists():
        raise BackendError(
            "CHECKPOINT_WEIGHTS_MISSING",
            "ملف أوزان نقطة الحفظ غير موجود.",
            "Checkpoint weights file is missing.",
        )
    try:
        verify_file_sha256(weights_path, weights_sha)
    except SecurityError as exc:
        raise BackendError(
            "CHECKPOINT_INTEGRITY_FAILED",
            "فشل التحقق من بصمة SHA-256 لأوزان نقطة الحفظ.",
            exc.message,
        ) from exc

    opt_sha = _verify_sidecar(
        checkpoint_dir,
        raw.get("optimizer_state_file"),
        raw.get("optimizer_state_sha256"),
        "optimizer",
    )
    sched_sha = _verify_sidecar(
        checkpoint_dir,
        raw.get("scheduler_state_file"),
        raw.get("scheduler_state_sha256"),
        "scheduler",
    )
    rng_sha = _verify_sidecar(
        checkpoint_dir,
        raw.get("rng_state_file"),
        raw.get("rng_state_sha256"),
        "rng",
    )

    return CheckpointManifest(
        job_id=str(raw["job_id"]),
        step=int(raw["step"]),
        epoch=float(raw.get("epoch", 0.0)),
        loss=float(raw["loss"]) if raw.get("loss") is not None else None,
        dataloader_cursor=int(raw.get("dataloader_cursor", 0)),
        method=str(raw["method"]),
        base_model_id=str(raw["base_model_id"]),
        base_model_revision=str(raw["base_model_revision"]),
        weights_file=weights_file,
        weights_sha256=weights_sha,
        optimizer_state_file=raw.get("optimizer_state_file"),
        scheduler_state_file=raw.get("scheduler_state_file"),
        rng_state_file=raw.get("rng_state_file"),
        hyperparams=dict(raw.get("hyperparams", {})),
        saved_at_ms=int(raw.get("saved_at_ms", int(time.time() * 1000))),
        optimizer_state_sha256=opt_sha,
        scheduler_state_sha256=sched_sha,
        rng_state_sha256=rng_sha,
        dataset_sha256=raw.get("dataset_sha256"),
    )


ProgressCallback = Callable[[dict[str, Any], str | None], None]


class TrainingBackend(ABC):
    modality: str
    supported_methods: tuple[str, ...]

    @abstractmethod
    def is_runtime_available(self) -> tuple[bool, str | None]:
        """Returns (available, reason_if_unavailable) without faking readiness."""

    @abstractmethod
    def run_job(
        self,
        *,
        spec: dict[str, Any],
        hyperparams: dict[str, Any],
        dataset_path: Path | None,
        work_dir: Path,
        resume_checkpoint_dir: Path | None,
        cancel_event: threading.Event,
        on_progress: ProgressCallback,
    ) -> TrainingRunResult:
        """Executes a structured training job or raises BackendError."""
