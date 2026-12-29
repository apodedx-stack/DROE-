import crypto from 'node:crypto';
import type { EngineRole } from '../../types.ts';
import {
  extractJsonPayload,
  validateSimpleJsonSchema,
  type SimpleJsonSchema,
} from '../selfDevAgentProvider.ts';
import type { AgentModelAdapter } from './agentModelAdapter.ts';
import type { DevMemoryStore } from './devMemoryStore.ts';
import {
  scrubSensitiveText,
  type ProjectIndexer,
} from './projectIndexer.ts';

export type PlanStepActionKind = 'read' | 'create' | 'modify' | 'refactor' | 'test';
export type PlanStepRiskTier = 'read' | 'sandbox_write' | 'approval_required' | 'prohibited';

export interface DevPlanAffectedFile {
  path: string;
  action: PlanStepActionKind;
  reasonAr: string;
}

export interface DevPlanStep {
  stepId: string;
  titleAr: string;
  descriptionAr: string;
  dependsOn: string[];
  riskTier: PlanStepRiskTier;
  verificationAr: string;
  status: 'planned';
}

export interface DevExecutionPlan {
  schemaVersion: 1;
  planId: string;
  sessionId: string | null;
  goal: string;
  summaryAr: string;
  affectedFiles: DevPlanAffectedFile[];
  steps: DevPlanStep[];
  risks: string[];
  validationCommands: string[];
  /** Strictly true in Batch 7B — planning never modifies files or executes shell commands. */
  readOnly: true;
  providerId: string;
  modelId: string;
  isTemporaryProvider: boolean;
  createdAt: number;
}

const PLAN_OUTPUT_SCHEMA: SimpleJsonSchema = {
  type: 'object',
  required: ['summaryAr', 'affectedFiles', 'steps', 'risks', 'validationCommands'],
  properties: {
    summaryAr: { type: 'string', minLength: 5 },
    affectedFiles: {
      type: 'array',
      items: {
        type: 'object',
        required: ['path', 'action', 'reasonAr'],
        properties: {
          path: { type: 'string', minLength: 1 },
          action: {
            type: 'string',
            enum: ['read', 'create', 'modify', 'refactor', 'test'],
          },
          reasonAr: { type: 'string', minLength: 2 },
        },
      },
    },
    steps: {
      type: 'array',
      items: {
        type: 'object',
        required: ['stepId', 'titleAr', 'descriptionAr', 'dependsOn', 'riskTier', 'verificationAr'],
        properties: {
          stepId: { type: 'string', minLength: 1 },
          titleAr: { type: 'string', minLength: 2 },
          descriptionAr: { type: 'string', minLength: 3 },
          dependsOn: { type: 'array', items: { type: 'string' } },
          riskTier: {
            type: 'string',
            enum: ['read', 'sandbox_write', 'approval_required', 'prohibited'],
          },
          verificationAr: { type: 'string', minLength: 2 },
        },
      },
    },
    risks: { type: 'array', items: { type: 'string' } },
    validationCommands: { type: 'array', items: { type: 'string' } },
  },
};

/**
 * Provider-agnostic Planning & Reasoning Engine (Batch 7B).
 *
 * Uses `AgentModelAdapter` grounded in real `ProjectIndexer` structure and search
 * hits to emit validated, read-only execution plans persisted inside `DevMemoryStore`.
 */
export class DevPlanner {
  private readonly adapter: AgentModelAdapter;
  private readonly indexer: ProjectIndexer;
  private readonly memory: DevMemoryStore;

  constructor(options: {
    adapter: AgentModelAdapter;
    indexer: ProjectIndexer;
    memory: DevMemoryStore;
  }) {
    this.adapter = options.adapter;
    this.indexer = options.indexer;
    this.memory = options.memory;
  }

  public async createPlan(input: {
    goal: string;
    sessionId?: string | null;
    focusQuery?: string;
    signal?: AbortSignal;
  }): Promise<
    | { ok: true; plan: DevExecutionPlan }
    | { ok: false; code: string; messageAr: string }
  > {
    const goal = input.goal.trim();
    if (!goal || goal.length < 4) {
      return {
        ok: false,
        code: 'INVALID_INPUT',
        messageAr: 'الهدف يجب أن يكون واضحاً ومكوّناً من 4 أحرف على الأقل.',
      };
    }

    const overview = this.indexer.getProjectOverview();
    const searchHits = this.indexer.searchCode(input.focusQuery?.trim() || goal, { limit: 8 });

    const contextSummary = JSON.stringify(
      {
        totalFiles: overview.totalFiles,
        byCategory: overview.byCategory,
        entryPoints: overview.entryPoints,
        reactPages: overview.reactPages,
        workerModules: overview.workerModules.slice(0, 12),
        dependencyHubs: overview.dependencyHubs.slice(0, 8),
        relevantSearchHits: searchHits.map((h) => ({
          path: h.path,
          exports: h.exports,
          sampleLines: h.matches.slice(0, 2),
        })),
      },
      null,
      2
    );

    const messages: Array<{ role: EngineRole; content: string }> = [
      {
        role: 'system',
        content: [
          'أنت محرك التخطيط الهندسي داخل وكيل «تطوير ذاتي» لمشروع DROE.',
          'مهمتك إنتاج خطة تنفيذ عملية حقيقية بصيغة JSON فقط (داخل كائن {"type":"final","answer":"<JSON الخطة كسلسلة نصية أو داخل ```json```>"} وفق بروتوكول الإجراءات).',
          'التزم بالهيكل التالي للخطة:',
          JSON.stringify(
            {
              summaryAr: 'ملخص تنفيذي قصير للخطة',
              affectedFiles: [{ path: 'engine/...', action: 'modify', reasonAr: 'السبب' }],
              steps: [
                {
                  stepId: 'S1',
                  titleAr: 'عنوان الخطوة',
                  descriptionAr: 'وصف عملي',
                  dependsOn: [],
                  riskTier: 'read | sandbox_write | approval_required',
                  verificationAr: 'كيف نتحقق من نجاحها',
                },
              ],
              risks: ['خطر حقيقي ومحتمل'],
              validationCommands: ['npm run lint', 'npm run build'],
            },
            null,
            2
          ),
          'لا تخترع ملفات غير موجودة (إلا إذا كان action="create")، ولا تنفذ أي تعديل أو نشر.',
        ].join('\n\n'),
      },
      {
        role: 'user',
        content: `الهدف المطلوب:\n${goal}\n\nخريطة المشروع الفعلية:\n${contextSummary}`,
      },
    ];

    const turn = await this.adapter.runActionTurn({
      messages,
      tools: [],
      temperature: 0.2,
      maxTokens: 2048,
      signal: input.signal,
    });

    if (!turn.ok) {
      return { ok: false, code: turn.code, messageAr: turn.messageAr };
    }

    const candidateText =
      turn.action.type === 'final' ? turn.action.answer : turn.rawText;
    const extracted = extractJsonPayload(candidateText);
    if (!extracted.ok) {
      return {
        ok: false,
        code: 'INVALID_PLAN_OUTPUT',
        messageAr: 'أعاد النموذج خطة بصيغة غير صالحة لـ JSON. حاول توضيح الهدف أكثر.',
      };
    }

    const validation = validateSimpleJsonSchema(extracted.data, PLAN_OUTPUT_SCHEMA);
    if (!validation.valid) {
      return {
        ok: false,
        code: 'INVALID_PLAN_SCHEMA',
        messageAr: `خطة التنفيذ لم تطابق المخطط المطلوب: ${validation.errors.slice(0, 3).join(' | ')}`,
      };
    }

    const raw = extracted.data as {
      summaryAr: string;
      affectedFiles: DevPlanAffectedFile[];
      steps: Array<Omit<DevPlanStep, 'status'>>;
      risks: string[];
      validationCommands: string[];
    };

    const plan: DevExecutionPlan = {
      schemaVersion: 1,
      planId: `plan_${crypto.randomBytes(6).toString('hex')}`,
      sessionId: input.sessionId ?? null,
      goal: scrubSensitiveText(goal).slice(0, 1000),
      summaryAr: scrubSensitiveText(raw.summaryAr).slice(0, 1200),
      affectedFiles: raw.affectedFiles.slice(0, 30).map((f) => ({
        path: scrubSensitiveText(f.path).slice(0, 260),
        action: f.action,
        reasonAr: scrubSensitiveText(f.reasonAr).slice(0, 300),
      })),
      steps: raw.steps.slice(0, 20).map((s) => ({
        stepId: scrubSensitiveText(s.stepId).slice(0, 24),
        titleAr: scrubSensitiveText(s.titleAr).slice(0, 140),
        descriptionAr: scrubSensitiveText(s.descriptionAr).slice(0, 500),
        dependsOn: s.dependsOn.map((d) => String(d).slice(0, 24)),
        riskTier: s.riskTier,
        verificationAr: scrubSensitiveText(s.verificationAr).slice(0, 300),
        status: 'planned',
      })),
      risks: raw.risks.slice(0, 12).map((r) => scrubSensitiveText(r).slice(0, 300)),
      validationCommands: raw.validationCommands
        .slice(0, 10)
        .map((c) => scrubSensitiveText(c).slice(0, 140)),
      readOnly: true,
      providerId: turn.providerId,
      modelId: turn.modelId,
      isTemporaryProvider: turn.isTemporaryProvider,
      createdAt: Date.now(),
    };

    this.memory.savePlan(plan);
    return { ok: true, plan };
  }
}
