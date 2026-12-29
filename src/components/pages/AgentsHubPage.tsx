import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  AgentExecutionLogPayload,
  AgentPlanPayload,
  AgentScopePayload,
} from '../../core/engine/AIEnginePort';
import { EngineClientError, type HttpEngineAdapter } from '../../core/engine/HttpEngineAdapter';
import type {
  AgentsSubpage,
  NavigationScope,
} from '../../core/navigation/navigationEngine';
import type { ContinuityProject } from '../../types/continuity';
import { PageShell } from './PageShell';

interface AgentsHubPageProps {
  scope: NavigationScope;
  subpage: AgentsSubpage;
  conversationId: string;
  projects: ContinuityProject[];
  linkedProjectId: string | null;
  engineAdapter: HttpEngineAdapter;
  onSelectSubpage: (subpage: AgentsSubpage) => void;
  onBackToChat: () => void;
  onSwitchScope: () => void;
  onExecuteStep: (input: {
    planId: string;
    stepId: string;
    approvalToken?: string;
    approved?: boolean;
    extraConfirmed?: boolean;
  }) => Promise<unknown>;
  onRejectStep: (planId: string, stepId: string, reason?: string) => Promise<unknown>;
  onReissueStepToken: (planId: string, stepId: string) => Promise<unknown>;
  onCancelPlan: (planId: string, reason?: string) => Promise<unknown>;
}

const PLAN_STATUS_LABELS: Record<AgentPlanPayload['status'], string> = {
  awaiting_approval: 'بانتظار الموافقة',
  in_progress: 'قيد التنفيذ',
  executed: 'مكتملة',
  cancelled: 'ملغاة',
  failed: 'فشلت',
};

const STEP_STATUS_LABELS: Record<AgentPlanPayload['steps'][number]['status'], string> = {
  pending: 'معلّقة',
  awaiting_approval: 'تنتظر موافقة',
  approved: 'معتمدة',
  rejected: 'مرفوضة',
  executed: 'منفذة',
  cancelled: 'ملغاة',
  blocked: 'محظورة',
  failed: 'فشلت',
};

const RISK_LABELS: Record<AgentPlanPayload['steps'][number]['riskLevel'], string> = {
  safe: 'آمنة',
  requires_approval: 'تتطلب موافقة',
  sensitive: 'حساسة',
  prohibited: 'محظورة',
};

function formatTime(ts: number): string {
  return new Intl.DateTimeFormat('en-GB', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ts));
}

export function AgentsHubPage({
  scope,
  subpage,
  conversationId,
  projects,
  linkedProjectId,
  engineAdapter,
  onSelectSubpage,
  onBackToChat,
  onSwitchScope,
  onExecuteStep,
  onRejectStep,
  onReissueStepToken,
  onCancelPlan,
}: AgentsHubPageProps) {
  const [plans, setPlans] = useState<AgentPlanPayload[]>([]);
  const [logs, setLogs] = useState<AgentExecutionLogPayload[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isPlanning, setIsPlanning] = useState(false);
  const [goal, setGoal] = useState('');
  const [selectedProjectId, setSelectedProjectId] = useState(linkedProjectId ?? '');
  const [busyStepKey, setBusyStepKey] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'info' | 'error'; text: string } | null>(
    null
  );

  const loadAgentState = useCallback(async () => {
    setIsLoading(true);
    try {
      const agentScope: AgentScopePayload = { mode: scope, conversationId };
      const [plansRes, logsRes] = await Promise.all([
        engineAdapter.getAgentPlans(agentScope),
        engineAdapter.getAgentLogs(agentScope),
      ]);
      setPlans(plansRes.plans);
      setLogs(logsRes.logs);
    } catch (error) {
      setBanner({
        kind: 'error',
        text:
          error instanceof EngineClientError
            ? error.messageAr
            : 'تعذر تحميل بيانات الوكيل من الخادم.',
      });
    } finally {
      setIsLoading(false);
    }
  }, [conversationId, engineAdapter, scope]);

  useEffect(() => {
    void loadAgentState();
  }, [loadAgentState]);

  const handlePlanSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const clean = goal.trim();
    if (clean.length < 4) {
      setBanner({ kind: 'error', text: 'أدخل هدفاً واضحاً من 4 أحرف على الأقل.' });
      return;
    }
    setBanner(null);
    setIsPlanning(true);
    try {
      await engineAdapter.planAgentTask(
        clean,
        { mode: scope, conversationId },
        selectedProjectId || undefined
      );
      setGoal('');
      setBanner({
        kind: 'info',
        text: 'تم إنشاء خطة جديدة وهي الآن جاهزة للمراجعة والموافقة خطوة بخطوة.',
      });
      await loadAgentState();
    } catch (error) {
      setBanner({
        kind: 'error',
        text:
          error instanceof EngineClientError
            ? error.messageAr
            : 'تعذر إنشاء خطة الوكيل.',
      });
    } finally {
      setIsPlanning(false);
    }
  };

  const runStepAction = async (key: string, fn: () => Promise<unknown>, okMsg: string) => {
    setBanner(null);
    setBusyStepKey(key);
    try {
      await fn();
      setBanner({ kind: 'info', text: okMsg });
      await loadAgentState();
    } catch (error) {
      setBanner({
        kind: 'error',
        text:
          error instanceof EngineClientError
            ? error.messageAr
            : error instanceof Error
              ? error.message
              : 'تعذر تنفيذ إجراء الوكيل.',
      });
    } finally {
      setBusyStepKey(null);
    }
  };

  const activePlans = plans.filter(
    (p) => p.status === 'awaiting_approval' || p.status === 'in_progress'
  );
  const completedPlans = plans.filter(
    (p) => p.status === 'executed' || p.status === 'cancelled' || p.status === 'failed'
  );
  const pendingApprovalSteps = plans.flatMap((plan) =>
    plan.steps
      .filter((step) => step.status === 'awaiting_approval' && step.requiresApproval)
      .map((step) => ({ plan, step }))
  );

  const renderPlanCard = (plan: AgentPlanPayload) => (
    <article
      key={plan.planId}
      className="rounded-2xl border border-slate-200 bg-white/90 p-4 dark:border-white/[0.08] dark:bg-[#0d121d]/85"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-200/70 pb-3 dark:border-white/[0.06]">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {plan.goal}
          </h3>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {PLAN_STATUS_LABELS[plan.status]} · {plan.steps.length} خطوات ·{' '}
            <span className="font-mono tabular-nums">{formatTime(plan.createdAt)}</span>
          </p>
        </div>
        {(plan.status === 'awaiting_approval' || plan.status === 'in_progress') && (
          <button
            type="button"
            disabled={busyStepKey === `cancel-${plan.planId}`}
            onClick={() =>
              void runStepAction(
                `cancel-${plan.planId}`,
                () => onCancelPlan(plan.planId, 'إلغاء من مركز الوكلاء'),
                'تم إلغاء الخطة.'
              )
            }
            className="min-h-[34px] whitespace-nowrap rounded-lg px-3 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-500/15"
          >
            إلغاء الخطة
          </button>
        )}
      </div>

      <ul className="mt-3 space-y-2">
        {plan.steps.map((step) => {
          const isPendingApproval = step.status === 'awaiting_approval';
          const isExpiredToken =
            step.requiresApproval &&
            step.tokenExpiresAt !== undefined &&
            Date.now() > step.tokenExpiresAt &&
            isPendingApproval;
          return (
            <li
              key={step.stepId}
              className="flex flex-col gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 text-xs dark:border-white/[0.06] dark:bg-white/[0.02]"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium text-slate-900 dark:text-slate-100">
                    {step.stepNumber}. {step.title}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    المخاطر: {RISK_LABELS[step.riskLevel]} · الحالة: {STEP_STATUS_LABELS[step.status]}
                  </p>
                  <p className="mt-1 leading-5 text-slate-600 dark:text-slate-300">
                    {step.description}
                  </p>
                </div>

                {isPendingApproval && !step.isDeviceActionStub && (
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {isExpiredToken ? (
                      <button
                        type="button"
                        disabled={busyStepKey === step.stepId}
                        onClick={() =>
                          void runStepAction(
                            step.stepId,
                            () => onReissueStepToken(plan.planId, step.stepId),
                            'تم إصدار رمز موافقة جديد للخطوة.'
                          )
                        }
                        className="min-h-[34px] rounded-lg border border-indigo-200 bg-white px-3 font-medium text-indigo-700 hover:bg-indigo-50 dark:border-indigo-400/30 dark:bg-indigo-500/15 dark:text-indigo-200"
                      >
                        تجديد الرمز
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busyStepKey === step.stepId}
                        onClick={() =>
                          void runStepAction(
                            step.stepId,
                            () =>
                              onExecuteStep({
                                planId: plan.planId,
                                stepId: step.stepId,
                                approvalToken: step.approvalToken,
                                approved: true,
                                extraConfirmed: step.requiresExtraConfirmation,
                              }),
                            `تم تنفيذ الخطوة: ${step.title}`
                          )
                        }
                        className="min-h-[34px] rounded-lg bg-indigo-600 px-3 font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500"
                      >
                        موافقة وتنفيذ
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyStepKey === step.stepId}
                      onClick={() =>
                        void runStepAction(
                          step.stepId,
                          () => onRejectStep(plan.planId, step.stepId),
                          'تم رفض الخطوة.'
                        )
                      }
                      className="min-h-[34px] rounded-lg px-3 font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-500/15"
                    >
                      رفض
                    </button>
                  </div>
                )}
              </div>
              {step.isDeviceActionStub && (
                <p className="text-[11px] text-amber-700 dark:text-amber-300">
                  إجراء جهاز (`device_*`) معطّل على الويب حتى اكتمال ربط تطبيق Android الأصلي.
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </article>
  );

  const renderContent = () => {
    if (subpage === 'specialists') {
      return (
        <div className="space-y-4">
          <div className="rounded-2xl border border-amber-200/80 bg-amber-50/70 p-4 text-xs leading-6 text-amber-900 dark:border-amber-400/25 dark:bg-amber-500/[0.08] dark:text-amber-100/90">
            تنفيذ الوكلاء المتخصصين بالتوازي (Multi-Agent Coordinator مع أقفال الملفات ومراجعة Diff/Patch) لم يُنفّذ بعد. الوكيل الفعلي العامل حالياً هو «وكيل المهام الفردي المقيّد ببوابة الموافقات».
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white/90 p-5 dark:border-white/[0.08] dark:bg-[#0d121d]/85">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              الوكيل الفعلي المتاح الآن
            </h2>
            <p className="mt-1 text-xs leading-6 text-slate-600 dark:text-slate-400">
              وكيل المهام والتخطيط (`actionApprovalGate`) — يبني خطة واضحة وينفذ كل خطوة على حدة بعد موافقة المستخدم عبر رمز لمرة واحدة، مع عزل صارم بين نطاق المستخدم والمطور.
            </p>
            <button
              type="button"
              onClick={() => onSelectSubpage('all')}
              className="mt-4 min-h-[38px] rounded-xl bg-indigo-600 px-4 text-xs font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500"
            >
              إدارة خطط الوكيل الحالي
            </button>
          </div>
        </div>
      );
    }

    if (subpage === 'logs') {
      return logs.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white/70 p-8 text-center text-xs text-slate-500 dark:border-white/10 dark:bg-white/[0.02] dark:text-slate-400">
          لا توجد سجلات تنفيذ للوكيل ضمن نطاق ({scope === 'developer' ? 'المطور' : 'المستخدم'}) بعد.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white/90 dark:border-white/[0.08] dark:bg-[#0d121d]/85">
          <table className="w-full min-w-[600px] text-right text-xs">
            <thead className="border-b border-slate-200 text-slate-500 dark:border-white/[0.08] dark:text-slate-400">
              <tr>
                <th className="px-4 py-3 font-semibold">الوقت</th>
                <th className="px-4 py-3 font-semibold">الإجراء / الهدف</th>
                <th className="px-4 py-3 font-semibold">القرار</th>
                <th className="px-4 py-3 font-semibold">الحالة</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70 dark:divide-white/[0.06]">
              {logs.map((log) => (
                <tr key={log.id}>
                  <td className="px-4 py-3 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {formatTime(log.timestamp)}
                  </td>
                  <td className="px-4 py-3 text-slate-900 dark:text-slate-100">
                    <p className="font-medium">{log.goal}</p>
                    <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      {log.message}
                    </p>
                  </td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                    {log.userDecision}
                  </td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                    {log.status}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    if (subpage === 'approvals') {
      return pendingApprovalSteps.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white/70 p-8 text-center text-xs text-slate-500 dark:border-white/10 dark:bg-white/[0.02] dark:text-slate-400">
          <p>لا توجد خطوات بانتظار موافقتك حالياً.</p>
          <button
            type="button"
            onClick={() => onSelectSubpage('all')}
            className="mt-3 font-medium text-indigo-600 hover:underline dark:text-indigo-300"
          >
            تخطيط مهمة جديدة للوكيل
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {pendingApprovalSteps.map(({ plan, step }) => {
            const isExpiredToken =
              step.requiresApproval &&
              step.tokenExpiresAt !== undefined &&
              Date.now() > step.tokenExpiresAt;
            return (
              <div
                key={`${plan.planId}-${step.stepId}`}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white/90 p-4 dark:border-white/[0.08] dark:bg-[#0d121d]/85"
              >
                <div className="min-w-0">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {plan.goal} · المخاطر: {RISK_LABELS[step.riskLevel]}
                  </p>
                  <h3 className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {step.title}
                  </h3>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                    {step.description}
                  </p>
                  {step.isDeviceActionStub && (
                    <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">
                      إجراء جهاز (`device_*`) معطّل على الويب حتى اكتمال ربط تطبيق Android الأصلي.
                    </p>
                  )}
                </div>
                {!step.isDeviceActionStub && (
                  <div className="flex shrink-0 items-center gap-2">
                    {isExpiredToken ? (
                      <button
                        type="button"
                        disabled={busyStepKey === step.stepId}
                        onClick={() =>
                          void runStepAction(
                            step.stepId,
                            () => onReissueStepToken(plan.planId, step.stepId),
                            'تم إصدار رمز موافقة جديد للخطوة.'
                          )
                        }
                        className="min-h-[36px] rounded-lg border border-indigo-200 bg-white px-3.5 text-xs font-medium text-indigo-700 hover:bg-indigo-50 dark:border-indigo-400/30 dark:bg-indigo-500/15 dark:text-indigo-200"
                      >
                        تجديد الرمز
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busyStepKey === step.stepId}
                        onClick={() =>
                          void runStepAction(
                            step.stepId,
                            () =>
                              onExecuteStep({
                                planId: plan.planId,
                                stepId: step.stepId,
                                approvalToken: step.approvalToken,
                                approved: true,
                                extraConfirmed: step.requiresExtraConfirmation,
                              }),
                            `تم اعتماد وتنفيذ: ${step.title}`
                          )
                        }
                        className="min-h-[36px] rounded-lg bg-indigo-600 px-3.5 text-xs font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500"
                      >
                        موافقة وتنفيذ
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyStepKey === step.stepId}
                      onClick={() =>
                        void runStepAction(
                          step.stepId,
                          () => onRejectStep(plan.planId, step.stepId),
                          'تم رفض الخطوة.'
                        )
                      }
                      className="min-h-[36px] rounded-lg px-3 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-300"
                    >
                      رفض
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      );
    }

    const displayPlans =
      subpage === 'active'
        ? activePlans
        : subpage === 'completed'
          ? completedPlans
          : plans;

    return (
      <div className="space-y-5">
        {subpage === 'all' && (
          <form
            onSubmit={(e) => {
              void handlePlanSubmit(e);
            }}
            className="space-y-3 rounded-2xl border border-slate-200 bg-white/90 p-4 dark:border-white/[0.08] dark:bg-[#0d121d]/85"
          >
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              تخطيط مهمة جديدة للوكيل
            </h2>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="مثال: لخّص خطة إطلاق المشروع وأنشئ مسودة مقال..."
                className="min-h-[40px] flex-1 rounded-xl border border-slate-200 bg-white px-3.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
              />
              {projects.length > 0 && (
                <select
                  value={selectedProjectId}
                  onChange={(e) => setSelectedProjectId(e.target.value)}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900 dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100 sm:max-w-[14rem]"
                >
                  <option value="">بدون ربط بمشروع</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="submit"
                disabled={isPlanning}
                className="min-h-[40px] whitespace-nowrap rounded-xl bg-indigo-600 px-4 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-60 dark:bg-indigo-500"
              >
                {isPlanning ? 'جارٍ التخطيط...' : 'إنشاء خطة'}
              </button>
            </div>
          </form>
        )}

        {isLoading ? (
          <div className="h-24 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-white/[0.05]" />
        ) : displayPlans.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white/70 p-8 text-center text-xs text-slate-500 dark:border-white/10 dark:bg-white/[0.02] dark:text-slate-400">
            لا توجد خطط وكيل في هذا القسم ضمن نطاق ({scope === 'developer' ? 'المطور' : 'المستخدم'}) بعد.
          </div>
        ) : (
          <div className="space-y-3">{displayPlans.map(renderPlanCard)}</div>
        )}
      </div>
    );
  };

  return (
    <PageShell
      section="agents"
      subpage={subpage}
      scope={scope}
      primaryAction={
        <button
          type="button"
          onClick={() => {
            void loadAgentState();
          }}
          className="min-h-[38px] whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.08]"
        >
          تحديث الخطط
        </button>
      }
      onSelectSubpage={onSelectSubpage}
      onBackToChat={onBackToChat}
      onSwitchScope={onSwitchScope}
    >
      {banner && (
        <div
          role={banner.kind === 'error' ? 'alert' : 'status'}
          className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs ${
            banner.kind === 'error'
              ? 'border-rose-300 bg-rose-50/90 text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-200'
              : 'border-indigo-200 bg-indigo-50/90 text-indigo-900 dark:border-indigo-400/30 dark:bg-[#151e32] dark:text-indigo-100'
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="shrink-0 font-semibold underline underline-offset-2"
          >
            إخفاء
          </button>
        </div>
      )}
      {renderContent()}
    </PageShell>
  );
}
