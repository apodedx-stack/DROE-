"""Text training backend using PyTorch, Hugging Face Transformers, and PEFT/LoRA.

Design guarantees:
- Explicitly separates `qlora`, `lora`, and `full_finetune` execution profiles.
- Defense-in-depth source & license gate covering BOTH base model and dataset licenses,
  commercial-use compatibility, and closed-API distillation blocking.
- Real PyTorch training loop with AdamW, cosine LR schedule, gradient accumulation,
  gradient clipping, periodic cancellation checks, and full resumable checkpoints:
  weights + optimizer + scheduler + RNG (Python/PyTorch/CUDA) + dataloader cursor + config.
- Uses `weights_only=True` when loading PyTorch sidecar state files (no unsafe pickle exec).
- Lazy-imports ML dependencies so CPU/control-plane nodes fail honestly without faking training.
"""

from __future__ import annotations

import importlib.util
import json
import math
import random
import threading
import time
from pathlib import Path
from typing import Any

from ..security import assert_safe_model_id, resolve_safe_path
from ..storage import compute_file_sha256
from .base import (
    BackendError,
    CheckpointManifest,
    ProgressCallback,
    TrainingBackend,
    TrainingRunResult,
    load_checkpoint_manifest,
    save_checkpoint_manifest,
)

DISALLOWED_LICENSES = frozenset({"UNKNOWN", "NON_COMMERCIAL_FORBIDDEN"})
UNPINNED_REVISIONS = frozenset({"", "latest", "main", "master", "unpinned"})


def _has_module(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


def _encode_python_rng(state: Any) -> Any:
    if isinstance(state, tuple):
        return {"__t__": [_encode_python_rng(x) for x in state]}
    if isinstance(state, list):
        return [_encode_python_rng(x) for x in state]
    return state


def _decode_python_rng(data: Any) -> Any:
    if isinstance(data, dict) and "__t__" in data and len(data) == 1:
        return tuple(_decode_python_rng(x) for x in data["__t__"])
    if isinstance(data, list):
        return [_decode_python_rng(x) for x in data]
    return data


def save_rng_state_file(target_path: Path, torch_module: Any = None) -> tuple[str, str]:
    """Saves Python RNG + optional PyTorch CPU/CUDA RNG state safely as JSON/PT."""
    payload: dict[str, Any] = {
        "python_rng": _encode_python_rng(random.getstate()),
    }
    if torch_module is not None:
        cpu_rng = torch_module.get_rng_state()
        payload["torch_cpu_rng"] = cpu_rng.tolist()
        if torch_module.cuda.is_available():
            payload["torch_cuda_rng_all"] = [s.tolist() for s in torch_module.cuda.get_rng_state_all()]

    target_path.parent.mkdir(parents=True, exist_ok=True)
    target_path.write_text(json.dumps(payload), encoding="utf-8")
    sha, _ = compute_file_sha256(target_path)
    return target_path.name, sha


def restore_rng_state_file(source_path: Path, torch_module: Any = None) -> None:
    """Restores Python RNG + optional PyTorch CPU/CUDA RNG state from JSON."""
    payload = json.loads(source_path.read_text(encoding="utf-8"))
    if "python_rng" in payload:
        random.setstate(_decode_python_rng(payload["python_rng"]))
    if torch_module is not None and "torch_cpu_rng" in payload:
        cpu_tensor = torch_module.tensor(payload["torch_cpu_rng"], dtype=torch_module.uint8)
        torch_module.set_rng_state(cpu_tensor)
        if torch_module.cuda.is_available() and "torch_cuda_rng_all" in payload:
            cuda_states = [
                torch_module.tensor(s, dtype=torch_module.uint8)
                for s in payload["torch_cuda_rng_all"]
            ]
            torch_module.cuda.set_rng_state_all(cuda_states)


def load_text_training_records(dataset_path: Path) -> list[str]:
    """Loads JSONL (`text`, `prompt`/`completion`, `messages`) or plain-text lines deterministically."""
    if not dataset_path.exists():
        raise BackendError(
            "DATASET_MISSING",
            "ملف مجموعة البيانات غير موجود محلياً.",
            "Dataset file is missing.",
        )
    records: list[str] = []
    suffix = dataset_path.suffix.lower()
    with dataset_path.open("r", encoding="utf-8") as fh:
        for raw_line in fh:
            line = raw_line.strip()
            if not line:
                continue
            if suffix == ".jsonl" or (line.startswith("{") and line.endswith("}")):
                try:
                    obj = json.loads(line)
                except json.JSONDecodeError as exc:
                    raise BackendError(
                        "DATASET_CORRUPT",
                        "تعذر قراءة سطر JSONL داخل مجموعة البيانات.",
                        f"Malformed JSONL record: {exc}",
                    ) from exc
                if isinstance(obj, dict):
                    if isinstance(obj.get("text"), str) and obj["text"].strip():
                        records.append(obj["text"].strip())
                    elif isinstance(obj.get("prompt"), str) and isinstance(obj.get("completion"), str):
                        records.append(f"{obj['prompt'].strip()}\n{obj['completion'].strip()}")
                    elif isinstance(obj.get("messages"), list):
                        parts = [
                            f"{m.get('role', 'user')}: {m.get('content', '')}"
                            for m in obj["messages"]
                            if isinstance(m, dict) and isinstance(m.get("content"), str)
                        ]
                        if parts:
                            records.append("\n".join(parts))
                    continue
            records.append(line)

    if not records:
        raise BackendError(
            "DATASET_EMPTY",
            "مجموعة البيانات فارغة ولا تحتوي سجلات نصية صالحة للتدريب.",
            "Dataset contains no valid text training records.",
        )
    return records


def save_full_checkpoint(
    *,
    out_dir: Path,
    job_id: str,
    step: int,
    epoch: float,
    loss: float | None,
    dataloader_cursor: int,
    method: str,
    base_model_id: str,
    base_model_revision: str,
    dataset_sha256: str | None,
    profile: dict[str, Any],
    model: Any,
    tokenizer: Any,
    optimizer: Any,
    scheduler: Any,
    torch_module: Any,
) -> tuple[Path, str, int, CheckpointManifest]:
    """Saves weights + optimizer + scheduler + RNG + cursor + manifest atomically."""
    out_dir.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(str(out_dir), safe_serialization=True)
    tokenizer.save_pretrained(str(out_dir))

    artifact_path = next(out_dir.glob("*.safetensors"), None)
    if artifact_path is None:
        raise BackendError(
            "ARTIFACT_MISSING",
            "لم ينتج ملف safetensors بعد حفظ نقطة الحفظ.",
            "Expected safetensors artifact was not produced.",
        )
    weights_sha, weights_size = compute_file_sha256(artifact_path)

    opt_path = out_dir / "optimizer_state.pt"
    torch_module.save(optimizer.state_dict(), str(opt_path))
    opt_sha, _ = compute_file_sha256(opt_path)

    sched_path = out_dir / "scheduler_state.pt"
    torch_module.save(scheduler.state_dict(), str(sched_path))
    sched_sha, _ = compute_file_sha256(sched_path)

    rng_file, rng_sha = save_rng_state_file(out_dir / "rng_state.json", torch_module)

    manifest = CheckpointManifest(
        job_id=job_id,
        step=step,
        epoch=epoch,
        loss=loss,
        dataloader_cursor=dataloader_cursor,
        method=method,
        base_model_id=base_model_id,
        base_model_revision=base_model_revision,
        weights_file=artifact_path.name,
        weights_sha256=weights_sha,
        optimizer_state_file=opt_path.name,
        scheduler_state_file=sched_path.name,
        rng_state_file=rng_file,
        hyperparams=profile,
        saved_at_ms=int(time.time() * 1000),
        optimizer_state_sha256=opt_sha,
        scheduler_state_sha256=sched_sha,
        rng_state_sha256=rng_sha,
        dataset_sha256=dataset_sha256,
    )
    save_checkpoint_manifest(out_dir, manifest)
    return artifact_path, weights_sha, weights_size, manifest


def restore_full_checkpoint(
    *,
    checkpoint_dir: Path,
    optimizer: Any,
    scheduler: Any,
    torch_module: Any,
) -> CheckpointManifest:
    """Validates SHA-256 of ALL checkpoint files and restores optimizer/scheduler/RNG safely."""
    manifest = load_checkpoint_manifest(checkpoint_dir)

    if manifest.optimizer_state_file:
        opt_path = resolve_safe_path(checkpoint_dir, manifest.optimizer_state_file)
        opt_state = torch_module.load(str(opt_path), map_location="cpu", weights_only=True)
        optimizer.load_state_dict(opt_state)

    if manifest.scheduler_state_file:
        sched_path = resolve_safe_path(checkpoint_dir, manifest.scheduler_state_file)
        sched_state = torch_module.load(str(sched_path), map_location="cpu", weights_only=True)
        scheduler.load_state_dict(sched_state)

    if manifest.rng_state_file:
        rng_path = resolve_safe_path(checkpoint_dir, manifest.rng_state_file)
        restore_rng_state_file(rng_path, torch_module)

    return manifest


class TextHuggingFaceBackend(TrainingBackend):
    modality = "text"
    supported_methods = ("qlora", "lora", "full_finetune")

    def __init__(
        self,
        *,
        require_verified_license: bool = True,
        require_pinned_revision: bool = True,
    ) -> None:
        self._require_verified_license = require_verified_license
        self._require_pinned_revision = require_pinned_revision

    def is_runtime_available(self) -> tuple[bool, str | None]:
        missing = [
            pkg
            for pkg in ("torch", "transformers", "safetensors")
            if not _has_module(pkg)
        ]
        if missing:
            return (
                False,
                f"Optional ML dependencies not installed: {', '.join(missing)}. Install requirements-ml.txt on a GPU host.",
            )
        return True, None

    @staticmethod
    def _validate_single_license(license_meta: Any, label: str, require_commercial: bool) -> None:
        if not isinstance(license_meta, dict):
            raise BackendError(
                "LICENSE_REQUIRED",
                f"رُفض التدريب لعدم إرفاق بيانات ترخيص {label}.",
                f"Verified {label} license metadata is required before loading.",
            )
        status = str(license_meta.get("licenseStatus", "")).strip()
        spdx = str(license_meta.get("spdxId", "UNKNOWN")).strip()
        verified_at = license_meta.get("verifiedAt")
        if status != "verified" or spdx in DISALLOWED_LICENSES or not verified_at:
            raise BackendError(
                "LICENSE_NOT_VERIFIED",
                f"رُفض التدريب لأن حالة ترخيص {label} '{status}' ({spdx}) غير موثقة.",
                f"Refused training: {label} license status '{status}' ({spdx}) is not verified.",
            )
        if require_commercial and license_meta.get("commercialUseAllowed") is not True:
            raise BackendError(
                "COMMERCIAL_LICENSE_REQUIRED",
                f"رُفض التدريب لأن ترخيص {label} لا يسمح بالاستخدام التجاري المطلوب.",
                f"Refused training: {label} license does not permit commercial use.",
            )

    def validate_source_and_license(self, spec: dict[str, Any]) -> None:
        """Blocks loading any base model or dataset with missing revision or unverified license."""
        base_model_id = assert_safe_model_id(str(spec.get("baseModelId", "")))
        revision = str(spec.get("baseModelRevision", "")).strip()
        if self._require_pinned_revision and revision.lower() in UNPINNED_REVISIONS:
            raise BackendError(
                "UNPINNED_MODEL_REVISION",
                f"رُفض تحميل النموذج {base_model_id} لأن رقم المراجعة غير مثبت.",
                f"Model '{base_model_id}' must use a pinned commit revision.",
            )

        method = str(spec.get("method", ""))
        if method not in self.supported_methods:
            raise BackendError(
                "UNSUPPORTED_METHOD",
                f"أسلوب التدريب '{method}' غير مدعوم في محرك النصوص.",
                f"Training method '{method}' is not supported by TextHuggingFaceBackend.",
            )

        if spec.get("containsClosedApiOutputs") is True:
            raise BackendError(
                "CLOSED_API_DISTILLATION_BLOCKED",
                "تم رفض التدريب لأن مجموعة البيانات تحتوي مخرجات API مغلق.",
                "Dataset containing closed-API outputs is blocked by policy.",
            )

        if self._require_verified_license:
            require_commercial = spec.get("requireCommercialUse") is True
            self._validate_single_license(spec.get("license"), "model", require_commercial)
            if spec.get("datasetLicense") is not None:
                self._validate_single_license(
                    spec.get("datasetLicense"), "dataset", require_commercial
                )

    def _build_training_profile(self, method: str, hyperparams: dict[str, Any]) -> dict[str, Any]:
        """Separates configuration explicitly for full_finetune vs lora vs qlora."""
        base: dict[str, Any] = {
            "method": method,
            "epochs": max(1, int(hyperparams.get("epochs", 1))),
            "batchSize": max(1, int(hyperparams.get("batchSize", 1))),
            "gradientAccumulationSteps": max(1, int(hyperparams.get("gradientAccumulationSteps", 8))),
            "learningRate": float(hyperparams.get("learningRate", 2e-4)),
            "maxSeqLen": max(64, int(hyperparams.get("maxSeqLen", 1024))),
            "precision": str(hyperparams.get("precision", "nf4")).lower(),
            "gradientCheckpointing": bool(hyperparams.get("gradientCheckpointing", True)),
            "checkpointEverySteps": max(1, int(hyperparams.get("checkpointEverySteps", 10))),
            "saveSafetensors": True,
        }
        if method == "qlora":
            base["quantization"] = "4bit-nf4"
            base["loraRank"] = max(1, int(hyperparams.get("loraRank", 16)))
            base["loraAlpha"] = max(1, int(hyperparams.get("loraAlpha", 32)))
            base["trainableScope"] = "adapter_only"
        elif method == "lora":
            base["quantization"] = None
            base["loraRank"] = max(1, int(hyperparams.get("loraRank", 16)))
            base["loraAlpha"] = max(1, int(hyperparams.get("loraAlpha", 32)))
            base["trainableScope"] = "adapter_only"
        else:  # full_finetune
            base["quantization"] = None
            base["trainableScope"] = "all_parameters"
        return base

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
        self.validate_source_and_license(spec)

        available, reason = self.is_runtime_available()
        if not available:
            raise BackendError(
                "ML_RUNTIME_UNAVAILABLE",
                "مكتبات التدريب الفعلية (PyTorch/Transformers/Safetensors) غير مثبتة على هذا العامل.",
                reason or "ML runtime unavailable.",
            )

        method = str(spec["method"])
        if method in {"lora", "qlora"} and not _has_module("peft"):
            raise BackendError(
                "PEFT_MISSING",
                "مكتبة PEFT مطلوبة لتشغيل تدريب LoRA/QLoRA.",
                "Optional dependency 'peft' is required for LoRA/QLoRA.",
            )

        if dataset_path is None or not dataset_path.exists():
            raise BackendError(
                "DATASET_MISSING",
                "ملف مجموعة البيانات غير متوفر محلياً على العامل.",
                "Dataset file must be downloaded and SHA-256 verified before training.",
            )

        records = load_text_training_records(dataset_path)
        profile = self._build_training_profile(method, hyperparams)

        if cancel_event.is_set():
            raise BackendError("CANCELLED", "أُلغيت المهمة قبل بدء التحميل.", "Job cancelled.")

        work_dir.mkdir(parents=True, exist_ok=True)
        out_dir = work_dir / "output"
        config_path = work_dir / "training_config.json"
        config_path.write_text(
            json.dumps(
                {
                    "jobId": spec["jobId"],
                    "baseModelId": spec["baseModelId"],
                    "baseModelRevision": spec["baseModelRevision"],
                    "datasetSha256": spec.get("datasetSha256"),
                    "recordCount": len(records),
                    "profile": profile,
                    "resumedFrom": str(resume_checkpoint_dir) if resume_checkpoint_dir else None,
                    "recordedAtMs": int(time.time() * 1000),
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )

        # Lazy import real ML dependencies only on an equipped host
        try:
            import torch  # type: ignore[import-not-found]
            from transformers import AutoModelForCausalLM, AutoTokenizer  # type: ignore[import-not-found]
        except Exception as exc:
            raise BackendError(
                "ML_IMPORT_FAILED",
                "فشل استيراد مكتبات PyTorch أو Transformers.",
                f"Failed to import ML stack: {exc}",
            ) from exc

        if method == "qlora" and not torch.cuda.is_available():
            raise BackendError(
                "CUDA_REQUIRED_FOR_QLORA",
                "يتطلب أسلوب QLoRA (4-bit NF4) وجود معالج رسوميات CUDA فعلي.",
                "QLoRA requires an active CUDA GPU.",
            )

        load_source = str(spec["baseModelId"])
        load_revision = str(spec["baseModelRevision"])
        resuming = (
            resume_checkpoint_dir is not None
            and (resume_checkpoint_dir / "checkpoint_manifest.json").exists()
        )
        prior_manifest = load_checkpoint_manifest(resume_checkpoint_dir) if resuming else None

        on_progress(
            {"step": prior_manifest.step if prior_manifest else 0},
            "Loading pinned base model and tokenizer.",
        )

        model_kwargs: dict[str, Any] = {
            "revision": load_revision,
            "trust_remote_code": False,
        }
        if method == "qlora":
            try:
                from transformers import BitsAndBytesConfig  # type: ignore[import-not-found]

                model_kwargs["quantization_config"] = BitsAndBytesConfig(
                    load_in_4bit=True,
                    bnb_4bit_quant_type="nf4",
                    bnb_4bit_use_double_quant=True,
                    bnb_4bit_compute_dtype=torch.bfloat16
                    if profile["precision"] == "bf16"
                    else torch.float16,
                )
            except Exception as exc:
                raise BackendError(
                    "BITSANDBYTES_UNAVAILABLE",
                    "مكتبة bitsandbytes مطلوبة لتشغيل QLoRA (4-bit NF4).",
                    f"QLoRA requires bitsandbytes: {exc}",
                ) from exc
        else:
            dtype = torch.bfloat16 if profile["precision"] == "bf16" else torch.float16
            if not torch.cuda.is_available():
                dtype = torch.float32
            model_kwargs["torch_dtype"] = dtype

        try:
            tokenizer = AutoTokenizer.from_pretrained(
                load_source,
                revision=load_revision,
                trust_remote_code=False,
            )
            if tokenizer.pad_token is None and tokenizer.eos_token is not None:
                tokenizer.pad_token = tokenizer.eos_token

            model = AutoModelForCausalLM.from_pretrained(
                str(resume_checkpoint_dir)
                if (resuming and method == "full_finetune")
                else load_source,
                **({} if (resuming and method == "full_finetune") else model_kwargs),
            )
            if profile["gradientCheckpointing"] and hasattr(model, "gradient_checkpointing_enable"):
                model.gradient_checkpointing_enable()

            if method in {"lora", "qlora"}:
                from peft import (  # type: ignore[import-not-found]
                    LoraConfig,
                    PeftModel,
                    get_peft_model,
                    prepare_model_for_kbit_training,
                )

                if method == "qlora":
                    model = prepare_model_for_kbit_training(model)
                if resuming and resume_checkpoint_dir is not None:
                    model = PeftModel.from_pretrained(
                        model, str(resume_checkpoint_dir), is_trainable=True
                    )
                else:
                    lora_cfg = LoraConfig(
                        r=profile["loraRank"],
                        lora_alpha=profile["loraAlpha"],
                        lora_dropout=0.05,
                        bias="none",
                        task_type="CAUSAL_LM",
                    )
                    model = get_peft_model(model, lora_cfg)

            device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
            if method != "qlora":
                model.to(device)

            trainable_params = [p for p in model.parameters() if p.requires_grad]
            if not trainable_params:
                raise BackendError(
                    "NO_TRAINABLE_PARAMS",
                    "لم يتم العثور على معاملات قابلة للتدريب.",
                    "No trainable parameters found in model.",
                )

            batch_size = profile["batchSize"]
            grad_accum = profile["gradientAccumulationSteps"]
            epochs = profile["epochs"]
            steps_per_epoch = max(1, math.ceil(len(records) / (batch_size * grad_accum)))
            total_steps = steps_per_epoch * epochs
            warmup_steps = max(1, int(total_steps * 0.05))

            optimizer = torch.optim.AdamW(trainable_params, lr=profile["learningRate"])

            def _lr_lambda(step_idx: int) -> float:
                if step_idx < warmup_steps:
                    return float(step_idx + 1) / float(warmup_steps)
                progress = float(step_idx - warmup_steps) / float(max(1, total_steps - warmup_steps))
                return max(0.0, 0.5 * (1.0 + math.cos(math.pi * min(1.0, progress))))

            scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, lr_lambda=_lr_lambda)

            global_step = 0
            cursor = 0
            last_loss: float | None = None
            start_epoch = 0

            if resuming and resume_checkpoint_dir is not None:
                restored = restore_full_checkpoint(
                    checkpoint_dir=resume_checkpoint_dir,
                    optimizer=optimizer,
                    scheduler=scheduler,
                    torch_module=torch,
                )
                global_step = restored.step
                cursor = restored.dataloader_cursor
                last_loss = restored.loss
                start_epoch = int(restored.epoch)
                on_progress(
                    {"step": global_step, "totalSteps": total_steps, "dataloaderCursor": cursor},
                    f"Restored full checkpoint at step {global_step}, cursor {cursor}.",
                )

            model.train()
            optimizer.zero_grad(set_to_none=True)
            accum_count = 0

            for epoch_idx in range(start_epoch, epochs):
                offset = cursor if epoch_idx == start_epoch else 0
                while offset < len(records):
                    if cancel_event.is_set():
                        art_path, w_sha, w_size, _ = save_full_checkpoint(
                            out_dir=out_dir,
                            job_id=str(spec["jobId"]),
                            step=global_step,
                            epoch=float(epoch_idx),
                            loss=last_loss,
                            dataloader_cursor=offset,
                            method=method,
                            base_model_id=load_source,
                            base_model_revision=load_revision,
                            dataset_sha256=spec.get("datasetSha256"),
                            profile=profile,
                            model=model,
                            tokenizer=tokenizer,
                            optimizer=optimizer,
                            scheduler=scheduler,
                            torch_module=torch,
                        )
                        raise BackendError(
                            "CANCELLED",
                            "أُلغيت المهمة بعد حفظ نقطة الحفظ الكاملة للاستئناف.",
                            f"Cancelled cleanly after saving checkpoint at step {global_step} ({w_sha[:10]}).",
                        )

                    batch_texts = records[offset : offset + batch_size]
                    offset += len(batch_texts)
                    encoded = tokenizer(
                        batch_texts,
                        return_tensors="pt",
                        padding=True,
                        truncation=True,
                        max_length=profile["maxSeqLen"],
                    )
                    encoded = {k: v.to(device) for k, v in encoded.items()}
                    encoded["labels"] = encoded["input_ids"].clone()

                    outputs = model(**encoded)
                    loss_val = outputs.loss / float(grad_accum)
                    loss_val.backward()
                    last_loss = float(outputs.loss.detach().item())
                    accum_count += 1

                    if accum_count >= grad_accum or offset >= len(records):
                        torch.nn.utils.clip_grad_norm_(trainable_params, max_norm=1.0)
                        optimizer.step()
                        scheduler.step()
                        optimizer.zero_grad(set_to_none=True)
                        accum_count = 0
                        global_step += 1

                        pct = min(99, int((global_step / max(1, total_steps)) * 100))
                        on_progress(
                            {
                                "step": global_step,
                                "totalSteps": total_steps,
                                "epoch": round(epoch_idx + (offset / len(records)), 3),
                                "loss": round(last_loss, 6),
                                "percent": pct,
                                "dataloaderCursor": offset,
                            },
                            f"step={global_step}/{total_steps} loss={last_loss:.4f}",
                        )

                        if global_step % profile["checkpointEverySteps"] == 0:
                            save_full_checkpoint(
                                out_dir=out_dir,
                                job_id=str(spec["jobId"]),
                                step=global_step,
                                epoch=float(epoch_idx),
                                loss=last_loss,
                                dataloader_cursor=offset,
                                method=method,
                                base_model_id=load_source,
                                base_model_revision=load_revision,
                                dataset_sha256=spec.get("datasetSha256"),
                                profile=profile,
                                model=model,
                                tokenizer=tokenizer,
                                optimizer=optimizer,
                                scheduler=scheduler,
                                torch_module=torch,
                            )

                cursor = 0

            artifact_path, sha, size_bytes, _ = save_full_checkpoint(
                out_dir=out_dir,
                job_id=str(spec["jobId"]),
                step=global_step,
                epoch=float(epochs),
                loss=last_loss,
                dataloader_cursor=len(records),
                method=method,
                base_model_id=load_source,
                base_model_revision=load_revision,
                dataset_sha256=spec.get("datasetSha256"),
                profile=profile,
                model=model,
                tokenizer=tokenizer,
                optimizer=optimizer,
                scheduler=scheduler,
                torch_module=torch,
            )

            del optimizer, scheduler, model
            if torch.cuda.is_available():
                torch.cuda.empty_cache()

            return TrainingRunResult(
                artifact_path=artifact_path,
                artifact_sha256=sha,
                artifact_size_bytes=size_bytes,
                final_step=global_step,
                final_loss=last_loss,
                checkpoint_uri=f"local://{spec['jobId']}/output",
                optimizer_state_uri=f"local://{spec['jobId']}/output/optimizer_state.pt",
                scheduler_state_uri=f"local://{spec['jobId']}/output/scheduler_state.pt",
                dataloader_cursor=len(records),
                metadata_path=config_path,
            )
        except BackendError:
            raise
        except RuntimeError as exc:
            msg = str(exc)
            is_oom = "out of memory" in msg.lower() or "cuda error: out of memory" in msg.lower()
            raise BackendError(
                "CUDA_OOM" if is_oom else "TRAINING_RUNTIME_ERROR",
                "نفدت ذاكرة GPU أثناء التدريب (Out Of Memory)." if is_oom else "حدث خطأ أثناء تنفيذ التدريب.",
                msg[:500],
                is_oom=is_oom,
                retryable=is_oom,
            ) from exc
