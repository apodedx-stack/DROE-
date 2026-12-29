"""Environment-driven configuration for the DROE Training Worker.

No secrets, tokens, or vendor endpoints are hardcoded here.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Mapping


def _parse_bool(value: str | None, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _parse_int(value: str | None, default: int, minimum: int, maximum: int) -> int:
    if value is None or not value.strip():
        return default
    try:
        parsed = int(value.strip())
    except ValueError:
        return default
    return max(minimum, min(parsed, maximum))


def _parse_csv(value: str | None) -> tuple[str, ...]:
    if not value:
        return ()
    return tuple(item.strip() for item in value.split(",") if item.strip())


@dataclass(frozen=True)
class WorkerConfig:
    worker_id: str = "droe-worker-1"
    display_name: str = "DROE Portable Training Worker"
    cost_profile: str = "self_hosted"
    host: str = "0.0.0.0"
    port: int = 8090
    data_dir: Path = Path("./worker-data")
    # Secrets strictly from environment
    hmac_secret: str | None = None
    bearer_token: str | None = None
    require_auth: bool = True
    # Replay window in milliseconds (matches RemoteHttpWorkerAdapter X-DROE-Timestamp ms)
    max_clock_skew_ms: int = 300_000
    max_replay_cache_size: int = 10_000
    # Request safety limits
    max_request_body_bytes: int = 512 * 1024  # 512 KB JSON metadata cap
    max_download_bytes: int = 20 * 1024 * 1024 * 1024  # 20 GB safety cap
    transfer_timeout_seconds: int = 60
    # Network / SSRF rules for presigned URLs & HF downloads
    allow_private_endpoints: bool = False
    allow_loopback: bool = False
    require_https_transfers: bool = True
    allowed_transfer_hosts: tuple[str, ...] = field(default_factory=tuple)
    # Resource safety caps
    vram_safety_ratio: float = 0.90
    ram_safety_ratio: float = 0.85
    max_concurrent_jobs: int = 1
    max_oom_retries: int = 2
    # License & model source enforcement
    require_verified_license: bool = True
    require_pinned_revision: bool = True
    allowed_model_hosts: tuple[str, ...] = ("huggingface.co",)

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> "WorkerConfig":
        source = env if env is not None else os.environ
        cost_profile = source.get("DROE_WORKER_COST_PROFILE", "self_hosted").strip()
        if cost_profile not in {"free", "self_hosted", "metered"}:
            cost_profile = "self_hosted"

        hmac_secret = source.get("DROE_WORKER_HMAC_SECRET", "").strip() or None
        bearer_token = source.get("DROE_WORKER_BEARER_TOKEN", "").strip() or None

        try:
            vram_ratio = float(source.get("DROE_WORKER_VRAM_SAFETY_RATIO", "0.90"))
        except ValueError:
            vram_ratio = 0.90
        vram_ratio = max(0.50, min(vram_ratio, 0.95))

        try:
            ram_ratio = float(source.get("DROE_WORKER_RAM_SAFETY_RATIO", "0.85"))
        except ValueError:
            ram_ratio = 0.85
        ram_ratio = max(0.50, min(ram_ratio, 0.95))

        return cls(
            worker_id=source.get("DROE_WORKER_ID", "droe-worker-1").strip() or "droe-worker-1",
            display_name=source.get("DROE_WORKER_NAME", "DROE Portable Training Worker").strip()
            or "DROE Portable Training Worker",
            cost_profile=cost_profile,
            host=source.get("DROE_WORKER_HOST", "0.0.0.0").strip() or "0.0.0.0",
            port=_parse_int(source.get("DROE_WORKER_PORT"), 8090, 1, 65535),
            data_dir=Path(source.get("DROE_WORKER_DATA_DIR", "./worker-data").strip() or "./worker-data"),
            hmac_secret=hmac_secret,
            bearer_token=bearer_token,
            require_auth=_parse_bool(source.get("DROE_WORKER_REQUIRE_AUTH"), default=True),
            max_clock_skew_ms=_parse_int(
                source.get("DROE_WORKER_MAX_CLOCK_SKEW_MS"), 300_000, 10_000, 900_000
            ),
            max_request_body_bytes=_parse_int(
                source.get("DROE_WORKER_MAX_BODY_BYTES"), 512 * 1024, 4096, 10 * 1024 * 1024
            ),
            transfer_timeout_seconds=_parse_int(
                source.get("DROE_WORKER_TRANSFER_TIMEOUT_SEC"), 60, 5, 600
            ),
            allow_private_endpoints=_parse_bool(
                source.get("DROE_WORKER_ALLOW_PRIVATE_ENDPOINTS"), default=False
            ),
            allow_loopback=_parse_bool(source.get("DROE_WORKER_ALLOW_LOOPBACK"), default=False),
            require_https_transfers=_parse_bool(
                source.get("DROE_WORKER_REQUIRE_HTTPS_TRANSFERS"), default=True
            ),
            allowed_transfer_hosts=_parse_csv(source.get("DROE_WORKER_ALLOWED_TRANSFER_HOSTS")),
            vram_safety_ratio=vram_ratio,
            ram_safety_ratio=ram_ratio,
            max_concurrent_jobs=_parse_int(
                source.get("DROE_WORKER_MAX_CONCURRENT_JOBS"), 1, 1, 8
            ),
            max_oom_retries=_parse_int(source.get("DROE_WORKER_MAX_OOM_RETRIES"), 2, 0, 5),
            require_verified_license=_parse_bool(
                source.get("DROE_WORKER_REQUIRE_VERIFIED_LICENSE"), default=True
            ),
            require_pinned_revision=_parse_bool(
                source.get("DROE_WORKER_REQUIRE_PINNED_REVISION"), default=True
            ),
            allowed_model_hosts=_parse_csv(source.get("DROE_WORKER_ALLOWED_MODEL_HOSTS"))
            or ("huggingface.co",),
        )
