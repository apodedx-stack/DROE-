"""Extensible training backend contracts."""

from __future__ import annotations

from .base import (
    BackendError,
    CheckpointManifest,
    TrainingBackend,
    TrainingRunResult,
    load_checkpoint_manifest,
    save_checkpoint_manifest,
)
from .media_ports import AudioTrainingPort, ImageTrainingPort, VideoTrainingPort
from .text_hf import TextHuggingFaceBackend

__all__ = [
    "AudioTrainingPort",
    "BackendError",
    "CheckpointManifest",
    "ImageTrainingPort",
    "TextHuggingFaceBackend",
    "TrainingBackend",
    "TrainingRunResult",
    "VideoTrainingPort",
    "load_checkpoint_manifest",
    "save_checkpoint_manifest",
]
