/**
 * Core contracts for DROE Self-Development (Batch 1 — Foundation).
 * Pure types only: zero runtime secrets, zero Gemini lock-in, zero mock GPU claims.
 */

export type ModelModality = 'text' | 'image' | 'audio' | 'video';

export type TrainingMethod =
  | 'qlora'
  | 'lora'
  | 'full_finetune'
  | 'tts_adapt'
  | 'whisper_lora'
  | 'bundle_export';

export type ResumeMode =
  | 'scratch'
  | 'exact_checkpoint'
  | 'continue_adapter'
  | 'merged_base';

export type ArtifactFormat = 'safetensors' | 'gguf' | 'awq';

export type LicenseStatus = 'verified' | 'review_required' | 'blocked';

export type SpdxLicenseId =
  | 'Apache-2.0'
  | 'MIT'
  | 'BSD-3-Clause'
  | 'CC-BY-4.0'
  | 'CC-BY-SA-4.0'
  | 'CC0-1.0'
  | 'LLAMA-COMMUNITY'
  | 'NON_COMMERCIAL'
  | 'CUSTOM'
  | 'UNKNOWN';

export interface LicenseMetadata {
  spdxId: SpdxLicenseId;
  sourceUrl: string;
  commercialUseAllowed: boolean;
  redistributionAllowed: boolean;
  attributionRequired: boolean;
  trainingOutputRestrictions?: string;
  licenseStatus: LicenseStatus;
  verifiedAt?: number;
  reviewedBy?: string;
  notes?: string;
}

export interface LicenseCheckResult {
  allowed: boolean;
  status: LicenseStatus;
  blockingReasonsAr: string[];
  blockingReasonsEn: string[];
  warningsAr: string[];
  attributionNotices: string[];
}

/**
 * Mandatory 3-part verification gate before any model version can pass
 * evaluation, be approved, or be promoted to `droe-custom`.
 */
export interface VerificationProof {
  checksumVerified: boolean;
  durableReadBackVerified: boolean;
  coldReloadVerified: boolean;
  realGenerationTested: boolean;
  sampleOutputUris: string[];
  verifierId: string;
  verifiedAt: number;
  generationSummary?: string;
}

export type ModelLifecycleState =
  | 'draft'
  | 'dataset_ready'
  | 'training'
  | 'paused_checkpoint'
  | 'artifact_saved'
  | 'evaluating'
  | 'evaluated_pass'
  | 'rejected'
  | 'approved'
  | 'promoted'
  | 'rolled_back';

export type WorkerMode = 'bundle_export' | 'remote_http' | 'cloud_jobs';

export type WorkerCostProfile = 'free' | 'self_hosted' | 'metered';

export interface WorkerCapabilities {
  workerId: string;
  displayName: string;
  mode: WorkerMode;
  modalities: ModelModality[];
  availableVramGb: number | null;
  availableRamGb?: number | null;
  gpuModel: string | null;
  supportsResume: boolean;
  supportsLiveLogs: boolean;
  costProfile: WorkerCostProfile;
  autoShutdownIdleMinutes?: number;
}

export type TrainingPrecision = 'bf16' | 'fp16' | 'nf4';

export interface TrainingHyperparams {
  epochs: number;
  batchSize: number;
  gradientAccumulationSteps: number;
  learningRate: number;
  loraRank?: number;
  loraAlpha?: number;
  maxSeqLen?: number;
  precision: TrainingPrecision;
  gradientCheckpointing: boolean;
}

/**
 * Structured, allowlisted training job specification.
 * Supports both exact mid-run checkpoint resume and cumulative version continuation.
 */
export interface TrainingJobSpec {
  jobId: string;
  projectId: string;
  baseModelId: string;
  baseModelRevision: string;
  modality: ModelModality;
  method: TrainingMethod;
  resumeMode: ResumeMode;
  parentVersionId?: string;
  resumeFromCheckpointUri?: string;
  optimizerStateUri?: string;
  schedulerStateUri?: string;
  rngStateUri?: string;
  globalStep?: number;
  dataloaderCursor?: number;
  replayDatasetMixRatio?: number;
  datasetDeltaRef?: string;
  datasetUri: string;
  datasetSha256: string;
  outputArtifactPrefix: string;
  hyperparams: TrainingHyperparams;
  requireSafetensorsOnly: true;
  approvalTokenHash: string;
  /** Verified base model license passed to the external worker for defense-in-depth gating. */
  license?: LicenseMetadata;
  /** Verified dataset license passed to the external worker for defense-in-depth gating. */
  datasetLicense?: LicenseMetadata;
  /** Whether the target project requires commercial-use-compatible model & dataset licenses. */
  requireCommercialUse?: boolean;
  /** Whether dataset contains outputs from closed APIs (blocked by default on workers). */
  containsClosedApiOutputs?: boolean;
}

export interface ResourcePlan {
  selectedWorkerId: string | null;
  selectedWorkerMode: WorkerMode | null;
  selectedCostProfile: WorkerCostProfile | null;
  estimatedVramGb: number;
  availableVramGb: number | null;
  safetyCapVramGb: number | null;
  fitsHardware: boolean;
  costApprovalRequired: boolean;
  autoTunedHyperparams: TrainingHyperparams;
  appliedAdjustmentsAr: string[];
  oomRecoveryPlanAr: string[];
  idleTeardownMinutes: number | null;
  warningsAr: string[];
}

export interface DatasetRecord {
  datasetId: string;
  projectId: string;
  name: string;
  logicalUri: string;
  sha256: string;
  sizeBytes: number;
  recordCount: number;
  languages: string[];
  sourceDescription: string;
  containsClosedApiOutputs: boolean;
  license: LicenseMetadata;
  createdAt: number;
}

export interface ModelCatalogEntry {
  baseModelId: string;
  revision: string;
  displayName: string;
  modality: ModelModality;
  parameterCountB: number;
  approxVramGb: number;
  arabicSupport: 'strong' | 'moderate' | 'limited' | 'unknown';
  supportedMethods: TrainingMethod[];
  license: LicenseMetadata;
  sourceUrl: string;
}

/**
 * Isolated LLM provider selection for the Self-Development agent.
 * Never mutates the main DROE user chat provider override.
 */
export interface SelfDevAgentConfig {
  providerId: string;
  modelId?: string;
  routingPreference: 'local-first' | 'free-first' | 'quality-first' | 'latency-first';
  privacyBoundary: 'local' | 'self_hosted' | 'external_api';
  fallbackProviderIds: string[];
  isolatedFromMainChat: true;
}

export interface PortableBundleFileEntry {
  relativePath: string;
  sha256: string;
  sizeBytes: number;
  role:
    | 'weights'
    | 'tokenizer'
    | 'chat_template'
    | 'config'
    | 'eval_report'
    | 'license_notice'
    | 'repro_lock';
}

export interface PortableModelBundleManifest {
  schemaVersion: 1;
  bundleId: string;
  versionId: string;
  projectId: string;
  modality: ModelModality;
  baseModelId: string;
  baseModelRevision: string;
  trainingMethod: TrainingMethod;
  artifactFormat: ArtifactFormat;
  files: PortableBundleFileEntry[];
  license: LicenseMetadata;
  verificationProof: VerificationProof;
  createdAt: number;
}

export interface ModelVersionRecord {
  versionId: string;
  projectId: string;
  modality: ModelModality;
  baseModelId: string;
  baseModelRevision: string;
  trainingMethod: TrainingMethod;
  resumeMode: ResumeMode;
  parentVersionId?: string;
  datasetId: string;
  datasetSha256: string;
  datasetDeltaRef?: string;
  replayDatasetMixRatio?: number;
  /** Backend-neutral logical URI (e.g. droe://artifacts/<projectId>/<versionId>/model.safetensors) */
  logicalArtifactUri: string;
  artifactFormat: ArtifactFormat;
  artifactSha256: string;
  artifactSizeBytes: number;
  license: LicenseMetadata;
  verificationProof: VerificationProof;
  evalReportId?: string;
  state: ModelLifecycleState;
  promotedPreviousVersionId?: string;
  notes?: string;
  createdAt: number;
  updatedAt: number;
  approvedAt?: number;
  promotedAt?: number;
}

export type ExperimentStatus =
  | 'queued'
  | 'running'
  | 'paused_checkpoint'
  | 'interrupted'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface ExperimentRecord {
  experimentId: string;
  projectId: string;
  versionId: string;
  jobId: string;
  workerId: string;
  status: ExperimentStatus;
  resumeMode: ResumeMode;
  parentVersionId?: string;
  latestStep?: number;
  latestLoss?: number;
  checkpointUri?: string;
  optimizerStateUri?: string;
  schedulerStateUri?: string;
  dataloaderCursor?: number;
  errorSummary?: string;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
}

export interface SelfDevRegistrySnapshot {
  schemaVersion: 1;
  versions: ModelVersionRecord[];
  experiments: ExperimentRecord[];
  activePromotedByModality: Partial<Record<ModelModality, string>>;
  updatedAt: number;
}
