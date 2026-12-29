import fs from 'node:fs';
import path from 'node:path';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import { writeFileAtomic } from '../server/dataDir.ts';
import { assertLicenseAllowed, checkModelLicense } from './licensePolicy.ts';
import type {
  ArtifactFormat,
  ExperimentRecord,
  ModelLifecycleState,
  ModelModality,
  ModelVersionRecord,
  SelfDevRegistrySnapshot,
  VerificationProof,
} from './types.ts';

const SAFE_SELFDEV_ID_REGEX = /^[a-zA-Z0-9._-]{3,96}$/;
const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i;
const ALLOWED_ARTIFACT_FORMATS: ReadonlySet<ArtifactFormat> = new Set([
  'safetensors',
  'gguf',
  'awq',
]);

const LOGICAL_URI_PREFIX = 'droe://artifacts/';

const ALLOWED_TRANSITIONS: Record<ModelLifecycleState, ReadonlySet<ModelLifecycleState>> = {
  draft: new Set(['dataset_ready', 'rejected']),
  dataset_ready: new Set(['training', 'rejected']),
  training: new Set(['paused_checkpoint', 'artifact_saved', 'draft', 'rejected']),
  paused_checkpoint: new Set(['training', 'artifact_saved', 'rejected']),
  artifact_saved: new Set(['evaluating', 'rejected']),
  evaluating: new Set(['evaluated_pass', 'rejected']),
  rejected: new Set(['draft']),
  evaluated_pass: new Set(['approved', 'rejected']),
  approved: new Set(['promoted', 'rejected']),
  promoted: new Set(['rolled_back']),
  rolled_back: new Set(['approved', 'promoted']),
};

const STATES_REQUIRING_VERIFICATION_PROOF: ReadonlySet<ModelLifecycleState> = new Set([
  'evaluated_pass',
  'approved',
  'promoted',
]);

export function assertSafeSelfDevId(id: string, label = 'identifier'): string {
  const clean = id.trim();
  if (!SAFE_SELFDEV_ID_REGEX.test(clean) || clean.includes('..')) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: `معرّف غير صالح (${label}).`,
      messageEn: `Invalid ${label}.`,
      retryable: false,
    });
  }
  return clean;
}

export function validateLogicalArtifactUri(uri: string): string {
  const clean = uri.trim();
  if (
    !clean.startsWith(LOGICAL_URI_PREFIX) ||
    clean.includes('..') ||
    clean.includes('\\') ||
    clean.includes('\0')
  ) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr:
        'يجب استخدام مسار منطقي محمول للأوزان يبدأ بـ droe://artifacts/ دون ربط مباشر بمزود تخزين واحد.',
      messageEn: 'Artifact URI must be a portable droe://artifacts/... logical URI.',
      retryable: false,
    });
  }

  const lower = clean.toLowerCase();
  if (
    lower.endsWith('.pt') ||
    lower.endsWith('.pth') ||
    lower.endsWith('.bin') ||
    lower.endsWith('.pkl') ||
    lower.endsWith('.pickle')
  ) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr:
        'صيغة الأوزان غير آمنة (pickle/pt/bin مرفوضة). استخدم safetensors أو gguf أو awq فقط.',
      messageEn: 'Unsafe weight format rejected. Only safetensors, gguf, or awq are allowed.',
      retryable: false,
    });
  }

  return clean;
}

export function createEmptyVerificationProof(verifierId = 'unverified'): VerificationProof {
  return {
    checksumVerified: false,
    durableReadBackVerified: false,
    coldReloadVerified: false,
    realGenerationTested: false,
    sampleOutputUris: [],
    verifierId,
    verifiedAt: 0,
  };
}

/**
 * Mandatory server-enforced proof check: a model CANNOT be treated as passing,
 * approved, or promoted unless persistence read-back, cold reload, and real
 * generation tests have all succeeded.
 */
export function getVerificationProofFailures(proof: VerificationProof): string[] {
  const missing: string[] = [];
  if (!proof.checksumVerified) missing.push('checksumVerified');
  if (!proof.durableReadBackVerified) missing.push('durableReadBackVerified');
  if (!proof.coldReloadVerified) missing.push('coldReloadVerified');
  if (!proof.realGenerationTested) missing.push('realGenerationTested');
  if (!Array.isArray(proof.sampleOutputUris) || proof.sampleOutputUris.length === 0) {
    missing.push('sampleOutputUris');
  }
  if (!proof.verifierId || !proof.verifierId.trim()) {
    missing.push('verifierId');
  }
  if (!Number.isFinite(proof.verifiedAt) || proof.verifiedAt <= 0) {
    missing.push('verifiedAt');
  }
  return missing;
}

export function isVerificationProofComplete(proof: VerificationProof): boolean {
  return getVerificationProofFailures(proof).length === 0;
}

export function assertVerificationProofComplete(proof: VerificationProof): void {
  const missing = getVerificationProofFailures(proof);
  if (missing.length === 0) {
    return;
  }
  throw new DroeEngineError({
    code: 'APPROVAL_REQUIRED',
    messageAr:
      `لا يمكن اعتماد أو ترقية النموذج قبل اكتمال التحقق الفعلي الثلاثي (الحفظ الدائم، إعادة التحميل الباردة، والتوليد الفعلي). الحقول غير المكتملة: ${missing.join(', ')}`,
    messageEn:
      `Model cannot pass or be promoted without complete VerificationProof. Missing: ${missing.join(', ')}`,
    retryable: false,
  });
}

export interface RegisterVersionInput extends Omit<ModelVersionRecord, 'createdAt' | 'updatedAt' | 'state'> {
  state?: 'draft' | 'dataset_ready';
}

export interface ModelRegistryOptions {
  /** Optional server data dir. When omitted, registry operates in memory only. */
  dataDir?: string;
}

/**
 * Atomic, versioned Model & Experiment Registry for DROE Self-Development.
 * Enforces mandatory license verification, immutable version history, cumulative
 * lineage compatibility, VerificationProof gating, and safe rollback.
 */
export class ModelRegistry {
  private readonly registryPath: string | null;
  private versions = new Map<string, ModelVersionRecord>();
  private experiments = new Map<string, ExperimentRecord>();
  private activePromotedByModality: Partial<Record<ModelModality, string>> = {};

  constructor(options: ModelRegistryOptions = {}) {
    if (options.dataDir) {
      const baseDir = path.resolve(options.dataDir, 'selfdev');
      this.registryPath = path.resolve(baseDir, 'registry.json');
      if (!this.registryPath.startsWith(baseDir + path.sep)) {
        throw new Error('SelfDev registry path escaped data directory.');
      }
      this.loadFromDisk();
      this.recoverInterruptedExperiments();
    } else {
      this.registryPath = null;
    }
  }

  private loadFromDisk(): void {
    if (!this.registryPath || !fs.existsSync(this.registryPath)) {
      return;
    }
    try {
      const raw = fs.readFileSync(this.registryPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<SelfDevRegistrySnapshot>;
      if (parsed.schemaVersion !== 1) return;

      if (Array.isArray(parsed.versions)) {
        for (const ver of parsed.versions) {
          if (ver && typeof ver.versionId === 'string') {
            this.versions.set(ver.versionId, ver);
          }
        }
      }
      if (Array.isArray(parsed.experiments)) {
        for (const exp of parsed.experiments) {
          if (exp && typeof exp.experimentId === 'string') {
            this.experiments.set(exp.experimentId, exp);
          }
        }
      }
      if (
        parsed.activePromotedByModality &&
        typeof parsed.activePromotedByModality === 'object'
      ) {
        this.activePromotedByModality = { ...parsed.activePromotedByModality };
      }
    } catch {
      // Fail safely with empty in-memory state instead of crashing DROE startup
    }
  }

  private persist(): void {
    if (!this.registryPath) return;
    const snapshot = this.exportSnapshot();
    writeFileAtomic(this.registryPath, JSON.stringify(snapshot, null, 2));
  }

  /**
   * Reconciles in-flight experiments after a server restart so stale jobs
   * never block future runs or silently pretend to still be executing.
   */
  public recoverInterruptedExperiments(): number {
    let recovered = 0;
    const now = Date.now();
    for (const [id, exp] of this.experiments.entries()) {
      if (exp.status === 'running' || exp.status === 'queued') {
        this.experiments.set(id, {
          ...exp,
          status: exp.checkpointUri ? 'paused_checkpoint' : 'interrupted',
          errorSummary:
            exp.errorSummary ??
            'توقفت المهمة بسبب إعادة تشغيل الخادم؛ يمكن الاستكمال من آخر checkpoint إن وُجد.',
          updatedAt: now,
        });
        recovered += 1;
      }
    }
    if (recovered > 0) {
      this.persist();
    }
    return recovered;
  }

  public registerVersion(input: RegisterVersionInput): ModelVersionRecord {
    const versionId = assertSafeSelfDevId(input.versionId, 'versionId');
    const projectId = assertSafeSelfDevId(input.projectId, 'projectId');

    if (this.versions.has(versionId)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `الإصدار (${versionId}) مسجل مسبقاً. السجل يحفظ تاريخاً غير قابل للكتابة الفوقية.`,
        messageEn: `Version "${versionId}" already exists; registry history is immutable.`,
        retryable: false,
      });
    }

    if (!ALLOWED_ARTIFACT_FORMATS.has(input.artifactFormat)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `صيغة الأوزان (${input.artifactFormat}) غير مسموح بها.`,
        messageEn: `Unsupported artifact format: ${input.artifactFormat}.`,
        retryable: false,
      });
    }

    const logicalArtifactUri = validateLogicalArtifactUri(input.logicalArtifactUri);

    if (!SHA256_HEX_REGEX.test(input.artifactSha256)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'قيمة SHA-256 للأوزان غير صالحة.',
        messageEn: 'Invalid artifact SHA-256 hex digest.',
        retryable: false,
      });
    }

    if (!SHA256_HEX_REGEX.test(input.datasetSha256)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'قيمة SHA-256 لبيانات التدريب غير صالحة.',
        messageEn: 'Invalid dataset SHA-256 hex digest.',
        retryable: false,
      });
    }

    // Mandatory license verification on registration
    const licenseCheck = checkModelLicense(input.license);
    assertLicenseAllowed(licenseCheck);

    // Verify cumulative lineage compatibility when continuing from a previous version
    if (input.resumeMode !== 'scratch') {
      if (!input.parentVersionId) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'يتطلب التطوير التراكمي أو الاستكمال تحديد parentVersionId.',
          messageEn: 'Incremental or resumed training requires parentVersionId.',
          retryable: false,
        });
      }
      const parent = this.versions.get(input.parentVersionId);
      if (!parent) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: `الإصدار السابق (${input.parentVersionId}) غير موجود في السجل.`,
          messageEn: `Parent version "${input.parentVersionId}" not found.`,
          retryable: false,
        });
      }
      if (parent.modality !== input.modality) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'لا يمكن متابعة إصدار بنمط مختلف (modality mismatch).',
          messageEn: 'Parent version modality does not match.',
          retryable: false,
        });
      }
      if (
        (input.resumeMode === 'exact_checkpoint' || input.resumeMode === 'continue_adapter') &&
        (parent.baseModelId !== input.baseModelId ||
          parent.baseModelRevision !== input.baseModelRevision)
      ) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr:
            'لا يمكن استكمال checkpoint أو مُكيّف LoRA إلا على نفس النموذج الأساسي ونفس المراجعة الدقيقة (baseModelRevision).',
          messageEn:
            'Resuming a checkpoint or LoRA adapter requires identical baseModelId and baseModelRevision.',
          retryable: false,
        });
      }
    }

    const now = Date.now();
    const record: ModelVersionRecord = {
      ...input,
      versionId,
      projectId,
      logicalArtifactUri,
      state: input.state ?? 'draft',
      createdAt: now,
      updatedAt: now,
    };

    this.versions.set(versionId, record);
    this.persist();
    return { ...record };
  }

  public getVersion(versionId: string): ModelVersionRecord | null {
    const found = this.versions.get(versionId);
    return found ? { ...found } : null;
  }

  public listVersions(filter?: {
    projectId?: string;
    modality?: ModelModality;
    state?: ModelLifecycleState;
  }): ModelVersionRecord[] {
    return Array.from(this.versions.values())
      .filter((v) => {
        if (filter?.projectId && v.projectId !== filter.projectId) return false;
        if (filter?.modality && v.modality !== filter.modality) return false;
        if (filter?.state && v.state !== filter.state) return false;
        return true;
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((v) => ({ ...v }));
  }

  public getLineageChain(versionId: string): ModelVersionRecord[] {
    const chain: ModelVersionRecord[] = [];
    const seen = new Set<string>();
    let current = this.versions.get(versionId);
    while (current && !seen.has(current.versionId)) {
      seen.add(current.versionId);
      chain.push({ ...current });
      current = current.parentVersionId
        ? this.versions.get(current.parentVersionId)
        : undefined;
    }
    return chain;
  }

  public updateVerificationProof(
    versionId: string,
    proof: VerificationProof
  ): ModelVersionRecord {
    const existing = this.versions.get(versionId);
    if (!existing) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `الإصدار (${versionId}) غير موجود.`,
        messageEn: `Version "${versionId}" not found.`,
        retryable: false,
      });
    }

    const updated: ModelVersionRecord = {
      ...existing,
      verificationProof: {
        ...proof,
        sampleOutputUris: [...proof.sampleOutputUris],
      },
      updatedAt: Date.now(),
    };

    this.versions.set(versionId, updated);
    this.persist();
    return { ...updated };
  }

  public transitionState(
    versionId: string,
    nextState: ModelLifecycleState,
    options?: { evalReportId?: string; notes?: string }
  ): ModelVersionRecord {
    const existing = this.versions.get(versionId);
    if (!existing) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `الإصدار (${versionId}) غير موجود.`,
        messageEn: `Version "${versionId}" not found.`,
        retryable: false,
      });
    }

    if (nextState === 'promoted') {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'استخدم promoteVersion() للترقية الآمنة مع حفظ نقطة التراجع.',
        messageEn: 'Use promoteVersion() for safe promotion with rollback tracking.',
        retryable: false,
      });
    }

    if (!ALLOWED_TRANSITIONS[existing.state].has(nextState)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `انتقال غير مسموح به من (${existing.state}) إلى (${nextState}).`,
        messageEn: `Invalid lifecycle transition from "${existing.state}" to "${nextState}".`,
        retryable: false,
      });
    }

    if (STATES_REQUIRING_VERIFICATION_PROOF.has(nextState)) {
      assertLicenseAllowed(checkModelLicense(existing.license));
      assertVerificationProofComplete(existing.verificationProof);
    }

    const now = Date.now();
    const updated: ModelVersionRecord = {
      ...existing,
      state: nextState,
      ...(options?.evalReportId ? { evalReportId: options.evalReportId } : {}),
      ...(options?.notes ? { notes: options.notes } : {}),
      ...(nextState === 'approved' ? { approvedAt: now } : {}),
      updatedAt: now,
    };

    this.versions.set(versionId, updated);
    this.persist();
    return { ...updated };
  }

  /**
   * Promotes an approved, verified version to the active slot for its modality
   * while keeping the previous version intact for instant rollback.
   */
  public promoteVersion(versionId: string): ModelVersionRecord {
    const target = this.versions.get(versionId);
    if (!target) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `الإصدار (${versionId}) غير موجود.`,
        messageEn: `Version "${versionId}" not found.`,
        retryable: false,
      });
    }

    if (!ALLOWED_TRANSITIONS[target.state].has('promoted')) {
      throw new DroeEngineError({
        code: 'APPROVAL_REQUIRED',
        messageAr: `لا يمكن ترقية الإصدار من الحالة (${target.state})؛ يجب اعتماده أولاً.`,
        messageEn: `Cannot promote version from state "${target.state}"; approval is required.`,
        retryable: false,
      });
    }

    assertLicenseAllowed(checkModelLicense(target.license));
    assertVerificationProofComplete(target.verificationProof);

    const previousId = this.activePromotedByModality[target.modality];
    const now = Date.now();

    if (previousId && previousId !== versionId) {
      const prev = this.versions.get(previousId);
      if (prev && prev.state === 'promoted') {
        this.versions.set(previousId, {
          ...prev,
          state: 'approved',
          updatedAt: now,
        });
      }
    }

    const promoted: ModelVersionRecord = {
      ...target,
      state: 'promoted',
      promotedPreviousVersionId:
        previousId && previousId !== versionId
          ? previousId
          : target.promotedPreviousVersionId,
      promotedAt: now,
      updatedAt: now,
    };

    this.versions.set(versionId, promoted);
    this.activePromotedByModality[target.modality] = versionId;
    this.persist();
    return { ...promoted };
  }

  /**
   * Immediately rolls back the active promoted version for a modality to its
   * recorded previous verified version without deleting any history.
   */
  public rollbackModality(
    modality: ModelModality,
    explicitTargetVersionId?: string
  ): {
    rolledBackVersion: ModelVersionRecord;
    restoredVersion: ModelVersionRecord;
  } {
    const activeId = this.activePromotedByModality[modality];
    if (!activeId) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `لا يوجد إصدار مرقّى حالياً للنمط (${modality}).`,
        messageEn: `No active promoted version exists for modality "${modality}".`,
        retryable: false,
      });
    }

    const active = this.versions.get(activeId);
    if (!active) {
      throw new DroeEngineError({
        code: 'INTERNAL_ERROR',
        messageAr: 'تعذر العثور على سجل الإصدار النشط.',
        messageEn: 'Active promoted version record missing.',
        retryable: false,
      });
    }

    const targetId = explicitTargetVersionId ?? active.promotedPreviousVersionId;
    if (!targetId) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'لا يوجد إصدار سابق موثق للتراجع إليه.',
        messageEn: 'No previous version recorded for rollback.',
        retryable: false,
      });
    }

    const target = this.versions.get(targetId);
    if (!target || target.modality !== modality) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `الإصدار المستهدف للتراجع (${targetId}) غير صالح.`,
        messageEn: `Rollback target "${targetId}" is invalid.`,
        retryable: false,
      });
    }

    assertLicenseAllowed(checkModelLicense(target.license));
    assertVerificationProofComplete(target.verificationProof);

    const now = Date.now();
    const rolledBackVersion: ModelVersionRecord = {
      ...active,
      state: 'rolled_back',
      updatedAt: now,
    };
    const restoredVersion: ModelVersionRecord = {
      ...target,
      state: 'promoted',
      promotedAt: now,
      updatedAt: now,
    };

    this.versions.set(active.versionId, rolledBackVersion);
    this.versions.set(target.versionId, restoredVersion);
    this.activePromotedByModality[modality] = target.versionId;
    this.persist();

    return {
      rolledBackVersion: { ...rolledBackVersion },
      restoredVersion: { ...restoredVersion },
    };
  }

  public getActivePromotedVersion(modality: ModelModality): ModelVersionRecord | null {
    const id = this.activePromotedByModality[modality];
    return id ? this.getVersion(id) : null;
  }

  public recordExperiment(
    input: Omit<ExperimentRecord, 'updatedAt'>
  ): ExperimentRecord {
    const experimentId = assertSafeSelfDevId(input.experimentId, 'experimentId');
    const projectId = assertSafeSelfDevId(input.projectId, 'projectId');
    const versionId = assertSafeSelfDevId(input.versionId, 'versionId');

    const record: ExperimentRecord = {
      ...input,
      experimentId,
      projectId,
      versionId,
      updatedAt: Date.now(),
    };
    this.experiments.set(experimentId, record);
    this.persist();
    return { ...record };
  }

  public listExperiments(projectId?: string): ExperimentRecord[] {
    return Array.from(this.experiments.values())
      .filter((e) => !projectId || e.projectId === projectId)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((e) => ({ ...e }));
  }

  public exportSnapshot(): SelfDevRegistrySnapshot {
    return {
      schemaVersion: 1,
      versions: Array.from(this.versions.values()).map((v) => ({ ...v })),
      experiments: Array.from(this.experiments.values()).map((e) => ({ ...e })),
      activePromotedByModality: { ...this.activePromotedByModality },
      updatedAt: Date.now(),
    };
  }
}
