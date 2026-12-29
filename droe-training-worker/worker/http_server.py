"""Zero-dependency stdlib HTTP server wrapper around WorkerService.

Provides identical API routes and HMAC/replay verification to `worker.app`
for isolated contract tests and environments without FastAPI/uvicorn installed.
"""

from __future__ import annotations

import json
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import urlparse

from .security import SecurityError
from .service import ServiceError, WorkerService

JOB_PATH_RE = re.compile(r"^/v1/jobs/([^/]+)$")
JOB_LOGS_RE = re.compile(r"^/v1/jobs/([^/]+)/logs$")
JOB_CANCEL_RE = re.compile(r"^/v1/jobs/([^/]+)/cancel$")
JOB_RESUME_RE = re.compile(r"^/v1/jobs/([^/]+)/resume$")


def build_http_server(
    host: str,
    port: int,
    service: WorkerService,
) -> ThreadingHTTPServer:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            # Suppress noisy stdout access logs (and avoid accidental header leakage)
            return

        def _send_json(self, status_code: int, payload: dict[str, Any]) -> None:
            encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status_code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(encoded)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(encoded)

        def _read_body_checked(self) -> bytes:
            raw_len = self.headers.get("Content-Length", "0")
            try:
                length = int(raw_len)
            except ValueError as exc:
                raise ServiceError(400, "INVALID_CONTENT_LENGTH", "Invalid Content-Length.") from exc
            if length < 0:
                raise ServiceError(400, "INVALID_CONTENT_LENGTH", "Negative Content-Length.")
            if length > service.config.max_request_body_bytes:
                raise ServiceError(413, "PAYLOAD_TOO_LARGE", "Request body exceeds worker limit.")
            return self.rfile.read(length) if length > 0 else b""

        def _handle(self, method: str) -> None:
            pathname = urlparse(self.path).path
            try:
                if method == "GET" and pathname == "/v1/health":
                    self._send_json(200, service.get_health())
                    return

                body_bytes = self._read_body_checked() if method == "POST" else b""
                service.authenticator.verify(
                    method=method,
                    pathname=pathname,
                    body_bytes=body_bytes,
                    headers={k: v for k, v in self.headers.items()},
                )

                if method == "GET" and pathname == "/v1/capabilities":
                    self._send_json(200, service.get_capabilities())
                    return

                if method == "POST" and pathname == "/v1/jobs":
                    payload = self._parse_json(body_bytes)
                    idem = self.headers.get("Idempotency-Key")
                    self._send_json(202, service.submit_job(payload=payload, idempotency_key=idem))
                    return

                m_job = JOB_PATH_RE.match(pathname)
                if method == "GET" and m_job:
                    self._send_json(200, service.get_job_status(m_job.group(1)))
                    return

                m_logs = JOB_LOGS_RE.match(pathname)
                if method == "GET" and m_logs:
                    self._send_json(200, service.get_job_logs(m_logs.group(1)))
                    return

                m_cancel = JOB_CANCEL_RE.match(pathname)
                if method == "POST" and m_cancel:
                    self._parse_json(body_bytes)
                    self._send_json(200, service.cancel_job(m_cancel.group(1)))
                    return

                m_resume = JOB_RESUME_RE.match(pathname)
                if method == "POST" and m_resume:
                    payload = self._parse_json(body_bytes)
                    transfers = payload.get("transfers")
                    self._send_json(
                        202,
                        service.resume_job(m_resume.group(1), transfers=transfers),
                    )
                    return

                self._send_json(404, {"ok": False, "error": {"code": "NOT_FOUND", "message": "Route not found."}})
            except SecurityError as exc:
                self._send_json(exc.status_code, {"ok": False, "error": {"code": exc.code, "message": exc.message}})
            except ServiceError as exc:
                self._send_json(exc.status_code, {"ok": False, "error": {"code": exc.code, "message": exc.message}})

        @staticmethod
        def _parse_json(raw: bytes) -> dict[str, Any]:
            if not raw:
                return {}
            try:
                loaded = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise ServiceError(400, "INVALID_JSON", "Malformed JSON request body.") from exc
            if not isinstance(loaded, dict):
                raise ServiceError(400, "INVALID_JSON", "JSON request body must be an object.")
            return loaded

        def do_GET(self) -> None:  # noqa: N802
            self._handle("GET")

        def do_POST(self) -> None:  # noqa: N802
            self._handle("POST")

    return ThreadingHTTPServer((host, port), Handler)
