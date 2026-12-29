# DROE Training Worker

Independent, portable Python + FastAPI training worker designed to integrate with DROE Self-Development (`RemoteHttpWorkerAdapter` / `TrainingWorkerPort`) without coupling to any single GPU provider or hosting vendor.

## API Routes
- `GET /v1/health` — Public minimal liveness check (zero secrets).
- `GET /v1/capabilities` — Authenticated real hardware snapshot (`no_gpu_present` vs `gpu_detection_failed` vs `gpu_detected`), backend readiness, and resource allocations.
- `POST /v1/jobs` — Authenticated job submission (`Idempotency-Key`, structured spec only, rejects shell/command fields).
- `GET /v1/jobs/{jobId}` — Authenticated authoritative job status and sanitized logs.
- `GET /v1/jobs/{jobId}/logs` — Authenticated sanitized logs.
- `POST /v1/jobs/{jobId}/cancel` — Authenticated graceful cancellation.
- `POST /v1/jobs/{jobId}/resume` — Authenticated resume from saved checkpoint state.

## Security
- HMAC-SHA256 verification matching DROE `buildWorkerHmacHeaders` (`timestamp.METHOD.pathname.sha256(body)`).
- Replay protection using timestamp skew window (`DROE_WORKER_MAX_CLOCK_SKEW_MS`) and a bounded signature cache.
- Optional constant-time Bearer token check (`DROE_WORKER_BEARER_TOKEN`).
- Fail-closed `403` when `DROE_WORKER_REQUIRE_AUTH=true` and no credentials are configured.
- Strict SSRF guard + blocked HTTP redirects on streaming downloads/uploads.
- Path traversal protection and secret redaction across logs.
- Unconditionally forbids arbitrary shell/command/script keys.

## Modality Status (Honest)
- **Text (`qlora`, `lora`, `full_finetune`)**: Backend implemented in `worker/backends/text_hf.py` with lazy optional ML imports (`requirements-ml.txt`), license/revision gates, and SHA-256 checkpoint manifests. Requires a real GPU host with `requirements-ml.txt` to execute actual training.
- **Image / Audio / Video**: Independent port contracts defined in `worker/backends/media_ports.py`. They explicitly report unavailable (`503`) until real GPU backends are added and tested on real hardware.
- **Durable External Storage**: Presigned streaming download/upload client with SHA-256 checks is implemented in `worker/storage.py`. External cloud storage (R2/S3/HF Hub) must be wired separately; local disk is not claimed to be durable cloud storage.

## Local Tests (no GPU required)
```bash
python3 -m unittest discover -s tests -v
```
