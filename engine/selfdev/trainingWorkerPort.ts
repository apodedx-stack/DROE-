import { DroeEngineError } from '../core/ErrorHandler.ts';
import type { PresignedTransferTicket } from './artifactStorePort.ts';
import type {
  ExperimentRecord,
  ExperimentStatus,
  TrainingJobSpec,
  WorkerCapabilities,
  WorkerMode,
} from './types.ts';

export type WorkerConnectionState =
  | 'unconfigured'
  | 'disconnected'
  | 'connected'
  | 'degraded'
  | 'circuit_open';

export type WorkerJobState =
  | 'queued'
  | 'preparing'
  | 'running'
  | 'paused_checkpoint'
  | 'uploading'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export interface WorkerLogEntry {
  timestamp: number;
  level: 'info' | 'warn' | 'error';
  message: string;
  step?: number;
}

export interface WorkerJobProgress {
  step: number;
  totalSteps?: number;
  epoch?: number;
  loss?: number;
  percent?: number;
  elapsedSeconds?: number;
  checkpointUri?: string;
  optimizerStateUri?: string;
  schedulerStateUri?: string;
  dataloaderCursor?: number;
  updatedAt: number;
}

/**
 * Direct-to-storage presigned URL bundle so multi-GB datasets, checkpoints, and
 * model weights flow directly between the external GPU worker and object storage
 * without passing through DROE Node.js server RAM.
 */
export interface WorkerPresignedTransferSet {
  datasetDownload?: PresignedTransferTicket;
  resumeCheckpointDownload?: PresignedTransferTicket;
  outputArtifactUpload?: PresignedTransferTicket;
  checkpointUpload?: PresignedTransferTicket;
}

export interface WorkerJobSubmission {
  spec: TrainingJobSpec;
  transfers?: WorkerPresignedTransferSet;
  idempotencyKey: string;
}

export interface WorkerJobStatus {
  jobId: string;
  workerId: string;
  state: WorkerJobState;
  progress: WorkerJobProgress;
  logs: WorkerLogEntry[];
  outputArtifactUri?: string;
  outputArtifactSha256?: string;
  outputArtifactSizeBytes?: number;
  errorSummary?: string;
  updatedAt: number;
  finishedAt?: number;
  recoveredFromWorker?: boolean;
}

export interface WorkerProbeResult {
  connected: boolean;
  connectionState: WorkerConnectionState;
  checkedAt: number;
  capabilities?: WorkerCapabilities;
  latencyMs?: number;
  reasonAr?: string;
  reasonEn?: string;
}

export interface WorkerCancelResult {
  jobId: string;
  accepted: boolean;
  state: WorkerJobState;
  messageAr: string;
}

const LOG_SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
  /Bearer\s+[A-Za-z0-9._\-+/=]+/gi,
  /\b(?:sk|gsk|rk)-[A-Za-z0-9_-]{12,}\b/g,
  /\bAIza[0-9A-Za-z_-]{16,}\b/g,
  /\bhf_[0-9A-Za-z]{16,}\b/g,
  /\b(?:ghp|gho|ghs|github_pat)_[0-9A-Za-z_]{16,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /([?&](?:X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token|sig|signature|token|api_key)=)[^&\s"'<>]+/gi,
  /(x-droe-signature\s*[:=]\s*)(?:sha256=)?[a-f0-9]{16,}/gi,
];

/**
 * Strips API keys, bearer tokens, HMAC signatures, and presigned URL query secrets
 * before any worker log message is stored or surfaced.
 */
export function sanitizeWorkerLogText(raw: string, maxLength = 2000): string {
  let clean = raw;
  for (const pattern of LOG_SECRET_PATTERNS) {
    clean = clean.replace(pattern, (match, prefix?: string) => {
      if (typeof prefix === 'string' && match.startsWith(prefix)) {
        return `${prefix}[REDACTED]`;
      }
      return '[REDACTED]';
    });
  }
  clean = clean.replace(/[\r\n\t]+/g, ' ').trim();
  return clean.length > maxLength ? `${clean.slice(0, maxLength)}...` : clean;
}

export function sanitizeWorkerLogs(entries: WorkerLogEntry[]): WorkerLogEntry[] {
  return entries.map((entry) => ({
    timestamp: Number.isFinite(entry.timestamp) ? entry.timestamp : Date.now(),
    level:
      entry.level === 'warn' || entry.level === 'error' ? entry.level : 'info',
    message: sanitizeWorkerLogText(String(entry.message ?? '')),
    ...(typeof entry.step === 'number' && Number.isFinite(entry.step)
      ? { step: entry.step }
      : {}),
  }));
}

/**
 * Vendor-neutral contract for external training workers.
 * Decouples DROE Self-Development from any specific GPU provider or hosting vendor.
 */
export interface TrainingWorkerPort {
  readonly workerId: string;
  readonly mode: WorkerMode;
  /** Checks real connectivity and capabilities without claiming success on failure. */
  probe(): Promise<WorkerProbeResult>;
  /** Returns currently known worker capabilities (null VRAM when no GPU verified). */
  getCapabilities(): WorkerCapabilities;
  /** Submits a structured, allowlisted training job using logical URIs / presigned URLs. */
  submitJob(submission: WorkerJobSubmission): Promise<WorkerJobStatus>;
  /** Queries authoritative job status, progress, and sanitized logs from the worker. */
  getJobStatus(jobId: string): Promise<WorkerJobStatus>;
  /** Requests graceful cancellation (ideally after checkpoint flush). */
  cancelJob(jobId: string): Promise<WorkerCancelResult>;
  /**
   * Reconciles a previously submitted job after a DROE server restart.
   * Never silently pretends an unreachable job is still running.
   */
  reconcileJob(
    jobId: string,
    lastKnown: ExperimentRecord
  ): Promise<WorkerJobStatus>;
}

/**
 * Maps a worker-level job state to DROE's persisted ExperimentStatus.
 */
export function mapWorkerStateToExperimentStatus(
  state: WorkerJobState
): ExperimentStatus {
  switch (state) {
    case 'queued':
    case 'preparing':
      return 'queued';
    case 'running':
    case 'uploading':
      return 'running';
    case 'paused_checkpoint':
      return 'paused_checkpoint';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    case 'interrupted':
      return 'interrupted';
  }
}

export interface ReconciledJobResult {
  experimentId: string;
  jobId: string;
  previousStatus: ExperimentStatus;
  nextStatus: ExperimentStatus;
  checkpointUri?: string;
  latestStep?: number;
  latestLoss?: number;
  errorSummary?: string;
  recoveredFromWorker: boolean;
}

/**
 * Reconciles all in-flight experiments after a DROE restart by querying the
 * external worker when available, or honestly downgrading unreachable jobs to
 * `paused_checkpoint` (when a checkpoint exists) or `interrupted`.
 */
export async function reconcileExperimentsAfterRestart(
  worker: TrainingWorkerPort,
  experiments: ExperimentRecord[]
): Promise<ReconciledJobResult[]> {
  const results: ReconciledJobResult[] = [];
  for (const exp of experiments) {
    if (exp.status !== 'running' && exp.status !== 'queued') {
      continue;
    }
    const status = await worker.reconcileJob(exp.jobId, exp);
    results.push({
      experimentId: exp.experimentId,
      jobId: exp.jobId,
      previousStatus: exp.status,
      nextStatus: mapWorkerStateToExperimentStatus(status.state),
      checkpointUri: status.progress.checkpointUri ?? exp.checkpointUri,
      latestStep: status.progress.step ?? exp.latestStep,
      latestLoss: status.progress.loss ?? exp.latestLoss,
      errorSummary: status.errorSummary,
      recoveredFromWorker: status.recoveredFromWorker === true,
    });
  }
  return results;
}

/**
 * Honest default worker when no external GPU worker endpoint is configured.
 * Reports `availableVramGb: null` and `connected: false`.
 */
export class UnconfiguredTrainingWorker implements TrainingWorkerPort {
  public readonly workerId = 'unconfigured-worker';
  public readonly mode: WorkerMode = 'remote_http';

  public getCapabilities(): WorkerCapabilities {
    return {
      workerId: this.workerId,
      displayName: 'Unconfigured Training Worker',
      mode: this.mode,
      modalities: [],
      availableVramGb: null,
      availableRamGb: null,
      gpuModel: null,
      supportsResume: false,
      supportsLiveLogs: false,
      costProfile: 'self_hosted',
    };
  }

  public async probe(): Promise<WorkerProbeResult> {
    return {
      connected: false,
      connectionState: 'unconfigured',
      checkedAt: Date.now(),
      capabilities: this.getCapabilities(),
      reasonAr:
        'لا يوجد عامل تدريب خارجي مضبوط حالياً (DROE_SELFDEV_WORKER_URL).',
      reasonEn: 'No external training worker is configured.',
    };
  }

  private fail(): never {
    throw new DroeEngineError({
      code: 'MODEL_NOT_CONFIGURED',
      messageAr:
        'لا يمكن تنفيذ أو استعلام مهام التدريب قبل ربط عامل خارجي فعلي وتوثيق اتصاله.',
      messageEn:
        'Cannot submit or query training jobs until an external training worker is configured.',
      retryable: false,
    });
  }

  public async submitJob(_submission: WorkerJobSubmission): Promise<WorkerJobStatus> {
    return this.fail();
  }

  public async getJobStatus(_jobId: string): Promise<WorkerJobStatus> {
    return this.fail();
  }

  public async cancelJob(_jobId: string): Promise<WorkerCancelResult> {
    return this.fail();
  }

  public async reconcileJob(
    jobId: string,
    lastKnown: ExperimentRecord
  ): Promise<WorkerJobStatus> {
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
            'Worker is unconfigured after restart; job marked non-running for safe recovery.',
        },
      ],
      errorSummary: hasCheckpoint
        ? 'العامل غير مضبوط بعد إعادة التشغيل؛ يمكن الاستكمال من آخر checkpoint عند ربطه.'
        : 'العامل غير مضبوط بعد إعادة التشغيل؛ أُغلقت حالة المهمة إلى interrupted.',
      updatedAt: now,
      recoveredFromWorker: false,
    };
  }
}
