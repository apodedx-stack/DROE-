"""Atomic JSON state persistence for jobs, logs, idempotency keys, and restart recovery."""

from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path
from typing import Any

from .security import sanitize_log_text

MAX_LOGS_PER_JOB = 250


def _now_ms() -> int:
    return int(time.time() * 1000)


class WorkerStateStore:
    """Persists worker job records atomically so jobs survive process restarts."""

    def __init__(self, data_dir: Path, worker_id: str) -> None:
        self._data_dir = data_dir
        self._data_dir.mkdir(parents=True, exist_ok=True)
        self._state_path = self._data_dir / "worker_state.json"
        self._worker_id = worker_id
        self._lock = threading.Lock()
        self._jobs: dict[str, dict[str, Any]] = {}
        self._idempotency: dict[str, str] = {}
        self._load()

    def _load(self) -> None:
        if not self._state_path.exists():
            return
        try:
            raw = json.loads(self._state_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return
        if isinstance(raw, dict):
            jobs = raw.get("jobs")
            idem = raw.get("idempotency")
            if isinstance(jobs, dict):
                self._jobs = {str(k): v for k, v in jobs.items() if isinstance(v, dict)}
            if isinstance(idem, dict):
                self._idempotency = {str(k): str(v) for k, v in idem.items()}

    def _save_unlocked(self) -> None:
        payload = {
            "schemaVersion": 1,
            "workerId": self._worker_id,
            "updatedAt": _now_ms(),
            "jobs": self._jobs,
            "idempotency": self._idempotency,
        }
        tmp = self._state_path.with_name(f".worker_state.tmp-{os.getpid()}")
        with tmp.open("w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, indent=2)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, self._state_path)

    def recover_in_flight_jobs(self) -> list[str]:
        """Reconciles jobs that were mid-flight when the worker process died."""
        recovered: list[str] = []
        now = _now_ms()
        with self._lock:
            for job_id, job in self._jobs.items():
                if job.get("state") in {"queued", "preparing", "running", "uploading"}:
                    progress = job.get("progress") or {}
                    has_ckpt = bool(progress.get("checkpointUri"))
                    job["state"] = "paused_checkpoint" if has_ckpt else "interrupted"
                    job["errorSummary"] = (
                        "Worker restarted; checkpoint preserved for resume."
                        if has_ckpt
                        else "Worker restarted while job had no saved checkpoint."
                    )
                    job["updatedAt"] = now
                    logs = job.setdefault("logs", [])
                    logs.append(
                        {
                            "timestamp": now,
                            "level": "warn",
                            "message": sanitize_log_text(job["errorSummary"]),
                        }
                    )
                    if len(logs) > MAX_LOGS_PER_JOB:
                        job["logs"] = logs[-MAX_LOGS_PER_JOB:]
                    recovered.append(job_id)
            if recovered:
                self._save_unlocked()
        return recovered

    def get_by_idempotency_key(self, key: str) -> dict[str, Any] | None:
        with self._lock:
            job_id = self._idempotency.get(key)
            if not job_id:
                return None
            record = self._jobs.get(job_id)
            return json.loads(json.dumps(record)) if record is not None else None

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            record = self._jobs.get(job_id)
            return json.loads(json.dumps(record)) if record is not None else None

    def list_jobs(self) -> list[dict[str, Any]]:
        with self._lock:
            return [json.loads(json.dumps(j)) for j in self._jobs.values()]

    def create_job(
        self,
        *,
        job_id: str,
        spec: dict[str, Any],
        transfers: dict[str, Any] | None,
        idempotency_key: str,
        initial_state: str = "queued",
    ) -> dict[str, Any]:
        now = _now_ms()
        record: dict[str, Any] = {
            "jobId": job_id,
            "workerId": self._worker_id,
            "state": initial_state,
            "spec": spec,
            # Do NOT persist presigned URL query secrets in durable job state!
            "hasTransfers": bool(transfers),
            "progress": {
                "step": int(spec.get("globalStep") or 0),
                "checkpointUri": spec.get("resumeFromCheckpointUri"),
                "optimizerStateUri": spec.get("optimizerStateUri"),
                "schedulerStateUri": spec.get("schedulerStateUri"),
                "dataloaderCursor": spec.get("dataloaderCursor"),
                "updatedAt": now,
            },
            "logs": [
                {
                    "timestamp": now,
                    "level": "info",
                    "message": sanitize_log_text(f"Job {job_id} accepted with state={initial_state}."),
                }
            ],
            "updatedAt": now,
        }
        with self._lock:
            self._jobs[job_id] = record
            self._idempotency[idempotency_key] = job_id
            self._save_unlocked()
            return json.loads(json.dumps(record))

    def update_job(
        self,
        job_id: str,
        *,
        state: str | None = None,
        progress_patch: dict[str, Any] | None = None,
        log_level: str | None = None,
        log_message: str | None = None,
        log_step: int | None = None,
        error_summary: str | None = None,
        output_artifact_uri: str | None = None,
        output_artifact_sha256: str | None = None,
        output_artifact_size_bytes: int | None = None,
        finished: bool = False,
    ) -> dict[str, Any]:
        now = _now_ms()
        with self._lock:
            record = self._jobs[job_id]
            if state is not None:
                record["state"] = state
            if progress_patch:
                progress = record.setdefault("progress", {})
                progress.update(progress_patch)
                progress["updatedAt"] = now
            if log_message:
                logs = record.setdefault("logs", [])
                entry: dict[str, Any] = {
                    "timestamp": now,
                    "level": log_level if log_level in {"info", "warn", "error"} else "info",
                    "message": sanitize_log_text(log_message),
                }
                if log_step is not None:
                    entry["step"] = int(log_step)
                logs.append(entry)
                if len(logs) > MAX_LOGS_PER_JOB:
                    record["logs"] = logs[-MAX_LOGS_PER_JOB:]
            if error_summary is not None:
                record["errorSummary"] = sanitize_log_text(error_summary, 600)
            if output_artifact_uri is not None:
                record["outputArtifactUri"] = output_artifact_uri
            if output_artifact_sha256 is not None:
                record["outputArtifactSha256"] = output_artifact_sha256
            if output_artifact_size_bytes is not None:
                record["outputArtifactSizeBytes"] = int(output_artifact_size_bytes)
            record["updatedAt"] = now
            if finished:
                record["finishedAt"] = now
            self._save_unlocked()
            return json.loads(json.dumps(record))


def to_public_job_status(record: dict[str, Any]) -> dict[str, Any]:
    """Shapes an internal job record into DROE's exact `WorkerJobStatus` contract."""
    payload: dict[str, Any] = {
        "jobId": record["jobId"],
        "workerId": record["workerId"],
        "state": record["state"],
        "progress": record.get("progress", {"step": 0, "updatedAt": record.get("updatedAt", _now_ms())}),
        "logs": record.get("logs", []),
        "updatedAt": record.get("updatedAt", _now_ms()),
    }
    for key in (
        "outputArtifactUri",
        "outputArtifactSha256",
        "outputArtifactSizeBytes",
        "errorSummary",
        "finishedAt",
    ):
        if key in record and record[key] is not None:
            payload[key] = record[key]
    return payload
