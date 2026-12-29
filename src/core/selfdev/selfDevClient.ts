/**
 * Typed frontend API client for `/api/self-dev`.
 *
 * Security guarantees:
 * - Zero hardcoded tokens, secrets, or environment credentials.
 * - Never reads or writes `localStorage` / `sessionStorage`.
 * - Optional Bearer token is strictly caller-supplied in memory for active sessions.
 * - Never creates fake/mock records when the server returns empty or error states.
 */

export type SelfDevModality = 'text' | 'image' | 'audio' | 'video';

export type SelfDevTrainingMethod =
  | 'qlora'
  | 'lora'
  | 'full_finetune'
  | 'tts_adapt'
  | 'whisper_lora'
  | 'bundle_export';

export type SelfDevLicenseStatus = 'verified' | 'review_required' | 'blocked';

export interface SelfDevLicenseInfo {
  spdxId: string;
  sourceUrl: string;
  commercialUseAllowed: boolean;
  redistributionAllowed: boolean;
  attributionRequired: boolean;
  trainingOutputRestrictions?: string;
  licenseStatus: SelfDevLicenseStatus;
  verifiedAt?: number;
  reviewedBy?: string;
  notes?: string;
}

export interface SelfDevVerificationProof {
  checksumVerified: boolean;
  durableReadBackVerified: boolean;
  coldReloadVerified: boolean;
  realGenerationTested: boolean;
  sampleOutputUris: string[];
  verifierId: string;
  verifiedAt: number;
  generationSummary?: string;
}

export interface SelfDevExecutorAvailability {
  configured: boolean;
  executorId: string | null;
  executionMode: 'fresh_process' | 'external_worker' | 'in_process' | null;
  isMock: boolean;
}

export interface SelfDevAuthPosture {
  authConfigured: boolean;
  authMode: 'external_verifier' | 'server_admin_bearer_token' | 'unauthenticated_personal_mode';
  sensitiveOperationsEnabled: boolean;
  limitationAr?: string;
}

export interface SelfDevSystemStatus {
  ok: true;
  isolatedFromMainChat: true;
  worker: {
    workerId: string;
    mode: string;
    gpuModel: string | null;
    availableVramGb: number | null;
    supportsResume: boolean;
  };
  artifactStore: {
    storeId: string;
    durableExternal: boolean;
  };
  catalog: {
    totalCandidates: number;
    runnableVerifiedCount: number;
  };
  evalExecutors: Record<SelfDevModality, SelfDevExecutorAvailability>;
  agentProvider: {
    providerId: string;
    modelId?: string;
    fallbackProviderIds: string[];
    registeredProviders: Array<{
      id: string;
      providerType: string;
      available: boolean;
      inCooldown: boolean;
    }>;
  };
  projectsCount: number;
  versionsCount: number;
  datasetsCount: number;
  activePromoted: Record<SelfDevModality, string | null>;
  auth: SelfDevAuthPosture;
}

export interface SelfDevCatalogItem {
  baseModelId: string;
  revision: string;
  displayName: string;
  modality: SelfDevModality;
  parameterCountB: number;
  approxVramGb: number;
  arabicSupport: 'strong' | 'moderate' | 'limited' | 'unknown';
  supportedMethods: SelfDevTrainingMethod[];
  sourceUrl: string;
  license: SelfDevLicenseInfo;
}

export interface SelfDevResourcePlan {
  selectedWorkerId: string | null;
  selectedWorkerMode: string | null;
  selectedCostProfile: string | null;
  estimatedVramGb: number;
  availableVramGb: number | null;
  safetyCapVramGb: number | null;
  fitsHardware: boolean;
  costApprovalRequired: boolean;
  appliedAdjustmentsAr: string[];
  oomRecoveryPlanAr: string[];
  warningsAr: string[];
}

export interface SelfDevProjectRecord {
  projectId: string;
  name: string;
  modality: SelfDevModality;
  method: SelfDevTrainingMethod;
  requireCommercialUse: boolean;
  status: string;
  baseModelId?: string;
  baseModelRevision?: string;
  datasetId?: string;
  activeExperimentId?: string;
  activeJobId?: string;
  activeVersionId?: string;
  latestCheckpointUri?: string;
  lastEvalReportId?: string;
  plan?: {
    summary: string;
    recommendedModality: SelfDevModality;
    recommendedMethod: SelfDevTrainingMethod;
    recommendedBaseModelHint?: string;
    steps: string[];
    updatedAt: number;
    generatedByProviderId: string;
  };
  lastResourcePlan?: SelfDevResourcePlan;
  notes?: string;
  createdAt: number;
  updatedAt: number;
}

export interface SelfDevExperimentRecord {
  experimentId: string;
  projectId: string;
  versionId: string;
  jobId: string;
  workerId: string;
  status: string;
  resumeMode: string;
  parentVersionId?: string;
  latestStep?: number;
  latestLoss?: number;
  checkpointUri?: string;
  errorSummary?: string;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
}

export interface SelfDevEventRecord {
  eventId: string;
  projectId: string | null;
  stage: string;
  action: string;
  outcome: 'ok' | 'blocked' | 'warn' | 'error';
  messageAr: string;
  timestamp: number;
}

export interface SelfDevDatasetRecord {
  datasetId: string;
  projectId: string;
  name: string;
  version: string;
  parentDatasetId?: string;
  originalFilename: string;
  logicalUri: string;
  sha256: string;
  sizeBytes: number;
  recordCount: number;
  languages: string[];
  sourceDescription: string;
  containsClosedApiOutputs: boolean;
  license: SelfDevLicenseInfo;
  createdAt: number;
}

export interface SelfDevModelVersionRecord {
  versionId: string;
  projectId: string;
  modality: SelfDevModality;
  baseModelId: string;
  baseModelRevision: string;
  trainingMethod: SelfDevTrainingMethod;
  resumeMode: string;
  parentVersionId?: string;
  datasetId: string;
  datasetSha256: string;
  logicalArtifactUri: string;
  artifactFormat: string;
  artifactSha256: string;
  artifactSizeBytes: number;
  license: SelfDevLicenseInfo;
  verificationProof: SelfDevVerificationProof;
  evalReportId?: string;
  state: string;
  promotedPreviousVersionId?: string;
  createdAt: number;
  updatedAt: number;
  approvedAt?: number;
  promotedAt?: number;
}

export interface SelfDevEvalSuite {
  suiteId: string;
  version: string;
  modality: SelfDevModality;
  name: string;
  description: string;
  minScore: number;
  cases: Array<{ caseId: string; prompt: string }>;
  createdAt: number;
}

export interface SelfDevEvalReport {
  reportId: string;
  projectId: string;
  versionId: string;
  modality: SelfDevModality;
  suiteId: string;
  suiteVersion: string;
  status: string;
  passed: boolean;
  score: number;
  minScore: number;
  executorId: string | null;
  executionMode: string | null;
  durableExternal: boolean;
  realExecution: boolean;
  isMock: boolean;
  verificationProof: SelfDevVerificationProof;
  blockingReasonsAr: string[];
  createdAt: number;
}

export interface SelfDevHyperparamsInput {
  epochs: number;
  batchSize: number;
  gradientAccumulationSteps: number;
  learningRate: number;
  loraRank?: number;
  loraAlpha?: number;
  maxSeqLen?: number;
  precision: 'bf16' | 'fp16' | 'nf4';
  gradientCheckpointing: boolean;
}

export class SelfDevClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly messageAr: string;
  public readonly retryable: boolean;

  constructor(params: {
    status: number;
    code: string;
    messageAr: string;
    retryable: boolean;
  }) {
    super(params.messageAr);
    this.name = 'SelfDevClientError';
    this.status = params.status;
    this.code = params.code;
    this.messageAr = params.messageAr;
    this.retryable = params.retryable;
  }
}

export function mapHttpErrorToArabic(status: number, serverMessageAr?: string): {
  code: string;
  messageAr: string;
  retryable: boolean;
} {
  if (status === 401) {
    return {
      code: 'UNAUTHORIZED',
      messageAr:
        serverMessageAr || 'بيانات المصادقة مفقودة أو غير صالحة لهذه العملية.',
      retryable: false,
    };
  }
  if (status === 403) {
    return {
      code: 'FORBIDDEN',
      messageAr:
        serverMessageAr ||
        'هذه العملية الحساسة ممنوعة افتراضياً حتى تهيئة صلاحيات الخادم أو التأكيد الصريح.',
      retryable: false,
    };
  }
  if (status === 413) {
    return {
      code: 'PAYLOAD_TOO_LARGE',
      messageAr:
        serverMessageAr ||
        'حجم الطلب يتجاوز الحد المسموح (128KB). استخدم روابط الرفع الموقّعة للملفات الكبيرة.',
      retryable: false,
    };
  }
  if (status === 429) {
    return {
      code: 'RATE_LIMITED',
      messageAr:
        serverMessageAr || 'تم تجاوز معدل الطلبات المسموح مؤقتاً. أعد المحاولة بعد لحظات.',
      retryable: true,
    };
  }
  if (status === 503) {
    return {
      code: 'SERVICE_UNAVAILABLE',
      messageAr:
        serverMessageAr || 'الخدمة المطلوبة غير متاحة أو غير مضبوطة حالياً على الخادم.',
      retryable: true,
    };
  }
  if (status >= 500) {
    return {
      code: 'SERVER_ERROR',
      messageAr: serverMessageAr || 'حدث خطأ في خادم تطوير الذات. أعد المحاولة لاحقاً.',
      retryable: true,
    };
  }
  return {
    code: status === 404 ? 'NOT_FOUND' : 'REQUEST_REJECTED',
    messageAr: serverMessageAr || 'تعذر تنفيذ الطلب. تحقق من البيانات المدخلة.',
    retryable: false,
  };
}

export interface SelfDevClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** Optional in-memory getter returning an active session bearer token (never stored persistently). */
  getBearerToken?: () => string | null;
}

export class SelfDevClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly getBearerToken?: () => string | null;

  constructor(options: SelfDevClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? '/api/self-dev').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.getBearerToken = options.getBearerToken;
  }

  private async request<T>(
    method: 'GET' | 'POST',
    relativePath: string,
    body?: unknown
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    const token = this.getBearerToken?.()?.trim();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${relativePath}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        cache: 'no-store',
      });
    } catch {
      throw new SelfDevClientError({
        status: 0,
        code: 'NETWORK_ERROR',
        messageAr: 'تعذر الاتصال بخادم DROE. تحقق من الشبكة ثم أعد المحاولة.',
        retryable: true,
      });
    }

    const payload = (await response.json().catch(() => null)) as
      | { error?: { code?: string; messageAr?: string; retryable?: boolean } }
      | null;

    if (!response.ok) {
      const mapped = mapHttpErrorToArabic(
        response.status,
        payload?.error?.messageAr
      );
      throw new SelfDevClientError({
        status: response.status,
        code: payload?.error?.code ?? mapped.code,
        messageAr: mapped.messageAr,
        retryable: payload?.error?.retryable ?? mapped.retryable,
      });
    }

    return payload as T;
  }

  public getStatus() {
    return this.request<SelfDevSystemStatus>('GET', '/status');
  }

  public inspectSystem() {
    return this.request<{ ok: true; snapshot: Record<string, unknown> }>('GET', '/inspect');
  }

  public sendChatMessage(
    message: string,
    history: Array<{ role: 'user' | 'assistant'; content: string }> = []
  ) {
    return this.request<{
      ok: true;
      intent: string;
      replyAr: string;
      readOnly: true;
      approvalRequired: boolean;
      inspectedAt: string;
    }>('POST', '/chat', { message, history });
  }

  public getCatalog(params?: { runnableOnly?: boolean; modality?: SelfDevModality }) {
    const qs = new URLSearchParams();
    if (params?.runnableOnly) qs.set('runnableOnly', 'true');
    if (params?.modality) qs.set('modality', params.modality);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request<{ ok: true; runnableOnly: boolean; items: SelfDevCatalogItem[] }>(
      'GET',
      `/catalog${suffix}`
    );
  }

  public getProjects() {
    return this.request<{ ok: true; projects: SelfDevProjectRecord[] }>('GET', '/projects');
  }

  public getProjectDetail(projectId: string) {
    return this.request<{
      ok: true;
      project: SelfDevProjectRecord;
      experiments: SelfDevExperimentRecord[];
      events: SelfDevEventRecord[];
    }>('GET', `/projects/${encodeURIComponent(projectId)}`);
  }

  public getModels(projectId?: string) {
    const suffix = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    return this.request<{
      ok: true;
      versions: SelfDevModelVersionRecord[];
      activePromoted: Record<SelfDevModality, SelfDevModelVersionRecord | null>;
    }>('GET', `/models${suffix}`);
  }

  public getModelDetail(versionId: string) {
    return this.request<{
      ok: true;
      version: SelfDevModelVersionRecord;
      lineage: SelfDevModelVersionRecord[];
      reports: SelfDevEvalReport[];
    }>('GET', `/models/${encodeURIComponent(versionId)}`);
  }

  public getDatasets(projectId?: string) {
    const suffix = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    return this.request<{ ok: true; datasets: SelfDevDatasetRecord[] }>(
      'GET',
      `/datasets${suffix}`
    );
  }

  public getEvaluations(versionId?: string) {
    const suffix = versionId ? `?versionId=${encodeURIComponent(versionId)}` : '';
    return this.request<{
      ok: true;
      executors: Record<SelfDevModality, SelfDevExecutorAvailability>;
      suites: SelfDevEvalSuite[];
      reports: SelfDevEvalReport[];
    }>('GET', `/evaluations${suffix}`);
  }

  public getEvents(projectId?: string, limit = 50) {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (projectId) qs.set('projectId', projectId);
    return this.request<{ ok: true; events: SelfDevEventRecord[] }>(
      'GET',
      `/events?${qs.toString()}`
    );
  }

  public createProject(input: {
    projectId: string;
    name: string;
    modality: SelfDevModality;
    method: SelfDevTrainingMethod;
    requireCommercialUse?: boolean;
    notes?: string;
  }) {
    return this.request<{ ok: true; project: SelfDevProjectRecord }>(
      'POST',
      '/projects',
      input
    );
  }

  public planProject(projectId: string, goal: string) {
    return this.request<{
      ok: boolean;
      project: SelfDevProjectRecord;
      messageAr: string;
      attemptedProviders: string[];
    }>('POST', `/projects/${encodeURIComponent(projectId)}/plan`, { goal });
  }

  public selectProjectModel(projectId: string, baseModelId: string) {
    return this.request<{ ok: true; project: SelfDevProjectRecord }>(
      'POST',
      `/projects/${encodeURIComponent(projectId)}/select-model`,
      { baseModelId }
    );
  }

  public attachProjectDataset(projectId: string, datasetId: string) {
    return this.request<{ ok: true; project: SelfDevProjectRecord }>(
      'POST',
      `/projects/${encodeURIComponent(projectId)}/attach-dataset`,
      { datasetId }
    );
  }

  public computeResourcePlan(
    projectId: string,
    hyperparams: SelfDevHyperparamsInput,
    allowMeteredWorkers = false
  ) {
    return this.request<{ ok: true; plan: SelfDevResourcePlan }>(
      'POST',
      `/projects/${encodeURIComponent(projectId)}/resource-plan`,
      { hyperparams, allowMeteredWorkers }
    );
  }

  public exportProjectNotebook(
    projectId: string,
    hyperparams: SelfDevHyperparamsInput,
    targetPlatform: 'kaggle' | 'colab' | 'jupyter_generic' = 'kaggle'
  ) {
    return this.request<{
      ok: true;
      executed: false;
      metadata: {
        exportId: string;
        filename: string;
        sha256: string;
        statusNoticeAr: string;
      };
      notebookObject: Record<string, unknown>;
    }>('POST', `/projects/${encodeURIComponent(projectId)}/export-notebook`, {
      hyperparams,
      targetPlatform,
    });
  }

  public startTraining(
    projectId: string,
    input: {
      confirmed: boolean;
      versionId: string;
      hyperparams: SelfDevHyperparamsInput;
      resumeMode?: 'scratch' | 'exact_checkpoint' | 'continue_adapter' | 'merged_base';
      parentVersionId?: string;
      allowMeteredWorkers?: boolean;
    }
  ) {
    return this.request<{ ok: true; project: SelfDevProjectRecord }>(
      'POST',
      `/projects/${encodeURIComponent(projectId)}/training/start`,
      input
    );
  }

  public syncTraining(projectId: string) {
    return this.request<{ ok: true; project: SelfDevProjectRecord }>(
      'POST',
      `/projects/${encodeURIComponent(projectId)}/training/sync`,
      {}
    );
  }

  public pauseProject(projectId: string, confirmed: boolean) {
    return this.request<{ ok: true; project: SelfDevProjectRecord }>(
      'POST',
      `/projects/${encodeURIComponent(projectId)}/pause`,
      { confirmed }
    );
  }

  public resumeProject(projectId: string) {
    return this.request<{ ok: true; project: SelfDevProjectRecord }>(
      'POST',
      `/projects/${encodeURIComponent(projectId)}/resume`,
      {}
    );
  }

  public verifyDatasetIntegrity(datasetId: string) {
    return this.request<{
      ok: boolean;
      datasetId: string;
      expectedSha256: string;
      actualSha256?: string;
      reasonAr?: string;
    }>('POST', '/datasets/verify', { datasetId });
  }

  public requestPresignedDatasetUpload(
    projectId: string,
    datasetId: string,
    version: string
  ) {
    return this.request<{
      ok: true;
      ticket: { method: string; url: string; logicalUri: string; expiresAt: number };
    }>('POST', '/datasets/presign-upload', { projectId, datasetId, version });
  }

  public evaluateModel(versionId: string, projectId: string, suiteId: string) {
    return this.request<{ ok: boolean; report: SelfDevEvalReport }>(
      'POST',
      `/models/${encodeURIComponent(versionId)}/evaluate`,
      { projectId, suiteId }
    );
  }

  public approveModel(versionId: string, projectId: string, confirmed: boolean) {
    return this.request<{ ok: true; version: SelfDevModelVersionRecord }>(
      'POST',
      `/models/${encodeURIComponent(versionId)}/approve`,
      { projectId, confirmed }
    );
  }

  public promoteModel(versionId: string, projectId: string, confirmed: boolean) {
    return this.request<{ ok: true; version: SelfDevModelVersionRecord }>(
      'POST',
      `/models/${encodeURIComponent(versionId)}/promote`,
      { projectId, confirmed }
    );
  }

  public rollbackModality(
    modality: SelfDevModality,
    confirmed: boolean,
    targetVersionId?: string
  ) {
    return this.request<{
      ok: true;
      rolledBackVersion: SelfDevModelVersionRecord;
      restoredVersion: SelfDevModelVersionRecord;
    }>('POST', '/models/rollback', { modality, confirmed, targetVersionId });
  }

  public exportBundleMetadata(versionId: string) {
    return this.request<{
      ok: true;
      metadataOnly: true;
      noticeAr: string;
      manifest: Record<string, unknown>;
    }>('POST', '/models/export-bundle', { versionId });
  }

  public requestPresignedModelDownload(versionId: string) {
    return this.request<{
      ok: true;
      ticket: { method: string; url: string; logicalUri: string; expiresAt: number };
    }>('POST', `/models/${encodeURIComponent(versionId)}/presign-download`, {});
  }
}

// ==================== HONESTY & FORMATTING HELPERS ====================

export type CapabilityHonestyLabel =
  | 'متاح ويعمل فعلياً'
  | 'متاح محلياً فقط'
  | 'يحتاج إلى عامل خارجي'
  | 'يحتاج إلى تخزين سحابي'
  | 'يحتاج إلى مراجعة الترخيص'
  | 'غير متحقق منه بعد';

export function formatModalityAr(modality: SelfDevModality): string {
  switch (modality) {
    case 'text':
      return 'نصوص';
    case 'image':
      return 'صور';
    case 'audio':
      return 'صوت';
    case 'video':
      return 'فيديو';
  }
}

export function formatMethodAr(method: SelfDevTrainingMethod): string {
  switch (method) {
    case 'qlora':
      return 'QLoRA';
    case 'lora':
      return 'LoRA';
    case 'full_finetune':
      return 'ضبط كامل';
    case 'tts_adapt':
      return 'تكييف TTS';
    case 'whisper_lora':
      return 'Whisper LoRA';
    case 'bundle_export':
      return 'تصدير حزمة فقط';
  }
}

export function formatProjectStatusAr(status: string): string {
  switch (status) {
    case 'planning':
      return 'تخطيط';
    case 'dataset_ready':
      return 'البيانات جاهزة';
    case 'ready_to_train':
      return 'جاهز للتدريب';
    case 'training':
      return 'قيد التدريب';
    case 'paused':
      return 'متوقف مؤقتاً';
    case 'evaluating':
      return 'بانتظار التقييم والتحقق';
    case 'verified':
      return 'متحقق منه';
    case 'promoted':
      return 'مرقّى ونشط';
    case 'failed':
      return 'فشل';
    case 'interrupted':
      return 'منقطع بعد إعادة التشغيل';
    case 'archived':
      return 'مؤرشف';
    default:
      return status;
  }
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function classifyWorkerStatus(worker: SelfDevSystemStatus['worker']): {
  label: CapabilityHonestyLabel;
  detailAr: string;
  connected: boolean;
} {
  if (worker.workerId === 'unconfigured-worker' || worker.availableVramGb === null) {
    return {
      label: 'يحتاج إلى عامل خارجي',
      detailAr: 'لم يتم ربط عامل GPU خارجي فعلي بعد؛ لا تتوفر قياسات VRAM حية.',
      connected: false,
    };
  }
  return {
    label: 'متاح ويعمل فعلياً',
    detailAr: `${worker.gpuModel ?? 'GPU'} · ${worker.availableVramGb} GB VRAM فعلية`,
    connected: true,
  };
}

export function classifyStorageStatus(store: SelfDevSystemStatus['artifactStore']): {
  label: CapabilityHonestyLabel;
  detailAr: string;
} {
  if (store.durableExternal) {
    return {
      label: 'متاح ويعمل فعلياً',
      detailAr: `مخزن خارجي دائم (${store.storeId}) يدعم الحفظ والاستعادة.`,
    };
  }
  if (store.storeId === 'local-disk') {
    return {
      label: 'متاح محلياً فقط',
      detailAr: 'تخزين القرص المحلي فقط — يحتاج إلى تخزين سحابي دائم قبل ترقية أي نموذج.',
    };
  }
  return {
    label: 'يحتاج إلى تخزين سحابي',
    detailAr: 'لم يُربط مخزن أوزان خارجي دائم (R2/S3/HF Hub) بعد.',
  };
}

export function classifyCatalogReadiness(item: SelfDevCatalogItem): {
  runnable: boolean;
  label: CapabilityHonestyLabel;
  reasonAr: string;
} {
  if (item.license.licenseStatus === 'blocked' || item.license.spdxId === 'UNKNOWN') {
    return {
      runnable: false,
      label: 'يحتاج إلى مراجعة الترخيص',
      reasonAr: 'ترخيص النموذج محظور أو غير معروف.',
    };
  }
  if (item.license.licenseStatus !== 'verified' || !item.license.verifiedAt) {
    return {
      runnable: false,
      label: 'يحتاج إلى مراجعة الترخيص',
      reasonAr: 'يتطلب مراجعة صريحة للترخيص وتاريخ تحقق موثق.',
    };
  }
  if (!item.revision || item.revision === 'unpinned' || item.revision === 'latest') {
    return {
      runnable: false,
      label: 'غير متحقق منه بعد',
      reasonAr: 'يجب تثبيت رقم مراجعة دقيق (commit hash) قبل التشغيل.',
    };
  }
  return {
    runnable: true,
    label: 'متاح ويعمل فعلياً',
    reasonAr: 'مراجعة مثبتة وترخيص موثق — مؤهل للاختيار في المشاريع.',
  };
}

export function formatShortTimestamp(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestamp));
}
