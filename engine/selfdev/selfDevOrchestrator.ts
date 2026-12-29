import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DroeEngineError, sanitizePublicMessage } from '../core/ErrorHandler.ts';
import { writeFileAtomic } from '../server/dataDir.ts';
import type { ArtifactStorePort, PresignedTransferTicket } from './artifactStorePort.ts';
import type { DatasetManager } from './datasetManager.ts';
import {
  isProofEligibleForPromotion,
  type EvalReportRecord,
  type EvalRunner,
  type RunEvaluationOptions,
} from './evalRunner.ts';
import {
  assertLicenseAllowed,
  checkTrainingCompatibility,
} from './licensePolicy.ts';
import type { ModelCatalog } from './modelCatalog.ts';
import {
  assertSafeSelfDevId,
  type ModelRegistry,
} from './modelRegistry.ts';
import {
  exportTrainingPlanToNotebook,
  type NotebookExportResult,
  type NotebookTargetPlatform,
} from './notebookExportAdapter.ts';
import { planResourceAllocation } from './resourceScheduler.ts';
import type { SelfDevAgentProvider } from './selfDevAgentProvider.ts';
import {
  mapWorkerStateToExperimentStatus,
  reconcileExperimentsAfterRestart,
  sanitizeWorkerLogText,
  type TrainingWorkerPort,
  type WorkerJobStatus,
  type WorkerPresignedTransferSet,
} from './trainingWorkerPort.ts';
import type {
  ModelModality,
  ModelVersionRecord,
  ResourcePlan,
  ResumeMode,
  TrainingHyperparams,
  TrainingJobSpec,
  TrainingMethod,
} from './types.ts';

export type SelfDevProjectStatus =
  | 'planning'
  | 'dataset_ready'
  | 'ready_to_train'
  | 'training'
  | 'paused'
  | 'evaluating'
  | 'verified'
  | 'promoted'
  | 'failed'
  | 'interrupted'
  | 'archived';

export interface SelfDevProjectPlan {
  summary: string;
  recommendedModality: ModelModality;
  recommendedMethod: TrainingMethod;
  recommendedBaseModelHint?: string;
  steps: string[];
  updatedAt: number;
  generatedByProviderId: string;
}

export interface SelfDevProjectRecord {
  projectId: string;
  name: string;
  modality: ModelModality;
  method: TrainingMethod;
  requireCommercialUse: boolean;
  status: SelfDevProjectStatus;
  baseModelId?: string;
  baseModelRevision?: string;
  datasetId?: string;
  activeExperimentId?: string;
  activeJobId?: string;
  activeVersionId?: string;
  latestCheckpointUri?: string;
  lastEvalReportId?: string;
  plan?: SelfDevProjectPlan;
  lastResourcePlan?: ResourcePlan;
  notes?: string;
  createdAt: number;
  updatedAt: number;
}

export interface SelfDevEventRecord {
  eventId: string;
  projectId: string | null;
  stage:
    | 'project'
    | 'planning'
    | 'catalog'
    | 'dataset'
    | 'resources'
    | 'notebook'
    | 'training'
    | 'evaluation'
    | 'registry'
    | 'recovery'
    | 'agent';
  action: string;
  outcome: 'ok' | 'blocked' | 'warn' | 'error';
  messageAr: string;
  timestamp: number;
}

interface OrchestratorSnapshot {
  schemaVersion: 1;
  projects: SelfDevProjectRecord[];
  events: SelfDevEventRecord[];
  updatedAt: number;
}

const MAX_RETAINED_EVENTS = 2000;

export interface SelfDevOrchestratorDeps {
  dataDir?: string;
  catalog: ModelCatalog;
  registry: ModelRegistry;
  artifactStore: ArtifactStorePort;
  datasetManager: DatasetManager;
  worker: TrainingWorkerPort;
  agentProvider: SelfDevAgentProvider;
  evalRunner: EvalRunner;
}

/**
 * Coordinates the complete DROE Self-Development lifecycle while remaining 100%
 * isolated from the main user chat engine (`ModelManager` / `ConversationOrchestrator`).
 */
export class SelfDevOrchestrator {
  public readonly catalog: ModelCatalog;
  public readonly registry: ModelRegistry;
  public readonly artifactStore: ArtifactStorePort;
  public readonly datasetManager: DatasetManager;
  public readonly worker: TrainingWorkerPort;
  public readonly agentProvider: SelfDevAgentProvider;
  public readonly evalRunner: EvalRunner;

  private readonly projectsPath: string | null;
  private readonly eventsPath: string | null;
  private readonly projects = new Map<string, SelfDevProjectRecord>();
  private events: SelfDevEventRecord[] = [];

  constructor(deps: SelfDevOrchestratorDeps) {
    this.catalog = deps.catalog;
    this.registry = deps.registry;
    this.artifactStore = deps.artifactStore;
    this.datasetManager = deps.datasetManager;
    this.worker = deps.worker;
    this.agentProvider = deps.agentProvider;
    this.evalRunner = deps.evalRunner;

    if (deps.dataDir) {
      const baseDir = path.resolve(deps.dataDir, 'selfdev');
      this.projectsPath = path.resolve(baseDir, 'projects.json');
      this.eventsPath = path.resolve(baseDir, 'events.json');
      if (
        !this.projectsPath.startsWith(baseDir + path.sep) ||
        !this.eventsPath.startsWith(baseDir + path.sep)
      ) {
        throw new Error('SelfDevOrchestrator path escaped data directory.');
      }
      this.loadFromDisk();
    } else {
      this.projectsPath = null;
      this.eventsPath = null;
    }
  }

  private loadFromDisk(): void {
    if (this.projectsPath && fs.existsSync(this.projectsPath)) {
      try {
        const parsed = JSON.parse(
          fs.readFileSync(this.projectsPath, 'utf8')
        ) as Partial<OrchestratorSnapshot>;
        if (parsed.schemaVersion === 1 && Array.isArray(parsed.projects)) {
          for (const proj of parsed.projects) {
            if (proj && typeof proj.projectId === 'string') {
              this.projects.set(proj.projectId, proj);
            }
          }
        }
      } catch {
        // Fail safely without blocking server boot
      }
    }

    if (this.eventsPath && fs.existsSync(this.eventsPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.eventsPath, 'utf8')) as {
          events?: SelfDevEventRecord[];
        };
        if (Array.isArray(parsed.events)) {
          this.events = parsed.events.slice(-MAX_RETAINED_EVENTS);
        }
      } catch {
        // Fail safely
      }
    }
  }

  private persistProjects(): void {
    if (!this.projectsPath) return;
    fs.mkdirSync(path.dirname(this.projectsPath), { recursive: true, mode: 0o700 });
    writeFileAtomic(
      this.projectsPath,
      JSON.stringify(
        {
          schemaVersion: 1,
          projects: Array.from(this.projects.values()),
          updatedAt: Date.now(),
        },
        null,
        2
      )
    );
  }

  private persistEvents(): void {
    if (!this.eventsPath) return;
    fs.mkdirSync(path.dirname(this.eventsPath), { recursive: true, mode: 0o700 });
    writeFileAtomic(
      this.eventsPath,
      JSON.stringify(
        {
          schemaVersion: 1,
          events: this.events.slice(-MAX_RETAINED_EVENTS),
          updatedAt: Date.now(),
        },
        null,
        2
      )
    );
  }

  public recordEvent(input: Omit<SelfDevEventRecord, 'eventId' | 'timestamp'>): SelfDevEventRecord {
    const event: SelfDevEventRecord = {
      ...input,
      eventId: `evt_${crypto.randomBytes(6).toString('hex')}`,
      messageAr: sanitizeWorkerLogText(
        sanitizePublicMessage(input.messageAr, input.messageAr),
        600
      ),
      timestamp: Date.now(),
    };
    this.events.push(event);
    if (this.events.length > MAX_RETAINED_EVENTS) {
      this.events = this.events.slice(-MAX_RETAINED_EVENTS);
    }
    this.persistEvents();
    return { ...event };
  }

  public listEvents(filter?: {
    projectId?: string;
    stage?: SelfDevEventRecord['stage'];
    limit?: number;
  }): SelfDevEventRecord[] {
    const limit = Math.max(1, Math.min(filter?.limit ?? 100, 500));
    return this.events
      .filter((e) => {
        if (filter?.projectId && e.projectId !== filter.projectId) return false;
        if (filter?.stage && e.stage !== filter.stage) return false;
        return true;
      })
      .slice(-limit)
      .reverse()
      .map((e) => ({ ...e }));
  }

  private requireProject(projectId: string): SelfDevProjectRecord {
    const proj = this.projects.get(projectId);
    if (!proj) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `المشروع (${projectId}) غير موجود.`,
        messageEn: `Self-Dev project "${projectId}" not found.`,
        retryable: false,
      });
    }
    return proj;
  }

  public createProject(input: {
    projectId: string;
    name: string;
    modality: ModelModality;
    method: TrainingMethod;
    requireCommercialUse?: boolean;
    notes?: string;
  }): SelfDevProjectRecord {
    const projectId = assertSafeSelfDevId(input.projectId, 'projectId');
    if (this.projects.has(projectId)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `المشروع (${projectId}) موجود مسبقاً.`,
        messageEn: `Project "${projectId}" already exists.`,
        retryable: false,
      });
    }
    const now = Date.now();
    const record: SelfDevProjectRecord = {
      projectId,
      name: input.name.trim(),
      modality: input.modality,
      method: input.method,
      requireCommercialUse: input.requireCommercialUse === true,
      status: 'planning',
      ...(input.notes ? { notes: input.notes.trim() } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.projects.set(projectId, record);
    this.persistProjects();
    this.recordEvent({
      projectId,
      stage: 'project',
      action: 'create',
      outcome: 'ok',
      messageAr: `تم إنشاء مشروع تطوير ذاتي جديد (${record.name}) لنمط ${record.modality}.`,
    });
    return { ...record };
  }

  public getProject(projectId: string): SelfDevProjectRecord | null {
    const found = this.projects.get(projectId);
    return found ? { ...found } : null;
  }

  public listProjects(): SelfDevProjectRecord[] {
    return Array.from(this.projects.values())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((p) => ({ ...p }));
  }

  /**
   * Generates a structured project plan via the isolated SelfDevAgentProvider.
   * Preserves the existing project plan unmodified when providers fail or are unconfigured.
   */
  public async planProjectWithAgent(projectId: string, goal: string): Promise<{
    ok: boolean;
    project: SelfDevProjectRecord;
    messageAr: string;
    attemptedProviders: string[];
  }> {
    const proj = this.requireProject(projectId);
    const result = await this.agentProvider.generateStructured<
      {
        summary: string;
        recommendedModality: ModelModality;
        recommendedMethod: TrainingMethod;
        recommendedBaseModelHint?: string;
        steps: string[];
      },
      SelfDevProjectPlan | undefined
    >({
      messages: [
        {
          role: 'system',
          content:
            'You are the DROE Self-Development planning agent. Return strictly JSON describing a safe open-weight model development plan.',
        },
        {
          role: 'user',
          content: `Project: ${proj.name} (${proj.modality}/${proj.method}). Goal: ${goal}`,
        },
      ],
      schema: {
        type: 'object',
        required: ['summary', 'recommendedModality', 'recommendedMethod', 'steps'],
        properties: {
          summary: { type: 'string', minLength: 5 },
          recommendedModality: { type: 'string', enum: ['text', 'image', 'audio', 'video'] },
          recommendedMethod: {
            type: 'string',
            enum: ['qlora', 'lora', 'full_finetune', 'tts_adapt', 'whisper_lora', 'bundle_export'],
          },
          recommendedBaseModelHint: { type: 'string' },
          steps: { type: 'array', items: { type: 'string', minLength: 2 } },
        },
      },
      preservedPlanSnapshot: proj.plan,
    });

    if (!result.ok) {
      this.recordEvent({
        projectId,
        stage: 'planning',
        action: 'agent_plan',
        outcome: 'warn',
        messageAr: result.messageAr,
      });
      return {
        ok: false,
        project: { ...proj },
        messageAr: result.messageAr,
        attemptedProviders: result.attemptedProviders,
      };
    }

    const updated: SelfDevProjectRecord = {
      ...proj,
      plan: {
        ...result.data,
        updatedAt: Date.now(),
        generatedByProviderId: result.providerId,
      },
      updatedAt: Date.now(),
    };
    this.projects.set(projectId, updated);
    this.persistProjects();
    this.recordEvent({
      projectId,
      stage: 'planning',
      action: 'agent_plan',
      outcome: 'ok',
      messageAr: `تم إعداد خطة المشروع عبر مزود التطوير الذاتي (${result.providerId}).`,
    });
    return {
      ok: true,
      project: { ...updated },
      messageAr: 'تم تحديث خطة المشروع بنجاح.',
      attemptedProviders: result.attemptedProviders,
    };
  }

  public selectVerifiedBaseModel(projectId: string, baseModelId: string): SelfDevProjectRecord {
    const proj = this.requireProject(projectId);
    const runnable = this.catalog.listRunnableModels({
      modality: proj.modality,
      method: proj.method,
      requireCommercialUse: proj.requireCommercialUse,
    });
    const chosen = runnable.find((m) => m.baseModelId === baseModelId);
    if (!chosen) {
      this.recordEvent({
        projectId,
        stage: 'catalog',
        action: 'select_model',
        outcome: 'blocked',
        messageAr: `تم رفض اختيار النموذج (${baseModelId}) لأنه غير مثبت المراجعة أو غير موثق الترخيص أو غير متوافق مع المشروع.`,
      });
      throw new DroeEngineError({
        code: 'APPROVAL_REQUIRED',
        messageAr:
          `النموذج (${baseModelId}) غير جاهز للتشغيل في الكتالوج. ثبّت مراجعة (revision) وتحقق من الترخيص أولاً.`,
        messageEn: `Base model "${baseModelId}" is not verified/runnable for this project.`,
        retryable: false,
      });
    }

    const updated: SelfDevProjectRecord = {
      ...proj,
      baseModelId: chosen.baseModelId,
      baseModelRevision: chosen.revision,
      status: proj.datasetId ? 'ready_to_train' : proj.status,
      updatedAt: Date.now(),
    };
    this.projects.set(projectId, updated);
    this.persistProjects();
    this.recordEvent({
      projectId,
      stage: 'catalog',
      action: 'select_model',
      outcome: 'ok',
      messageAr: `تم اختيار النموذج الأساسي الموثق (${chosen.baseModelId} @ ${chosen.revision}).`,
    });
    return { ...updated };
  }

  public async attachDataset(projectId: string, datasetId: string): Promise<SelfDevProjectRecord> {
    const proj = this.requireProject(projectId);
    const dataset = await this.datasetManager.assertDatasetUsableForTraining(datasetId, {
      requireCommercialUse: proj.requireCommercialUse,
    });

    if (proj.baseModelId) {
      const model = this.catalog.getEntry(proj.baseModelId);
      if (model) {
        assertLicenseAllowed(
          checkTrainingCompatibility({
            modelLicense: model.license,
            dataset,
            requireCommercialUse: proj.requireCommercialUse,
          })
        );
      }
    }

    const updated: SelfDevProjectRecord = {
      ...proj,
      datasetId: dataset.datasetId,
      status: proj.baseModelId ? 'ready_to_train' : 'dataset_ready',
      updatedAt: Date.now(),
    };
    this.projects.set(projectId, updated);
    this.persistProjects();
    this.recordEvent({
      projectId,
      stage: 'dataset',
      action: 'attach',
      outcome: 'ok',
      messageAr: `تم ربط مجموعة البيانات الموثقة (${dataset.datasetId} @ ${dataset.version}) بعد التحقق من الترخيص والبصمة.`,
    });
    return { ...updated };
  }

  public planResources(
    projectId: string,
    hyperparams: TrainingHyperparams,
    options?: { allowMeteredWorkers?: boolean }
  ): ResourcePlan {
    const proj = this.requireProject(projectId);
    const model = proj.baseModelId ? this.catalog.getEntry(proj.baseModelId) : null;
    const baseModelParamsB = model?.parameterCountB ?? 1.5;

    const spec: TrainingJobSpec = {
      jobId: `plan_${projectId}`,
      projectId,
      baseModelId: proj.baseModelId ?? 'unselected',
      baseModelRevision: proj.baseModelRevision ?? 'unpinned',
      modality: proj.modality,
      method: proj.method,
      resumeMode: 'scratch',
      datasetUri: proj.datasetId ? `droe://datasets/${projectId}/${proj.datasetId}` : 'unselected',
      datasetSha256: '0'.repeat(64),
      outputArtifactPrefix: `droe://artifacts/${projectId}/planned`,
      hyperparams,
      requireSafetensorsOnly: true,
      approvalTokenHash: 'plan_only',
    };

    const plan = planResourceAllocation({
      spec,
      baseModelParamsB,
      workers: [this.worker.getCapabilities()],
      allowMeteredWorkers: options?.allowMeteredWorkers,
    });

    const updated: SelfDevProjectRecord = {
      ...proj,
      lastResourcePlan: plan,
      updatedAt: Date.now(),
    };
    this.projects.set(projectId, updated);
    this.persistProjects();
    this.recordEvent({
      projectId,
      stage: 'resources',
      action: 'plan',
      outcome: plan.fitsHardware ? 'ok' : 'warn',
      messageAr: plan.fitsHardware
        ? `تم تخطيط الموارد بنجاح (تقدير VRAM: ${plan.estimatedVramGb} GB).`
        : plan.warningsAr[0] ?? 'الموارد الحالية لا تكفي لتشغيل التدريب المطلوب.',
    });
    return plan;
  }

  public async exportProjectNotebook(params: {
    projectId: string;
    hyperparams: TrainingHyperparams;
    targetPlatform?: NotebookTargetPlatform;
  }): Promise<NotebookExportResult> {
    const proj = this.requireProject(params.projectId);
    if (!proj.baseModelId || !proj.baseModelRevision || !proj.datasetId) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'اختر نموذجاً أساسياً موثقاً ومجموعة بيانات موثقة قبل تصدير Notebook.',
        messageEn: 'Select a verified base model and dataset before exporting a notebook.',
        retryable: false,
      });
    }
    const model = this.catalog.getEntry(proj.baseModelId);
    if (!model) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'النموذج الأساسي غير موجود في الكتالوج.',
        messageEn: 'Base model missing from catalog.',
        retryable: false,
      });
    }
    const dataset = await this.datasetManager.assertDatasetUsableForTraining(proj.datasetId, {
      requireCommercialUse: proj.requireCommercialUse,
    });

    const result = exportTrainingPlanToNotebook({
      spec: {
        jobId: `nbjob_${proj.projectId}_${crypto.randomBytes(2).toString('hex')}`,
        projectId: proj.projectId,
        baseModelId: model.baseModelId,
        baseModelRevision: model.revision,
        modality: proj.modality,
        method: proj.method,
        resumeMode: 'scratch',
        datasetUri: dataset.logicalUri,
        datasetSha256: dataset.sha256,
        outputArtifactPrefix: `droe://artifacts/${proj.projectId}/notebook`,
        hyperparams: params.hyperparams,
        requireSafetensorsOnly: true,
        approvalTokenHash: 'excluded_from_notebook',
      },
      baseModelLicense: model.license,
      dataset,
      targetPlatform: params.targetPlatform ?? 'kaggle',
      licensePolicy: { requireCommercialUse: proj.requireCommercialUse },
      experimentNotes: proj.notes,
    });

    this.recordEvent({
      projectId: proj.projectId,
      stage: 'notebook',
      action: 'export',
      outcome: 'ok',
      messageAr: `تم تصدير Notebook (${result.metadata.filename}) فقط — لم يُنفَّذ التدريب.`,
    });
    return result;
  }

  public async startTraining(params: {
    projectId: string;
    versionId: string;
    hyperparams: TrainingHyperparams;
    resumeMode?: ResumeMode;
    parentVersionId?: string;
    allowMeteredWorkers?: boolean;
    transfers?: WorkerPresignedTransferSet;
  }): Promise<{ project: SelfDevProjectRecord; job: WorkerJobStatus }> {
    const proj = this.requireProject(params.projectId);
    if (!proj.baseModelId || !proj.baseModelRevision || !proj.datasetId) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'يجب اختيار نموذج أساسي موثق ومجموعة بيانات موثقة قبل بدء التدريب.',
        messageEn: 'Verified base model and dataset are required before training.',
        retryable: false,
      });
    }

    const model = this.catalog.getEntry(proj.baseModelId);
    if (!model) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'النموذج الأساسي غير موجود في الكتالوج.',
        messageEn: 'Base model not found in catalog.',
        retryable: false,
      });
    }

    const dataset = await this.datasetManager.assertDatasetUsableForTraining(proj.datasetId, {
      requireCommercialUse: proj.requireCommercialUse,
    });

    assertLicenseAllowed(
      checkTrainingCompatibility({
        modelLicense: model.license,
        dataset,
        requireCommercialUse: proj.requireCommercialUse,
      })
    );

    const probe = await this.worker.probe();
    if (!probe.connected) {
      this.recordEvent({
        projectId: proj.projectId,
        stage: 'training',
        action: 'start',
        outcome: 'blocked',
        messageAr: probe.reasonAr ?? 'لا يوجد عامل تدريب خارجي متصل فعلياً.',
      });
      throw new DroeEngineError({
        code: 'MODEL_NOT_CONFIGURED',
        messageAr:
          probe.reasonAr ?? 'لا يمكن بدء التدريب قبل ربط عامل GPU خارجي فعلي.',
        messageEn: probe.reasonEn ?? 'External training worker is not connected.',
        retryable: false,
      });
    }

    const jobId = assertSafeSelfDevId(
      `job_${proj.projectId}_${crypto.randomBytes(3).toString('hex')}`,
      'jobId'
    );
    const experimentId = assertSafeSelfDevId(
      `exp_${proj.projectId}_${crypto.randomBytes(3).toString('hex')}`,
      'experimentId'
    );
    const versionId = assertSafeSelfDevId(params.versionId, 'versionId');
    const resumeMode: ResumeMode = params.resumeMode ?? 'scratch';

    const spec: TrainingJobSpec = {
      jobId,
      projectId: proj.projectId,
      baseModelId: model.baseModelId,
      baseModelRevision: model.revision,
      modality: proj.modality,
      method: proj.method,
      resumeMode,
      ...(params.parentVersionId ? { parentVersionId: params.parentVersionId } : {}),
      ...(resumeMode === 'exact_checkpoint' && proj.latestCheckpointUri
        ? { resumeFromCheckpointUri: proj.latestCheckpointUri }
        : {}),
      datasetUri: dataset.logicalUri,
      datasetSha256: dataset.sha256,
      outputArtifactPrefix: `droe://artifacts/${proj.projectId}/${versionId}`,
      hyperparams: params.hyperparams,
      requireSafetensorsOnly: true,
      approvalTokenHash: crypto.createHash('sha256').update(`${jobId}:${Date.now()}`).digest('hex'),
      license: model.license,
      datasetLicense: dataset.license,
      requireCommercialUse: proj.requireCommercialUse,
      containsClosedApiOutputs: dataset.containsClosedApiOutputs,
    };

    const plan = planResourceAllocation({
      spec,
      baseModelParamsB: model.parameterCountB,
      workers: [this.worker.getCapabilities()],
      allowMeteredWorkers: params.allowMeteredWorkers,
    });

    if (!plan.fitsHardware) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: plan.warningsAr.join(' | ') || 'الموارد الفعلية للعامل لا تكفي للمهمة.',
        messageEn: 'Worker hardware capabilities do not satisfy job VRAM requirements.',
        retryable: false,
      });
    }
    if (plan.costApprovalRequired && !params.allowMeteredWorkers) {
      throw new DroeEngineError({
        code: 'APPROVAL_REQUIRED',
        messageAr: 'يتطلب هذا العامل المدفوع موافقة صريحة (allowMeteredWorkers: true).',
        messageEn: 'Explicit cost approval is required for metered workers.',
        retryable: false,
      });
    }

    const job = await this.worker.submitJob({
      spec: { ...spec, hyperparams: plan.autoTunedHyperparams },
      transfers: params.transfers,
      idempotencyKey: `idem_${jobId}`,
    });

    this.registry.recordExperiment({
      experimentId,
      projectId: proj.projectId,
      versionId,
      jobId,
      workerId: this.worker.workerId,
      status: mapWorkerStateToExperimentStatus(job.state),
      resumeMode,
      parentVersionId: params.parentVersionId,
      latestStep: job.progress.step,
      latestLoss: job.progress.loss,
      checkpointUri: job.progress.checkpointUri,
      startedAt: Date.now(),
    });

    const updated: SelfDevProjectRecord = {
      ...proj,
      status: 'training',
      activeExperimentId: experimentId,
      activeJobId: jobId,
      activeVersionId: versionId,
      lastResourcePlan: plan,
      updatedAt: Date.now(),
    };
    this.projects.set(proj.projectId, updated);
    this.persistProjects();
    this.recordEvent({
      projectId: proj.projectId,
      stage: 'training',
      action: 'start',
      outcome: 'ok',
      messageAr: `تم إرسال مهمة التدريب (${jobId}) إلى العامل (${this.worker.workerId}).`,
    });
    return { project: { ...updated }, job };
  }

  public async syncExperimentStatus(projectId: string): Promise<{
    project: SelfDevProjectRecord;
    job: WorkerJobStatus;
  }> {
    const proj = this.requireProject(projectId);
    if (!proj.activeJobId || !proj.activeExperimentId || !proj.activeVersionId) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'لا توجد مهمة تدريب نشطة لهذا المشروع.',
        messageEn: 'No active training job for this project.',
        retryable: false,
      });
    }

    const job = await this.worker.getJobStatus(proj.activeJobId);
    this.registry.recordExperiment({
      experimentId: proj.activeExperimentId,
      projectId: proj.projectId,
      versionId: proj.activeVersionId,
      jobId: proj.activeJobId,
      workerId: this.worker.workerId,
      status: mapWorkerStateToExperimentStatus(job.state),
      resumeMode: 'scratch',
      latestStep: job.progress.step,
      latestLoss: job.progress.loss,
      checkpointUri: job.progress.checkpointUri ?? proj.latestCheckpointUri,
      errorSummary: job.errorSummary,
      startedAt: proj.updatedAt,
      ...(job.finishedAt ? { finishedAt: job.finishedAt } : {}),
    });

    // Critical invariant: training completion moves to `evaluating`, NEVER directly to `verified`/`promoted`!
    let nextStatus = proj.status;
    if (job.state === 'completed') nextStatus = 'evaluating';
    else if (job.state === 'failed') nextStatus = 'failed';
    else if (job.state === 'cancelled' || job.state === 'paused_checkpoint') nextStatus = 'paused';
    else if (job.state === 'interrupted') nextStatus = 'interrupted';

    const updated: SelfDevProjectRecord = {
      ...proj,
      status: nextStatus,
      latestCheckpointUri: job.progress.checkpointUri ?? proj.latestCheckpointUri,
      updatedAt: Date.now(),
    };
    this.projects.set(projectId, updated);
    this.persistProjects();
    this.recordEvent({
      projectId,
      stage: 'training',
      action: 'sync',
      outcome: job.state === 'failed' ? 'error' : 'ok',
      messageAr:
        job.state === 'completed'
          ? 'اكتملت مهمة التدريب — انتقل المشروع إلى مرحلة التقييم والتحقق الإلزامي (لم يُعتمد النموذج بعد).'
          : `تم تحديث حالة مهمة التدريب إلى (${job.state}).`,
    });
    return { project: { ...updated }, job };
  }

  public async pauseProject(projectId: string): Promise<SelfDevProjectRecord> {
    const proj = this.requireProject(projectId);
    if (proj.activeJobId && proj.status === 'training') {
      await this.worker.cancelJob(proj.activeJobId);
    }
    const updated: SelfDevProjectRecord = {
      ...proj,
      status: 'paused',
      updatedAt: Date.now(),
    };
    this.projects.set(projectId, updated);
    this.persistProjects();
    this.recordEvent({
      projectId,
      stage: 'training',
      action: 'pause',
      outcome: 'ok',
      messageAr: 'تم إيقاف المشروع مؤقتاً مع الاحتفاظ بنقاط الاستئناف والسجل.',
    });
    return { ...updated };
  }

  public async resumeProject(projectId: string): Promise<SelfDevProjectRecord> {
    const proj = this.requireProject(projectId);
    if (proj.status !== 'paused' && proj.status !== 'interrupted') {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'يمكن استئناف المشاريع المتوقفة مؤقتاً أو المنقطعة فقط.',
        messageEn: 'Only paused or interrupted projects can be resumed.',
        retryable: false,
      });
    }
    const nextStatus: SelfDevProjectStatus =
      proj.baseModelId && proj.datasetId ? 'ready_to_train' : 'planning';
    const updated: SelfDevProjectRecord = {
      ...proj,
      status: nextStatus,
      updatedAt: Date.now(),
    };
    this.projects.set(projectId, updated);
    this.persistProjects();
    this.recordEvent({
      projectId,
      stage: 'recovery',
      action: 'resume',
      outcome: 'ok',
      messageAr: `تم تجهيز المشروع للاستئناف بحالة (${nextStatus}).`,
    });
    return { ...updated };
  }

  public async evaluateModelVersion(params: {
    projectId: string;
    versionId: string;
    suiteId: string;
    options?: RunEvaluationOptions;
  }): Promise<{ report: EvalReportRecord; version: ModelVersionRecord }> {
    const proj = this.requireProject(params.projectId);
    const version = this.registry.getVersion(params.versionId);
    if (!version || version.projectId !== proj.projectId) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `الإصدار (${params.versionId}) غير موجود داخل هذا المشروع.`,
        messageEn: `Version "${params.versionId}" not found in project.`,
        retryable: false,
      });
    }

    const report = await this.evalRunner.runEvaluation({
      version,
      suiteId: params.suiteId,
      artifactStore: this.artifactStore,
      options: params.options,
    });

    const updatedVersion = this.registry.updateVerificationProof(
      version.versionId,
      report.verificationProof
    );

    const eligibility = isProofEligibleForPromotion(report.verificationProof, report);
    if (version.state === 'artifact_saved') {
      this.registry.transitionState(version.versionId, 'evaluating', {
        evalReportId: report.reportId,
      });
    }

    let finalVersion = updatedVersion;
    if (eligibility.eligible && (version.state === 'artifact_saved' || version.state === 'evaluating')) {
      finalVersion = this.registry.transitionState(version.versionId, 'evaluated_pass', {
        evalReportId: report.reportId,
      });
    }

    const updatedProject: SelfDevProjectRecord = {
      ...proj,
      lastEvalReportId: report.reportId,
      status: eligibility.eligible ? 'verified' : 'evaluating',
      updatedAt: Date.now(),
    };
    this.projects.set(proj.projectId, updatedProject);
    this.persistProjects();
    this.recordEvent({
      projectId: proj.projectId,
      stage: 'evaluation',
      action: 'run',
      outcome: eligibility.eligible ? 'ok' : 'blocked',
      messageAr: eligibility.eligible
        ? `اجتاز الإصدار (${version.versionId}) التقييم الفعلي والتحقق الثلاثي بنتيجة ${report.score}/100.`
        : report.blockingReasonsAr[0] ?? `لم يجتز الإصدار (${version.versionId}) شروط التحقق الإلزامية.`,
    });
    return { report, version: finalVersion };
  }

  public approveVersion(projectId: string, versionId: string): ModelVersionRecord {
    const proj = this.requireProject(projectId);
    const version = this.registry.getVersion(versionId);
    if (!version || version.projectId !== proj.projectId) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `الإصدار (${versionId}) غير موجود داخل هذا المشروع.`,
        messageEn: `Version "${versionId}" not found in project.`,
        retryable: false,
      });
    }
    const report = version.evalReportId ? this.evalRunner.getReport(version.evalReportId) : null;
    const eligibility = isProofEligibleForPromotion(version.verificationProof, report);
    if (!eligibility.eligible) {
      throw new DroeEngineError({
        code: 'APPROVAL_REQUIRED',
        messageAr: eligibility.reasonsAr.join(' | '),
        messageEn: 'Model version is not eligible for approval.',
        retryable: false,
      });
    }
    const approved = this.registry.transitionState(versionId, 'approved');
    this.recordEvent({
      projectId,
      stage: 'registry',
      action: 'approve',
      outcome: 'ok',
      messageAr: `تم اعتماد الإصدار الموثق (${versionId}).`,
    });
    return approved;
  }

  public promoteVersion(projectId: string, versionId: string): ModelVersionRecord {
    const proj = this.requireProject(projectId);
    const version = this.registry.getVersion(versionId);
    if (!version || version.projectId !== proj.projectId) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `الإصدار (${versionId}) غير موجود داخل هذا المشروع.`,
        messageEn: `Version "${versionId}" not found in project.`,
        retryable: false,
      });
    }
    const report = version.evalReportId ? this.evalRunner.getReport(version.evalReportId) : null;
    const eligibility = isProofEligibleForPromotion(version.verificationProof, report);
    if (!eligibility.eligible) {
      throw new DroeEngineError({
        code: 'APPROVAL_REQUIRED',
        messageAr: eligibility.reasonsAr.join(' | '),
        messageEn: 'Model version is not eligible for promotion.',
        retryable: false,
      });
    }
    const promoted = this.registry.promoteVersion(versionId);
    this.projects.set(projectId, {
      ...proj,
      status: 'promoted',
      activeVersionId: promoted.versionId,
      updatedAt: Date.now(),
    });
    this.persistProjects();
    this.recordEvent({
      projectId,
      stage: 'registry',
      action: 'promote',
      outcome: 'ok',
      messageAr: `تمت ترقية الإصدار (${versionId}) للنمط (${promoted.modality}) مع حفظ الإصدار السابق للتراجع.`,
    });
    return promoted;
  }

  public rollbackModality(modality: ModelModality, targetVersionId?: string) {
    const res = this.registry.rollbackModality(modality, targetVersionId);
    this.recordEvent({
      projectId: res.restoredVersion.projectId,
      stage: 'registry',
      action: 'rollback',
      outcome: 'ok',
      messageAr: `تم التراجع للنمط (${modality}) من (${res.rolledBackVersion.versionId}) إلى (${res.restoredVersion.versionId}).`,
    });
    return res;
  }

  public async createPresignedDatasetUpload(
    projectId: string,
    datasetId: string,
    version: string
  ): Promise<PresignedTransferTicket> {
    this.requireProject(projectId);
    const safeDataset = assertSafeSelfDevId(datasetId, 'datasetId');
    const safeVer = version.trim();
    if (!/^[a-zA-Z0-9._-]{1,32}$/.test(safeVer) || safeVer.includes('..')) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'صيغة رقم إصدار مجموعة البيانات غير صالحة.',
        messageEn: 'Invalid dataset version label.',
        retryable: false,
      });
    }
    return this.artifactStore.createPresignedUpload(
      `droe://artifacts/${projectId}/datasets/${safeDataset}/${safeVer}.jsonl`,
      { contentType: 'application/jsonl', expiresInSeconds: 900 }
    );
  }

  /**
   * Reconciles in-flight experiments and projects after a DROE server restart.
   */
  public async recoverAfterRestart(): Promise<{
    reconciledCount: number;
    projectsUpdated: number;
  }> {
    const inFlight = this.registry
      .listExperiments()
      .filter((e) => e.status === 'running' || e.status === 'queued');
    const reconciled = await reconcileExperimentsAfterRestart(this.worker, inFlight);

    for (const item of reconciled) {
      const existing = this.registry
        .listExperiments()
        .find((e) => e.experimentId === item.experimentId);
      if (existing) {
        this.registry.recordExperiment({
          ...existing,
          status: item.nextStatus,
          checkpointUri: item.checkpointUri ?? existing.checkpointUri,
          latestStep: item.latestStep ?? existing.latestStep,
          latestLoss: item.latestLoss ?? existing.latestLoss,
          errorSummary: item.errorSummary ?? existing.errorSummary,
        });
      }
    }

    let projectsUpdated = 0;
    for (const [id, proj] of this.projects.entries()) {
      if (proj.status === 'training') {
        const nextStatus: SelfDevProjectStatus = proj.latestCheckpointUri
          ? 'paused'
          : 'interrupted';
        this.projects.set(id, {
          ...proj,
          status: nextStatus,
          updatedAt: Date.now(),
        });
        projectsUpdated += 1;
      }
    }
    if (projectsUpdated > 0) {
      this.persistProjects();
    }

    const totalRegistryRecovered = this.registry.recoverInterruptedExperiments();
    this.recordEvent({
      projectId: null,
      stage: 'recovery',
      action: 'startup_reconcile',
      outcome: 'ok',
      messageAr: `اكتملت استعادة الحالة بعد إعادة التشغيل (مهام: ${reconciled.length + totalRegistryRecovered}، مشاريع: ${projectsUpdated}).`,
    });
    return {
      reconciledCount: reconciled.length + totalRegistryRecovered,
      projectsUpdated,
    };
  }

  public getSystemStatus() {
    const caps = this.worker.getCapabilities();
    const runnableModels = this.catalog.listRunnableModels();
    return {
      isolatedFromMainChat: true,
      worker: {
        workerId: this.worker.workerId,
        mode: this.worker.mode,
        gpuModel: caps.gpuModel,
        availableVramGb: caps.availableVramGb,
        supportsResume: caps.supportsResume,
      },
      artifactStore: {
        storeId: this.artifactStore.storeId,
        durableExternal: this.artifactStore.durableExternal,
      },
      catalog: {
        totalCandidates: this.catalog.listAll().length,
        runnableVerifiedCount: runnableModels.length,
      },
      evalExecutors: this.evalRunner.getExecutorAvailability(),
      agentProvider: {
        ...this.agentProvider.getConfig(),
        registeredProviders: this.agentProvider.listRegisteredProviders(),
      },
      projectsCount: this.projects.size,
      versionsCount: this.registry.listVersions().length,
      datasetsCount: this.datasetManager.listDatasets().length,
      activePromoted: {
        text: this.registry.getActivePromotedVersion('text')?.versionId ?? null,
        image: this.registry.getActivePromotedVersion('image')?.versionId ?? null,
        audio: this.registry.getActivePromotedVersion('audio')?.versionId ?? null,
        video: this.registry.getActivePromotedVersion('video')?.versionId ?? null,
      },
    };
  }
}
