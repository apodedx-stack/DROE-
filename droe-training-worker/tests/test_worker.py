"""Comprehensive Python unittest suite for droe-training-worker.

Test labels honestly distinguish:
- [UNIT/MOCK]: simulated GPU/backend/OOM tests requiring no GPU hardware
- [REAL LOCAL]: real filesystem, SHA-256 streaming, and loopback HTTP checks
"""

from __future__ import annotations

import hashlib
import json
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from worker.backends import (
    AudioTrainingPort,
    BackendError,
    CheckpointManifest,
    ImageTrainingPort,
    TextHuggingFaceBackend,
    TrainingBackend,
    TrainingRunResult,
    VideoTrainingPort,
    load_checkpoint_manifest,
    save_checkpoint_manifest,
)
from worker.config import WorkerConfig
from worker.http_server import build_http_server
from worker.resources import (
    GpuInfo,
    HardwareSnapshot,
    discover_hardware,
    probe_gpu_via_nvidia_smi,
)
from worker.scheduler import ResourceRejectedError, ResourceScheduler, plan_oom_retry
from worker.security import (
    RequestAuthenticator,
    SecurityError,
    assert_no_shell_payload,
    compute_hmac_signature,
    resolve_safe_path,
    sanitize_log_text,
    validate_safe_external_url,
)
from worker.service import ServiceError, WorkerService
from worker.storage import stream_download_to_file, stream_upload_file


class _FakeTrainingBackend(TrainingBackend):
    """[UNIT/MOCK] Controlled backend for testing OOM, cancel, and checkpoint resume."""

    def __init__(self, *, fail_oom_times: int = 0, sleep_sec: float = 0.0) -> None:
        self.modality = "text"
        self.supported_methods = ("qlora", "lora", "full_finetune")
        self.fail_oom_times = fail_oom_times
        self.sleep_sec = sleep_sec
        self.calls: list[dict[str, Any]] = []

    def is_runtime_available(self) -> tuple[bool, str | None]:
        return True, None

    def run_job(
        self,
        *,
        spec: dict[str, Any],
        hyperparams: dict[str, Any],
        dataset_path: Path | None,
        work_dir: Path,
        resume_checkpoint_dir: Path | None,
        cancel_event: threading.Event,
        on_progress: Any,
    ) -> TrainingRunResult:
        self.calls.append(
            {
                "hyperparams": dict(hyperparams),
                "resumed": resume_checkpoint_dir is not None,
            }
        )
        if self.fail_oom_times > 0:
            self.fail_oom_times -= 1
            raise BackendError("CUDA_OOM", "OOM", "CUDA out of memory", is_oom=True, retryable=True)

        if self.sleep_sec > 0:
            deadline = time.time() + self.sleep_sec
            while time.time() < deadline:
                if cancel_event.is_set():
                    raise BackendError("CANCELLED", "Cancelled", "Job cancelled by event.")
                time.sleep(0.02)

        on_progress({"step": 5, "loss": 0.42, "percent": 50}, "Mock step 5 reached.")
        out_dir = work_dir / "output"
        out_dir.mkdir(parents=True, exist_ok=True)
        weights = out_dir / "model.safetensors"
        content = b"droe-test-weights-payload"
        weights.write_bytes(content)
        sha = hashlib.sha256(content).hexdigest()
        save_checkpoint_manifest(
            out_dir,
            CheckpointManifest(
                job_id=spec["jobId"],
                step=5,
                epoch=1.0,
                loss=0.42,
                dataloader_cursor=50,
                method=spec["method"],
                base_model_id=spec["baseModelId"],
                base_model_revision=spec["baseModelRevision"],
                weights_file=weights.name,
                weights_sha256=sha,
                optimizer_state_file=None,
                scheduler_state_file=None,
                rng_state_file=None,
                hyperparams=hyperparams,
                saved_at_ms=int(time.time() * 1000),
            ),
        )
        return TrainingRunResult(
            artifact_path=weights,
            artifact_sha256=sha,
            artifact_size_bytes=len(content),
            final_step=5,
            final_loss=0.42,
            checkpoint_uri=f"local://{spec['jobId']}/output",
        )


def _gpu_snapshot(vram_gb: float = 24.0, ram_gb: float = 32.0) -> HardwareSnapshot:
    return HardwareSnapshot(
        cpu_count=8,
        total_ram_gb=ram_gb,
        available_ram_gb=ram_gb,
        disk_free_gb=100.0,
        gpu_status="gpu_detected",
        gpu_model="Test-GPU-24GB",
        total_vram_gb=vram_gb,
        available_vram_gb=vram_gb,
        gpu_error=None,
        gpus=(GpuInfo(index=0, name="Test-GPU-24GB", total_vram_gb=vram_gb, free_vram_gb=vram_gb),),
    )


def _base_spec(job_id: str = "job-test-1", **overrides: Any) -> dict[str, Any]:
    spec: dict[str, Any] = {
        "jobId": job_id,
        "projectId": "proj-alpha",
        "baseModelId": "Qwen/Qwen2.5-3B-Instruct",
        "baseModelRevision": "abc123def456",
        "modality": "text",
        "method": "qlora",
        "resumeMode": "scratch",
        "datasetUri": "droe://datasets/proj-alpha/ds-1",
        "datasetSha256": hashlib.sha256(b"dataset-content").hexdigest(),
        "outputArtifactPrefix": "droe://artifacts/proj-alpha/v1",
        "hyperparams": {
            "epochs": 1,
            "batchSize": 2,
            "gradientAccumulationSteps": 4,
            "learningRate": 0.0002,
            "maxSeqLen": 1024,
            "precision": "nf4",
            "gradientCheckpointing": False,
        },
        "requireSafetensorsOnly": True,
        "approvalTokenHash": "a" * 64,
        "license": {
            "spdxId": "Apache-2.0",
            "licenseStatus": "verified",
            "verifiedAt": int(time.time() * 1000),
        },
    }
    spec.update(overrides)
    return spec


class TestHardwareDiscovery(unittest.TestCase):
    def test_unit_distinguishes_no_gpu_vs_detection_failed_vs_detected(self) -> None:
        # [UNIT/MOCK] Missing nvidia-smi and no /dev/nvidia0
        status, gpus, err = probe_gpu_via_nvidia_smi(which_fn=lambda _: None)
        self.assertIn(status, {"no_gpu_present", "gpu_detection_failed"})
        self.assertEqual(gpus, ())

        # [UNIT/MOCK] nvidia-smi fails with non-zero exit
        def _failing_run(*args: Any, **kwargs: Any) -> subprocess.CompletedProcess[str]:
            return subprocess.CompletedProcess(args[0], 1, "", "Driver mismatch")

        status, gpus, err = probe_gpu_via_nvidia_smi(
            which_fn=lambda _: "/usr/bin/nvidia-smi",
            run_fn=_failing_run,
        )
        self.assertEqual(status, "gpu_detection_failed")
        self.assertEqual(gpus, ())
        self.assertIn("Driver mismatch", err or "")

        # [UNIT/MOCK] nvidia-smi reports real GPU
        def _ok_run(*args: Any, **kwargs: Any) -> subprocess.CompletedProcess[str]:
            return subprocess.CompletedProcess(args[0], 0, "NVIDIA L4, 24576, 22528\n", "")

        status, gpus, err = probe_gpu_via_nvidia_smi(
            which_fn=lambda _: "/usr/bin/nvidia-smi",
            run_fn=_ok_run,
        )
        self.assertEqual(status, "gpu_detected")
        self.assertIsNone(err)
        self.assertEqual(gpus[0].name, "NVIDIA L4")
        self.assertEqual(gpus[0].total_vram_gb, 24.0)
        self.assertEqual(gpus[0].free_vram_gb, 22.0)

    def test_real_local_cpu_and_ram_discovery(self) -> None:
        # [REAL LOCAL]
        with tempfile.TemporaryDirectory() as tmp:
            snap = discover_hardware(Path(tmp))
            self.assertGreaterEqual(snap.cpu_count, 1)
            self.assertIsNotNone(snap.disk_free_gb)
            self.assertIn(snap.gpu_status, {"no_gpu_present", "gpu_detection_failed", "gpu_detected"})


class TestSecurityAndAuth(unittest.TestCase):
    def test_hmac_verification_and_replay_protection(self) -> None:
        cfg = WorkerConfig(hmac_secret="super-secret-test-key-123456", require_auth=True)
        auth = RequestAuthenticator(cfg)
        now_ms = int(time.time() * 1000)
        body = b'{"hello":"world"}'
        sig = compute_hmac_signature(
            secret=cfg.hmac_secret or "",
            method="POST",
            pathname="/v1/jobs",
            body_bytes=body,
            timestamp_ms=str(now_ms),
        )
        headers = {"X-DROE-Timestamp": str(now_ms), "X-DROE-Signature": sig}

        # Fresh request succeeds
        auth.verify(method="POST", pathname="/v1/jobs", body_bytes=body, headers=headers, now_ms=now_ms)

        # Replay of exact same signed request is rejected
        with self.assertRaises(SecurityError) as ctx:
            auth.verify(method="POST", pathname="/v1/jobs", body_bytes=body, headers=headers, now_ms=now_ms)
        self.assertEqual(ctx.exception.code, "REPLAY_DETECTED")

        # Expired timestamp rejected
        old_ms = now_ms - 600_000
        old_sig = compute_hmac_signature(
            secret=cfg.hmac_secret or "",
            method="POST",
            pathname="/v1/jobs",
            body_bytes=body,
            timestamp_ms=str(old_ms),
        )
        with self.assertRaises(SecurityError) as ctx:
            auth.verify(
                method="POST",
                pathname="/v1/jobs",
                body_bytes=body,
                headers={"X-DROE-Timestamp": str(old_ms), "X-DROE-Signature": old_sig},
                now_ms=now_ms,
            )
        self.assertEqual(ctx.exception.code, "EXPIRED_TIMESTAMP")

        # Tampered body rejected
        fresh_ms = now_ms + 5
        fresh_sig = compute_hmac_signature(
            secret=cfg.hmac_secret or "",
            method="POST",
            pathname="/v1/jobs",
            body_bytes=body,
            timestamp_ms=str(fresh_ms),
        )
        with self.assertRaises(SecurityError) as ctx:
            auth.verify(
                method="POST",
                pathname="/v1/jobs",
                body_bytes=b'{"hello":"tampered"}',
                headers={"X-DROE-Timestamp": str(fresh_ms), "X-DROE-Signature": fresh_sig},
                now_ms=fresh_ms,
            )
        self.assertEqual(ctx.exception.code, "INVALID_SIGNATURE")

    def test_fail_closed_when_auth_missing(self) -> None:
        auth = RequestAuthenticator(WorkerConfig(require_auth=True))
        with self.assertRaises(SecurityError) as ctx:
            auth.verify(method="GET", pathname="/v1/capabilities", body_bytes=b"", headers={})
        self.assertEqual(ctx.exception.status_code, 403)

    def test_ssrf_path_traversal_shell_and_log_redaction(self) -> None:
        for bad_url in (
            "http://169.254.169.254/latest/meta-data/",
            "http://127.0.0.1:3000/secret",
            "http://metadata.google.internal/",
            "https://user:pass@example.com/model",
            "http://2130706433/",
            "file:///etc/passwd",
            "http://example.com/plain-http",
        ):
            with self.assertRaises(SecurityError, msg=bad_url):
                validate_safe_external_url(bad_url)

        ok = validate_safe_external_url("https://storage.example.com/bucket/weights.safetensors")
        self.assertTrue(ok.startswith("https://"))

        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(SecurityError):
                resolve_safe_path(Path(tmp), "..", "etc", "passwd")

        with self.assertRaises(SecurityError):
            assert_no_shell_payload({"spec": {"shell": "rm -rf /"}})

        redacted = sanitize_log_text(
            "Auth Bearer abc123SECRET x-droe-signature: sha256=0123456789abcdef012345 ?X-Amz-Signature=topsecret"
        )
        self.assertNotIn("abc123SECRET", redacted)
        self.assertNotIn("topsecret", redacted)
        self.assertNotIn("0123456789abcdef012345", redacted)


class TestSchedulerAndOom(unittest.TestCase):
    def test_unit_rejects_no_gpu_and_insufficient_vram_and_releases(self) -> None:
        scheduler = ResourceScheduler(vram_safety_ratio=0.9, max_concurrent_jobs=1)

        no_gpu = HardwareSnapshot(
            cpu_count=4,
            total_ram_gb=16.0,
            available_ram_gb=14.0,
            disk_free_gb=50.0,
            gpu_status="no_gpu_present",
            gpu_model=None,
            total_vram_gb=None,
            available_vram_gb=None,
            gpu_error=None,
        )
        with self.assertRaises(ResourceRejectedError) as ctx:
            scheduler.try_allocate(
                job_id="job-1",
                method="qlora",
                hyperparams={"batchSize": 1, "precision": "nf4"},
                hardware=no_gpu,
            )
        self.assertEqual(ctx.exception.code, "NO_GPU_AVAILABLE")

        tiny_gpu = _gpu_snapshot(vram_gb=4.0)
        with self.assertRaises(ResourceRejectedError) as ctx:
            scheduler.try_allocate(
                job_id="job-2",
                method="full_finetune",
                hyperparams={"batchSize": 2, "precision": "bf16"},
                hardware=tiny_gpu,
                parameter_count_b=7.0,
            )
        self.assertEqual(ctx.exception.code, "INSUFFICIENT_VRAM")

        # Auto-tunes & releases cleanly
        good_gpu = _gpu_snapshot(vram_gb=16.0)
        alloc = scheduler.try_allocate(
            job_id="job-3",
            method="qlora",
            hyperparams={"batchSize": 4, "precision": "nf4", "gradientCheckpointing": False, "maxSeqLen": 2048},
            hardware=good_gpu,
            parameter_count_b=7.0,
        )
        self.assertEqual(scheduler.active_job_count, 1)
        self.assertTrue(alloc.tuned_hyperparams["gradientCheckpointing"])
        scheduler.release("job-3")
        self.assertEqual(scheduler.active_job_count, 0)

    def test_unit_oom_progressive_retry_and_stop(self) -> None:
        hp: dict[str, Any] = {
            "batchSize": 2,
            "gradientAccumulationSteps": 2,
            "precision": "bf16",
            "maxSeqLen": 1024,
            "gradientCheckpointing": False,
        }
        hp1, _ = plan_oom_retry(hp, attempt=0, max_retries=3)
        self.assertIsNotNone(hp1)
        self.assertTrue(hp1["gradientCheckpointing"])
        hp2, _ = plan_oom_retry(hp1 or hp, attempt=1, max_retries=3)
        self.assertEqual((hp2 or {})["batchSize"], 1)
        stop, _ = plan_oom_retry(hp2 or hp, attempt=3, max_retries=3)
        self.assertIsNone(stop)


class TestStreamingStorageAndCheckpoints(unittest.TestCase):
    def test_real_local_streaming_download_upload_and_sha256(self) -> None:
        # [REAL LOCAL]
        payload = b"DROE-STREAMING-BLOB-" * 2048
        expected_sha = hashlib.sha256(payload).hexdigest()
        received: dict[str, bytes | str] = {}

        class StorageHandler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def do_GET(self) -> None:  # noqa: N802
                if self.path == "/redir":
                    self.send_response(302)
                    self.send_header("Location", "http://127.0.0.1:9999/bad")
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def do_PUT(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                received["body"] = self.rfile.read(length)
                received["sha"] = self.headers.get("X-DROE-Artifact-SHA256", "")
                self.send_response(200)
                self.end_headers()

        srv = ThreadingHTTPServer(("127.0.0.1", 0), StorageHandler)
        port = srv.server_address[1]
        thread = threading.Thread(target=srv.serve_forever, daemon=True)
        thread.start()
        try:
            cfg = WorkerConfig(allow_loopback=True, require_https_transfers=False)
            with tempfile.TemporaryDirectory() as tmp:
                dest = Path(tmp) / "ds.bin"
                res = stream_download_to_file(
                    f"http://127.0.0.1:{port}/ds.bin",
                    dest,
                    cfg,
                    expected_sha256=expected_sha,
                )
                self.assertEqual(res.sha256, expected_sha)
                self.assertEqual(res.size_bytes, len(payload))

                # Wrong SHA-256 rejected and temp file removed
                with self.assertRaises(SecurityError) as ctx:
                    stream_download_to_file(
                        f"http://127.0.0.1:{port}/ds.bin",
                        Path(tmp) / "bad.bin",
                        cfg,
                        expected_sha256="0" * 64,
                    )
                self.assertEqual(ctx.exception.code, "SHA256_MISMATCH")

                # Redirect blocked (SSRF defense)
                with self.assertRaises(SecurityError) as ctx:
                    stream_download_to_file(
                        f"http://127.0.0.1:{port}/redir",
                        Path(tmp) / "redir.bin",
                        cfg,
                    )
                self.assertEqual(ctx.exception.code, "REDIRECT_BLOCKED")

                # Streaming upload preserves exact bytes and SHA header
                up = stream_upload_file(dest, f"http://127.0.0.1:{port}/upload", cfg, expected_sha256=expected_sha)
                self.assertEqual(up.sha256, expected_sha)
                self.assertEqual(received["body"], payload)
                self.assertEqual(received["sha"], expected_sha)
        finally:
            srv.shutdown()
            srv.server_close()

    def test_real_local_checkpoint_save_load_and_tamper_detection(self) -> None:
        # [REAL LOCAL]
        with tempfile.TemporaryDirectory() as tmp:
            ckpt_dir = Path(tmp) / "ckpt"
            ckpt_dir.mkdir()
            w = ckpt_dir / "model.safetensors"
            w.write_bytes(b"real-bytes")
            sha = hashlib.sha256(b"real-bytes").hexdigest()
            save_checkpoint_manifest(
                ckpt_dir,
                CheckpointManifest(
                    job_id="job-ckpt-1",
                    step=12,
                    epoch=1.5,
                    loss=0.31,
                    dataloader_cursor=120,
                    method="lora",
                    base_model_id="org/model",
                    base_model_revision="rev123",
                    weights_file=w.name,
                    weights_sha256=sha,
                    optimizer_state_file=None,
                    scheduler_state_file=None,
                    rng_state_file=None,
                    hyperparams={"batchSize": 1},
                    saved_at_ms=int(time.time() * 1000),
                ),
            )
            loaded = load_checkpoint_manifest(ckpt_dir)
            self.assertEqual(loaded.step, 12)
            self.assertEqual(loaded.dataloader_cursor, 120)

            # Tamper weights -> rejected
            w.write_bytes(b"corrupted-bytes")
            with self.assertRaises(BackendError) as ctx:
                load_checkpoint_manifest(ckpt_dir)
            self.assertEqual(ctx.exception.code, "CHECKPOINT_INTEGRITY_FAILED")


class TestWorkerServiceLifecycle(unittest.TestCase):
    def test_unit_job_oom_retry_completion_and_idempotency(self) -> None:
        # [UNIT/MOCK]
        with tempfile.TemporaryDirectory() as tmp:
            fake = _FakeTrainingBackend(fail_oom_times=1)
            cfg = WorkerConfig(data_dir=Path(tmp), hmac_secret="test-secret-1234", max_oom_retries=2)
            svc = WorkerService(
                cfg,
                hardware_fn=lambda: _gpu_snapshot(24.0),
                backends={"text": fake, "image": ImageTrainingPort(), "audio": AudioTrainingPort(), "video": VideoTrainingPort()},
            )

            spec = _base_spec("job-oom-1")
            submitted = svc.submit_job(payload={"spec": spec}, idempotency_key="idem-oom-1")
            # Duplicate idempotency key returns same job without double-launching
            dup = svc.submit_job(payload={"spec": spec}, idempotency_key="idem-oom-1")
            self.assertEqual(submitted["jobId"], dup["jobId"])

            final = svc.wait_for_job("job-oom-1")
            self.assertEqual(final["state"], "completed")
            self.assertEqual(len(fake.calls), 2)  # 1st OOM, 2nd succeeded with gradientCheckpointing=True
            self.assertTrue(fake.calls[1]["hyperparams"]["gradientCheckpointing"])
            self.assertEqual(svc.scheduler.active_job_count, 0)

    def test_unit_cancel_resume_and_restart_recovery(self) -> None:
        # [UNIT/MOCK]
        with tempfile.TemporaryDirectory() as tmp:
            fake = _FakeTrainingBackend(sleep_sec=2.0)
            cfg = WorkerConfig(data_dir=Path(tmp), hmac_secret="test-secret-1234")
            svc = WorkerService(
                cfg,
                hardware_fn=lambda: _gpu_snapshot(24.0),
                backends={"text": fake},
            )
            svc.submit_job(payload={"spec": _base_spec("job-cancel-1")}, idempotency_key="idem-cancel-1")
            time.sleep(0.08)
            cancel_res = svc.cancel_job("job-cancel-1")
            self.assertTrue(cancel_res["accepted"])
            final = svc.wait_for_job("job-cancel-1")
            self.assertEqual(final["state"], "cancelled")
            self.assertEqual(svc.scheduler.active_job_count, 0)

            # Simulate process restart with an in-flight job that has a checkpoint
            svc.store.create_job(
                job_id="job-restart-1",
                spec=_base_spec("job-restart-1", resumeFromCheckpointUri="local://job-restart-1/output"),
                transfers=None,
                idempotency_key="idem-restart-1",
                initial_state="running",
            )
            svc2 = WorkerService(
                cfg,
                hardware_fn=lambda: _gpu_snapshot(24.0),
                backends={"text": _FakeTrainingBackend()},
            )
            recovered = svc2.get_job_status("job-restart-1")
            self.assertEqual(recovered["state"], "paused_checkpoint")
            svc2.resume_job("job-restart-1")
            after_resume = svc2.wait_for_job("job-restart-1")
            self.assertEqual(after_resume["state"], "completed")

    def test_unit_honest_license_and_media_port_rejections(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg = WorkerConfig(data_dir=Path(tmp), hmac_secret="test-secret-1234")
            svc = WorkerService(cfg, hardware_fn=lambda: _gpu_snapshot(24.0))

            # Unverified license rejected
            unverified = _base_spec("job-lic-1", license={"spdxId": "UNKNOWN", "licenseStatus": "review_required"})
            with self.assertRaises(ServiceError) as ctx:
                svc.submit_job(payload={"spec": unverified}, idempotency_key="idem-lic-1")
            self.assertEqual(ctx.exception.code, "LICENSE_NOT_VERIFIED")

            # Unpinned revision rejected
            unpinned = _base_spec("job-rev-1", baseModelRevision="latest")
            with self.assertRaises(ServiceError) as ctx:
                svc.submit_job(payload={"spec": unpinned}, idempotency_key="idem-rev-1")
            self.assertEqual(ctx.exception.code, "UNPINNED_MODEL_REVISION")

            # Image/audio/video ports honestly return 503 MODALITY/BACKEND_UNAVAILABLE
            for mod in ("image", "audio", "video"):
                spec = _base_spec(f"job-{mod}-1", modality=mod)
                with self.assertRaises(ServiceError) as ctx:
                    svc.submit_job(payload={"spec": spec}, idempotency_key=f"idem-{mod}-1")
                self.assertEqual(ctx.exception.status_code, 503)

            # TextHuggingFaceBackend validates method separation cleanly
            txt = TextHuggingFaceBackend()
            self.assertEqual(txt._build_training_profile("qlora", {})["quantization"], "4bit-nf4")
            self.assertEqual(txt._build_training_profile("lora", {})["trainableScope"], "adapter_only")
            self.assertEqual(txt._build_training_profile("full_finetune", {})["trainableScope"], "all_parameters")

    def test_real_local_http_health_endpoint(self) -> None:
        # [REAL LOCAL]
        with tempfile.TemporaryDirectory() as tmp:
            cfg = WorkerConfig(data_dir=Path(tmp), hmac_secret="http-secret-1234")
            svc = WorkerService(cfg)
            srv = build_http_server("127.0.0.1", 0, svc)
            port = srv.server_address[1]
            t = threading.Thread(target=srv.serve_forever, daemon=True)
            t.start()
            try:
                import urllib.request

                with urllib.request.urlopen(f"http://127.0.0.1:{port}/v1/health", timeout=3) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(data["ok"])
                self.assertTrue(data["authConfigured"])
                self.assertNotIn("http-secret-1234", json.dumps(data))
            finally:
                srv.shutdown()
                srv.server_close()


class TestBatch6Fixes(unittest.TestCase):
    def test_real_local_replay_guard_survives_restart_and_handles_concurrency(self) -> None:
        # [REAL LOCAL]
        import concurrent.futures

        with tempfile.TemporaryDirectory() as tmp:
            replay_path = Path(tmp) / "replay_cache.json"
            secret = "persistent-replay-secret-9999"
            cfg = WorkerConfig(data_dir=Path(tmp), hmac_secret=secret, require_auth=True)
            now_ms = int(time.time() * 1000)
            sig = compute_hmac_signature(
                secret=secret,
                method="POST",
                pathname="/v1/jobs",
                body_bytes=b"{}",
                timestamp_ms=str(now_ms),
            )
            headers = {"X-DROE-Timestamp": str(now_ms), "X-DROE-Signature": sig}

            auth1 = RequestAuthenticator(cfg, replay_store_path=replay_path)
            auth1.verify(method="POST", pathname="/v1/jobs", body_bytes=b"{}", headers=headers, now_ms=now_ms)

            # Raw signature must NOT be stored on disk (only SHA-256 hash)
            disk_text = replay_path.read_text(encoding="utf-8")
            self.assertNotIn(sig, disk_text)
            self.assertNotIn(secret, disk_text)

            # Simulate full worker restart with fresh RequestAuthenticator on same path
            auth2 = RequestAuthenticator(cfg, replay_store_path=replay_path)
            with self.assertRaises(SecurityError) as ctx:
                auth2.verify(method="POST", pathname="/v1/jobs", body_bytes=b"{}", headers=headers, now_ms=now_ms + 10)
            self.assertEqual(ctx.exception.code, "REPLAY_DETECTED")

            # Concurrency race: 12 parallel threads send the same fresh signed request; exactly 1 wins
            race_ms = now_ms + 50
            race_sig = compute_hmac_signature(
                secret=secret, method="GET", pathname="/v1/capabilities", body_bytes=b"", timestamp_ms=str(race_ms)
            )
            race_hdrs = {"X-DROE-Timestamp": str(race_ms), "X-DROE-Signature": race_sig}

            def _attempt(_: int) -> str:
                try:
                    RequestAuthenticator(cfg, replay_store_path=replay_path).verify(
                        method="GET", pathname="/v1/capabilities", body_bytes=b"", headers=race_hdrs, now_ms=race_ms
                    )
                    return "ok"
                except SecurityError as exc:
                    return exc.code

            with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
                outcomes = list(pool.map(_attempt, range(12)))
            self.assertEqual(outcomes.count("ok"), 1)
            self.assertEqual(outcomes.count("REPLAY_DETECTED"), 11)

    def test_real_local_streaming_chunked_body_limit(self) -> None:
        # [REAL LOCAL] Exercises worker.app.read_stream_bounded directly without Content-Length
        import asyncio
        from worker.app import read_stream_bounded

        async def _run() -> None:
            consumed_chunks = 0

            async def _small_stream():
                for part in (b"ab", b"cd", b"ef"):
                    yield part

            data = await read_stream_bounded(_small_stream(), 6)
            self.assertEqual(data, b"abcdef")

            async def _oversized_chunked_stream():
                nonlocal consumed_chunks
                for _ in range(10):
                    consumed_chunks += 1
                    yield b"0123456789"

            with self.assertRaises(ServiceError) as ctx:
                await read_stream_bounded(_oversized_chunked_stream(), 25)
            self.assertEqual(ctx.exception.status_code, 413)
            self.assertEqual(consumed_chunks, 3)  # Aborted immediately on 3rd chunk (30 > 25)

        asyncio.run(_run())

    def test_real_local_full_checkpoint_sidecar_integrity_and_rng_restore(self) -> None:
        # [REAL LOCAL]
        import random
        from worker.backends.text_hf import restore_rng_state_file, save_rng_state_file

        with tempfile.TemporaryDirectory() as tmp:
            ckpt = Path(tmp) / "ckpt"
            ckpt.mkdir()
            w = ckpt / "model.safetensors"
            opt = ckpt / "optimizer_state.pt"
            sched = ckpt / "scheduler_state.pt"
            w.write_bytes(b"weights-v1")
            opt.write_bytes(b"opt-v1")
            sched.write_bytes(b"sched-v1")

            random.seed(42)
            _ = random.random()
            rng_file, rng_sha = save_rng_state_file(ckpt / "rng_state.json")
            expected_next = random.random()

            # Advance RNG and restore -> must reproduce exact sequence
            _ = random.random()
            _ = random.random()
            restore_rng_state_file(ckpt / rng_file)
            self.assertEqual(random.random(), expected_next)

            save_checkpoint_manifest(
                ckpt,
                CheckpointManifest(
                    job_id="job-full-ckpt",
                    step=10,
                    epoch=1.0,
                    loss=0.25,
                    dataloader_cursor=42,
                    method="lora",
                    base_model_id="org/model",
                    base_model_revision="abc123",
                    weights_file=w.name,
                    weights_sha256=hashlib.sha256(b"weights-v1").hexdigest(),
                    optimizer_state_file=opt.name,
                    scheduler_state_file=sched.name,
                    rng_state_file=rng_file,
                    hyperparams={"batchSize": 2, "learningRate": 0.0002},
                    saved_at_ms=int(time.time() * 1000),
                    optimizer_state_sha256=hashlib.sha256(b"opt-v1").hexdigest(),
                    scheduler_state_sha256=hashlib.sha256(b"sched-v1").hexdigest(),
                    rng_state_sha256=rng_sha,
                    dataset_sha256="d" * 64,
                ),
            )
            loaded = load_checkpoint_manifest(ckpt)
            self.assertEqual(loaded.dataloader_cursor, 42)
            self.assertEqual(loaded.optimizer_state_file, "optimizer_state.pt")
            self.assertEqual(loaded.scheduler_state_file, "scheduler_state.pt")

            # Tamper optimizer state -> rejected!
            opt.write_bytes(b"tampered-opt")
            with self.assertRaises(BackendError) as ctx:
                load_checkpoint_manifest(ckpt)
            self.assertEqual(ctx.exception.code, "CHECKPOINT_OPTIMIZER_INTEGRITY_FAILED")

    def test_real_local_dataset_jsonl_parsing_and_license_gates(self) -> None:
        # [REAL LOCAL]
        from worker.backends.text_hf import load_text_training_records

        with tempfile.TemporaryDirectory() as tmp:
            ds = Path(tmp) / "train.jsonl"
            ds.write_text(
                '\n'.join(
                    [
                        json.dumps({"text": "مرحبا بالعالم"}),
                        json.dumps({"prompt": "سؤال", "completion": "جواب"}),
                        json.dumps({"messages": [{"role": "user", "content": "اختبار"}]}),
                    ]
                ),
                encoding="utf-8",
            )
            rows = load_text_training_records(ds)
            self.assertEqual(len(rows), 3)
            self.assertEqual(rows[0], "مرحبا بالعالم")
            self.assertIn("سؤال", rows[1])

        backend = TextHuggingFaceBackend()
        # Non-commercial dataset rejected when requireCommercialUse=True
        with self.assertRaises(BackendError) as ctx:
            backend.validate_source_and_license(
                _base_spec(
                    "job-nc-1",
                    requireCommercialUse=True,
                    license={
                        "spdxId": "Apache-2.0",
                        "commercialUseAllowed": True,
                        "licenseStatus": "verified",
                        "verifiedAt": int(time.time() * 1000),
                    },
                    datasetLicense={
                        "spdxId": "NON_COMMERCIAL",
                        "commercialUseAllowed": False,
                        "licenseStatus": "verified",
                        "verifiedAt": int(time.time() * 1000),
                    },
                )
            )
        self.assertEqual(ctx.exception.code, "COMMERCIAL_LICENSE_REQUIRED")

        # Closed-API outputs rejected
        with self.assertRaises(BackendError) as ctx:
            backend.validate_source_and_license(_base_spec("job-closed-1", containsClosedApiOutputs=True))
        self.assertEqual(ctx.exception.code, "CLOSED_API_DISTILLATION_BLOCKED")


if __name__ == "__main__":
    unittest.main()
