import { useEffect, useMemo, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { type AppTheme } from '../config/appConfig';
import { UI_COPY } from '../constants/copy';
import { LocalFirstSyncAdapter } from '../core/cloud/CloudSyncPort';
import type {
  AgentAppliedActionPayload,
  AgentAuditDecisionPayload,
  AgentExecutionLogPayload,
  AgentPlanPayload,
  AgentPlanStepPayload,
  AgentRiskLevelPayload,
  AgentScopePayload,
  AgentStepStatusPayload,
  CloudSyncStatusPayload,
  EngineHealthPayload,
  MediaAssetKindPayload,
  MediaCapabilityStatusPayload,
  MediaGenerationOutputPayload,
  StudioGenerateOutputPayload,
} from '../core/engine/AIEnginePort';
import { detectVoiceCapabilities } from '../core/media/voiceMediaService';
import { DROE_MODULE_REGISTRY } from '../modules/registry';
import type { DroeModuleManifest, DroeModuleStatus } from '../modules/types';
import {
  buildDroeBackupEnvelope,
  validateDroeBackupJson,
  type BackupImportValidationResult,
} from '../storage/backupService';
import type { Conversation } from '../types/chat';
import type { ContinuityProject } from '../types/continuity';
import type {
  LongTermMemoryEntry,
  MemoryActionResult,
  MemoryCategory,
  PendingMemoryCandidate,
} from '../types/memory';
import type {
  CreatorStudioItem,
  StudioContentFormat,
  StudioDraftStage,
} from '../types/studio';
import type { EngineUiConnectionStatus } from './TopBar';

export type SettingsTab = 'general' | 'memory' | 'studio-agent' | 'backup';
export type SettingsFocusSection = 'engine' | 'media' | 'agent' | 'studio';

interface SettingsSheetProps {
  isOpen: boolean;
  initialTab?: SettingsTab;
  focusSection?: SettingsFocusSection | null;
  theme: AppTheme;
  onChangeTheme: (theme: AppTheme) => void;
  onClose: () => void;
  // Live AI Engine, Media, and Sync props
  engineHealth: EngineHealthPayload | null;
  engineStatus: EngineUiConnectionStatus;
  selectedProviderId?: string;
  selectedModelId?: string;
  onSelectModel: (providerId: string, modelId: string) => void;
  onRefreshEngineHealth: () => Promise<EngineHealthPayload | null>;
  onFetchMediaStatus: () => Promise<{ capabilities: MediaCapabilityStatusPayload[] }>;
  onGenerateMediaAsset: (
    kind: MediaAssetKindPayload,
    prompt: string
  ) => Promise<MediaGenerationOutputPayload>;
  onFetchSyncStatus: () => Promise<CloudSyncStatusPayload>;
  // Memory props
  memories: LongTermMemoryEntry[];
  pendingMemories: PendingMemoryCandidate[];
  projects: ContinuityProject[];
  onAddMemory: (input: {
    content: string;
    category?: MemoryCategory;
    projectId?: string | 'global';
  }) => MemoryActionResult;
  onUpdateMemory: (
    id: string,
    content: string,
    category?: MemoryCategory
  ) => MemoryActionResult;
  onDeleteMemory: (id: string) => MemoryActionResult;
  onApproveMemory: (id: string) => MemoryActionResult;
  onRejectMemory: (id: string) => void;
  // Task Agent & Creator Studio props
  agentScope: AgentScopePayload;
  onPlanAgentTask: (
    goal: string,
    projectId?: string
  ) => Promise<{ plan: AgentPlanPayload }>;
  onExecuteAgentStep: (input: {
    planId: string;
    stepId: string;
    approvalToken?: string;
    approved?: boolean;
    extraConfirmed?: boolean;
  }) => Promise<{
    plan: AgentPlanPayload;
    step: AgentPlanStepPayload;
    log: AgentExecutionLogPayload;
    appliedActions: AgentAppliedActionPayload[];
  }>;
  onRejectAgentStep: (
    planId: string,
    stepId: string,
    reason?: string
  ) => Promise<{
    plan: AgentPlanPayload;
    step: AgentPlanStepPayload;
    log: AgentExecutionLogPayload;
  }>;
  onReissueAgentStepToken: (
    planId: string,
    stepId: string
  ) => Promise<{
    plan: AgentPlanPayload;
    step: AgentPlanStepPayload;
    log: AgentExecutionLogPayload;
  }>;
  onCancelAgentPlan: (
    planId: string,
    reason?: string
  ) => Promise<{
    plan: AgentPlanPayload;
    log: AgentExecutionLogPayload;
  }>;
  onFetchAgentPlans: () => Promise<{ plans: AgentPlanPayload[] }>;
  onFetchAgentLogs: () => Promise<{ logs: AgentExecutionLogPayload[] }>;
  studioItems: CreatorStudioItem[];
  onAddStudioItem: (input: {
    title: string;
    format: StudioContentFormat;
    body?: string;
    projectId?: string;
  }) => { ok: boolean; errorMessage?: string };
  onGenerateStudioDraft: (
    topic: string,
    format: StudioContentFormat,
    tone?: string
  ) => Promise<StudioGenerateOutputPayload>;
  onAdvanceStudioStage: (
    id: string,
    stage: StudioDraftStage,
    body?: string
  ) => { ok: boolean; errorMessage?: string };
  onDeleteStudioItem: (id: string) => void;
  // Backup props
  conversations: Conversation[];
  onRestoreBackup: (envelope: NonNullable<BackupImportValidationResult['envelope']>) => {
    ok: boolean;
    errorMessage?: string;
  };
}

const MODULE_STATUS_BADGE: Record<DroeModuleStatus, string> = {
  active: 'مفعّل',
  needs_config: 'يحتاج إعداداً خارجياً',
  device_dependent: 'يعتمد على الجهاز',
  planned: 'قيد التطوير',
};

const MEMORY_CATEGORY_LABEL: Record<MemoryCategory, string> = {
  preference: 'تفضيل شخصي',
  project_fact: 'حقيقة مشروع',
  workflow: 'أسلوب عمل',
  general: 'عام',
};

const STUDIO_FORMAT_LABEL: Record<StudioContentFormat, string> = {
  article: 'مقال',
  post: 'منشور',
  script: 'سيناريو',
};

const AGENT_STATUS_LABEL: Record<AgentExecutionLogPayload['status'], string> = {
  blocked: 'موقوف أمنياً',
  executed: 'منفّذ',
  failed: 'فشل',
  reissued: 'إعادة إصدار رمز',
};

const AGENT_RISK_META: Record<
  AgentRiskLevelPayload,
  { label: string; className: string }
> = {
  safe: {
    label: 'آمن — تنفيذ مباشر',
    className:
      'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-400/30 dark:bg-emerald-500/10 dark:text-emerald-200',
  },
  requires_approval: {
    label: 'يتطلب موافقة',
    className:
      'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-400/30 dark:bg-amber-500/10 dark:text-amber-200',
  },
  sensitive: {
    label: 'حساس — تأكيد إضافي',
    className:
      'border-orange-200 bg-orange-50 text-orange-800 dark:border-orange-400/30 dark:bg-orange-500/10 dark:text-orange-200',
  },
  prohibited: {
    label: 'ممنوع قطعياً',
    className:
      'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/10 dark:text-rose-200',
  },
};

const AGENT_STEP_STATUS_LABEL: Record<AgentStepStatusPayload, string> = {
  pending: 'جاهز للتنفيذ',
  awaiting_approval: 'بانتظار موافقتك',
  approved: 'معتمد',
  rejected: 'مرفوض',
  executed: 'تم التنفيذ',
  cancelled: 'ملغى',
  blocked: 'محظور / موقوف',
  failed: 'فشل',
};

const AGENT_DECISION_LABEL: Record<AgentAuditDecisionPayload, string> = {
  auto_executed: 'تنفيذ آمن تلقائي',
  approved: 'موافقة المستخدم',
  rejected: 'رفض المستخدم',
  cancelled: 'إلغاء الخطة',
  blocked: 'حظر / منع أمني',
  expired: 'انتهاء الصلاحية',
  prohibited: 'عملية ممنوعة',
  not_implemented: 'واجهة Android غير مربوطة',
  token_reissued: 'إعادة إصدار رمز موافقة',
};

const AGENT_PLAN_STATUS_LABEL: Record<AgentPlanPayload['status'], string> = {
  awaiting_approval: 'بانتظار الموافقة',
  in_progress: 'قيد التنفيذ خطوة بخطوة',
  executed: 'مكتملة',
  cancelled: 'ملغاة',
  failed: 'فشلت',
};

const PROVIDER_DISPLAY_LABEL: Record<string, string> = {
  unconfigured: 'غير مضبوط',
  gemini: 'Gemini API (مؤقت)',
  'open-weight': 'مزود النماذج مفتوحة الأوزان',
  'droe-custom': 'نموذج DROE المخصص',
};

function getProviderLabelAr(providerId: string | null | undefined): string {
  if (!providerId) return 'غير مضبوط';
  return PROVIDER_DISPLAY_LABEL[providerId] ?? providerId;
}

const STAGE_LABEL: Record<StudioDraftStage, string> = {
  idea: 'فكرة',
  draft: 'مسودة',
  review: 'مراجعة',
  approved: 'معتمد محلياً',
};

const STAGE_NEXT: Record<StudioDraftStage, StudioDraftStage | null> = {
  idea: 'draft',
  draft: 'review',
  review: 'approved',
  approved: null,
};

function getLiveModuleStatusLabel(
  mod: DroeModuleManifest,
  context: {
    engineHealth: EngineHealthPayload | null;
    mediaCapabilities: MediaCapabilityStatusPayload[];
    supportsSpeechToText: boolean;
    supportsTextToSpeech: boolean;
  }
): string {
  const configuredProvidersCount = (context.engineHealth?.providers ?? []).filter(
    (p) => p.id !== 'unconfigured' && p.available
  ).length;
  const configuredMediaCount = context.mediaCapabilities.filter(
    (c) => c.configured
  ).length;

  if (mod.id === 'ai-engine') {
    return context.engineHealth?.connected
      ? 'مفعّل ومتصل'
      : 'يحتاج إعداداً خارجياً';
  }
  if (mod.id === 'multi-provider') {
    return configuredProvidersCount > 0
      ? `مفعّل (${configuredProvidersCount} مزود متصل)`
      : 'يحتاج إعداداً خارجياً';
  }
  if (mod.id === 'media-generation') {
    return configuredMediaCount > 0
      ? `مفعّل (${configuredMediaCount}/3 خدمات)`
      : 'يحتاج إعداداً خارجياً';
  }
  if (mod.id === 'live-voice') {
    if (context.supportsSpeechToText && context.supportsTextToSpeech) {
      return 'متاح في هذا المتصفح';
    }
    if (context.supportsSpeechToText || context.supportsTextToSpeech) {
      return 'متاح جزئياً';
    }
    return 'غير مدعوم في هذه البيئة';
  }
  if (mod.id === 'creator-studio') {
    return context.engineHealth?.connected
      ? 'مفعّل بالكامل'
      : 'مفعّل محلياً (التوليد يحتاج مزوداً)';
  }
  return MODULE_STATUS_BADGE[mod.status];
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below for restricted WebViews / iframes
    }
  }
  if (typeof document === 'undefined') {
    return false;
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

export function SettingsSheet({
  isOpen,
  initialTab = 'general',
  focusSection = null,
  theme,
  onChangeTheme,
  onClose,
  engineHealth,
  engineStatus,
  selectedProviderId,
  selectedModelId,
  onSelectModel,
  onRefreshEngineHealth,
  onFetchMediaStatus,
  onGenerateMediaAsset,
  onFetchSyncStatus,
  memories,
  pendingMemories,
  projects,
  onAddMemory,
  onUpdateMemory,
  onDeleteMemory,
  onApproveMemory,
  onRejectMemory,
  agentScope,
  onPlanAgentTask,
  onExecuteAgentStep,
  onRejectAgentStep,
  onReissueAgentStepToken,
  onCancelAgentPlan,
  onFetchAgentPlans,
  onFetchAgentLogs,
  studioItems,
  onAddStudioItem,
  onGenerateStudioDraft,
  onAdvanceStudioStage,
  onDeleteStudioItem,
  conversations,
  onRestoreBackup,
}: SettingsSheetProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [mediaCapabilities, setMediaCapabilities] = useState<MediaCapabilityStatusPayload[]>([]);
  const [mediaKind, setMediaKind] = useState<MediaAssetKindPayload>('image');
  const [mediaPrompt, setMediaPrompt] = useState('');
  const [mediaCheckMessage, setMediaCheckMessage] = useState<string | null>(null);
  const [mediaOutput, setMediaOutput] = useState<MediaGenerationOutputPayload | null>(null);
  const [isMediaBusy, setIsMediaBusy] = useState(false);
  const [serverSyncStatus, setServerSyncStatus] = useState<CloudSyncStatusPayload | null>(null);

  // Memory state
  const [memoryContent, setMemoryContent] = useState('');
  const [memoryCategory, setMemoryCategory] = useState<MemoryCategory>('preference');
  const [memoryScope, setMemoryScope] = useState<string>('global');
  const [memoryFeedback, setMemoryFeedback] = useState<string | null>(null);
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [editingMemoryText, setEditingMemoryText] = useState('');

  // Task Agent state
  const [agentGoal, setAgentGoal] = useState('');
  const [agentProjectId, setAgentProjectId] = useState('');
  const [activePlan, setActivePlan] = useState<AgentPlanPayload | null>(null);
  const [stepTokens, setStepTokens] = useState<Record<string, string>>({});
  const [extraConfirmedSteps, setExtraConfirmedSteps] = useState<Record<string, boolean>>({});
  const [agentStatusMsg, setAgentStatusMsg] = useState<string | null>(null);
  const [agentLogs, setAgentLogs] = useState<AgentExecutionLogPayload[]>([]);
  const [isAgentBusy, setIsAgentBusy] = useState(false);

  // Creator Studio state
  const [studioTitle, setStudioTitle] = useState('');
  const [studioFormat, setStudioFormat] = useState<StudioContentFormat>('article');
  const [studioBody, setStudioBody] = useState('');
  const [studioFeedback, setStudioFeedback] = useState<string | null>(null);
  const [isStudioGenerating, setIsStudioGenerating] = useState(false);

  // Backup state
  const [backupValidation, setBackupValidation] =
    useState<BackupImportValidationResult | null>(null);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);

  const localSyncFallback = useMemo(() => new LocalFirstSyncAdapter().getStatus(), []);
  const voiceCaps = useMemo(() => detectVoiceCapabilities(), []);
  const configuredModels = useMemo(
    () => (engineHealth?.models ?? []).filter((m) => m.isConfigured),
    [engineHealth]
  );
  const configuredProviders = useMemo(
    () =>
      (engineHealth?.providers ?? []).filter(
        (p) => p.id !== 'unconfigured' && p.available
      ),
    [engineHealth]
  );
  const activeDisplayProviderId =
    selectedProviderId ??
    (engineHealth?.activeProvider && engineHealth.activeProvider !== 'unconfigured'
      ? engineHealth.activeProvider
      : undefined);
  const activeDisplayModelId =
    selectedModelId ??
    (engineHealth?.activeModel &&
    configuredModels.some((m) => m.id === engineHealth.activeModel)
      ? engineHealth.activeModel
      : undefined);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    if (!isOpen || !focusSection) return;
    const raf = requestAnimationFrame(() => {
      document
        .getElementById(`droe-settings-${focusSection}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    return () => cancelAnimationFrame(raf);
  }, [isOpen, activeTab, focusSection]);

  // Clear in-memory tokens and reload scoped plans/logs whenever scope changes
  useEffect(() => {
    setActivePlan(null);
    setStepTokens({});
    setExtraConfirmedSteps({});
    setAgentLogs([]);
    setAgentStatusMsg(null);
  }, [agentScope.mode, agentScope.conversationId]);

  useEffect(() => {
    if (!isOpen) return;
    if (activeTab === 'general') {
      void onFetchMediaStatus()
        .then((res) => setMediaCapabilities(res.capabilities))
        .catch(() => {});
      void onFetchSyncStatus()
        .then((res) => setServerSyncStatus(res))
        .catch(() => {});
    }
    if (activeTab === 'studio-agent') {
      void onFetchAgentLogs()
        .then((res) => setAgentLogs(res.logs))
        .catch(() => {});
      void onFetchAgentPlans()
        .then((res) => {
          setActivePlan((current) => current ?? res.plans[0] ?? null);
        })
        .catch(() => {});
    }
  }, [
    isOpen,
    activeTab,
    agentScope.mode,
    agentScope.conversationId,
    onFetchAgentLogs,
    onFetchAgentPlans,
    onFetchMediaStatus,
    onFetchSyncStatus,
  ]);

  if (!isOpen) {
    return null;
  }

  const handleAddMemorySubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const res = onAddMemory({
      content: memoryContent,
      category: memoryCategory,
      projectId: memoryScope || 'global',
    });
    if (!res.ok) {
      setMemoryFeedback(res.errorMessage ?? 'تعذر الحفظ.');
      return;
    }
    setMemoryContent('');
    setMemoryFeedback('تم حفظ المعلومة في الذاكرة طويلة المدى بعد موافقتك.');
  };

  const handleSaveMemoryEdit = (id: string) => {
    const res = onUpdateMemory(id, editingMemoryText);
    if (!res.ok) {
      setMemoryFeedback(res.errorMessage ?? 'تعذر التعديل.');
      return;
    }
    setEditingMemoryId(null);
    setEditingMemoryText('');
    setMemoryFeedback('تم تحديث عنصر الذاكرة.');
  };

  const handleCreateAgentPlan = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!agentGoal.trim()) return;
    setAgentStatusMsg(null);
    setStepTokens({});
    setExtraConfirmedSteps({});
    setIsAgentBusy(true);
    try {
      const res = await onPlanAgentTask(
        agentGoal.trim(),
        agentProjectId || undefined
      );
      const tokensMap: Record<string, string> = {};
      for (const step of res.plan.steps) {
        if (step.approvalToken) {
          tokensMap[step.stepId] = step.approvalToken;
        }
      }
      setStepTokens(tokensMap);
      setActivePlan(res.plan);
      setAgentStatusMsg(
        'تم إنشاء الخطة وتصنيف مخاطر كل خطوة. موافقة خطوة واحدة لا تعني الموافقة على غيرها.'
      );
      void onFetchAgentLogs()
        .then((r) => setAgentLogs(r.logs))
        .catch(() => {});
    } catch (error) {
      const msg =
        (error as { messageAr?: string })?.messageAr ||
        (error instanceof Error ? error.message : 'تعذر إنشاء خطة الوكيل.');
      setAgentStatusMsg(msg);
      void onFetchAgentLogs()
        .then((r) => setAgentLogs(r.logs))
        .catch(() => {});
    } finally {
      setIsAgentBusy(false);
    }
  };

  const handleRunAgentStep = async (step: AgentPlanStepPayload) => {
    if (!activePlan) return;
    setAgentStatusMsg(null);
    setIsAgentBusy(true);
    try {
      const isSafe = step.riskLevel === 'safe';
      const token = stepTokens[step.stepId];
      const res = await onExecuteAgentStep({
        planId: activePlan.planId,
        stepId: step.stepId,
        approvalToken: isSafe ? undefined : token,
        approved: isSafe ? undefined : true,
        extraConfirmed:
          step.riskLevel === 'sensitive'
            ? extraConfirmedSteps[step.stepId] === true
            : undefined,
      });
      setActivePlan(res.plan);
      setStepTokens((prev) => {
        const next = { ...prev };
        delete next[step.stepId];
        return next;
      });
      setExtraConfirmedSteps((prev) => {
        const next = { ...prev };
        delete next[step.stepId];
        return next;
      });
      setAgentStatusMsg(res.log.message);
      const refreshed = await onFetchAgentLogs();
      setAgentLogs(refreshed.logs);
    } catch (error) {
      const msg =
        (error as { messageAr?: string })?.messageAr ||
        (error instanceof Error ? error.message : 'تم رفض تنفيذ الخطوة.');
      setAgentStatusMsg(msg);
      void onFetchAgentLogs()
        .then((r) => setAgentLogs(r.logs))
        .catch(() => {});
    } finally {
      setIsAgentBusy(false);
    }
  };

  const handleRejectSingleStep = async (step: AgentPlanStepPayload) => {
    if (!activePlan) return;
    setAgentStatusMsg(null);
    setIsAgentBusy(true);
    try {
      const res = await onRejectAgentStep(activePlan.planId, step.stepId);
      setActivePlan(res.plan);
      setStepTokens((prev) => {
        const next = { ...prev };
        delete next[step.stepId];
        return next;
      });
      setAgentStatusMsg(res.log.message);
      const refreshed = await onFetchAgentLogs();
      setAgentLogs(refreshed.logs);
    } catch (error) {
      const msg =
        (error as { messageAr?: string })?.messageAr ||
        (error instanceof Error ? error.message : 'تعذر رفض الخطوة.');
      setAgentStatusMsg(msg);
    } finally {
      setIsAgentBusy(false);
    }
  };

  const handleReissueStepToken = async (step: AgentPlanStepPayload) => {
    if (!activePlan) return;
    setAgentStatusMsg(null);
    setIsAgentBusy(true);
    try {
      const res = await onReissueAgentStepToken(activePlan.planId, step.stepId);
      setActivePlan(res.plan);
      if (res.step.approvalToken) {
        const nextToken = res.step.approvalToken;
        setStepTokens((prev) => ({
          ...prev,
          [step.stepId]: nextToken,
        }));
      }
      // Require fresh explicit confirmation for sensitive steps after token reissue
      setExtraConfirmedSteps((prev) => {
        const next = { ...prev };
        delete next[step.stepId];
        return next;
      });
      setAgentStatusMsg(res.log.message);
      const refreshed = await onFetchAgentLogs();
      setAgentLogs(refreshed.logs);
    } catch (error) {
      const msg =
        (error as { messageAr?: string })?.messageAr ||
        (error instanceof Error ? error.message : 'تعذر إعادة إصدار رمز الموافقة.');
      setAgentStatusMsg(msg);
      void onFetchAgentPlans()
        .then((r) => {
          const updated = r.plans.find((p) => p.planId === activePlan.planId);
          if (updated) setActivePlan(updated);
        })
        .catch(() => {});
      void onFetchAgentLogs()
        .then((r) => setAgentLogs(r.logs))
        .catch(() => {});
    } finally {
      setIsAgentBusy(false);
    }
  };

  const handleCancelCurrentPlan = async () => {
    if (!activePlan) return;
    setAgentStatusMsg(null);
    setIsAgentBusy(true);
    try {
      const res = await onCancelAgentPlan(activePlan.planId);
      setActivePlan(res.plan);
      setStepTokens({});
      setExtraConfirmedSteps({});
      setAgentStatusMsg(res.log.message);
      const refreshed = await onFetchAgentLogs();
      setAgentLogs(refreshed.logs);
    } catch (error) {
      const msg =
        (error as { messageAr?: string })?.messageAr ||
        (error instanceof Error ? error.message : 'تعذر إلغاء الخطة.');
      setAgentStatusMsg(msg);
    } finally {
      setIsAgentBusy(false);
    }
  };

  const handleCreateStudioSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const res = onAddStudioItem({
      title: studioTitle,
      format: studioFormat,
      body: studioBody,
    });
    if (!res.ok) {
      setStudioFeedback(res.errorMessage ?? 'تعذر إنشاء المسودة.');
      return;
    }
    setStudioTitle('');
    setStudioBody('');
    setStudioFeedback('تمت إضافة المسودة إلى الاستوديو المحلي (بدون نشر تلقائي).');
  };

  const handleGenerateStudioWithEngine = async () => {
    const topic = studioTitle.trim();
    if (topic.length < 3) {
      setStudioFeedback('أدخل فكرة أو موضوعاً من 3 أحرف على الأقل للتوليد.');
      return;
    }
    setStudioFeedback(null);
    setIsStudioGenerating(true);
    try {
      const generated = await onGenerateStudioDraft(topic, studioFormat);
      setStudioTitle(generated.title);
      setStudioBody(generated.body);
      setStudioFeedback(
        'تم توليد المسودة عبر محرك DROE. راجع النص وعدّله قبل الحفظ أو الاعتماد.'
      );
    } catch (error) {
      const msg =
        (error as { messageAr?: string })?.messageAr ||
        (error instanceof Error ? error.message : 'تعذر توليد المسودة من المحرك.');
      setStudioFeedback(msg);
    } finally {
      setIsStudioGenerating(false);
    }
  };

  const handleTestMediaGeneration = async () => {
    const prompt = mediaPrompt.trim();
    if (prompt.length < 3) {
      setMediaCheckMessage('أدخل وصفاً من 3 أحرف على الأقل لاختبار توليد الوسائط.');
      return;
    }
    setMediaCheckMessage(null);
    setMediaOutput(null);
    setIsMediaBusy(true);
    try {
      const output = await onGenerateMediaAsset(mediaKind, prompt);
      setMediaOutput(output);
      setMediaCheckMessage(`تم توليد الوسائط عبر (${output.providerLabel}).`);
    } catch (error) {
      const msg =
        (error as { messageAr?: string })?.messageAr ||
        (error instanceof Error ? error.message : 'تعذر توليد الوسائط.');
      setMediaCheckMessage(msg);
    } finally {
      setIsMediaBusy(false);
    }
  };

  const handleExportJson = () => {
    const envelope = buildDroeBackupEnvelope({
      conversations,
      continuityProjects: projects,
      longTermMemories: memories,
      creatorStudioItems: studioItems,
    });
    const blob = new Blob([JSON.stringify(envelope, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `droe-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setBackupNotice('تم تصدير النسخة الاحتياطية الكاملة بصيغة JSON.');
  };

  const handleBackupFileSelect = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBackupNotice(null);
    try {
      const text = await file.text();
      const validation = validateDroeBackupJson(text);
      setBackupValidation(validation);
    } catch {
      setBackupValidation({
        ok: false,
        errorMessage: 'تعذر قراءة ملف النسخة الاحتياطية.',
        envelope: null,
        summary: null,
      });
    }
  };

  const handleConfirmRestore = () => {
    if (!backupValidation?.ok || !backupValidation.envelope) return;
    const res = onRestoreBackup(backupValidation.envelope);
    if (!res.ok) {
      setBackupNotice(res.errorMessage ?? 'تعذر استعادة النسخة الاحتياطية.');
      return;
    }
    setBackupNotice('تمت استعادة البيانات والتحقق منها بنجاح.');
    setBackupValidation(null);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={UI_COPY.settingsTitle}
      className="fixed inset-0 z-40 flex items-end justify-center p-0 sm:items-center sm:p-4"
    >
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 bg-slate-950/55 backdrop-blur-xs"
      />

      <div className="relative z-50 flex max-h-[90dvh] w-full max-w-2xl flex-col rounded-t-2xl border border-slate-200 bg-white text-slate-900 dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100 sm:rounded-2xl">
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 px-5 dark:border-white/[0.08]">
          <h2 className="text-base font-semibold">{UI_COPY.settingsTitle}</h2>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] rounded-lg px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:text-slate-400 dark:hover:bg-white/[0.07] dark:hover:text-slate-100"
          >
            {UI_COPY.close}
          </button>
        </div>

        {/* Navigation Tabs */}
        <div
          role="tablist"
          aria-label="أقسام الإعدادات والأدوات"
          className="flex shrink-0 flex-wrap gap-1.5 border-b border-slate-200 px-4 py-2.5 dark:border-white/[0.08]"
        >
          {[
            { id: 'general' as const, label: 'عام والمحرك' },
            {
              id: 'memory' as const,
              label:
                pendingMemories.length > 0
                  ? `الذاكرة (${pendingMemories.length} بانتظارك)`
                  : 'الذاكرة الطويلة',
            },
            { id: 'studio-agent' as const, label: 'الوكيل والأستوديو' },
            { id: 'backup' as const, label: 'النسخ الاحتياطي' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`min-h-[36px] rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === tab.id
                  ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                  : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.08]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="droe-scroll flex-1 space-y-6 overflow-y-auto p-5">
          {activeTab === 'general' && (
            <>
              <section aria-labelledby="settings-appearance-heading">
                <h3
                  id="settings-appearance-heading"
                  className="text-sm font-semibold text-slate-900 dark:text-slate-100"
                >
                  {UI_COPY.appearanceSectionTitle}
                </h3>
                <div className="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-slate-100 p-1.5 dark:bg-white/[0.04]">
                  <button
                    type="button"
                    onClick={() => onChangeTheme('dark')}
                    className={`min-h-[42px] rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                      theme === 'dark'
                        ? 'bg-slate-900 text-white dark:bg-indigo-500'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                    }`}
                  >
                    {UI_COPY.darkModeLabel}
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeTheme('light')}
                    className={`min-h-[42px] rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                      theme === 'light'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                    }`}
                  >
                    {UI_COPY.lightModeLabel}
                  </button>
                </div>
              </section>

              <section
                id="droe-settings-engine"
                className="scroll-mt-4 border-t border-slate-200 pt-5 dark:border-white/[0.08]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    حالة محرك الذكاء الاصطناعي
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      void onRefreshEngineHealth();
                    }}
                    className="min-h-[32px] rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200"
                  >
                    تحديث الحالة
                  </button>
                </div>
                <div className="mt-3 space-y-2.5 text-xs">
                  <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 dark:border-white/[0.07] dark:bg-white/[0.02]">
                    <p className="font-medium text-slate-800 dark:text-slate-200">
                      حالة الاتصال:{' '}
                      {engineStatus === 'connected'
                        ? 'متصل وجاهز للبث المباشر'
                        : engineStatus === 'connecting'
                          ? 'جارٍ الفحص...'
                          : engineStatus === 'error'
                            ? 'تعذر الوصول إلى نقطة الفحص'
                            : 'غير متصل (لم يُضبط مزود نشط على الخادم)'}
                    </p>
                    <p className="mt-1 text-slate-600 dark:text-slate-400">
                      المزود النشط: {getProviderLabelAr(activeDisplayProviderId)} · النموذج:{' '}
                      {activeDisplayModelId || 'غير محدد'}
                    </p>
                    {configuredModels.length > 0 ? (
                      <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        <label
                          htmlFor="droe-model-select"
                          className="text-[11px] font-medium text-slate-700 dark:text-slate-300"
                        >
                          النموذج الفعّال:
                        </label>
                        <select
                          id="droe-model-select"
                          value={activeDisplayModelId || configuredModels[0].id}
                          onChange={(e) => {
                            const model = configuredModels.find(
                              (m) => m.id === e.target.value
                            );
                            if (model) {
                              onSelectModel(model.providerId, model.id);
                            }
                          }}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-white/10 dark:bg-[#0b0f19]"
                        >
                          {configuredModels.map((m) => (
                            <option key={`${m.providerId}:${m.id}`} value={m.id}>
                              {m.name} ({getProviderLabelAr(m.providerId)})
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : (
                      <p className="mt-2 rounded-lg border border-amber-200/80 bg-amber-50/70 px-2.5 py-1.5 text-[11px] text-amber-800 dark:border-amber-400/25 dark:bg-amber-500/10 dark:text-amber-200">
                        لا توجد نماذج مهيأة للاستخدام حالياً. تُخفى النماذج غير المهيأة من قائمة الاختيار، وتظهر تلقائياً فور ضبطها على الخادم ({configuredProviders.length} مزود جاهز).
                      </p>
                    )}
                    <p className="mt-2 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                      تُضبط مفاتيح الاتصال وإعدادات المزود عبر متغيرات بيئة الخادم فقط: لـ Gemini (
                      <code dir="ltr">GEMINI_API_KEY</code> أو{' '}
                      <code dir="ltr">DROE_GEMINI_API_KEY</code> و{' '}
                      <code dir="ltr">DROE_GEMINI_MODEL</code>)، ولنماذج Open-Weight (
                      <code dir="ltr">DROE_OPEN_WEIGHT_ENDPOINT</code> و{' '}
                      <code dir="ltr">DROE_OPEN_WEIGHT_MODEL</code> و{' '}
                      <code dir="ltr">DROE_OPEN_WEIGHT_API_KEY</code>) دون حفظ أي مفاتيح في المتصفح أو التطبيق.
                    </p>
                  </div>
                </div>
              </section>

              <section
                id="droe-settings-media"
                className="scroll-mt-4 border-t border-slate-200 pt-5 dark:border-white/[0.08]"
              >
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  الصوت والوسائط والمزامنة
                </h3>
                <div className="mt-3 space-y-2.5 text-xs">
                  <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 dark:border-white/[0.07] dark:bg-white/[0.02]">
                    <p className="font-medium text-slate-800 dark:text-slate-200">
                      حالة التخزين والمزامنة:{' '}
                      {(serverSyncStatus?.mode ?? localSyncFallback.mode) === 'local-only'
                        ? 'تخزين محلي مع نسخ احتياطي JSON'
                        : (serverSyncStatus?.provider ?? localSyncFallback.providerName)}
                    </p>
                    <p className="mt-1 text-slate-600 dark:text-slate-400">
                      {serverSyncStatus?.noteAr ?? localSyncFallback.noteAr}
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 dark:border-white/[0.07] dark:bg-white/[0.02]">
                    <p className="font-medium text-slate-800 dark:text-slate-200">
                      قدرات الصوت في هذه البيئة: الإملاء (
                      {voiceCaps.supportsSpeechToText ? 'متاح' : 'غير مدعوم'}) · النطق (
                      {voiceCaps.supportsTextToSpeech ? 'متاح' : 'غير مدعوم'})
                    </p>
                    {mediaCapabilities.length > 0 && (
                      <ul className="mt-2 space-y-1 text-[11px] text-slate-600 dark:text-slate-400">
                        {mediaCapabilities.map((cap) => (
                          <li key={cap.kind}>
                            {cap.kind === 'image'
                              ? 'الصور'
                              : cap.kind === 'audio'
                                ? 'الصوتيات'
                                : 'الفيديو'}
                            : {cap.configured ? `مهيأ (${cap.modelId})` : 'غير مضبوط على الخادم'}
                          </li>
                        ))}
                      </ul>
                    )}
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      <select
                        value={mediaKind}
                        onChange={(e) =>
                          setMediaKind(e.target.value as MediaAssetKindPayload)
                        }
                        className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs dark:border-white/10 dark:bg-[#0b0f19]"
                      >
                        <option value="image">صورة</option>
                        <option value="audio">صوت</option>
                        <option value="video">فيديو</option>
                      </select>
                      <input
                        type="text"
                        value={mediaPrompt}
                        onChange={(e) => setMediaPrompt(e.target.value)}
                        placeholder="وصف اختبار توليد الوسائط..."
                        className="min-w-[180px] flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-white/10 dark:bg-[#0b0f19]"
                      />
                      <button
                        type="button"
                        disabled={isMediaBusy}
                        onClick={() => {
                          void handleTestMediaGeneration();
                        }}
                        className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200"
                      >
                        {isMediaBusy ? 'جارٍ الاختبار...' : 'اختبار توليد الوسائط'}
                      </button>
                    </div>
                    {mediaCheckMessage && (
                      <p className="mt-2 text-slate-600 dark:text-slate-300">
                        {mediaCheckMessage}
                      </p>
                    )}
                    {mediaOutput && mediaOutput.kind === 'image' && (mediaOutput.dataUrl || mediaOutput.url) && (
                      <img
                        src={mediaOutput.dataUrl ?? mediaOutput.url}
                        alt="مخرج اختبار الوسائط"
                        className="mt-2 max-h-48 rounded-lg border border-slate-200 object-contain dark:border-white/10"
                      />
                    )}
                    {mediaOutput && mediaOutput.kind === 'audio' && (mediaOutput.dataUrl || mediaOutput.url) && (
                      <audio
                        controls
                        src={mediaOutput.dataUrl ?? mediaOutput.url}
                        className="mt-2 w-full"
                      />
                    )}
                    {mediaOutput && mediaOutput.kind === 'video' && mediaOutput.url && (
                      <a
                        href={mediaOutput.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-2 inline-block text-indigo-600 underline dark:text-indigo-300"
                      >
                        فتح مخرج الفيديو المولّد
                      </a>
                    )}
                  </div>
                </div>
              </section>

              <section
                aria-labelledby="settings-modules-heading"
                className="border-t border-slate-200 pt-5 dark:border-white/[0.08]"
              >
                <h3
                  id="settings-modules-heading"
                  className="text-sm font-semibold text-slate-900 dark:text-slate-100"
                >
                  حالة وحدات DROE الفعلية
                </h3>
                <ul className="mt-3 divide-y divide-slate-200 rounded-xl border border-slate-200 dark:divide-white/[0.07] dark:border-white/[0.07]">
                  {DROE_MODULE_REGISTRY.map((mod) => (
                    <li key={mod.id} className="p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
                          {mod.nameAr}
                        </span>
                        <span className="text-xs text-slate-500 dark:text-slate-400">
                          {getLiveModuleStatusLabel(mod, {
                            engineHealth,
                            mediaCapabilities,
                            supportsSpeechToText: voiceCaps.supportsSpeechToText,
                            supportsTextToSpeech: voiceCaps.supportsTextToSpeech,
                          })}
                          {mod.requiresUserConsent ? ` · ${UI_COPY.moduleConsentRequired}` : ''}
                        </span>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                        {mod.summaryAr}
                      </p>
                    </li>
                  ))}
                </ul>
              </section>
            </>
          )}

          {activeTab === 'memory' && (
            <div className="space-y-5">
              {memoryFeedback && (
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/90 px-3.5 py-2.5 text-xs text-indigo-900 dark:border-indigo-400/30 dark:bg-[#151e32] dark:text-indigo-100">
                  {memoryFeedback}
                </div>
              )}

              {/* Consent Queue */}
              <section>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  مقترحات بانتظار موافقتك ({pendingMemories.length})
                </h3>
                {pendingMemories.length === 0 ? (
                  <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                    لا توجد عناصر ذاكرة معلقة حالياً. لن يُحفظ أي تفضيل من المحادثات تلقائياً دون موافقتك.
                  </p>
                ) : (
                  <ul className="mt-2.5 space-y-2.5">
                    {pendingMemories.map((cand) => (
                      <li
                        key={cand.id}
                        className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3 text-xs dark:border-indigo-400/30 dark:bg-indigo-500/10"
                      >
                        <p className="font-medium text-slate-900 dark:text-slate-100">
                          {cand.content}
                        </p>
                        <p className="mt-1 text-slate-600 dark:text-slate-300">
                          {cand.reason}
                        </p>
                        <div className="mt-2.5 flex gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              const res = onApproveMemory(cand.id);
                              setMemoryFeedback(
                                res.ok
                                  ? 'تمت الموافقة وحفظ العنصر في الذاكرة.'
                                  : res.errorMessage ?? 'تعذر الاعتماد.'
                              );
                            }}
                            className="min-h-[34px] rounded-lg bg-indigo-600 px-3 py-1 font-medium text-white hover:bg-indigo-500"
                          >
                            موافقة وحفظ
                          </button>
                          <button
                            type="button"
                            onClick={() => onRejectMemory(cand.id)}
                            className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-3 py-1 font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200"
                          >
                            رفض
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {/* Add Memory Form */}
              <form
                onSubmit={handleAddMemorySubmit}
                className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 dark:border-white/10 dark:bg-white/[0.03]"
              >
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  إضافة عنصر ذاكرة معتمد
                </h3>
                <input
                  type="text"
                  required
                  value={memoryContent}
                  onChange={(e) => setMemoryContent(e.target.value)}
                  placeholder="مثال: أفضّل الردود التقنية المختصرة بالعربية..."
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
                />
                <div className="grid gap-2 sm:grid-cols-2">
                  <select
                    value={memoryCategory}
                    onChange={(e) => setMemoryCategory(e.target.value as MemoryCategory)}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-white/10 dark:bg-[#0b0f19]"
                  >
                    <option value="preference">تفضيل شخصي</option>
                    <option value="project_fact">حقيقة مشروع</option>
                    <option value="workflow">أسلوب عمل</option>
                    <option value="general">عام</option>
                  </select>
                  <select
                    value={memoryScope}
                    onChange={(e) => setMemoryScope(e.target.value)}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-white/10 dark:bg-[#0b0f19]"
                  >
                    <option value="global">نطاق عام (كل المحادثات)</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        مشروع محدد: {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="submit"
                  className="min-h-[36px] rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
                >
                  حفظ في الذاكرة المعتمدة
                </button>
              </form>

              {/* Approved Memories List */}
              <section>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  الذاكرة المحفوظة ({memories.length})
                </h3>
                {memories.length === 0 ? (
                  <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                    لا توجد عناصر ذاكرة معتمدة بعد.
                  </p>
                ) : (
                  <ul className="mt-2.5 space-y-2">
                    {memories.map((mem) => (
                      <li
                        key={mem.id}
                        className="rounded-xl border border-slate-200 bg-white p-3 text-xs dark:border-white/10 dark:bg-white/[0.02]"
                      >
                        {editingMemoryId === mem.id ? (
                          <div className="space-y-2">
                            <input
                              type="text"
                              value={editingMemoryText}
                              onChange={(e) => setEditingMemoryText(e.target.value)}
                              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-white/10 dark:bg-[#0b0f19]"
                            />
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => handleSaveMemoryEdit(mem.id)}
                                className="rounded-lg bg-indigo-600 px-3 py-1 text-white"
                              >
                                حفظ
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingMemoryId(null)}
                                className="rounded-lg border border-slate-200 px-3 py-1 dark:border-white/10"
                              >
                                إلغاء
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <p className="text-slate-800 dark:text-slate-100">{mem.content}</p>
                            <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                              <span>
                                {mem.projectId === 'global' ? 'عام' : 'مقيد بمشروع'} ·{' '}
                                {MEMORY_CATEGORY_LABEL[mem.category] ?? mem.category}
                              </span>
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingMemoryId(mem.id);
                                    setEditingMemoryText(mem.content);
                                  }}
                                  className="text-indigo-600 hover:underline dark:text-indigo-300"
                                >
                                  تعديل
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onDeleteMemory(mem.id)}
                                  className="text-rose-600 hover:underline dark:text-rose-300"
                                >
                                  حذف
                                </button>
                              </div>
                            </div>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          )}

          {activeTab === 'studio-agent' && (
            <div className="space-y-6">
              {/* Task Agent Section */}
              <section
                id="droe-settings-agent"
                className="scroll-mt-4 space-y-3 rounded-xl border border-slate-200 bg-slate-50/80 p-4 dark:border-white/10 dark:bg-white/[0.03]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    وكيل المهام (ببوابة موافقة إجبارية)
                  </h3>
                  <span className="rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-medium text-indigo-800 dark:border-indigo-400/30 dark:bg-indigo-500/10 dark:text-indigo-200">
                    النطاق المعزول: {agentScope.mode === 'developer' ? 'محادثة المطور' : 'محادثة عادية'}
                  </span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  الخطط والموافقات وسجل التدقيق معزولة تماماً لكل محادثة ووضع، ولا يُسمح بالتنفيذ الشامل أو استخدام رمز موحد لتجاوز موافقات الخطوات.
                </p>

                <form onSubmit={handleCreateAgentPlan} className="space-y-2.5">
                  <input
                    type="text"
                    required
                    value={agentGoal}
                    onChange={(e) => setAgentGoal(e.target.value)}
                    placeholder="أدخل هدف المهمة (مثال: تجهيز خطة إطلاق النسخة التجريبية)..."
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
                  />
                  <div className="flex flex-wrap gap-2">
                    <select
                      value={agentProjectId}
                      onChange={(e) => setAgentProjectId(e.target.value)}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-white/10 dark:bg-[#0b0f19]"
                    >
                      <option value="">بدون مشروع محدد</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="submit"
                      disabled={isAgentBusy || agentGoal.trim().length < 3}
                      className="min-h-[36px] rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                    >
                      توليد خطة
                    </button>
                  </div>
                </form>

                {agentStatusMsg && (
                  <p className="rounded-lg border border-indigo-200 bg-white px-3 py-2 text-xs text-slate-800 dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-200">
                    {agentStatusMsg}
                  </p>
                )}

                {activePlan && (
                  <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3 text-xs dark:border-white/10 dark:bg-[#0b0f19]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">
                        الخطة ({activePlan.planId}) — {AGENT_PLAN_STATUS_LABEL[activePlan.status] ?? activePlan.status}
                      </p>
                      {activePlan.status !== 'executed' && activePlan.status !== 'cancelled' && (
                        <button
                          type="button"
                          disabled={isAgentBusy}
                          onClick={() => {
                            void handleCancelCurrentPlan();
                          }}
                          className="min-h-[30px] rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50 dark:border-rose-400/30 dark:bg-rose-500/10 dark:text-rose-200"
                        >
                          إلغاء الخطة بالكامل
                        </button>
                      )}
                    </div>

                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      موافقة خطوة واحدة مرتبطة بها فقط برمز آمن لمرة واحدة، ولا تُجيز بقية الخطوات تلقائياً.
                    </p>

                    <ol className="space-y-2.5">
                      {activePlan.steps.map((s) => {
                        const riskMeta = AGENT_RISK_META[s.riskLevel];
                        const isActionable =
                          activePlan.status !== 'cancelled' &&
                          (s.status === 'pending' || s.status === 'awaiting_approval');
                        const hasStepToken = Boolean(stepTokens[s.stepId]);
                        const needsExtra = s.riskLevel === 'sensitive';
                        const extraOk = extraConfirmedSteps[s.stepId] === true;

                        return (
                          <li
                            key={s.stepId}
                            className="space-y-2 rounded-lg border border-slate-200 p-2.5 dark:border-white/10"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-slate-900 dark:text-slate-100">
                                {s.stepNumber}. {s.title}
                              </span>
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                                <span
                                  className={`rounded-md border px-2 py-0.5 font-medium ${riskMeta.className}`}
                                >
                                  {riskMeta.label}
                                </span>
                                <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-slate-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300">
                                  {AGENT_STEP_STATUS_LABEL[s.status] ?? s.status}
                                </span>
                              </div>
                            </div>

                            <p className="text-slate-700 dark:text-slate-300">{s.description}</p>
                            <p className="rounded-md bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600 dark:bg-white/[0.03] dark:text-slate-300">
                              <span className="font-medium text-slate-800 dark:text-slate-100">
                                النتيجة المتوقعة:
                              </span>{' '}
                              {s.expectedOutcome}
                            </p>

                            {s.isDeviceActionStub && (
                              <p className="text-[11px] text-amber-700 dark:text-amber-300">
                                واجهة Android مستقبلية فقط — لن يُنفذ أي أمر فعلي على الهاتف حالياً.
                              </p>
                            )}

                            {isActionable && s.riskLevel !== 'prohibited' && (
                              <div className="space-y-2 pt-1">
                                {s.riskLevel !== 'safe' && !hasStepToken && (
                                  <div
                                    role="status"
                                    className="space-y-2 rounded-lg border border-amber-200 bg-amber-50/80 px-2.5 py-2 text-[11px] text-amber-900 dark:border-amber-400/30 dark:bg-amber-500/10 dark:text-amber-200"
                                  >
                                    <p>
                                      فُقد رمز الموافقة المؤقت لهذه الخطوة (مثلاً بعد تحديث الصفحة). لا يمكن تنفيذها تلقائياً؛ اضغط «إعادة طلب الموافقة» لإبطال الرمز السابق وإصدار رمز جديد لمرة واحدة، ثم راجع الخطوة ووافق بنفسك.
                                    </p>
                                    <button
                                      type="button"
                                      disabled={isAgentBusy}
                                      onClick={() => {
                                        void handleReissueStepToken(s);
                                      }}
                                      className="min-h-[30px] rounded-lg border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-400/40 dark:bg-[#0b0f19] dark:text-amber-100 dark:hover:bg-amber-500/20"
                                    >
                                      إعادة طلب الموافقة
                                    </button>
                                  </div>
                                )}

                                {needsExtra && hasStepToken && (
                                  <label className="flex items-center gap-2 text-[11px] text-orange-800 dark:text-orange-200">
                                    <input
                                      type="checkbox"
                                      checked={extraOk}
                                      onChange={(e) =>
                                        setExtraConfirmedSteps((prev) => ({
                                          ...prev,
                                          [s.stepId]: e.target.checked,
                                        }))
                                      }
                                    />
                                    <span>أؤكد صراحة رغبتي في تنفيذ هذه العملية الحساسة.</span>
                                  </label>
                                )}

                                <div className="flex flex-wrap gap-2">
                                  <button
                                    type="button"
                                    disabled={
                                      isAgentBusy ||
                                      (s.riskLevel !== 'safe' && !hasStepToken) ||
                                      (needsExtra && !extraOk)
                                    }
                                    onClick={() => {
                                      void handleRunAgentStep(s);
                                    }}
                                    className="min-h-[32px] rounded-lg bg-indigo-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                                  >
                                    {s.riskLevel === 'safe'
                                      ? 'تنفيذ مباشر (آمن)'
                                      : s.riskLevel === 'sensitive'
                                        ? 'تأكيد إضافي وتنفيذ الخطوة'
                                        : 'موافقة وتنفيذ الخطوة'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isAgentBusy}
                                    onClick={() => {
                                      void handleRejectSingleStep(s);
                                    }}
                                    className="min-h-[32px] rounded-lg border border-slate-200 px-3 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:text-slate-300"
                                  >
                                    رفض هذه الخطوة
                                  </button>
                                </div>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ol>

                  </div>
                )}

                {agentLogs.length > 0 && (
                  <div className="space-y-1.5 text-xs">
                    <p className="font-medium text-slate-700 dark:text-slate-300">
                      سجل تدقيق الوكيل (دون تخزين رموز أو أسرار):
                    </p>
                    {agentLogs.slice(0, 8).map((log) => (
                      <div
                        key={log.id}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-white/10 dark:bg-[#0b0f19]"
                      >
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                          <span className="font-semibold text-slate-800 dark:text-slate-100">
                            [{AGENT_STATUS_LABEL[log.status] ?? log.status}]
                          </span>
                          <span
                            className={`rounded-md border px-1.5 py-0.5 ${AGENT_RISK_META[log.riskLevel]?.className ?? ''}`}
                          >
                            {AGENT_RISK_META[log.riskLevel]?.label ?? log.riskLevel}
                          </span>
                          <span className="rounded-md border border-slate-200 px-1.5 py-0.5 text-slate-600 dark:border-white/10 dark:text-slate-300">
                            القرار: {AGENT_DECISION_LABEL[log.userDecision] ?? log.userDecision}
                          </span>
                        </div>
                        <p className="mt-1 font-medium text-slate-800 dark:text-slate-100">
                          {log.goal} — {log.message}
                        </p>
                        {log.expectedOutcome && (
                          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                            النتيجة المتوقعة: {log.expectedOutcome}
                          </p>
                        )}
                        {log.outputs.length > 0 && (
                          <ul className="mt-1 space-y-0.5 text-[11px] text-slate-600 dark:text-slate-400">
                            {log.outputs.map((line, i) => (
                              <li key={i}>{line}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Creator Studio Section */}
              <section
                id="droe-settings-studio"
                className="scroll-mt-4 space-y-3 rounded-xl border border-slate-200 bg-slate-50/80 p-4 dark:border-white/10 dark:bg-white/[0.03]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    استوديو صُنّاع المحتوى
                  </h3>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    محلي بالكامل — النشر يتطلب اعتماداً بشرياً ونسخاً يدوياً
                  </span>
                </div>

                <form onSubmit={handleCreateStudioSubmit} className="space-y-2.5">
                  <div className="grid gap-2 sm:grid-cols-3">
                    <input
                      type="text"
                      required
                      value={studioTitle}
                      onChange={(e) => setStudioTitle(e.target.value)}
                      placeholder="عنوان الفكرة أو الموضوع للتوليد..."
                      className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs sm:col-span-2 dark:border-white/10 dark:bg-[#0b0f19]"
                    />
                    <select
                      value={studioFormat}
                      onChange={(e) =>
                        setStudioFormat(e.target.value as StudioContentFormat)
                      }
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-white/10 dark:bg-[#0b0f19]"
                    >
                      <option value="article">مقال</option>
                      <option value="post">منشور</option>
                      <option value="script">سيناريو / سكريبت</option>
                    </select>
                  </div>
                  <textarea
                    rows={3}
                    value={studioBody}
                    onChange={(e) => setStudioBody(e.target.value)}
                    placeholder="النص الأولي للمسودة أو ولّده بمحرك DROE..."
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-white/10 dark:bg-[#0b0f19]"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={isStudioGenerating || studioTitle.trim().length < 3}
                      onClick={() => {
                        void handleGenerateStudioWithEngine();
                      }}
                      className="min-h-[36px] rounded-lg border border-indigo-200 bg-white px-3.5 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-50 disabled:opacity-50 dark:border-indigo-400/30 dark:bg-[#0b0f19] dark:text-indigo-200"
                    >
                      {isStudioGenerating
                        ? 'جارٍ التوليد بمحرك DROE...'
                        : 'توليد المسودة بمحرك DROE'}
                    </button>
                    <button
                      type="submit"
                      className="min-h-[36px] rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
                    >
                      حفظ مسودة جديدة
                    </button>
                  </div>
                </form>

                {studioFeedback && (
                  <p className="text-xs text-indigo-700 dark:text-indigo-300">
                    {studioFeedback}
                  </p>
                )}

                {studioItems.length > 0 && (
                  <ul className="space-y-2 text-xs">
                    {studioItems.map((item) => {
                      const nextStage = STAGE_NEXT[item.stage];
                      return (
                        <li
                          key={item.id}
                          className="rounded-xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-[#0b0f19]"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold">{item.title}</span>
                            <span className="text-[11px] text-slate-500">
                              {STUDIO_FORMAT_LABEL[item.format] ?? item.format} · {STAGE_LABEL[item.stage]}
                            </span>
                          </div>
                          {item.body && (
                            <p className="mt-1 whitespace-pre-wrap text-slate-600 dark:text-slate-300">
                              {item.body}
                            </p>
                          )}
                          <div className="mt-2 flex flex-wrap gap-2">
                            {nextStage && (
                              <button
                                type="button"
                                onClick={() =>
                                  onAdvanceStudioStage(item.id, nextStage)
                                }
                                className="rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white"
                              >
                                نقل إلى: {STAGE_LABEL[nextStage]}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                const text = [item.title, item.body]
                                  .filter(Boolean)
                                  .join('\n\n');
                                void copyTextWithFallback(text).then((copied) => {
                                  setStudioFeedback(
                                    copied
                                      ? 'تم نسخ المسودة إلى الحافظة للمراجعة أو النشر اليدوي.'
                                      : 'تعذر نسخ المسودة تلقائياً بسبب قيود المتصفح أو الإذن؛ يرجى تحديد النص ونسخه يدوياً.'
                                  );
                                });
                              }}
                              className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:text-slate-300"
                            >
                              نسخ للنشر اليدوي
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteStudioItem(item.id)}
                              className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] text-rose-600 dark:border-white/10 dark:text-rose-300"
                            >
                              حذف
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </div>
          )}

          {activeTab === 'backup' && (
            <div className="space-y-5 text-xs">
              {backupNotice && (
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/90 px-3.5 py-2.5 text-indigo-900 dark:border-indigo-400/30 dark:bg-[#151e32] dark:text-indigo-100">
                  {backupNotice}
                </div>
              )}

              <section className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 dark:border-white/10 dark:bg-white/[0.03]">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  تصدير نسخة احتياطية كاملة (JSON)
                </h3>
                <p className="mt-1 text-slate-600 dark:text-slate-400">
                  يشمل التصدير: المحادثات ({conversations.length})، مشاريع Continuity (
                  {projects.length})، عناصر الذاكرة ({memories.length})، ومسودات الاستوديو (
                  {studioItems.length}).
                </p>
                <button
                  type="button"
                  onClick={handleExportJson}
                  className="mt-3 min-h-[38px] rounded-xl bg-indigo-600 px-4 py-2 font-medium text-white hover:bg-indigo-500"
                >
                  تصدير ملف النسخة الاحتياطية
                </button>
              </section>

              <section className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 dark:border-white/10 dark:bg-white/[0.03]">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  استيراد نسخة احتياطية واستعادتها
                </h3>
                <p className="mt-1 text-slate-600 dark:text-slate-400">
                  يُفحص الملف أولاً وتُعرض محتوياته قبل استبدال أي بيانات حالية.
                </p>
                <input
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => {
                    void handleBackupFileSelect(e);
                  }}
                  className="mt-3 block w-full text-xs text-slate-600 file:ml-3 file:rounded-lg file:border file:border-slate-200 file:bg-white file:px-3 file:py-1.5 file:text-xs file:font-medium dark:text-slate-300 dark:file:border-white/10 dark:file:bg-[#0b0f19] dark:file:text-slate-200"
                />

                {backupValidation && !backupValidation.ok && (
                  <p role="alert" className="mt-3 text-rose-600 dark:text-rose-300">
                    {backupValidation.errorMessage}
                  </p>
                )}

                {backupValidation?.ok && backupValidation.summary && (
                  <div className="mt-3 space-y-2.5 rounded-xl border border-indigo-200 bg-white p-3 dark:border-indigo-400/30 dark:bg-[#0b0f19]">
                    <p className="font-semibold text-slate-900 dark:text-slate-100">
                      ملف النسخة الاحتياطية سليم:
                    </p>
                    <p className="text-slate-600 dark:text-slate-300">
                      المحادثات: {backupValidation.summary.conversationsCount} · المشاريع:{' '}
                      {backupValidation.summary.projectsCount} · الذاكرة:{' '}
                      {backupValidation.summary.memoriesCount} · الاستوديو:{' '}
                      {backupValidation.summary.studioCount}
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={handleConfirmRestore}
                        className="min-h-[36px] rounded-lg bg-indigo-600 px-4 py-1.5 font-medium text-white hover:bg-indigo-500"
                      >
                        تأكيد الاستبدال والاستعادة
                      </button>
                      <button
                        type="button"
                        onClick={() => setBackupValidation(null)}
                        className="min-h-[36px] rounded-lg border border-slate-200 px-3 py-1.5 dark:border-white/10"
                      >
                        إلغاء
                      </button>
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
