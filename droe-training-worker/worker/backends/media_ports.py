"""Independent training port contracts for image, audio, and video modalities.

These ports intentionally report `available = False` until a real GPU backend
is implemented and tested on real hardware. Zero mock outputs or fake claims.
"""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Any

from .base import BackendError, ProgressCallback, TrainingBackend, TrainingRunResult


class _UnimplementedMediaPort(TrainingBackend):
    def __init__(self, modality: str, supported_methods: tuple[str, ...], reason_ar: str) -> None:
        self.modality = modality
        self.supported_methods = supported_methods
        self._reason_ar = reason_ar

    def is_runtime_available(self) -> tuple[bool, str | None]:
        return (
            False,
            f"No real {self.modality} training backend is installed or verified on real hardware yet.",
        )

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
        raise BackendError(
            "MODALITY_BACKEND_NOT_READY",
            self._reason_ar,
            f"Training backend for modality '{self.modality}' is not implemented yet.",
        )


class ImageTrainingPort(_UnimplementedMediaPort):
    def __init__(self) -> None:
        super().__init__(
            "image",
            ("lora", "full_finetune"),
            "منفذ تدريب نماذج الصور جاهز كعقد معماري فقط، ولم يُفعَّل محرك تدريب فعلي للصور بعد.",
        )


class AudioTrainingPort(_UnimplementedMediaPort):
    def __init__(self) -> None:
        super().__init__(
            "audio",
            ("tts_adapt", "whisper_lora", "full_finetune"),
            "منفذ تدريب نماذج الصوت جاهز كعقد معماري فقط، ولم يُفعَّل محرك تدريب فعلي للصوت بعد.",
        )


class VideoTrainingPort(_UnimplementedMediaPort):
    def __init__(self) -> None:
        super().__init__(
            "video",
            ("lora", "full_finetune"),
            "منفذ تدريب نماذج الفيديو جاهز كعقد معماري فقط، ولم يُفعَّل محرك تدريب فعلي للفيديو بعد.",
        )
