"""Security primitives for DROE Training Worker.

Implements:
- HMAC-SHA256 verification compatible with DROE `RemoteHttpWorkerAdapter`
- Replay attack prevention (timestamp skew window + bounded signature cache)
- Optional constant-time Bearer token verification
- Strict SSRF validation for presigned transfer URLs and external model sources
- Path traversal protection and safe identifier enforcement
- Shell / arbitrary command rejection
- Log secret redaction
"""

from __future__ import annotations

import fcntl
import hashlib
import hmac
import ipaddress
import json
import os
import re
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any, Mapping
from urllib.parse import urlparse

from .config import WorkerConfig

SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$")
SAFE_SHA256_RE = re.compile(r"^[a-fA-F0-9]{64}$")
SAFE_MODEL_ID_RE = re.compile(r"^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$")
FORBIDDEN_COMMAND_KEYS = frozenset(
    {
        "command",
        "cmd",
        "shell",
        "script",
        "exec",
        "eval",
        "bash",
        "sh",
        "pythonCode",
        "python_code",
        "entrypoint",
        "args",
    }
)

LOG_SECRET_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(
        r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"
    ),
    re.compile(r"Bearer\s+[A-Za-z0-9._\-+/=]+", re.IGNORECASE),
    re.compile(r"\b(?:sk|gsk|rk)-[A-Za-z0-9_-]{12,}\b"),
    re.compile(r"\bAIza[0-9A-Za-z_-]{16,}\b"),
    re.compile(r"\bhf_[0-9A-Za-z]{16,}\b"),
    re.compile(r"\b(?:ghp|gho|ghs|github_pat)_[0-9A-Za-z_]{16,}\b"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(
        r"([?&](?:X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token|sig|signature|token|api_key)=)[^&\s\"'<>]+",
        re.IGNORECASE,
    ),
    re.compile(r"(x-droe-signature\s*[:=]\s*)(?:sha256=)?[a-f0-9]{16,}", re.IGNORECASE),
    re.compile(r"(authorization\s*[:=]\s*)[^\s,;]+", re.IGNORECASE),
)


class SecurityError(Exception):
    """Raised when an authentication, authorization, SSRF, or path check fails."""

    def __init__(self, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


def sanitize_log_text(raw: str, max_length: int = 2000) -> str:
    clean = str(raw)
    for pattern in LOG_SECRET_PATTERNS:
        def _repl(match: re.Match[str]) -> str:
            if match.lastindex and match.group(1):
                return f"{match.group(1)}[REDACTED]"
            return "[REDACTED]"

        clean = pattern.sub(_repl, clean)
    clean = re.sub(r"[\r\n\t]+", " ", clean).strip()
    return f"{clean[:max_length]}..." if len(clean) > max_length else clean


def assert_safe_id(value: str, label: str = "id") -> str:
    trimmed = str(value or "").strip()
    if not SAFE_ID_RE.match(trimmed) or ".." in trimmed:
        raise SecurityError(400, "INVALID_ID", f"Invalid {label}: contains unsafe characters.")
    return trimmed


def assert_safe_sha256(value: str, label: str = "sha256") -> str:
    trimmed = str(value or "").strip().lower()
    if not SAFE_SHA256_RE.match(trimmed):
        raise SecurityError(400, "INVALID_SHA256", f"Invalid {label}: expected 64-char hex digest.")
    return trimmed


def assert_safe_model_id(value: str) -> str:
    trimmed = str(value or "").strip()
    if not SAFE_MODEL_ID_RE.match(trimmed) or ".." in trimmed:
        raise SecurityError(
            400, "INVALID_MODEL_ID", "Model ID must follow safe 'org/model' format."
        )
    return trimmed


def assert_no_shell_payload(payload: Any, path: str = "root") -> None:
    """Rejects arbitrary shell/script/command keys anywhere inside incoming job specs."""
    if isinstance(payload, Mapping):
        for key, value in payload.items():
            if str(key) in FORBIDDEN_COMMAND_KEYS:
                raise SecurityError(
                    400,
                    "SHELL_EXECUTION_FORBIDDEN",
                    f"Arbitrary command field '{key}' is forbidden at {path}.",
                )
            assert_no_shell_payload(value, f"{path}.{key}")
    elif isinstance(payload, list):
        for idx, item in enumerate(payload):
            assert_no_shell_payload(item, f"{path}[{idx}]")


def resolve_safe_path(base_dir: Path, *parts: str) -> Path:
    """Resolves a path strictly inside `base_dir` and rejects symlink escapes / traversal."""
    root = base_dir.resolve()
    candidate = root
    for part in parts:
        cleaned = str(part or "")
        if not cleaned or "\x00" in cleaned or "\\" in cleaned or cleaned.startswith("/"):
            raise SecurityError(400, "INVALID_PATH", "Unsafe path segment rejected.")
        if cleaned in {".", ".."} or ".." in cleaned.split("/"):
            raise SecurityError(400, "PATH_TRAVERSAL", "Path traversal attempt rejected.")
        candidate = candidate / cleaned

    resolved = candidate.resolve()
    try:
        resolved.relative_to(root)
    except ValueError as exc:
        raise SecurityError(400, "PATH_TRAVERSAL", "Resolved path escapes worker storage root.") from exc
    return resolved


def validate_safe_external_url(
    raw_url: str,
    *,
    allow_private: bool = False,
    allow_loopback: bool = False,
    require_https: bool = True,
    allowed_hosts: tuple[str, ...] = (),
) -> str:
    """Strict SSRF validator matching DROE RemoteHttpWorkerAdapter policy."""
    trimmed = str(raw_url or "").strip()
    if not trimmed or "\x00" in trimmed or "\\" in trimmed:
        raise SecurityError(400, "INVALID_URL", "URL is empty or contains invalid characters.")

    parsed = urlparse(trimmed)
    if parsed.scheme not in {"http", "https"}:
        raise SecurityError(400, "INVALID_URL_SCHEME", "Only http/https URLs are permitted.")
    if parsed.username or parsed.password:
        raise SecurityError(400, "EMBEDDED_CREDENTIALS", "Embedded URL credentials are forbidden.")
    if not parsed.hostname:
        raise SecurityError(400, "INVALID_URL_HOST", "URL hostname is missing.")

    bare_host = parsed.hostname.strip("[]").lower()
    if (
        bare_host in {"metadata", "metadata.google.internal"}
        or bare_host.endswith(".internal")
        or bare_host.endswith(".local")
    ):
        raise SecurityError(400, "SSRF_BLOCKED", "Internal metadata or local domain blocked.")

    # Reject hex/octal/bare integer IP obfuscations
    if re.match(r"^\d+$", bare_host) or re.match(r"^0x[0-9a-f]+$", bare_host):
        raise SecurityError(400, "SSRF_BLOCKED", "Obfuscated numeric host blocked.")

    if bare_host == "localhost" or bare_host.endswith(".localhost"):
        if not allow_loopback:
            raise SecurityError(400, "SSRF_BLOCKED", "Loopback host is blocked by policy.")
    else:
        try:
            ip = ipaddress.ip_address(bare_host)
            if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
                ip = ip.ipv4_mapped
            if ip.is_link_local or ip.is_multicast or ip.is_unspecified or ip.is_reserved:
                raise SecurityError(400, "SSRF_BLOCKED", "Link-local or reserved IP blocked.")
            if ip.is_loopback and not allow_loopback:
                raise SecurityError(400, "SSRF_BLOCKED", "Loopback IP is blocked by policy.")
            if ip.is_private and not ip.is_loopback and not allow_private:
                raise SecurityError(400, "SSRF_BLOCKED", "Private network IP is blocked by policy.")
        except ValueError:
            pass  # DNS hostname

    if allowed_hosts:
        normalized = {h.strip("[]").lower() for h in allowed_hosts if h.strip()}
        if bare_host not in normalized:
            raise SecurityError(400, "HOST_NOT_ALLOWLISTED", f"Host '{bare_host}' is not allowlisted.")

    is_loopback_host = bare_host in {"localhost", "127.0.0.1", "::1"}
    if require_https and parsed.scheme != "https" and not (is_loopback_host and allow_loopback):
        raise SecurityError(400, "HTTPS_REQUIRED", "HTTPS is required for external transfers.")

    return trimmed


def compute_hmac_signature(
    *,
    secret: str,
    method: str,
    pathname: str,
    body_bytes: bytes,
    timestamp_ms: str,
) -> str:
    """Computes `sha256=<hex>` matching `buildWorkerHmacHeaders` in DROE."""
    body_hash = hashlib.sha256(body_bytes).hexdigest()
    canonical = f"{timestamp_ms}.{method.upper()}.{pathname}.{body_hash}"
    digest = hmac.new(secret.encode("utf-8"), canonical.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"sha256={digest}"


class ReplayGuard:
    """Bounded, restart-resistant replay cache rejecting duplicate signed requests.

    When `storage_path` is provided, stores SHA-256 digests of consumed keys
    (never raw signatures or tokens) using an advisory file lock + atomic write.
    """

    def __init__(
        self,
        max_size: int = 10_000,
        storage_path: Path | None = None,
    ) -> None:
        self._max_size = max(100, max_size)
        self._storage_path = storage_path
        self._lock_path = (
            storage_path.with_name(f".{storage_path.name}.lock")
            if storage_path is not None
            else None
        )
        self._seen: OrderedDict[str, int] = OrderedDict()
        self._lock = threading.Lock()
        if self._storage_path is not None:
            self._storage_path.parent.mkdir(parents=True, exist_ok=True)
            self._load_unlocked(int(time.time() * 1000))

    @staticmethod
    def _hash_key(raw_key: str) -> str:
        return hashlib.sha256(raw_key.encode("utf-8")).hexdigest()

    def _load_unlocked(self, now_ms: int) -> None:
        if self._storage_path is None or not self._storage_path.exists():
            return
        try:
            data = json.loads(self._storage_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return
        entries = data.get("entries") if isinstance(data, dict) else None
        if not isinstance(entries, dict):
            return
        for key_hash, exp in entries.items():
            try:
                exp_int = int(exp)
            except (TypeError, ValueError):
                continue
            if exp_int > now_ms and isinstance(key_hash, str) and len(key_hash) == 64:
                self._seen[key_hash] = exp_int

    def _persist_unlocked(self) -> None:
        if self._storage_path is None:
            return
        payload = {"schemaVersion": 1, "entries": dict(self._seen)}
        tmp = self._storage_path.with_name(f".{self._storage_path.name}.tmp-{os.getpid()}-{threading.get_ident()}")
        with tmp.open("w", encoding="utf-8") as fh:
            json.dump(payload, fh, separators=(",", ":"))
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, self._storage_path)

    def check_and_record(self, key: str, expires_at_ms: int, now_ms: int) -> bool:
        """Returns True if fresh (recorded); False if already seen within window."""
        hashed = self._hash_key(key)
        with self._lock:
            if self._lock_path is not None:
                self._lock_path.parent.mkdir(parents=True, exist_ok=True)
                with self._lock_path.open("a+", encoding="utf-8") as lock_fh:
                    fcntl.flock(lock_fh.fileno(), fcntl.LOCK_EX)
                    try:
                        # Reload fresh state from disk to stay consistent across processes
                        self._seen.clear()
                        self._load_unlocked(now_ms)
                        if hashed in self._seen:
                            return False
                        self._seen[hashed] = expires_at_ms
                        while len(self._seen) > self._max_size:
                            self._seen.popitem(last=False)
                        self._persist_unlocked()
                        return True
                    finally:
                        fcntl.flock(lock_fh.fileno(), fcntl.LOCK_UN)

            expired_keys = [k for k, exp in self._seen.items() if exp <= now_ms]
            for k in expired_keys:
                self._seen.pop(k, None)
            if hashed in self._seen:
                return False
            self._seen[hashed] = expires_at_ms
            while len(self._seen) > self._max_size:
                self._seen.popitem(last=False)
            return True


class RequestAuthenticator:
    """Verifies HMAC-SHA256 signatures, timestamp skew, durable replay cache, and optional Bearer."""

    def __init__(
        self,
        config: WorkerConfig,
        *,
        replay_store_path: Path | None = None,
    ) -> None:
        self._config = config
        self._replay_guard = ReplayGuard(
            config.max_replay_cache_size,
            storage_path=replay_store_path,
        )

    @property
    def auth_configured(self) -> bool:
        return bool(self._config.hmac_secret or self._config.bearer_token)

    def verify(
        self,
        *,
        method: str,
        pathname: str,
        body_bytes: bytes,
        headers: Mapping[str, str],
        now_ms: int | None = None,
    ) -> None:
        # Fail-closed when authentication is required but no secret/token is configured
        if not self._config.require_auth and not self.auth_configured:
            return
        if not self.auth_configured:
            raise SecurityError(
                403,
                "AUTH_NOT_CONFIGURED",
                "Worker authentication is required but no HMAC secret or Bearer token is configured.",
            )

        lower_headers = {k.lower(): v for k, v in headers.items()}

        # Optional Bearer token check (must match if configured)
        if self._config.bearer_token:
            auth_header = lower_headers.get("authorization", "")
            if not auth_header.lower().startswith("bearer "):
                raise SecurityError(401, "MISSING_BEARER", "Missing Bearer authentication token.")
            provided = auth_header[7:].strip()
            if not hmac.compare_digest(provided, self._config.bearer_token):
                raise SecurityError(401, "INVALID_BEARER", "Invalid Bearer authentication token.")

        # HMAC-SHA256 + Replay protection check (must pass if configured)
        if self._config.hmac_secret:
            ts_raw = lower_headers.get("x-droe-timestamp", "").strip()
            sig_raw = lower_headers.get("x-droe-signature", "").strip()
            if not ts_raw or not sig_raw:
                raise SecurityError(401, "MISSING_HMAC", "Missing X-DROE-Timestamp or X-DROE-Signature.")
            if not ts_raw.isdigit():
                raise SecurityError(401, "INVALID_TIMESTAMP", "X-DROE-Timestamp must be Unix milliseconds.")

            current_ms = int(now_ms if now_ms is not None else time.time() * 1000)
            req_ms = int(ts_raw)
            if abs(current_ms - req_ms) > self._config.max_clock_skew_ms:
                raise SecurityError(401, "EXPIRED_TIMESTAMP", "Request timestamp outside allowed replay window.")

            expected = compute_hmac_signature(
                secret=self._config.hmac_secret,
                method=method,
                pathname=pathname,
                body_bytes=body_bytes,
                timestamp_ms=ts_raw,
            )
            if not hmac.compare_digest(sig_raw.lower(), expected.lower()):
                raise SecurityError(401, "INVALID_SIGNATURE", "HMAC signature verification failed.")

            replay_key = f"{ts_raw}.{method.upper()}.{pathname}.{expected}"
            expires_at = req_ms + self._config.max_clock_skew_ms
            if not self._replay_guard.check_and_record(replay_key, expires_at, current_ms):
                raise SecurityError(401, "REPLAY_DETECTED", "Replayed signed request rejected.")
