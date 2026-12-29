import crypto from 'node:crypto';
import net from 'node:net';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import { validateSafeServerEndpoint } from '../providers/OpenWeightHttpProvider.ts';
import { assertSafeSelfDevId } from './modelRegistry.ts';
import {
  sanitizeWorkerLogs,
  sanitizeWorkerLogText,
  type TrainingWorkerPort,
  type WorkerCancelResult,
  type WorkerConnectionState,
  type WorkerJobState,
  type WorkerJobStatus,
  type WorkerJobSubmission,
  type WorkerLogEntry,
  type WorkerPresignedTransferSet,
  type WorkerProbeResult,
} from './trainingWorkerPort.ts';
import type { ExperimentRecord, WorkerCapabilities } from './types.ts';

const VALID_JOB_STATES = new Set<WorkerJobState>([
  'queued',
  'preparing',
  'running',
  'paused_checkpoint',
  'uploading',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
]);

const MAX_RESPONSE_BODY_BYTES = 2 * 1024 * 1024; // 2 MB cap for status/log JSON responses

export interface WorkerEndpointValidationOptions {
  /** Explicit hostname allowlist (case-insensitive exact match). */
  allowedHosts?: string[];
  /** Explicit opt-in for RFC1918 private networks (never allows metadata/link-local). */
  allowPrivateEndpoints?: boolean;
  /** Explicit opt-in for localhost/127.0.0.1 (e.g. isolated local test servers). */
  allowLoopback?: boolean;
  /** When true, rejects plain http:// outside explicit loopback opt-in. */
  requireHttps?: boolean;
}

export interface RemoteHttpWorkerConfig {
  workerId: string;
  displayName?: string;
  endpointUrl: string;
  /** Secret read strictly from server env (`DROE_SELFDEV_WORKER_SECRET`) for HMAC signing. */
  hmacSecret?: string;
  /** Optional Bearer token read strictly from server env (`DROE_SELFDEV_WORKER_TOKEN`). */
  bearerToken?: string;
  allowedHosts?: string[];
  allowPrivateEndpoints?: boolean;
  allowLoopback?: boolean;
  requireHttps?: boolean;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  circuitFailureThreshold?: number;
  circuitCooldownMs?: number;
  /** Optional fetch override for isolated automated tests. */
  fetchImpl?: typeof fetch;
}

function normalizeBracketedIpv6(host: string): string {
  const lower = host.toLowerCase();
  return lower.startsWith('[') && lower.endsWith(']')
    ? lower.slice(1, -1)
    : lower;
}

function isBlockedSpecialIpv4(ip: string): {
  isPrivate: boolean;
  isLoopback: boolean;
  isAlwaysBlocked: boolean;
} {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return { isPrivate: false, isLoopback: false, isAlwaysBlocked: true };
  }
  const [a, b] = parts;
  // Unspecified 0.0.0.0/8 & cloud metadata/link-local 169.254.0.0/16 & multicast/reserved
  if (a === 0 || (a === 169 && b === 254) || a >= 224) {
    return { isPrivate: false, isLoopback: false, isAlwaysBlocked: true };
  }
  // Loopback 127.0.0.0/8
  if (a === 127) {
    return { isPrivate: false, isLoopback: true, isAlwaysBlocked: false };
  }
  // RFC1918 & CGNAT 100.64.0.0/10
  if (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  ) {
    return { isPrivate: true, isLoopback: false, isAlwaysBlocked: false };
  }
  return { isPrivate: false, isLoopback: false, isAlwaysBlocked: false };
}

function isBlockedSpecialIpv6(rawIp: string): {
  isPrivate: boolean;
  isLoopback: boolean;
  isAlwaysBlocked: boolean;
} {
  const ip = rawIp.toLowerCase();
  // Unspecified ::, link-local fe80::/10, multicast ff00::/8
  if (
    ip === '::' ||
    ip === '0:0:0:0:0:0:0:0' ||
    ip.startsWith('fe8') ||
    ip.startsWith('fe9') ||
    ip.startsWith('fea') ||
    ip.startsWith('feb') ||
    ip.startsWith('ff')
  ) {
    return { isPrivate: false, isLoopback: false, isAlwaysBlocked: true };
  }
  // Loopback ::1
  if (ip === '::1' || ip === '0:0:0:0:0:0:0:1') {
    return { isPrivate: false, isLoopback: true, isAlwaysBlocked: false };
  }
  // Unique local fc00::/7
  if (ip.startsWith('fc') || ip.startsWith('fd')) {
    return { isPrivate: true, isLoopback: false, isAlwaysBlocked: false };
  }
  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:169.254.169.254)
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) {
      return isBlockedSpecialIpv4(mapped);
    }
    // Block hex-encoded IPv4-mapped forms conservatively
    return { isPrivate: false, isLoopback: false, isAlwaysBlocked: true };
  }
  return { isPrivate: false, isLoopback: false, isAlwaysBlocked: false };
}

/**
 * Strict SSRF validator for external training worker endpoints and presigned URLs.
 * Layers stricter internal/loopback/allowlist/IPv6 checks on top of DROE's shared
 * `validateSafeServerEndpoint` helper while preserving the target URL path intact.
 */
export function validateSafeWorkerEndpoint(
  rawUrl: string,
  options: WorkerEndpointValidationOptions = {},
  context: { allowQueryAndPath?: boolean } = {}
): URL | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\\')) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  // Block embedded credentials (user:pass@host)
  if (parsed.username || parsed.password) {
    return null;
  }

  if (!context.allowQueryAndPath && (parsed.search || parsed.hash)) {
    return null;
  }

  // Reuse baseline DROE endpoint safeguard against metadata / bind-all hosts
  const baseline = validateSafeServerEndpoint(
    `${parsed.protocol}//${parsed.host}/`,
    { allowPrivateEndpoints: options.allowPrivateEndpoints === true }
  );
  if (!baseline) {
    return null;
  }

  const hostLower = parsed.hostname.toLowerCase();
  const bareHost = normalizeBracketedIpv6(hostLower);

  // Block common internal metadata / cluster-local names unconditionally
  if (
    bareHost === 'metadata' ||
    bareHost === 'metadata.google.internal' ||
    bareHost.endsWith('.internal') ||
    bareHost.endsWith('.local')
  ) {
    return null;
  }

  // Reject alternate numeric IP obfuscations (hex 0x7f..., octal 0177..., bare integer 2130706433)
  if (/^\d+$/.test(bareHost) || /^0x[0-9a-f]+$/i.test(bareHost)) {
    return null;
  }

  const allowPrivate = options.allowPrivateEndpoints === true;
  const allowLoopback = options.allowLoopback === true;

  if (bareHost === 'localhost' || bareHost.endsWith('.localhost')) {
    if (!allowLoopback) {
      return null;
    }
  } else if (net.isIPv4(bareHost)) {
    const check = isBlockedSpecialIpv4(bareHost);
    if (check.isAlwaysBlocked) return null;
    if (check.isLoopback && !allowLoopback) return null;
    if (check.isPrivate && !allowPrivate) return null;
  } else if (net.isIPv6(bareHost)) {
    const check = isBlockedSpecialIpv6(bareHost);
    if (check.isAlwaysBlocked) return null;
    if (check.isLoopback && !allowLoopback) return null;
    if (check.isPrivate && !allowPrivate) return null;
  }

  if (options.allowedHosts && options.allowedHosts.length > 0) {
    const normalizedAllow = new Set(
      options.allowedHosts.map((h) => normalizeBracketedIpv6(h.trim()))
    );
    if (!normalizedAllow.has(bareHost)) {
      return null;
    }
  }

  const requireHttps =
    options.requireHttps ?? process.env.NODE_ENV === 'production';
  const isLoopbackHost =
    bareHost === 'localhost' ||
    bareHost === '127.0.0.1' ||
    bareHost === '::1';
  if (requireHttps && parsed.protocol !== 'https:' && !(isLoopbackHost && allowLoopback)) {
    return null;
  }

  return parsed;
}

function validatePresignedTransfers(
  transfers: WorkerPresignedTransferSet | undefined,
  options: WorkerEndpointValidationOptions
): void {
  if (!transfers) return;
  const entries = [
    transfers.datasetDownload,
    transfers.resumeCheckpointDownload,
    transfers.outputArtifactUpload,
    transfers.checkpointUpload,
  ];
  for (const ticket of entries) {
    if (!ticket) continue;
    const safeUrl = validateSafeWorkerEndpoint(
      ticket.url,
      {
        // Presigned object URLs must never target loopback or private networks unless explicitly opted in
        allowPrivateEndpoints: options.allowPrivateEndpoints === true,
        allowLoopback: options.allowLoopback === true,
        requireHttps: options.requireHttps,
      },
      { allowQueryAndPath: true }
    );
    if (!safeUrl) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr:
          'تم رفض رابط نقل موقّع (Presigned URL) لأنه غير آمن أو يشير إلى عنوان داخلي محظور.',
        messageEn:
          'Rejected presigned transfer URL: invalid or targets a blocked internal host.',
        retryable: false,
      });
    }
  }
}

export function buildWorkerHmacHeaders(params: {
  secret: string;
  method: string;
  pathname: string;
  bodyText: string;
  timestampMs?: number;
}): Record<string, string> {
  const timestamp = String(params.timestampMs ?? Date.now());
  const bodyHash = crypto.createHash('sha256').update(params.bodyText, 'utf8').digest('hex');
  const canonical = `${timestamp}.${params.method.toUpperCase()}.${params.pathname}.${bodyHash}`;
  const signature = crypto
    .createHmac('sha256', params.secret)
    .update(canonical, 'utf8')
    .digest('hex');
  return {
    'X-DROE-Timestamp': timestamp,
    'X-DROE-Signature': `sha256=${signature}`,
  };
}

/**
 * Loads remote worker configuration strictly from isolated `DROE_SELFDEV_WORKER_*`
 * server environment variables. Never touches `ModelManager` or main chat env vars.
 */
export function loadRemoteWorkerConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): RemoteHttpWorkerConfig | null {
  const endpointUrl = env.DROE_SELFDEV_WORKER_URL?.trim() ?? '';
  if (!endpointUrl) {
    return null;
  }
  const allowlistRaw = env.DROE_SELFDEV_WORKER_ALLOWLIST_HOSTS?.trim() ?? '';
  const allowedHosts = allowlistRaw
    ? allowlistRaw.split(',').map((h) => h.trim()).filter(Boolean)
    : undefined;

  return {
    workerId: env.DROE_SELFDEV_WORKER_ID?.trim() || 'remote-http-worker',
    displayName: env.DROE_SELFDEV_WORKER_NAME?.trim() || 'Remote GPU Worker',
    endpointUrl,
    hmacSecret: env.DROE_SELFDEV_WORKER_SECRET?.trim() || undefined,
    bearerToken: env.DROE_SELFDEV_WORKER_TOKEN?.trim() || undefined,
    allowedHosts,
    allowPrivateEndpoints: env.DROE_SELFDEV_WORKER_ALLOW_PRIVATE === 'true',
    allowLoopback: false,
  };
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw new DroeEngineError({
        code: 'PROVIDER_UNAVAILABLE',
        messageAr: 'حجم استجابة عامل التدريب تجاوز الحد الآمن المسموح.',
        messageEn: 'Worker response exceeded safe size limit.',
        retryable: false,
      });
    }
  }
  if (!response.body) {
    return '';
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new DroeEngineError({
        code: 'PROVIDER_UNAVAILABLE',
        messageAr: 'حجم استجابة عامل التدريب تجاوز الحد الآمن المسموح.',
        messageEn: 'Worker response exceeded safe size limit.',
        retryable: false,
      });
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeJobStatusPayload(
  raw: unknown,
  fallbackJobId: string,
  workerId: string
): WorkerJobStatus {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawState = typeof obj.state === 'string' ? obj.state : '';
  if (!VALID_JOB_STATES.has(rawState as WorkerJobState)) {
    throw new DroeEngineError({
      code: 'PROVIDER_UNAVAILABLE',
      messageAr: 'أعاد عامل التدريب حالة مهمة غير معروفة.',
      messageEn: 'External worker returned an invalid job state.',
      retryable: false,
    });
  }

  const rawProgress = (
    obj.progress && typeof obj.progress === 'object' ? obj.progress : {}
  ) as Record<string, unknown>;

  const rawLogs = Array.isArray(obj.logs)
    ? (obj.logs as WorkerLogEntry[])
    : [];

  return {
    jobId: typeof obj.jobId === 'string' ? obj.jobId : fallbackJobId,
    workerId,
    state: rawState as WorkerJobState,
    progress: {
      step:
        typeof rawProgress.step === 'number' && Number.isFinite(rawProgress.step)
          ? rawProgress.step
          : 0,
      ...(typeof rawProgress.totalSteps === 'number'
        ? { totalSteps: rawProgress.totalSteps }
        : {}),
      ...(typeof rawProgress.epoch === 'number' ? { epoch: rawProgress.epoch } : {}),
      ...(typeof rawProgress.loss === 'number' ? { loss: rawProgress.loss } : {}),
      ...(typeof rawProgress.percent === 'number'
        ? { percent: rawProgress.percent }
        : {}),
      ...(typeof rawProgress.elapsedSeconds === 'number'
        ? { elapsedSeconds: rawProgress.elapsedSeconds }
        : {}),
      ...(typeof rawProgress.checkpointUri === 'string'
        ? { checkpointUri: rawProgress.checkpointUri }
        : {}),
      ...(typeof rawProgress.optimizerStateUri === 'string'
        ? { optimizerStateUri: rawProgress.optimizerStateUri }
        : {}),
      ...(typeof rawProgress.schedulerStateUri === 'string'
        ? { schedulerStateUri: rawProgress.schedulerStateUri }
        : {}),
      ...(typeof rawProgress.dataloaderCursor === 'number'
        ? { dataloaderCursor: rawProgress.dataloaderCursor }
        : {}),
      updatedAt:
        typeof rawProgress.updatedAt === 'number'
          ? rawProgress.updatedAt
          : Date.now(),
    },
    logs: sanitizeWorkerLogs(rawLogs),
    ...(typeof obj.outputArtifactUri === 'string'
      ? { outputArtifactUri: obj.outputArtifactUri }
      : {}),
    ...(typeof obj.outputArtifactSha256 === 'string'
      ? { outputArtifactSha256: obj.outputArtifactSha256 }
      : {}),
    ...(typeof obj.outputArtifactSizeBytes === 'number'
      ? { outputArtifactSizeBytes: obj.outputArtifactSizeBytes }
      : {}),
    ...(typeof obj.errorSummary === 'string'
      ? { errorSummary: sanitizeWorkerLogText(obj.errorSummary, 600) }
      : {}),
    updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : Date.now(),
    ...(typeof obj.finishedAt === 'number' ? { finishedAt: obj.finishedAt } : {}),
  };
}

/**
 * Hardened HTTP adapter for an external training worker (e.g. FastAPI + PyTorch).
 * - Env-only auth (HMAC-SHA256 + optional Bearer) — never logs or hardcodes secrets.
 * - Strict SSRF validation + `redirect: 'manual'` (never follows redirects).
 * - Timeouts, bounded retries, and circuit breaker isolation.
 * - Honestly reports `connected: false` until `probe()` actually succeeds.
 */
export class RemoteHttpWorkerAdapter implements TrainingWorkerPort {
  public readonly workerId: string;
  public readonly mode = 'remote_http' as const;
  private readonly config: RemoteHttpWorkerConfig;
  private readonly endpointOptions: WorkerEndpointValidationOptions;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly fetchImpl: typeof fetch;

  private connectionState: WorkerConnectionState = 'disconnected';
  private verifiedConnection = false;
  private consecutiveFailures = 0;
  private circuitOpenedUntil = 0;
  private lastKnownCapabilities: WorkerCapabilities;

  constructor(config: RemoteHttpWorkerConfig) {
    this.workerId = assertSafeSelfDevId(config.workerId, 'workerId');
    this.config = config;
    this.endpointOptions = {
      allowedHosts: config.allowedHosts,
      allowPrivateEndpoints: config.allowPrivateEndpoints,
      allowLoopback: config.allowLoopback,
      requireHttps: config.requireHttps,
    };
    this.timeoutMs = Math.max(100, Math.min(config.timeoutMs ?? 15_000, 120_000));
    this.maxRetries = Math.max(0, Math.min(config.maxRetries ?? 2, 5));
    this.retryBaseDelayMs = Math.max(10, Math.min(config.retryBaseDelayMs ?? 150, 5_000));
    this.failureThreshold = Math.max(1, config.circuitFailureThreshold ?? 3);
    this.cooldownMs = Math.max(100, config.circuitCooldownMs ?? 30_000);
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch;

    // Never claim GPU VRAM or connectivity prior to a real successful probe()
    this.lastKnownCapabilities = {
      workerId: this.workerId,
      displayName: config.displayName ?? this.workerId,
      mode: 'remote_http',
      modalities: [],
      availableVramGb: null,
      availableRamGb: null,
      gpuModel: null,
      supportsResume: false,
      supportsLiveLogs: false,
      costProfile: 'self_hosted',
    };
  }

  public getConnectionState(): WorkerConnectionState {
    if (this.circuitOpenedUntil > Date.now()) {
      return 'circuit_open';
    }
    return this.connectionState;
  }

  public hasVerifiedConnection(): boolean {
    return this.verifiedConnection && this.getConnectionState() === 'connected';
  }

  public getCapabilities(): WorkerCapabilities {
    return { ...this.lastKnownCapabilities };
  }

  private getValidatedBaseUrl(): URL {
    const validated = validateSafeWorkerEndpoint(
      this.config.endpointUrl,
      this.endpointOptions
    );
    if (!validated) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr:
          'عنوان عامل التدريب غير صالح أو يشير إلى شبكة داخلية/محظورة (حماية SSRF).',
        messageEn:
          'Training worker endpoint URL is invalid or blocked by SSRF policy.',
        retryable: false,
      });
    }
    return validated;
  }

  private buildTargetUrl(relativePath: string): URL {
    const base = this.getValidatedBaseUrl();
    const basePath = base.pathname.replace(/\/+$/, '');
    const cleanRel = relativePath.startsWith('/') ? relativePath : `/${relativePath}`;
    if (cleanRel.includes('..') || cleanRel.includes('\\') || cleanRel.includes('\0')) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'مسار طلب العامل غير صالح.',
        messageEn: 'Invalid worker API path.',
        retryable: false,
      });
    }
    const target = new URL(base.toString());
    target.pathname = `${basePath}${cleanRel}`;
    return target;
  }

  private assertCircuitAllowsCall(): void {
    const now = Date.now();
    if (this.circuitOpenedUntil > now) {
      const remainingSec = Math.ceil((this.circuitOpenedUntil - now) / 1000);
      throw new DroeEngineError({
        code: 'PROVIDER_UNAVAILABLE',
        messageAr: `قاطع الدائرة مفتوح لحماية DROE بعد إخفاقات متكررة مع عامل التدريب. أعد المحاولة بعد ${remainingSec} ثانية.`,
        messageEn: `Worker circuit breaker is open; retry in ${remainingSec}s.`,
        retryable: true,
      });
    }
  }

  private recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.circuitOpenedUntil = 0;
    this.connectionState = 'connected';
    this.verifiedConnection = true;
  }

  private recordFailure(markUnverified = true): void {
    this.consecutiveFailures += 1;
    if (markUnverified) {
      this.verifiedConnection = false;
    }
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.circuitOpenedUntil = Date.now() + this.cooldownMs;
      this.connectionState = 'circuit_open';
    } else {
      this.connectionState = 'degraded';
    }
  }

  private async requestJson<T>(params: {
    method: 'GET' | 'POST';
    relativePath: string;
    body?: unknown;
    idempotencyKey?: string;
    retryable: boolean;
  }): Promise<{ data: T; latencyMs: number }> {
    this.assertCircuitAllowsCall();

    const targetUrl = this.buildTargetUrl(params.relativePath);
    const bodyText = params.body !== undefined ? JSON.stringify(params.body) : '';
    const attempts = params.retryable ? this.maxRetries + 1 : 1;

    let lastError: DroeEngineError | null = null;
    const startTime = Date.now();

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const headers: Record<string, string> = {
        Accept: 'application/json',
      };
      if (bodyText) {
        headers['Content-Type'] = 'application/json';
      }
      if (params.idempotencyKey) {
        headers['Idempotency-Key'] = params.idempotencyKey;
      }
      if (this.config.bearerToken) {
        headers.Authorization = `Bearer ${this.config.bearerToken}`;
      }
      if (this.config.hmacSecret) {
        Object.assign(
          headers,
          buildWorkerHmacHeaders({
            secret: this.config.hmacSecret,
            method: params.method,
            pathname: targetUrl.pathname,
            bodyText,
          })
        );
      }

      const abortController = new AbortController();
      let timedOut = false;
      const timeoutHandle = setTimeout(() => {
        timedOut = true;
        abortController.abort(new DOMException('Timeout', 'TimeoutError'));
      }, this.timeoutMs);
      let response: Response;
      try {
        response = await this.fetchImpl(targetUrl.toString(), {
          method: params.method,
          headers,
          body: params.method === 'POST' && bodyText ? bodyText : undefined,
          redirect: 'manual',
          signal: abortController.signal,
        });
      } catch (err) {
        clearTimeout(timeoutHandle);
        const isTimeout =
          timedOut ||
          abortController.signal.aborted ||
          (err instanceof Error && err.name === 'TimeoutError');
        lastError = new DroeEngineError({
          code: isTimeout ? 'TIMEOUT' : 'PROVIDER_UNAVAILABLE',
          messageAr: isTimeout
            ? 'انتهت مهلة الاتصال بعامل التدريب الخارجي.'
            : 'تعذر الوصول إلى عامل التدريب الخارجي.',
          messageEn: isTimeout
            ? 'Timed out connecting to external training worker.'
            : 'Unable to reach external training worker.',
          retryable: true,
        });

        if (attempt + 1 < attempts) {
          await waitMs(this.retryBaseDelayMs * Math.pow(2, attempt));
          continue;
        }
        this.recordFailure();
        throw lastError;
      } finally {
        clearTimeout(timeoutHandle);
      }

      // Explicitly block HTTP redirects (3xx) to prevent redirect-based SSRF
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => {});
        this.recordFailure();
        throw new DroeEngineError({
          code: 'PROVIDER_UNAVAILABLE',
          messageAr:
            'تم رفض إعادة التوجيه (HTTP Redirect) من عامل التدريب لحماية النظام من SSRF.',
          messageEn:
            'External worker attempted an HTTP redirect, which is blocked by SSRF policy.',
          retryable: false,
        });
      }

      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => {});
        this.recordFailure();
        throw new DroeEngineError({
          code: 'MODEL_NOT_CONFIGURED',
          messageAr:
            'رفض عامل التدريب المصادقة (401/403). تحقق من أسرار بيئة الخادم.',
          messageEn: `External worker rejected authentication (${response.status}).`,
          retryable: false,
        });
      }

      if (response.status >= 502 && response.status <= 504 && attempt + 1 < attempts) {
        await response.body?.cancel().catch(() => {});
        await waitMs(this.retryBaseDelayMs * Math.pow(2, attempt));
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        const isServerErr = response.status >= 500;
        if (isServerErr) {
          this.recordFailure();
        }
        throw new DroeEngineError({
          code: response.status === 429 ? 'RATE_LIMITED' : 'PROVIDER_UNAVAILABLE',
          messageAr: `أعاد عامل التدريب حالة خطأ HTTP (${response.status}).`,
          messageEn: `External worker returned HTTP status ${response.status}.`,
          retryable: isServerErr || response.status === 429,
        });
      }

      const rawText = await readBoundedText(response, MAX_RESPONSE_BODY_BYTES);
      let parsed: T;
      try {
        parsed = JSON.parse(rawText) as T;
      } catch {
        this.recordFailure();
        throw new DroeEngineError({
          code: 'PROVIDER_UNAVAILABLE',
          messageAr: 'أعاد عامل التدريب استجابة JSON غير صالحة.',
          messageEn: 'External worker returned malformed JSON.',
          retryable: false,
        });
      }

      this.recordSuccess();
      return { data: parsed, latencyMs: Date.now() - startTime };
    }

    this.recordFailure();
    throw (
      lastError ??
      new DroeEngineError({
        code: 'PROVIDER_UNAVAILABLE',
        messageAr: 'فشل الاتصال بعامل التدريب الخارجي.',
        messageEn: 'Failed to communicate with external training worker.',
        retryable: true,
      })
    );
  }

  public async probe(): Promise<WorkerProbeResult> {
    const checkedAt = Date.now();
    try {
      const { data, latencyMs } = await this.requestJson<Record<string, unknown>>({
        method: 'GET',
        relativePath: '/v1/capabilities',
        retryable: true,
      });

      const caps: WorkerCapabilities = {
        workerId: this.workerId,
        displayName:
          typeof data.displayName === 'string' && data.displayName.trim()
            ? sanitizeWorkerLogText(data.displayName, 120)
            : this.config.displayName ?? this.workerId,
        mode: 'remote_http',
        modalities: Array.isArray(data.modalities)
          ? (data.modalities.filter((m) =>
              m === 'text' || m === 'image' || m === 'audio' || m === 'video'
            ) as WorkerCapabilities['modalities'])
          : [],
        availableVramGb:
          typeof data.availableVramGb === 'number' &&
          Number.isFinite(data.availableVramGb) &&
          data.availableVramGb >= 0
            ? data.availableVramGb
            : null,
        availableRamGb:
          typeof data.availableRamGb === 'number' &&
          Number.isFinite(data.availableRamGb) &&
          data.availableRamGb >= 0
            ? data.availableRamGb
            : null,
        gpuModel:
          typeof data.gpuModel === 'string' && data.gpuModel.trim()
            ? sanitizeWorkerLogText(data.gpuModel, 120)
            : null,
        supportsResume: data.supportsResume === true,
        supportsLiveLogs: data.supportsLiveLogs === true,
        costProfile:
          data.costProfile === 'free' || data.costProfile === 'metered'
            ? data.costProfile
            : 'self_hosted',
      };

      this.lastKnownCapabilities = caps;
      return {
        connected: true,
        connectionState: 'connected',
        checkedAt,
        capabilities: caps,
        latencyMs,
      };
    } catch (err) {
      const state = this.getConnectionState();
      const reasonAr =
        err instanceof DroeEngineError
          ? err.messageAr
          : 'تعذر التحقق من اتصال عامل التدريب الخارجي.';
      const reasonEn =
        err instanceof DroeEngineError
          ? err.messageEn
          : 'Failed to probe external training worker.';
      return {
        connected: false,
        connectionState: state === 'connected' ? 'disconnected' : state,
        checkedAt,
        capabilities: this.getCapabilities(),
        reasonAr,
        reasonEn,
      };
    }
  }

  public async submitJob(submission: WorkerJobSubmission): Promise<WorkerJobStatus> {
    assertSafeSelfDevId(submission.spec.jobId, 'jobId');
    assertSafeSelfDevId(submission.idempotencyKey, 'idempotencyKey');
    validatePresignedTransfers(submission.transfers, this.endpointOptions);

    // Defense-in-depth: refuse submitting unverified or incompatible licenses to remote workers
    const modelLic = submission.spec.license;
    if (
      !modelLic ||
      modelLic.licenseStatus !== 'verified' ||
      !modelLic.verifiedAt ||
      modelLic.spdxId === 'UNKNOWN'
    ) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr:
          'لا يمكن إرسال مهمة التدريب إلى العامل الخارجي بدون بيانات ترخيص نموذج موثقة (verified + verifiedAt).',
        messageEn:
          'Cannot submit training job without verified base model license metadata.',
        retryable: false,
      });
    }
    if (submission.spec.requireCommercialUse && !modelLic.commercialUseAllowed) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr:
          'ترخيص النموذج الأساسي لا يسمح بالاستخدام التجاري المطلوب في هذا المشروع.',
        messageEn:
          'Base model license forbids commercial use required by this project.',
        retryable: false,
      });
    }
    if (submission.spec.datasetLicense) {
      const dsLic = submission.spec.datasetLicense;
      if (
        dsLic.licenseStatus !== 'verified' ||
        !dsLic.verifiedAt ||
        dsLic.spdxId === 'UNKNOWN'
      ) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr:
            'لا يمكن إرسال مهمة التدريب إلى العامل الخارجي لأن ترخيص مجموعة البيانات غير موثق.',
          messageEn:
            'Cannot submit training job with unverified dataset license metadata.',
          retryable: false,
        });
      }
      if (submission.spec.requireCommercialUse && !dsLic.commercialUseAllowed) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr:
            'ترخيص مجموعة البيانات لا يسمح بالاستخدام التجاري المطلوب في هذا المشروع.',
          messageEn:
            'Dataset license forbids commercial use required by this project.',
          retryable: false,
        });
      }
    }
    if (submission.spec.containsClosedApiOutputs === true) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr:
          'تم رفض إرسال مجموعة بيانات تحتوي مخرجات API مغلق افتراضياً.',
        messageEn:
          'Dataset containing closed-API outputs is blocked by default.',
        retryable: false,
      });
    }

    // Explicitly transmit only metadata + logical URIs + verified license + optional presigned transfer URLs
    const payload = {
      spec: submission.spec,
      transfers: submission.transfers ?? null,
    };

    const { data } = await this.requestJson<unknown>({
      method: 'POST',
      relativePath: '/v1/jobs',
      body: payload,
      idempotencyKey: submission.idempotencyKey,
      retryable: true, // Safe due to Idempotency-Key
    });

    return normalizeJobStatusPayload(data, submission.spec.jobId, this.workerId);
  }

  public async getJobStatus(jobId: string): Promise<WorkerJobStatus> {
    const safeId = assertSafeSelfDevId(jobId, 'jobId');
    const { data } = await this.requestJson<unknown>({
      method: 'GET',
      relativePath: `/v1/jobs/${encodeURIComponent(safeId)}`,
      retryable: true,
    });
    return normalizeJobStatusPayload(data, safeId, this.workerId);
  }

  public async cancelJob(jobId: string): Promise<WorkerCancelResult> {
    const safeId = assertSafeSelfDevId(jobId, 'jobId');
    const { data } = await this.requestJson<Record<string, unknown>>({
      method: 'POST',
      relativePath: `/v1/jobs/${encodeURIComponent(safeId)}/cancel`,
      body: { jobId: safeId, requestCheckpointFlush: true },
      retryable: false,
    });
    const rawState = typeof data.state === 'string' ? data.state : 'cancelled';
    const state = VALID_JOB_STATES.has(rawState as WorkerJobState)
      ? (rawState as WorkerJobState)
      : 'cancelled';
    return {
      jobId: safeId,
      accepted: data.accepted !== false,
      state,
      messageAr:
        data.accepted === false
          ? 'رفض عامل التدريب طلب الإلغاء أو انتهت المهمة مسبقاً.'
          : 'تم إرسال طلب الإلغاء الآمن إلى عامل التدريب.',
    };
  }

  public async reconcileJob(
    jobId: string,
    lastKnown: ExperimentRecord
  ): Promise<WorkerJobStatus> {
    try {
      const status = await this.getJobStatus(jobId);
      return {
        ...status,
        recoveredFromWorker: true,
      };
    } catch {
      const hasCheckpoint = Boolean(lastKnown.checkpointUri);
      const now = Date.now();
      return {
        jobId,
        workerId: this.workerId,
        state: hasCheckpoint ? 'paused_checkpoint' : 'interrupted',
        progress: {
          step: lastKnown.latestStep ?? 0,
          loss: lastKnown.latestLoss,
          checkpointUri: lastKnown.checkpointUri,
          optimizerStateUri: lastKnown.optimizerStateUri,
          schedulerStateUri: lastKnown.schedulerStateUri,
          dataloaderCursor: lastKnown.dataloaderCursor,
          updatedAt: now,
        },
        logs: [
          {
            timestamp: now,
            level: 'warn',
            message:
              'Worker unreachable during restart reconciliation; job safely marked non-running.',
          },
        ],
        errorSummary: hasCheckpoint
          ? 'تعذر الوصول للعامل بعد إعادة التشغيل؛ حُفظ آخر checkpoint للاستكمال لاحقاً.'
          : 'تعذر الوصول للعامل بعد إعادة التشغيل؛ تحولت حالة المهمة إلى interrupted.',
        updatedAt: now,
        recoveredFromWorker: false,
      };
    }
  }
}
