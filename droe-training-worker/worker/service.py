"""Core WorkerService orchestrating auth-verified jobs, scheduling, OOM retry, and recovery."""

from __future__ import annotations

import threading
import time
from pathlib import Path
from typing import Any, Callable

from . import __version__
from .backends import (
    AudioTrainingPort,
    BackendError,
    ImageTrainingPort,
    TextHuggingFaceBackend,
    TrainingBackend,
    VideoTrainingPort,
)
from .config import WorkerConfig
from .resources import HardwareSnapshot, discover_hardware
from .scheduler import ResourceRejectedError, ResourceScheduler, plan_oom_retry
from .security import (
    RequestAuthenticator,
    SecurityError,
    assert_no_shell_payload,
    assert_safe_id,
    assert_safe_sha256,
    resolve_safe_path,
    sanitize_log_text,
    validate_safe_external_url,
)
from .state_store import WorkerStateStore, to_public_job_status
from .storage import stream_download_to_file, stream_upload_file


class ServiceError(Exception):
    def __init__(self, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class WorkerService:
    def __init__(
        self,
        config: WorkerConfig,
        *,
        hardware_fn: Callable[[], HardwareSnapshot] | None = None,
        backends: dict[str, TrainingBackend] | None = None,
        allow_cpu_execution: bool = False,
    ) -> None:
        self.config = config
        self.config.data_dir.mkdir(parents=True, exist_ok=True)
        self.authenticator = RequestAuthenticator(
            config,
            replay_store_path=config.data_dir / "replay_cache.json",
        )
        self.store = WorkerStateStore(config.data_dir, config.worker_id)
        self.scheduler = ResourceScheduler(
            vram_safety_ratio=config.vram_safety_ratio,
            ram_safety_ratio=config.ram_safety_ratio,
            max_concurrent_jobs=config.max_concurrent_jobs,
        )
        self._hardware_fn = hardware_fn or (lambda: discover_hardware(config.data_dir))
        self._allow_cpu_execution = allow_cpu_execution
        self.backends: dict[str, TrainingBackend] = backends or {
            "text": TextHuggingFaceBackend(
                require_verified_license=config.require_verified_license,
                require_pinned_revision=config.require_pinned_revision,
            ),
            "image": ImageTrainingPort(),
            "audio": AudioTrainingPort(),
            "video": VideoTrainingPort(),
        }

        self._cancel_events: dict[str, threading.Event] = {}
        self._threads: dict[str, threading.Thread] = {}
        self._runtime_lock = threading.Lock()

        # Reconcile any jobs left running before a crash/restart
        self.store.recover_in_flight_jobs()

    def get_health(self) -> dict[str, Any]:
        hw = self._hardware_fn()
        return {
            "ok": True,
            "workerId": self.config.worker_id,
            "version": __version__,
            "authConfigured": self.authenticator.auth_configured,
            "gpuStatus": hw.gpu_status,
            "activeJobs": self.scheduler.active_job_count,
        }

    def get_capabilities(self) -> dict[str, Any]:
        hw = self._hardware_fn()
        backend_report: dict[str, dict[str, Any]] = {}
        ready_modalities: list[str] = []
        for mod, backend in self.backends.items():
            available, reason = backend.is_runtime_available()
            backend_report[mod] = {
                "available": available,
                "methods": list(backend.supported_methods),
                "reason": reason,
            }
            if available and hw.gpu_status == "gpu_detected":
                ready_modalities.append(mod)

        return {
            # Fields consumed directly by DROE RemoteHttpWorkerAdapter.probe()
            "workerId": self.config.worker_id,
            "displayName": self.config.display_name,
            "mode": "remote_http",
            "modalities": ready_modalities,
            "availableVramGb": hw.available_vram_gb if hw.gpu_status == "gpu_detected" else None,
            "availableRamGb": hw.available_ram_gb,
            "gpuModel": hw.gpu_model if hw.gpu_status == "gpu_detected" else None,
            "supportsResume": True,
            "supportsLiveLogs": True,
            "costProfile": self.config.cost_profile,
            # Additional honest diagnostics
            "hardware": hw.to_dict(),
            "allocations": self.scheduler.snapshot_allocations(),
            "backends": backend_report,
            "storageDurableExternal": False,
        }

    def _validate_transfers(self, transfers: Any) -> dict[str, Any] | None:
        if transfers is None:
            return None
        if not isinstance(transfers, dict):
            raise ServiceError(400, "INVALID_TRANSFERS", "Transfers field must be an object or null.")
        for key in (
            "datasetDownload",
            "resumeCheckpointDownload",
            "outputArtifactUpload",
            "checkpointUpload",
        ):
            ticket = transfers.get(key)
            if ticket is None:
                continue
            if not isinstance(ticket, dict) or not isinstance(ticket.get("url"), str):
                raise ServiceError(400, "INVALID_TRANSFER_TICKET", f"Invalid transfer ticket '{key}'.")
            validate_safe_external_url(
                ticket["url"],
                allow_private=self.config.allow_private_endpoints,
                allow_loopback=self.config.allow_loopback,
                require_https=self.config.require_https_transfers,
                allowed_hosts=self.config.allowed_transfer_hosts,
            )
        return transfers

    def submit_job(
        self,
        *,
        payload: dict[str, Any],
        idempotency_key: str | None,
    ) -> dict[str, Any]:
        assert_no_shell_payload(payload)

        spec = payload.get("spec")
        if not isinstance(spec, dict):
            raise ServiceError(400, "MISSING_SPEC", "Request body must include a 'spec' object.")

        job_id = assert_safe_id(str(spec.get("jobId", "")), "jobId")
        assert_safe_id(str(spec.get("projectId", "")), "projectId")
        if spec.get("datasetSha256"):
            assert_safe_sha256(str(spec["datasetSha256"]), "datasetSha256")
        if spec.get("requireSafetensorsOnly") is False:
            raise ServiceError(400, "UNSAFE_FORMAT", "Only safetensors artifacts are allowed.")

        idem = assert_safe_id(idempotency_key or job_id, "idempotencyKey")
        existing = self.store.get_by_idempotency_key(idem)
        if existing is not None:
            return to_public_job_status(existing)

        transfers = self._validate_transfers(payload.get("transfers"))

        modality = str(spec.get("modality", "")).strip()
        backend = self.backends.get(modality)
        if backend is None:
            raise ServiceError(400, "INVALID_MODALITY", f"Unsupported modality '{modality}'.")

        # Validate source/license before admitting resources if backend implements check
        validator = getattr(backend, "validate_source_and_license", None)
        if callable(validator):
            try:
                validator(spec)
            except BackendError as exc:
                raise ServiceError(400, exc.code, exc.message_en) from exc
            except SecurityError as exc:
                raise ServiceError(exc.status_code, exc.code, exc.message) from exc

        available, unavailable_reason = backend.is_runtime_available()
        if not available:
            raise ServiceError(
                503,
                "BACKEND_UNAVAILABLE",
                unavailable_reason or f"Backend for modality '{modality}' is not available.",
            )

        hyperparams = spec.get("hyperparams")
        if not isinstance(hyperparams, dict):
            raise ServiceError(400, "INVALID_HYPERPARAMS", "spec.hyperparams must be an object.")

        hw = self._hardware_fn()
        try:
            allocation = self.scheduler.try_allocate(
                job_id=job_id,
                method=str(spec.get("method", "")),
                hyperparams=hyperparams,
                hardware=hw,
                parameter_count_b=spec.get("parameterCountB"),
                allow_cpu_execution=self._allow_cpu_execution,
            )
        except ResourceRejectedError as exc:
            raise ServiceError(503, exc.code, exc.message_en) from exc

        # Persist job safely without storing presigned query secrets
        record = self.store.create_job(
            job_id=job_id,
            spec=spec,
            transfers=transfers,
            idempotency_key=idem,
            initial_state="queued",
        )
        if allocation.adjustments:
            self.store.update_job(
                job_id,
                log_level="info",
                log_message=f"Scheduler auto-tuned hyperparams: {', '.join(allocation.adjustments)}",
            )

        self._launch_worker_thread(
            job_id=job_id,
            spec=spec,
            backend=backend,
            tuned_hyperparams=allocation.tuned_hyperparams,
            transfers=transfers,
        )
        latest = self.store.get_job(job_id) or record
        return to_public_job_status(latest)

    def _launch_worker_thread(
        self,
        *,
        job_id: str,
        spec: dict[str, Any],
        backend: TrainingBackend,
        tuned_hyperparams: dict[str, Any],
        transfers: dict[str, Any] | None,
    ) -> None:
        cancel_event = threading.Event()
        with self._runtime_lock:
            self._cancel_events[job_id] = cancel_event

        def _runner() -> None:
            work_dir = resolve_safe_path(self.config.data_dir, "jobs", job_id)
            work_dir.mkdir(parents=True, exist_ok=True)
            dataset_path: Path | None = None
            resume_ckpt_dir: Path | None = None

            try:
                if cancel_event.is_set():
                    self.store.update_job(
                        job_id,
                        state="cancelled",
                        log_level="warn",
                        log_message="Job cancelled before preparation.",
                        finished=True,
                    )
                    return

                self.store.update_job(
                    job_id,
                    state="preparing",
                    log_level="info",
                    log_message="Preparing job workspace and verifying transfers.",
                )

                # Stream dataset download directly to disk with SHA-256 verification
                if transfers and isinstance(transfers.get("datasetDownload"), dict):
                    ds_ticket = transfers["datasetDownload"]
                    dest = resolve_safe_path(work_dir, "inputs", "dataset.bin")
                    dl = stream_download_to_file(
                        ds_ticket["url"],
                        dest,
                        self.config,
                        expected_sha256=spec.get("datasetSha256"),
                    )
                    dataset_path = dl.path
                    self.store.update_job(
                        job_id,
                        log_level="info",
                        log_message=f"Dataset downloaded & SHA-256 verified ({dl.size_bytes} bytes).",
                    )
                else:
                    local_candidate = resolve_safe_path(work_dir, "inputs", "dataset.bin")
                    if local_candidate.exists():
                        dataset_path = local_candidate

                # Check local resume checkpoint folder if present
                ckpt_candidate = resolve_safe_path(work_dir, "output")
                if (ckpt_candidate / "checkpoint_manifest.json").exists():
                    resume_ckpt_dir = ckpt_candidate

                self.store.update_job(
                    job_id,
                    state="running",
                    log_level="info",
                    log_message=f"Starting backend '{backend.modality}' execution.",
                )

                def _on_progress(patch: dict[str, Any], message: str | None) -> None:
                    self.store.update_job(
                        job_id,
                        progress_patch=patch,
                        log_level="info" if message else None,
                        log_message=message,
                    )

                current_hp = dict(tuned_hyperparams)
                result = None
                for attempt in range(self.config.max_oom_retries + 1):
                    try:
                        result = backend.run_job(
                            spec=spec,
                            hyperparams=current_hp,
                            dataset_path=dataset_path,
                            work_dir=work_dir,
                            resume_checkpoint_dir=resume_ckpt_dir,
                            cancel_event=cancel_event,
                            on_progress=_on_progress,
                        )
                        break
                    except BackendError as exc:
                        if exc.code == "CANCELLED" or cancel_event.is_set():
                            raise
                        if not exc.is_oom:
                            raise
                        next_hp, note = plan_oom_retry(
                            current_hp,
                            attempt=attempt,
                            max_retries=self.config.max_oom_retries,
                        )
                        self.store.update_job(
                            job_id,
                            log_level="warn",
                            log_message=note,
                        )
                        if next_hp is None:
                            raise
                        current_hp = next_hp

                if result is None:
                    raise BackendError("EXECUTION_EMPTY", "لم يُنتج محرك التدريب نتيجة.", "Backend returned no result.")

                if cancel_event.is_set():
                    self.store.update_job(
                        job_id,
                        state="paused_checkpoint" if result.checkpoint_uri else "cancelled",
                        progress_patch={"checkpointUri": result.checkpoint_uri} if result.checkpoint_uri else None,
                        log_level="warn",
                        log_message="Job cancelled; checkpoint preserved if written.",
                        finished=True,
                    )
                    return

                # Upload artifact via streaming PUT if presigned upload URL provided
                if transfers and isinstance(transfers.get("outputArtifactUpload"), dict):
                    self.store.update_job(
                        job_id,
                        state="uploading",
                        log_level="info",
                        log_message="Streaming artifact upload with SHA-256 header.",
                    )
                    up_ticket = transfers["outputArtifactUpload"]
                    stream_upload_file(
                        result.artifact_path,
                        up_ticket["url"],
                        self.config,
                        method=str(up_ticket.get("method", "PUT")),
                        expected_sha256=result.artifact_sha256,
                    )

                self.store.update_job(
                    job_id,
                    state="completed",
                    progress_patch={
                        "step": result.final_step,
                        **({"loss": result.final_loss} if result.final_loss is not None else {}),
                        **({"checkpointUri": result.checkpoint_uri} if result.checkpoint_uri else {}),
                        **({"optimizerStateUri": result.optimizer_state_uri} if result.optimizer_state_uri else {}),
                        **({"schedulerStateUri": result.scheduler_state_uri} if result.scheduler_state_uri else {}),
                        "dataloaderCursor": result.dataloader_cursor,
                        "percent": 100,
                    },
                    output_artifact_uri=result.checkpoint_uri or str(result.artifact_path.name),
                    output_artifact_sha256=result.artifact_sha256,
                    output_artifact_size_bytes=result.artifact_size_bytes,
                    log_level="info",
                    log_message="Training job completed. Artifact requires independent DROE evaluation before promotion.",
                    finished=True,
                )
            except BackendError as exc:
                final_state = "cancelled" if (exc.code == "CANCELLED" or cancel_event.is_set()) else "failed"
                self.store.update_job(
                    job_id,
                    state=final_state,
                    error_summary=exc.message_en,
                    log_level="warn" if final_state == "cancelled" else "error",
                    log_message=exc.message_en,
                    finished=True,
                )
            except SecurityError as exc:
                self.store.update_job(
                    job_id,
                    state="failed",
                    error_summary=exc.message,
                    log_level="error",
                    log_message=exc.message,
                    finished=True,
                )
            except Exception as exc:
                safe_msg = sanitize_log_text(f"Unexpected worker failure: {type(exc).__name__}: {exc}", 500)
                self.store.update_job(
                    job_id,
                    state="failed",
                    error_summary=safe_msg,
                    log_level="error",
                    log_message=safe_msg,
                    finished=True,
                )
            finally:
                # Always release hardware reservations cleanly
                self.scheduler.release(job_id)
                with self._runtime_lock:
                    self._cancel_events.pop(job_id, None)
                    self._threads.pop(job_id, None)

        thread = threading.Thread(target=_runner, name=f"droe-job-{job_id}", daemon=True)
        with self._runtime_lock:
            self._threads[job_id] = thread
        thread.start()

    def get_job_status(self, job_id: str) -> dict[str, Any]:
        safe_id = assert_safe_id(job_id, "jobId")
        record = self.store.get_job(safe_id)
        if record is None:
            raise ServiceError(404, "JOB_NOT_FOUND", f"Job '{safe_id}' not found.")
        return to_public_job_status(record)

    def get_job_logs(self, job_id: str) -> dict[str, Any]:
        status = self.get_job_status(job_id)
        return {"jobId": status["jobId"], "logs": status.get("logs", [])}

    def cancel_job(self, job_id: str) -> dict[str, Any]:
        safe_id = assert_safe_id(job_id, "jobId")
        record = self.store.get_job(safe_id)
        if record is None:
            raise ServiceError(404, "JOB_NOT_FOUND", f"Job '{safe_id}' not found.")

        state = str(record.get("state", ""))
        if state in {"completed", "failed", "cancelled"}:
            return {
                "jobId": safe_id,
                "accepted": False,
                "state": state,
                "messageAr": "انتهت المهمة مسبقاً ولا يمكن إلغاؤها.",
            }

        with self._runtime_lock:
            event = self._cancel_events.get(safe_id)
        if event is not None:
            event.set()
            updated = self.store.update_job(
                safe_id,
                log_level="warn",
                log_message="Cancellation requested by DROE; waiting for safe stop.",
            )
            return {
                "jobId": safe_id,
                "accepted": True,
                "state": updated["state"],
                "messageAr": "تم إرسال طلب الإلغاء الآمن إلى مهمة التدريب النشطة.",
            }

        # Job is paused/interrupted/queued with no active thread
        updated = self.store.update_job(
            safe_id,
            state="cancelled",
            log_level="warn",
            log_message="Non-running job marked cancelled by DROE.",
            finished=True,
        )
        self.scheduler.release(safe_id)
        return {
            "jobId": safe_id,
            "accepted": True,
            "state": updated["state"],
            "messageAr": "تم إلغاء المهمة وتحرير الموارد المحجوزة.",
        }

    def resume_job(
        self,
        job_id: str,
        *,
        transfers: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        safe_id = assert_safe_id(job_id, "jobId")
        record = self.store.get_job(safe_id)
        if record is None:
            raise ServiceError(404, "JOB_NOT_FOUND", f"Job '{safe_id}' not found.")
        if record.get("state") not in {"paused_checkpoint", "interrupted"}:
            raise ServiceError(
                409,
                "JOB_NOT_RESUMABLE",
                f"Job '{safe_id}' in state '{record.get('state')}' cannot be resumed.",
            )

        spec = record.get("spec")
        if not isinstance(spec, dict):
            raise ServiceError(400, "MISSING_SPEC", "Saved job spec is missing.")

        modality = str(spec.get("modality", ""))
        backend = self.backends.get(modality)
        if backend is None:
            raise ServiceError(400, "INVALID_MODALITY", f"Unsupported modality '{modality}'.")

        available, reason = backend.is_runtime_available()
        if not available:
            raise ServiceError(503, "BACKEND_UNAVAILABLE", reason or "Backend unavailable.")

        validated_transfers = self._validate_transfers(transfers)
        hw = self._hardware_fn()
        try:
            allocation = self.scheduler.try_allocate(
                job_id=safe_id,
                method=str(spec.get("method", "")),
                hyperparams=spec.get("hyperparams", {}),
                hardware=hw,
                parameter_count_b=spec.get("parameterCountB"),
                allow_cpu_execution=self._allow_cpu_execution,
            )
        except ResourceRejectedError as exc:
            raise ServiceError(503, exc.code, exc.message_en) from exc

        updated = self.store.update_job(
            safe_id,
            state="queued",
            log_level="info",
            log_message="Resuming job from saved checkpoint state.",
        )
        self._launch_worker_thread(
            job_id=safe_id,
            spec=spec,
            backend=backend,
            tuned_hyperparams=allocation.tuned_hyperparams,
            transfers=validated_transfers,
        )
        return to_public_job_status(updated)

    def wait_for_job(self, job_id: str, timeout_sec: float = 5.0) -> dict[str, Any]:
        """Helper used by tests to join a running job thread deterministically."""
        with self._runtime_lock:
            thread = self._threads.get(job_id)
        if thread is not None:
            thread.join(timeout=timeout_sec)
        return self.get_job_status(job_id)
