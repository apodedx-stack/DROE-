"""Streaming file transfer & SHA-256 integrity helpers aligned with ArtifactStorePort.

Guarantees:
- Streams bytes in fixed chunks (never loads full model weights into RAM)
- Computes & verifies SHA-256 before and after transfer
- Validates presigned URLs against SSRF policy and blocks HTTP redirects
- Writes atomically via temp file + rename inside the worker data root
"""

from __future__ import annotations

import hashlib
import os
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path

from .config import WorkerConfig
from .security import SecurityError, assert_safe_sha256, validate_safe_external_url

CHUNK_SIZE = 1024 * 1024  # 1 MiB streaming buffer


@dataclass(frozen=True)
class TransferResult:
    path: Path
    sha256: str
    size_bytes: int


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[no-untyped-def]
        raise SecurityError(
            400,
            "REDIRECT_BLOCKED",
            f"Blocked HTTP redirect ({code}) during external transfer to prevent SSRF.",
        )


def compute_file_sha256(file_path: Path) -> tuple[str, int]:
    """Computes SHA-256 and byte length by streaming the file."""
    hasher = hashlib.sha256()
    total = 0
    with file_path.open("rb") as fh:
        while True:
            chunk = fh.read(CHUNK_SIZE)
            if not chunk:
                break
            hasher.update(chunk)
            total += len(chunk)
    return hasher.hexdigest(), total


def verify_file_sha256(file_path: Path, expected_sha256: str) -> TransferResult:
    """Verifies a local file against its expected SHA-256 digest."""
    expected = assert_safe_sha256(expected_sha256, "expectedSha256")
    actual, size_bytes = compute_file_sha256(file_path)
    if actual.lower() != expected:
        raise SecurityError(
            400,
            "SHA256_MISMATCH",
            f"SHA-256 mismatch: expected {expected[:12]}..., got {actual[:12]}...",
        )
    return TransferResult(path=file_path, sha256=actual, size_bytes=size_bytes)


def stream_download_to_file(
    url: str,
    dest_path: Path,
    config: WorkerConfig,
    *,
    expected_sha256: str | None = None,
    max_bytes: int | None = None,
) -> TransferResult:
    """Streams an external presigned URL directly to disk with SSRF & SHA-256 checks."""
    safe_url = validate_safe_external_url(
        url,
        allow_private=config.allow_private_endpoints,
        allow_loopback=config.allow_loopback,
        require_https=config.require_https_transfers,
        allowed_hosts=config.allowed_transfer_hosts,
    )
    if expected_sha256 is not None:
        expected_sha256 = assert_safe_sha256(expected_sha256, "expectedSha256")

    limit = max_bytes if max_bytes is not None else config.max_download_bytes
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dest_path.with_name(f".{dest_path.name}.part-{os.getpid()}")

    opener = urllib.request.build_opener(_NoRedirectHandler())
    req = urllib.request.Request(safe_url, method="GET")
    hasher = hashlib.sha256()
    total = 0

    try:
        with opener.open(req, timeout=config.transfer_timeout_seconds) as resp:
            status = getattr(resp, "status", 200)
            if status < 200 or status >= 300:
                raise SecurityError(502, "DOWNLOAD_FAILED", f"Transfer returned HTTP {status}.")
            with tmp_path.open("wb") as out:
                while True:
                    chunk = resp.read(CHUNK_SIZE)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > limit:
                        raise SecurityError(
                            413,
                            "DOWNLOAD_TOO_LARGE",
                            f"Download exceeded safety limit of {limit} bytes.",
                        )
                    hasher.update(chunk)
                    out.write(chunk)
                out.flush()
                os.fsync(out.fileno())
    except SecurityError:
        tmp_path.unlink(missing_ok=True)
        raise
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        tmp_path.unlink(missing_ok=True)
        raise SecurityError(502, "DOWNLOAD_FAILED", f"Streaming download failed: {exc}") from exc

    actual_sha = hasher.hexdigest()
    if expected_sha256 is not None and actual_sha.lower() != expected_sha256:
        tmp_path.unlink(missing_ok=True)
        raise SecurityError(
            400,
            "SHA256_MISMATCH",
            f"Downloaded file SHA-256 mismatch: expected {expected_sha256[:12]}..., got {actual_sha[:12]}...",
        )

    os.replace(tmp_path, dest_path)
    return TransferResult(path=dest_path, sha256=actual_sha, size_bytes=total)


def stream_upload_file(
    source_path: Path,
    url: str,
    config: WorkerConfig,
    *,
    method: str = "PUT",
    expected_sha256: str | None = None,
) -> TransferResult:
    """Streams a local artifact file to a presigned upload URL with SHA-256 verification."""
    safe_url = validate_safe_external_url(
        url,
        allow_private=config.allow_private_endpoints,
        allow_loopback=config.allow_loopback,
        require_https=config.require_https_transfers,
        allowed_hosts=config.allowed_transfer_hosts,
    )
    if method.upper() not in {"PUT", "POST"}:
        raise SecurityError(400, "INVALID_UPLOAD_METHOD", "Only PUT/POST upload methods are allowed.")

    if expected_sha256 is not None:
        verified = verify_file_sha256(source_path, expected_sha256)
    else:
        sha, size_bytes = compute_file_sha256(source_path)
        verified = TransferResult(path=source_path, sha256=sha, size_bytes=size_bytes)

    opener = urllib.request.build_opener(_NoRedirectHandler())
    headers = {
        "Content-Type": "application/octet-stream",
        "Content-Length": str(verified.size_bytes),
        "X-DROE-Artifact-SHA256": verified.sha256,
    }

    with source_path.open("rb") as stream:
        req = urllib.request.Request(safe_url, data=stream, headers=headers, method=method.upper())
        try:
            with opener.open(req, timeout=config.transfer_timeout_seconds) as resp:
                status = getattr(resp, "status", 200)
                if status < 200 or status >= 300:
                    raise SecurityError(502, "UPLOAD_FAILED", f"Upload returned HTTP {status}.")
        except SecurityError:
            raise
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise SecurityError(502, "UPLOAD_FAILED", f"Streaming upload failed: {exc}") from exc

    return verified
