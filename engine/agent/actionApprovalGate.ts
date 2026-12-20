import crypto from 'node:crypto';
import type { EngineManager } from '../core/EngineManager.ts';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import { searchVerifiedWebSources } from '../search/webSearchService.ts';

export type SafeAgentActionType =
  | 'draft_continuity_proposal'
  | 'draft_content_outline'
  | 'summarize_checklist'
  | 'run_web_research'
  | 'create_continuity_task'
  | 'create_studio_draft';

export interface AgentPlanStep {
  stepNumber: number;
  title: string;
  actionType: SafeAgentActionType;
  description: string;
  parameters: Record<string, string>;
}

export interface AgentExecutionPlan {
  planId: string;
  goal: string;
  projectId?: string;
  approvalToken: string;
  requiresApproval: true;
  createdAt: number;
  status: 'awaiting_approval' | 'executed' | 'failed';
  steps: AgentPlanStep[];
}

export type AgentAppliedAction =
  | {
      kind: 'continuity_task';
      projectId: string;
      title: string;
      notes: string;
      priority: 'low' | 'medium' | 'high';
    }
  | {
      kind: 'continuity_reference';
      projectId: string;
      label: string;
      url: string;
      note: string;
    }
  | {
      kind: 'studio_draft';
      projectId?: string;
      title: string;
      format: 'article' | 'post' | 'script';
      body: string;
    };

export interface AgentExecutionLogEntry {
  id: string;
  planId: string;
  goal: string;
  status: 'blocked' | 'executed' | 'failed';
  message: string;
  timestamp: number;
  outputs: string[];
  appliedActions?: AgentAppliedAction[];
}

const ALLOWLISTED_ACTIONS = new Set<SafeAgentActionType>([
  'draft_continuity_proposal',
  'draft_content_outline',
  'summarize_checklist',
  'run_web_research',
  'create_continuity_task',
  'create_studio_draft',
]);

const UNSAFE_GOAL_PATTERN =
  /\b(rm\s+-rf|delete\s+file|exec|shell|bash|powershell|cmd\.exe|drop\s+table|curl\s+http|sudo)\b/i;

export class ActionApprovalGate {
  private readonly plans = new Map<string, AgentExecutionPlan>();
  private readonly logs: AgentExecutionLogEntry[] = [];

  public createPlan(input: { goal: string; projectId?: string }): AgentExecutionPlan {
    const goal = input.goal.trim();
    if (!goal || goal.length < 3 || goal.length > 600) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'وصف هدف المهمة يجب أن يكون بين 3 و600 حرف.',
        messageEn: 'Task goal must be between 3 and 600 characters.',
        retryable: false,
      });
    }

    if (UNSAFE_GOAL_PATTERN.test(goal)) {
      throw new DroeEngineError({
        code: 'APPROVAL_REQUIRED',
        messageAr:
          'تم حظر الخطة: لا يسمح وكيل المهام بتنفيذ أوامر النظام أو حذف الملفات.',
        messageEn: 'Plan blocked: shell execution or destructive file operations are prohibited.',
        retryable: false,
      });
    }

    const planId = `plan_${crypto.randomBytes(6).toString('hex')}`;
    const approvalToken = crypto.randomBytes(16).toString('hex');

    const steps: AgentPlanStep[] = [
      {
        stepNumber: 1,
        title: 'بحث مرجعي آمن عن الموضوع',
        actionType: 'run_web_research',
        description: `البحث عن مصادر موثقة مرتبطة بالهدف: "${goal}"`,
        parameters: { query: goal.slice(0, 140) },
      },
      {
        stepNumber: 2,
        title: 'إنشاء مسودة عمل منظمة في الاستوديو',
        actionType: 'create_studio_draft',
        description: 'تحويل الهدف إلى مسودة منظمة جاهزة للمراجعة اليدوية بدون نشر تلقائي.',
        parameters: { goal: goal.slice(0, 160) },
      },
    ];

    if (input.projectId) {
      steps.push({
        stepNumber: 3,
        title: 'إضافة مهمة تنفيذية داخل المشروع المرتبط',
        actionType: 'create_continuity_task',
        description: `إضافة مهمة فعلية ومراجع موثقة داخل مشروع (${input.projectId}) بعد موافقتك.`,
        parameters: { projectId: input.projectId, title: goal.slice(0, 140) },
      });
    } else {
      steps.push({
        stepNumber: 3,
        title: 'تلخيص قائمة التنفيذ النهائية',
        actionType: 'summarize_checklist',
        description: 'تثبيت مخرجات المهمة في سجل التنفيذ للمراجعة.',
        parameters: { goal: goal.slice(0, 140) },
      });
    }

    const plan: AgentExecutionPlan = {
      planId,
      goal,
      projectId: input.projectId,
      approvalToken,
      requiresApproval: true,
      createdAt: Date.now(),
      status: 'awaiting_approval',
      steps,
    };

    if (this.plans.size > 100) {
      const oldestKey = this.plans.keys().next().value;
      if (oldestKey) this.plans.delete(oldestKey);
    }

    this.plans.set(planId, plan);
    return plan;
  }

  public async executePlan(
    input: {
      planId: string;
      approvalToken?: string;
      approved?: boolean;
    },
    engineManager?: EngineManager
  ): Promise<{
    plan: AgentExecutionPlan;
    log: AgentExecutionLogEntry;
    appliedActions: AgentAppliedAction[];
  }> {
    const plan = this.plans.get(input.planId);
    if (!plan) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'خطة المهمة غير موجودة أو انتهت صلاحيتها.',
        messageEn: 'Agent plan not found or expired.',
        retryable: false,
      });
    }

    if (
      input.approved !== true ||
      typeof input.approvalToken !== 'string' ||
      input.approvalToken !== plan.approvalToken ||
      plan.status === 'executed'
    ) {
      const blockedEntry: AgentExecutionLogEntry = {
        id: `log_${crypto.randomBytes(4).toString('hex')}`,
        planId: plan.planId,
        goal: plan.goal,
        status: 'blocked',
        message: 'تم رفض التنفيذ: يلزم اعتماد المستخدم الصريح ورمز موافقة صالح لمرة واحدة.',
        timestamp: Date.now(),
        outputs: [],
      };
      this.appendLog(blockedEntry);

      throw new DroeEngineError({
        code: 'APPROVAL_REQUIRED',
        messageAr:
          'يتطلب تنفيذ هذه الخطة موافقة صريحة من المستخدم ورمز اعتماد صالحاً لمرة واحدة.',
        messageEn:
          'Explicit user approval and a valid single-use approvalToken are required to execute this plan.',
        retryable: false,
      });
    }

    for (const step of plan.steps) {
      if (!ALLOWLISTED_ACTIONS.has(step.actionType)) {
        plan.status = 'failed';
        throw new DroeEngineError({
          code: 'APPROVAL_REQUIRED',
          messageAr: 'تحتوي الخطة على إجراء غير مصرح به.',
          messageEn: 'Plan contains non-allowlisted action.',
          retryable: false,
        });
      }
    }

    const outputs: string[] = [];
    const appliedActions: AgentAppliedAction[] = [];

    // 1. Real web research execution
    let researchSummary = '';
    try {
      const research = await searchVerifiedWebSources(plan.goal.slice(0, 140), 3);
      if (research.sources.length > 0) {
        outputs.push(
          `1) تم جلب ${research.sources.length} مصدر ويب موثق للهدف "${plan.goal}":`
        );
        for (const src of research.sources) {
          outputs.push(`   - ${src.title} (${src.sourceName} · ${src.date}): ${src.url}`);
          if (plan.projectId) {
            appliedActions.push({
              kind: 'continuity_reference',
              projectId: plan.projectId,
              label: src.title.slice(0, 110),
              url: src.url,
              note: `${src.sourceName} (${src.date})`,
            });
          }
        }
        researchSummary = research.sources
          .map((s) => `- ${s.title} (${s.url})`)
          .join('\n');
      } else {
        outputs.push('1) لم تُعثر مصادر ويب مطابقة مباشرة؛ تم الانتقال للتجهيز المنظم.');
      }
    } catch {
      outputs.push('1) تعذر الاتصال بخدمة البحث الخارجية أثناء التنفيذ؛ استمر التنفيذ المحلي الآمن.');
    }

    // 2. Real AI synthesis if a live engine provider is connected; otherwise honest structured output
    let synthesizedDraftBody = '';
    if (engineManager && engineManager.getStatus().connected) {
      try {
        const turn = await engineManager.streamChat({
          conversationId: `agent_${plan.planId}`,
          message: `ضع خطة تنفيذ مختصرة وعملية للهدف التالي باللغة العربية:\n${plan.goal}${
            researchSummary ? `\n\nالمصادر المرفقة:\n${researchSummary}` : ''
          }`,
          maxTokens: 600,
          temperature: 0.3,
        });
        synthesizedDraftBody = turn.fullText.trim();
        if (synthesizedDraftBody) {
          outputs.push('2) تم توليد صياغة تنفيذية عبر محرك DROE المتصل.');
        }
      } catch {
        outputs.push('2) تعذر استدعاء النموذج اللغوي أثناء التنفيذ؛ تم إنشاء هيكل منظم بديل.');
      }
    } else {
      outputs.push('2) محرك النموذج غير متصل حالياً، فتم توليد مسودة هيكلية بدون تزييف ذكاء اصطناعي.');
    }

    const finalDraftBody =
      synthesizedDraftBody ||
      [
        `الهدف: ${plan.goal}`,
        researchSummary ? `المراجع الموثقة:\n${researchSummary}` : '',
        'خطوات المتابعة المقترحة:\n- تحديد المتطلبات الأساسية.\n- مراجعة المخرجات واعتمادها يدوياً.',
      ]
        .filter(Boolean)
        .join('\n\n');

    appliedActions.push({
      kind: 'studio_draft',
      projectId: plan.projectId,
      title: `خطة: ${plan.goal.slice(0, 120)}`,
      format: 'article',
      body: finalDraftBody,
    });
    outputs.push('3) تم تجهيز مسودة قابلة للتعديل داخل استوديو صُنّاع المحتوى (بدون نشر تلقائي).');

    if (plan.projectId) {
      appliedActions.push({
        kind: 'continuity_task',
        projectId: plan.projectId,
        title: `تنفيذ: ${plan.goal.slice(0, 140)}`,
        notes: researchSummary ? `مراجع:\n${researchSummary}` : 'أُنشئت عبر وكيل المهام بعد موافقة المستخدم.',
        priority: 'medium',
      });
      outputs.push(`4) تمت إضافة مهمة فعلية إلى المشروع المرتبط (${plan.projectId}).`);
    }

    plan.status = 'executed';
    // Invalidate token immediately so replay is impossible
    plan.approvalToken = crypto.randomBytes(16).toString('hex');

    const log: AgentExecutionLogEntry = {
      id: `log_${crypto.randomBytes(4).toString('hex')}`,
      planId: plan.planId,
      goal: plan.goal,
      status: 'executed',
      message: 'تم تنفيذ خطة المهمة فعلياً بعد الاعتماد الصريح.',
      timestamp: Date.now(),
      outputs,
      appliedActions,
    };
    this.appendLog(log);

    return { plan, log, appliedActions };
  }

  public getLogs(): AgentExecutionLogEntry[] {
    return [...this.logs].reverse();
  }

  public getPlanSummaries(): Array<{
    planId: string;
    goal: string;
    projectId?: string;
    createdAt: number;
    status: AgentExecutionPlan['status'];
    stepsCount: number;
  }> {
    return Array.from(this.plans.values())
      .map((plan) => ({
        planId: plan.planId,
        goal: plan.goal,
        projectId: plan.projectId,
        createdAt: plan.createdAt,
        status: plan.status,
        stepsCount: plan.steps.length,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  private appendLog(entry: AgentExecutionLogEntry): void {
    this.logs.push(entry);
    if (this.logs.length > 50) {
      this.logs.shift();
    }
  }
}
