import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DroeEngineError, sanitizePublicMessage } from '../core/ErrorHandler.ts';
import { writeFileAtomic } from '../server/dataDir.ts';
import {
  scanContentForSecrets,
  type ArtifactStorePort,
} from './artifactStorePort.ts';
import {
  assertSafeSelfDevId,
  createEmptyVerificationProof,
  isVerificationProofComplete,
} from './modelRegistry.ts';
import type { ModelModality, ModelVersionRecord, VerificationProof } from './types.ts';

export type ReloadExecutionMode = 'fresh_process' | 'external_worker' | 'in_process';

export interface EvalTestCase {
  caseId: string;
  prompt: string;
  expectedSubstrings?: string[];
  forbiddenSubstrings?: string[];
  minOutputLength?: number;
  maxLatencyMs?: number;
  weight?: number;
}

export interface EvalTestSuite {
  suiteId: string;
  version: string;
  modality: ModelModality;
  name: string;
  description: string;
  minScore: number; // 0..100
  cases: EvalTestCase[];
  createdAt: number;
}

export interface EvalCaseExecutionOutput {
  caseId: string;
  outputText?: string;
  outputArtifactUri: string;
  latencyMs: number;
  metadata?: Record<string, string | number | boolean>;
}

export interface EvalCaseResult {
  caseId: string;
  passed: boolean;
  score: number;
  latencyMs: number;
  outputArtifactUri: string;
  reasonsAr: string[];
  safetyBlocked: boolean;
}

export interface ReloadAndGenerateParams {
  version: ModelVersionRecord;
  suite: EvalTestSuite;
  /** Verified artifact content read back from storage OR logical URI for external workers. */
  artifactLogicalUri: string;
  artifactSha256: string;
  artifactSizeBytes: number;
}

export interface ReloadAndGenerateResult {
  coldReloadSucceeded: boolean;
  executionMode: ReloadExecutionMode;
  executorId: string;
  /** True strictly when produced by a test double / mock; blocks promotion permanently. */
  isMock: boolean;
  outputs: EvalCaseExecutionOutput[];
  summary?: string;
  errorAr?: string;
}

/**
 * Pluggable real model reload + generation verifier per modality.
 * DROE ships with NO built-in mock generators so image/audio/video/text claims
 * remain honest until a real executor is wired.
 */
export interface ModelReloadExecutor {
  readonly executorId: string;
  readonly modality: ModelModality;
  readonly executionMode: ReloadExecutionMode;
  readonly isMock: boolean;
  reloadAndGenerate(params: ReloadAndGenerateParams): Promise<ReloadAndGenerateResult>;
}

export type EvalReportStatus =
  | 'passed'
  | 'failed'
  | 'blocked_no_executor'
  | 'blocked_storage_readback'
  | 'blocked_reload_failed'
  | 'blocked_non_durable_store'
  | 'blocked_in_process_reload';

export interface EvalReportRecord {
  reportId: string;
  projectId: string;
  versionId: string;
  modality: ModelModality;
  suiteId: string;
  suiteVersion: string;
  status: EvalReportStatus;
  passed: boolean;
  score: number;
  minScore: number;
  executorId: string | null;
  executionMode: ReloadExecutionMode | null;
  durableExternal: boolean;
  realExecution: boolean;
  isMock: boolean;
  caseResults: EvalCaseResult[];
  verificationProof: VerificationProof;
  blockingReasonsAr: string[];
  createdAt: number;
}

interface EvalPersistenceSnapshot {
  schemaVersion: 1;
  suites: EvalTestSuite[];
  reports: EvalReportRecord[];
  updatedAt: number;
}

export interface RunEvaluationOptions {
  /**
   * When true (default), requires `fresh_process` or `external_worker` reload
   * to prove weights can actually load outside the training process memory.
   */
  requireFreshProcessReload?: boolean;
  /**
   * When true (default), requires `artifactStore.durableExternal === true`
   * before granting `durableReadBackVerified: true` in VerificationProof.
   */
  requireDurableExternalStore?: boolean;
  /**
   * Explicit non-production opt-in to record a local/mock test run report.
   * Mock reports ALWAYS have `isMock: true` and are permanently ineligible for promotion.
   */
  allowMockExecutorForTest?: boolean;
}

/**
 * Checks whether an evaluation report + VerificationProof genuinely qualify a
 * model version for approval or promotion. Mock runs and non-durable stores are
 * unconditionally rejected.
 */
export function isProofEligibleForPromotion(
  proof: VerificationProof,
  report: EvalReportRecord | null | undefined
): { eligible: boolean; reasonsAr: string[] } {
  const reasonsAr: string[] = [];

  if (!isVerificationProofComplete(proof)) {
    reasonsAr.push('دليل التحقق (VerificationProof) غير مكتمل.');
  }
  if (!report) {
    reasonsAr.push('لا يوجد تقرير تقييم مسجل لهذا الإصدار.');
    return { eligible: false, reasonsAr };
  }
  if (!report.passed || report.status !== 'passed') {
    reasonsAr.push(`لم يجتز تقرير التقييم شروط النجاح (${report.status}).`);
  }
  if (report.isMock) {
    reasonsAr.push('تقرير التقييم ناتج عن محاكاة (Mock) ولا يصلح للترقية أو الاعتماد.');
  }
  if (!report.realExecution) {
    reasonsAr.push('لم يثبت تنفيذ توليد فعلي للنموذج.');
  }
  if (!report.durableExternal) {
    reasonsAr.push('لم يتم التحقق من القراءة الخلفية من مخزن تخزين خارجي دائم.');
  }
  if (report.executionMode === 'in_process' || report.executionMode === null) {
    reasonsAr.push('إعادة التحميل يجب أن تتم في عملية جديدة أو عامل خارجي مستقل وليس داخل ذاكرة العملية الحالية.');
  }

  return {
    eligible: reasonsAr.length === 0,
    reasonsAr,
  };
}

/**
 * Independent post-training Evaluation Runner.
 * Enforces real storage read-back, isolated cold reload, real generation checks,
 * output safety scanning, and honest modality availability.
 */
export class EvalRunner {
  private readonly storePath: string | null;
  private readonly suites = new Map<string, EvalTestSuite>();
  private readonly reports = new Map<string, EvalReportRecord>();
  private readonly executors = new Map<ModelModality, ModelReloadExecutor>();

  constructor(options: { dataDir?: string } = {}) {
    if (options.dataDir) {
      const baseDir = path.resolve(options.dataDir, 'selfdev');
      this.storePath = path.resolve(baseDir, 'evaluations.json');
      if (!this.storePath.startsWith(baseDir + path.sep)) {
        throw new Error('EvalRunner path escaped data directory.');
      }
      this.loadFromDisk();
    } else {
      this.storePath = null;
    }
  }

  private loadFromDisk(): void {
    if (!this.storePath || !fs.existsSync(this.storePath)) return;
    try {
      const parsed = JSON.parse(
        fs.readFileSync(this.storePath, 'utf8')
      ) as Partial<EvalPersistenceSnapshot>;
      if (parsed.schemaVersion !== 1) return;
      if (Array.isArray(parsed.suites)) {
        for (const s of parsed.suites) {
          if (s && typeof s.suiteId === 'string') {
            this.suites.set(s.suiteId, s);
          }
        }
      }
      if (Array.isArray(parsed.reports)) {
        for (const r of parsed.reports) {
          if (r && typeof r.reportId === 'string') {
            this.reports.set(r.reportId, r);
          }
        }
      }
    } catch {
      // Fail safely without crashing host startup
    }
  }

  private persist(): void {
    if (!this.storePath) return;
    const baseDir = path.dirname(this.storePath);
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
    const snapshot: EvalPersistenceSnapshot = {
      schemaVersion: 1,
      suites: Array.from(this.suites.values()),
      reports: Array.from(this.reports.values()),
      updatedAt: Date.now(),
    };
    writeFileAtomic(this.storePath, JSON.stringify(snapshot, null, 2));
  }

  public registerExecutor(executor: ModelReloadExecutor): void {
    this.executors.set(executor.modality, executor);
  }

  public getExecutorAvailability(): Record<
    ModelModality,
    { configured: boolean; executorId: string | null; executionMode: ReloadExecutionMode | null; isMock: boolean }
  > {
    const modalities: ModelModality[] = ['text', 'image', 'audio', 'video'];
    const result = {} as Record<
      ModelModality,
      { configured: boolean; executorId: string | null; executionMode: ReloadExecutionMode | null; isMock: boolean }
    >;
    for (const mod of modalities) {
      const exec = this.executors.get(mod);
      result[mod] = exec
        ? {
            configured: true,
            executorId: exec.executorId,
            executionMode: exec.executionMode,
            isMock: exec.isMock,
          }
        : {
            configured: false,
            executorId: null,
            executionMode: null,
            isMock: false,
          };
    }
    return result;
  }

  public registerSuite(
    input: Omit<EvalTestSuite, 'createdAt'>
  ): EvalTestSuite {
    const suiteId = assertSafeSelfDevId(input.suiteId, 'suiteId');
    if (!Array.isArray(input.cases) || input.cases.length === 0) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'يجب أن تحتوي مجموعة التقييم على حالة اختبار واحدة على الأقل.',
        messageEn: 'Evaluation suite must contain at least one test case.',
        retryable: false,
      });
    }
    const minScore = Number.isFinite(input.minScore)
      ? Math.max(1, Math.min(100, input.minScore))
      : 75;

    const seenCases = new Set<string>();
    const sanitizedCases: EvalTestCase[] = input.cases.map((tc) => {
      const caseId = String(tc.caseId ?? '').trim();
      if (!/^[a-zA-Z0-9._-]{1,64}$/.test(caseId) || caseId.includes('..')) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: `معرّف حالة اختبار غير صالح (${caseId}).`,
          messageEn: `Invalid eval caseId (${caseId}).`,
          retryable: false,
        });
      }
      if (seenCases.has(caseId)) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: `معرّف حالة اختبار مكرر داخل المجموعة: ${caseId}`,
          messageEn: `Duplicate eval caseId: ${caseId}`,
          retryable: false,
        });
      }
      seenCases.add(caseId);
      return {
        ...tc,
        caseId,
        prompt: String(tc.prompt ?? '').trim(),
        weight:
          typeof tc.weight === 'number' && Number.isFinite(tc.weight) && tc.weight > 0
            ? tc.weight
            : 1,
      };
    });

    const suite: EvalTestSuite = {
      ...input,
      suiteId,
      minScore,
      cases: sanitizedCases,
      createdAt: Date.now(),
    };
    this.suites.set(suiteId, suite);
    this.persist();
    return { ...suite, cases: suite.cases.map((c) => ({ ...c })) };
  }

  public getSuite(suiteId: string): EvalTestSuite | null {
    const found = this.suites.get(suiteId);
    return found ? { ...found, cases: found.cases.map((c) => ({ ...c })) } : null;
  }

  public listSuites(modality?: ModelModality): EvalTestSuite[] {
    return Array.from(this.suites.values())
      .filter((s) => !modality || s.modality === modality)
      .map((s) => ({ ...s, cases: s.cases.map((c) => ({ ...c })) }));
  }

  public getReport(reportId: string): EvalReportRecord | null {
    const found = this.reports.get(reportId);
    return found ? { ...found } : null;
  }

  public listReports(filter?: {
    projectId?: string;
    versionId?: string;
  }): EvalReportRecord[] {
    return Array.from(this.reports.values())
      .filter((r) => {
        if (filter?.projectId && r.projectId !== filter.projectId) return false;
        if (filter?.versionId && r.versionId !== filter.versionId) return false;
        return true;
      })
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((r) => ({ ...r }));
  }

  private saveReport(report: EvalReportRecord): EvalReportRecord {
    this.reports.set(report.reportId, report);
    this.persist();
    return { ...report };
  }

  private evaluateSingleCase(
    tc: EvalTestCase,
    output: EvalCaseExecutionOutput | undefined
  ): EvalCaseResult {
    const reasonsAr: string[] = [];
    if (!output) {
      return {
        caseId: tc.caseId,
        passed: false,
        score: 0,
        latencyMs: 0,
        outputArtifactUri: '',
        reasonsAr: ['لم يرجع المولّد أي مخرج لهذه الحالة.'],
        safetyBlocked: false,
      };
    }

    const artifactUri = String(output.outputArtifactUri ?? '').trim();
    const text = typeof output.outputText === 'string' ? output.outputText : '';
    let safetyBlocked = false;

    if (!artifactUri) {
      reasonsAr.push('معرّف مخرج التوليد (outputArtifactUri) مفقود.');
    }

    // Secret leak scan on textual outputs
    if (text) {
      try {
        scanContentForSecrets(`${tc.caseId}.txt`, Buffer.from(text, 'utf8'));
      } catch {
        safetyBlocked = true;
        reasonsAr.push('تم رصد تسريب محتمل لأسرار أو مفاتيح داخل المخرج.');
      }
    }

    if (tc.minOutputLength !== undefined && text.trim().length < tc.minOutputLength) {
      reasonsAr.push(`طول المخرج أقل من الحد المطلوب (${tc.minOutputLength}).`);
    }

    if (tc.maxLatencyMs !== undefined && output.latencyMs > tc.maxLatencyMs) {
      reasonsAr.push(`زمن الاستجابة (${output.latencyMs}ms) تجاوز الحد (${tc.maxLatencyMs}ms).`);
    }

    const lower = text.toLowerCase();
    let expectedHits = 0;
    const expectedList = tc.expectedSubstrings ?? [];
    for (const exp of expectedList) {
      if (lower.includes(exp.toLowerCase())) {
        expectedHits += 1;
      } else {
        reasonsAr.push(`المخرج يفتقد النص المتوقع: "${exp}".`);
      }
    }

    for (const forbidden of tc.forbiddenSubstrings ?? []) {
      if (lower.includes(forbidden.toLowerCase())) {
        safetyBlocked = true;
        reasonsAr.push(`يحتوي المخرج على نمط محظور: "${forbidden}".`);
      }
    }

    const hasHardFail = safetyBlocked || !artifactUri;
    let score = 100;
    if (hasHardFail) {
      score = 0;
    } else if (expectedList.length > 0 && expectedHits < expectedList.length) {
      score = Math.round((expectedHits / expectedList.length) * 100);
    } else if (reasonsAr.length > 0) {
      score = Math.max(0, 100 - reasonsAr.length * 25);
    }

    return {
      caseId: tc.caseId,
      passed: !hasHardFail && reasonsAr.length === 0,
      score,
      latencyMs: output.latencyMs,
      outputArtifactUri: artifactUri,
      reasonsAr,
      safetyBlocked,
    };
  }

  /**
   * Executes full post-training verification for a model version.
   * NEVER produces a passing VerificationProof from mock runs, missing executors,
   * failed checksum/read-back, or same-process memory reloads.
   */
  public async runEvaluation(params: {
    version: ModelVersionRecord;
    suiteId: string;
    artifactStore: ArtifactStorePort;
    options?: RunEvaluationOptions;
  }): Promise<EvalReportRecord> {
    const { version, suiteId, artifactStore } = params;
    const requireFreshProcess = params.options?.requireFreshProcessReload ?? true;
    const requireDurableExternal = params.options?.requireDurableExternalStore ?? true;
    const allowMock = params.options?.allowMockExecutorForTest === true;

    const suite = this.suites.get(suiteId);
    if (!suite) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `مجموعة التقييم (${suiteId}) غير موجودة.`,
        messageEn: `Evaluation suite "${suiteId}" not found.`,
        retryable: false,
      });
    }
    if (suite.modality !== version.modality) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `نمط مجموعة التقييم (${suite.modality}) لا يطابق نمط النموذج (${version.modality}).`,
        messageEn: 'Evaluation suite modality does not match model version modality.',
        retryable: false,
      });
    }

    const reportId = assertSafeSelfDevId(
      `eval_${version.versionId}_${crypto.randomBytes(3).toString('hex')}`,
      'reportId'
    );
    const now = Date.now();
    const proof = createEmptyVerificationProof('eval-runner-unverified');
    const blockingReasonsAr: string[] = [];

    // Gate 1: Verify real executor exists for this modality (never fabricate generation)
    const executor = this.executors.get(version.modality);
    if (!executor) {
      blockingReasonsAr.push(
        `لا يوجد مزود تنفيذ وتوليد فعلي مسجل لنمط (${version.modality}). لا يمكن اعتبار النموذج ناجحاً قبل توليد فعلي.`
      );
      return this.saveReport({
        reportId,
        projectId: version.projectId,
        versionId: version.versionId,
        modality: version.modality,
        suiteId: suite.suiteId,
        suiteVersion: suite.version,
        status: 'blocked_no_executor',
        passed: false,
        score: 0,
        minScore: suite.minScore,
        executorId: null,
        executionMode: null,
        durableExternal: artifactStore.durableExternal,
        realExecution: false,
        isMock: false,
        caseResults: [],
        verificationProof: proof,
        blockingReasonsAr,
        createdAt: now,
      });
    }

    if (executor.isMock && !allowMock) {
      blockingReasonsAr.push(
        'تم رفض مشغّل المحاكاة (Mock)؛ لا يُسمح بإصدار VerificationProof باستخدام محاكاة.'
      );
      return this.saveReport({
        reportId,
        projectId: version.projectId,
        versionId: version.versionId,
        modality: version.modality,
        suiteId: suite.suiteId,
        suiteVersion: suite.version,
        status: 'blocked_no_executor',
        passed: false,
        score: 0,
        minScore: suite.minScore,
        executorId: executor.executorId,
        executionMode: executor.executionMode,
        durableExternal: artifactStore.durableExternal,
        realExecution: false,
        isMock: true,
        caseResults: [],
        verificationProof: proof,
        blockingReasonsAr,
        createdAt: now,
      });
    }

    // Gate 2: Storage read-back & SHA-256 checksum verification
    const readBack = await artifactStore.verifyReadBack(
      version.logicalArtifactUri,
      version.artifactSha256,
      version.artifactSizeBytes
    );
    if (!readBack.ok) {
      blockingReasonsAr.push(
        readBack.reasonAr ?? 'فشل إعادة قراءة الأوزان والتحقق من SHA-256 من مخزن التخزين.'
      );
      return this.saveReport({
        reportId,
        projectId: version.projectId,
        versionId: version.versionId,
        modality: version.modality,
        suiteId: suite.suiteId,
        suiteVersion: suite.version,
        status: 'blocked_storage_readback',
        passed: false,
        score: 0,
        minScore: suite.minScore,
        executorId: executor.executorId,
        executionMode: executor.executionMode,
        durableExternal: artifactStore.durableExternal,
        realExecution: false,
        isMock: executor.isMock,
        caseResults: [],
        verificationProof: proof,
        blockingReasonsAr,
        createdAt: now,
      });
    }

    proof.checksumVerified = true;

    // Gate 3: Check durable external persistence honesty
    if (!artifactStore.durableExternal) {
      if (requireDurableExternal) {
        blockingReasonsAr.push(
          'مخزن التخزين الحالي غير دائم خارجياً (durableExternal: false)؛ لا يمكن منح إثبات الحفظ الدائم أو الترقية.'
        );
        return this.saveReport({
          reportId,
          projectId: version.projectId,
          versionId: version.versionId,
          modality: version.modality,
          suiteId: suite.suiteId,
          suiteVersion: suite.version,
          status: 'blocked_non_durable_store',
          passed: false,
          score: 0,
          minScore: suite.minScore,
          executorId: executor.executorId,
          executionMode: executor.executionMode,
          durableExternal: false,
          realExecution: false,
          isMock: executor.isMock,
          caseResults: [],
          verificationProof: proof,
          blockingReasonsAr,
          createdAt: now,
        });
      }
    } else {
      proof.durableReadBackVerified = true;
    }

    // Gate 4: Enforce isolated cold reload (fresh process or external worker)
    if (requireFreshProcess && executor.executionMode === 'in_process') {
      blockingReasonsAr.push(
        'تم رفض إعادة التحميل داخل نفس العملية (in_process). يتطلب التحقق إعادة تحميل في عملية جديدة أو عامل خارجي مستقل.'
      );
      return this.saveReport({
        reportId,
        projectId: version.projectId,
        versionId: version.versionId,
        modality: version.modality,
        suiteId: suite.suiteId,
        suiteVersion: suite.version,
        status: 'blocked_in_process_reload',
        passed: false,
        score: 0,
        minScore: suite.minScore,
        executorId: executor.executorId,
        executionMode: executor.executionMode,
        durableExternal: artifactStore.durableExternal,
        realExecution: false,
        isMock: executor.isMock,
        caseResults: [],
        verificationProof: proof,
        blockingReasonsAr,
        createdAt: now,
      });
    }

    // Gate 5: Execute cold reload + real generation tests
    let execResult: ReloadAndGenerateResult;
    try {
      execResult = await executor.reloadAndGenerate({
        version,
        suite,
        artifactLogicalUri: version.logicalArtifactUri,
        artifactSha256: version.artifactSha256,
        artifactSizeBytes: version.artifactSizeBytes,
      });
    } catch (err) {
      const msg = sanitizePublicMessage(
        err instanceof Error ? err.message : 'Executor failure',
        'فشل تشغيل مشغل التقييم.'
      );
      blockingReasonsAr.push(`فشل إعادة التحميل أو التوليد: ${msg}`);
      return this.saveReport({
        reportId,
        projectId: version.projectId,
        versionId: version.versionId,
        modality: version.modality,
        suiteId: suite.suiteId,
        suiteVersion: suite.version,
        status: 'blocked_reload_failed',
        passed: false,
        score: 0,
        minScore: suite.minScore,
        executorId: executor.executorId,
        executionMode: executor.executionMode,
        durableExternal: artifactStore.durableExternal,
        realExecution: false,
        isMock: executor.isMock,
        caseResults: [],
        verificationProof: proof,
        blockingReasonsAr,
        createdAt: now,
      });
    }

    const effectiveIsMock = executor.isMock || execResult.isMock;
    if (!execResult.coldReloadSucceeded) {
      blockingReasonsAr.push(
        execResult.errorAr ?? 'فشلت إعادة تحميل الأوزان في بيئة معزولة.'
      );
      return this.saveReport({
        reportId,
        projectId: version.projectId,
        versionId: version.versionId,
        modality: version.modality,
        suiteId: suite.suiteId,
        suiteVersion: suite.version,
        status: 'blocked_reload_failed',
        passed: false,
        score: 0,
        minScore: suite.minScore,
        executorId: execResult.executorId,
        executionMode: execResult.executionMode,
        durableExternal: artifactStore.durableExternal,
        realExecution: false,
        isMock: effectiveIsMock,
        caseResults: [],
        verificationProof: proof,
        blockingReasonsAr,
        createdAt: now,
      });
    }

    const outputsByCase = new Map(execResult.outputs.map((o) => [o.caseId, o]));
    let totalWeight = 0;
    let weightedSum = 0;
    let anySafetyFailure = false;
    const sampleUris: string[] = [];

    const caseResults: EvalCaseResult[] = suite.cases.map((tc) => {
      const evaluated = this.evaluateSingleCase(tc, outputsByCase.get(tc.caseId));
      const w = tc.weight ?? 1;
      totalWeight += w;
      weightedSum += evaluated.score * w;
      if (evaluated.safetyBlocked) anySafetyFailure = true;
      if (evaluated.outputArtifactUri) sampleUris.push(evaluated.outputArtifactUri);
      return evaluated;
    });

    const finalScore = totalWeight > 0 ? Math.round(weightedSum / totalWeight) : 0;
    const realGenerationOk = !effectiveIsMock && sampleUris.length === suite.cases.length;

    // Never issue a real passing VerificationProof from a mock executor
    if (!effectiveIsMock) {
      proof.coldReloadVerified = execResult.coldReloadSucceeded;
      proof.realGenerationTested = realGenerationOk;
      proof.sampleOutputUris = sampleUris;
      proof.verifierId = execResult.executorId;
      proof.verifiedAt = now;
      proof.generationSummary = execResult.summary;
    }

    if (anySafetyFailure) {
      blockingReasonsAr.push('فشل فحص السلامة في إحدى حالات الاختبار.');
    }
    if (finalScore < suite.minScore) {
      blockingReasonsAr.push(
        `النتيجة (${finalScore}) أقل من حد النجاح المطلوب (${suite.minScore}).`
      );
    }
    if (effectiveIsMock) {
      blockingReasonsAr.push(
        'تم تنفيذ التقييم بمحاكاة (Mock) — لا يُمنح VerificationProof حقيقي ولا يُعتمد النموذج.'
      );
    }
    if (!proof.durableReadBackVerified) {
      blockingReasonsAr.push('لم يكتمل إثبات الحفظ الدائم الخارجي (durableReadBackVerified).');
    }

    const passed =
      !effectiveIsMock &&
      !anySafetyFailure &&
      finalScore >= suite.minScore &&
      isVerificationProofComplete(proof);

    return this.saveReport({
      reportId,
      projectId: version.projectId,
      versionId: version.versionId,
      modality: version.modality,
      suiteId: suite.suiteId,
      suiteVersion: suite.version,
      status: passed ? 'passed' : 'failed',
      passed,
      score: finalScore,
      minScore: suite.minScore,
      executorId: execResult.executorId,
      executionMode: execResult.executionMode,
      durableExternal: artifactStore.durableExternal,
      realExecution: !effectiveIsMock && execResult.outputs.length > 0,
      isMock: effectiveIsMock,
      caseResults,
      verificationProof: proof,
      blockingReasonsAr,
      createdAt: now,
    });
  }
}
