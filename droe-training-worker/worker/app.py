"""FastAPI application entry point for DROE Training Worker.

Exposes the vendor-neutral HTTP API compatible with DROE `RemoteHttpWorkerAdapter`:
- GET  /v1/health
- GET  /v1/capabilities
- POST /v1/jobs
- GET  /v1/jobs/{job_id}
- GET  /v1/jobs/{job_id}/logs
- POST /v1/jobs/{job_id}/cancel
- POST /v1/jobs/{job_id}/resume
"""

from __future__ import annotations

import json
from typing import Any, AsyncIterator

from .config import WorkerConfig
from .security import SecurityError
from .service import ServiceError, WorkerService


async def read_stream_bounded(stream: AsyncIterator[bytes], max_bytes: int) -> bytes:
    """Reads an async byte stream chunk-by-chunk, aborting immediately on overflow.

    Works for both Content-Length and Transfer-Encoding: chunked requests.
    """
    chunks: list[bytes] = []
    total = 0
    async for chunk in stream:
        if not chunk:
            continue
        total += len(chunk)
        if total > max_bytes:
            raise ServiceError(413, "PAYLOAD_TOO_LARGE", "Streaming request body exceeds worker limit.")
        chunks.append(chunk)
    return b"".join(chunks)


def create_app(
    config: WorkerConfig | None = None,
    service: WorkerService | None = None,
) -> Any:
    from fastapi import FastAPI, Request
    from fastapi.responses import JSONResponse

    cfg = config or WorkerConfig.from_env()
    svc = service or WorkerService(cfg)

    app = FastAPI(
        title="DROE Training Worker",
        version="0.1.0",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )

    def _error_response(status_code: int, code: str, message: str) -> JSONResponse:
        return JSONResponse(
            status_code=status_code,
            content={"ok": False, "error": {"code": code, "message": message}},
        )

    async def _read_and_auth(request: Request, *, expect_json: bool = False) -> tuple[bytes, dict[str, Any]]:
        content_len = request.headers.get("content-length")
        if content_len:
            try:
                if int(content_len) > cfg.max_request_body_bytes:
                    raise ServiceError(413, "PAYLOAD_TOO_LARGE", "Request body exceeds worker limit.")
            except ValueError:
                raise ServiceError(400, "INVALID_CONTENT_LENGTH", "Malformed Content-Length header.")
        raw = await read_stream_bounded(request.stream(), cfg.max_request_body_bytes)

        svc.authenticator.verify(
            method=request.method,
            pathname=request.url.path,
            body_bytes=raw,
            headers=dict(request.headers),
        )

        parsed: dict[str, Any] = {}
        if expect_json:
            try:
                loaded = json.loads(raw.decode("utf-8") or "{}")
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise ServiceError(400, "INVALID_JSON", "Malformed JSON request body.") from exc
            if not isinstance(loaded, dict):
                raise ServiceError(400, "INVALID_JSON", "JSON request body must be an object.")
            parsed = loaded
        return raw, parsed

    @app.get("/v1/health")
    async def health() -> JSONResponse:
        return JSONResponse(status_code=200, content=svc.get_health())

    @app.get("/v1/capabilities")
    async def capabilities(request: Request) -> JSONResponse:
        try:
            await _read_and_auth(request)
            return JSONResponse(status_code=200, content=svc.get_capabilities())
        except SecurityError as exc:
            return _error_response(exc.status_code, exc.code, exc.message)
        except ServiceError as exc:
            return _error_response(exc.status_code, exc.code, exc.message)

    @app.post("/v1/jobs")
    async def submit_job(request: Request) -> JSONResponse:
        try:
            _, body = await _read_and_auth(request, expect_json=True)
            idem = request.headers.get("idempotency-key")
            result = svc.submit_job(payload=body, idempotency_key=idem)
            return JSONResponse(status_code=202, content=result)
        except SecurityError as exc:
            return _error_response(exc.status_code, exc.code, exc.message)
        except ServiceError as exc:
            return _error_response(exc.status_code, exc.code, exc.message)

    @app.get("/v1/jobs/{job_id}")
    async def get_job(job_id: str, request: Request) -> JSONResponse:
        try:
            await _read_and_auth(request)
            return JSONResponse(status_code=200, content=svc.get_job_status(job_id))
        except SecurityError as exc:
            return _error_response(exc.status_code, exc.code, exc.message)
        except ServiceError as exc:
            return _error_response(exc.status_code, exc.code, exc.message)

    @app.get("/v1/jobs/{job_id}/logs")
    async def get_job_logs(job_id: str, request: Request) -> JSONResponse:
        try:
            await _read_and_auth(request)
            return JSONResponse(status_code=200, content=svc.get_job_logs(job_id))
        except SecurityError as exc:
            return _error_response(exc.status_code, exc.code, exc.message)
        except ServiceError as exc:
            return _error_response(exc.status_code, exc.code, exc.message)

    @app.post("/v1/jobs/{job_id}/cancel")
    async def cancel_job(job_id: str, request: Request) -> JSONResponse:
        try:
            await _read_and_auth(request, expect_json=True)
            return JSONResponse(status_code=200, content=svc.cancel_job(job_id))
        except SecurityError as exc:
            return _error_response(exc.status_code, exc.code, exc.message)
        except ServiceError as exc:
            return _error_response(exc.status_code, exc.code, exc.message)

    @app.post("/v1/jobs/{job_id}/resume")
    async def resume_job(job_id: str, request: Request) -> JSONResponse:
        try:
            _, body = await _read_and_auth(request, expect_json=True)
            transfers = body.get("transfers") if isinstance(body, dict) else None
            return JSONResponse(status_code=202, content=svc.resume_job(job_id, transfers=transfers))
        except SecurityError as exc:
            return _error_response(exc.status_code, exc.code, exc.message)
        except ServiceError as exc:
            return _error_response(exc.status_code, exc.code, exc.message)

    return app


# Lazy ASGI module-level instance when uvicorn imports `worker.app:app`
def __getattr__(name: str) -> Any:
    if name == "app":
        return create_app()
    raise AttributeError(name)
