import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { AppTheme } from '../../config/appConfig';
import type {
  DevAgentsPayload,
  DevContinuityPayload,
  DevControlClient,
  DevDiagnosticsResult,
  DevEngineDetailsPayload,
  DevFeatureItem,
  DevOverviewPayload,
  DevSettingsPayload,
  DevStoragePayload,
  DevErrorLogItem,
  DevAuditEventItem,
  DevRequestLogItem,
} from '../../core/dev/devControlClient';
import type { MediaCapabilityStatusPayload } from '../../core/engine/AIEnginePort';
import { EngineClientError } from '../../core/engine/HttpEngineAdapter';
import type { ContinuityProject } from '../../types/continuity';
import type { LongTermMemoryEntry, PendingMemoryCandidate } from '../../types/memory';
import type { CreatorStudioItem } from '../../types/studio';

export type DeveloperSectionId =
  | 'overview'
  | 'engine'
  | 'features'
  | 'agents-memory'
  | 'studio-media'
  | 'storage-db'
  | 'logs'
  | 'diagnostics'
  | 'settings'
  | 'continuity';

interface DeveloperControlCenterProps {
  client: DevControlClient;
  localSnapshot: {
    theme: AppTheme;
    conversationsCount: number;
    projects: ContinuityProject[];
    linkedProjectName: string | null;
    memories: LongTermMemoryEntry[];
    pendingMemories: PendingMemoryCandidate[];
    studioItems: CreatorStudioItem[];
  };
  onCloseToChat: () => void;
  onOpenBackupTab: () => void;
  onRefreshEngineHealth: () => Promise<unknown>;
  controlledSection?: DeveloperSectionId;
  onControlledSectionChange?: (section: DeveloperSectionId) => void;
  hideSectionNav?: boolean;
}

const SECTIONS: Array<{ id: DeveloperSectionId; label: string }> = [
  { id: 'overview', label: '1. نظرة عامة' },
  { id: 'engine', label: '2. محرك الذكاء الاصطناعي' },
  { id: 'features', label: '3. الميزات والأدوات' },
  { id: 'agents-memory', label: '4. الوكلاء والذاكرة' },
  { id: 'studio-media', label: '5. الاستوديو والوسائط' },
  { id: 'storage-db', label: '6. الملفات وقاعدة البيانات' },
  { id: 'logs', label: '7. السجلات والأخطاء' },
  { id: 'diagnostics', label: '8. الاختبارات والتشخيص' },
  { id: 'settings', label: '9. إعدادات المطور' },
  { id: 'continuity', label: '10. سجل التطوير والاستمرارية' },
];

function formatDateTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString('ar-EG', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      day: '2-digit',
      month: '2-digit',
    });
  } catch {
    return String(ts);
  }
}

function formatDurationMs(ms: number): string {
  const sec = Math.floor(ms / 1000);
  const mins = Math.floor(sec / 60);
  const hrs = Math.floor(mins / 60);
  if (hrs > 0) return `${hrs}س ${mins % 60}د`;
  if (mins > 0) return `${mins}د ${sec % 60}ث`;
  return `${sec}ث`;
}

export function DeveloperControlCenter({
  client,
  localSnapshot,
  onCloseToChat,
  onOpenBackupTab,
  onRefreshEngineHealth,
  controlledSection,
  onControlledSectionChange,
  hideSectionNav = false,
}: DeveloperControlCenterProps) {
  const [internalSection, setInternalSection] =
    useState<DeveloperSectionId>(controlledSection ?? 'overview');
  const activeSection = controlledSection ?? internalSection;
  const setActiveSection = (next: DeveloperSectionId) => {
    setInternalSection(next);
    onControlledSectionChange?.(next);
  };
  const [isLoading, setIsLoading] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'info' | 'error'; text: string } | null>(
    null
  );

  // Per-section real server payloads
  const [overview, setOverview] = useState<DevOverviewPayload | null>(null);
  const [engineData, setEngineData] = useState<DevEngineDetailsPayload | null>(null);
  const [features, setFeatures] = useState<DevFeatureItem[]>([]);
  const [agentsData, setAgentsData] = useState<DevAgentsPayload | null>(null);
  const [mediaData, setMediaData] = useState<{
    capabilities: MediaCapabilityStatusPayload[];
    errors: DevErrorLogItem[];
    requests: DevRequestLogItem[];
  } | null>(null);
  const [storageData, setStorageData] = useState<DevStoragePayload | null>(null);
  const [logsData, setLogsData] = useState<{
    requests: DevRequestLogItem[];
    errors: DevErrorLogItem[];
    events: DevAuditEventItem[];
  } | null>(null);
  const [settingsData, setSettingsData] = useState<DevSettingsPayload | null>(null);
  const [continuityData, setContinuityData] = useState<DevContinuityPayload | null>(null);

  // Interactive controls state
  const [engineTestResult, setEngineTestResult] = useState<{
    ok: boolean;
    latencyMs: number;
    messageAr: string;
    preview?: string;
  } | null>(null);
  const [overrideProviderId, setOverrideProviderId] = useState('');
  const [overrideModelId, setOverrideModelId] = useState('');
  const [confirmEngineOverride, setConfirmEngineOverride] = useState(false);

  const [featureTestMap, setFeatureTestMap] = useState<
    Record<string, { passed: boolean; latencyMs: number; detailAr: string }>
  >({});

  const [mediaTestResult, setMediaTestResult] = useState<{
    ok: boolean;
    kind: string;
    latencyMs: number;
    messageAr: string;
  } | null>(null);

  const [logCategoryFilter, setLogCategoryFilter] = useState('all');
  const [logSearchFilter, setLogSearchFilter] = useState('');
  const [confirmClearLogs, setConfirmClearLogs] = useState(false);

  const [diagBusy, setDiagBusy] = useState<string | null>(null);
  const [diagResult, setDiagResult] = useState<DevDiagnosticsResult | null>(null);

  const [confirmMaintenance, setConfirmMaintenance] = useState(false);

  // Continuity journal & checkpoint forms
  const [journalTitle, setJournalTitle] = useState('');
  const [journalSummary, setJournalSummary] = useState('');
  const [journalFiles, setJournalFiles] = useState('');
  const [journalCompleted, setJournalCompleted] = useState('');
  const [journalRemaining, setJournalRemaining] = useState('');
  const [checkpointLabel, setCheckpointLabel] = useState('');
  const [restoreConfirmId, setRestoreConfirmId] = useState<string | null>(null);

  const handleApiError = useCallback((error: unknown) => {
    if (error instanceof EngineClientError) {
      setBanner({ kind: 'error', text: error.messageAr });
      return;
    }
    setBanner({
      kind: 'error',
      text: error instanceof Error ? error.message : 'تعذر الاتصال بواجهة المطور.',
    });
  }, []);

  const loadSection = useCallback(
    async (section: DeveloperSectionId) => {
      setIsLoading(true);
      setBanner(null);
      try {
        if (section === 'overview') {
          setOverview(await client.fetchOverview());
        } else if (section === 'engine') {
          const data = await client.fetchEngine();
          setEngineData(data);
          const readyProviders = data.status.providers.filter(
            (p) => p.id !== 'unconfigured' && p.available
          );
          const readyModels = data.status.models.filter((m) => m.isConfigured);
          const nextProvider =
            data.runtimeOverrides.providerId &&
            readyProviders.some((p) => p.id === data.runtimeOverrides.providerId)
              ? data.runtimeOverrides.providerId
              : readyProviders.some((p) => p.id === data.status.activeProvider)
                ? data.status.activeProvider
                : (readyProviders[0]?.id ?? '');
          const nextModel =
            data.runtimeOverrides.modelId &&
            readyModels.some((m) => m.id === data.runtimeOverrides.modelId)
              ? data.runtimeOverrides.modelId
              : data.status.activeModel &&
                  readyModels.some((m) => m.id === data.status.activeModel)
                ? data.status.activeModel
                : '';
          setOverrideProviderId(nextProvider);
          setOverrideModelId(nextModel);
        } else if (section === 'features') {
          const res = await client.fetchFeatures();
          setFeatures(res.features);
        } else if (section === 'agents-memory') {
          setAgentsData(await client.fetchAgents());
        } else if (section === 'studio-media') {
          setMediaData(await client.fetchMedia());
        } else if (section === 'storage-db') {
          setStorageData(await client.fetchStorage());
        } else if (section === 'logs') {
          setLogsData(
            await client.fetchLogs({
              category: logCategoryFilter,
              search: logSearchFilter,
              limit: 80,
            })
          );
        } else if (section === 'diagnostics') {
          setContinuityData(await client.fetchContinuity());
        } else if (section === 'settings') {
          setSettingsData(await client.fetchSettings());
        } else if (section === 'continuity') {
          setContinuityData(await client.fetchContinuity());
        }
      } catch (err) {
        handleApiError(err);
      } finally {
        setIsLoading(false);
      }
    },
    [client, handleApiError, logCategoryFilter, logSearchFilter]
  );

  useEffect(() => {
    void loadSection(activeSection);
  }, [activeSection, loadSection]);

  const handleProbeEngine = async () => {
    setIsLoading(true);
    try {
      const res = await client.testEngine({
        providerId: overrideProviderId || undefined,
        modelId: overrideModelId || undefined,
      });
      setEngineTestResult(res);
      await loadSection('engine');
    } catch (err) {
      handleApiError(err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleApplyEngineConfig = async (action: 'set' | 'reset') => {
    if (!confirmEngineOverride) {
      setBanner({
        kind: 'error',
        text: 'يرجى تحديد مربع التأكيد الصريح قبل تعديل إعدادات المحرك التشغيلية.',
      });
      return;
    }
    setIsLoading(true);
    try {
      await client.updateEngineConfig({
        confirmed: true,
        action,
        providerId: action === 'set' ? overrideProviderId : undefined,
        modelId: action === 'set' ? overrideModelId : undefined,
      });
      setConfirmEngineOverride(false);
      setBanner({
        kind: 'info',
        text:
          action === 'reset'
            ? 'تمت إعادة ضبط إعدادات المحرك إلى متغيرات البيئة.'
            : 'تم تحديث إعدادات المحرك التشغيلية بنجاح.',
      });
      await onRefreshEngineHealth();
      await loadSection('engine');
    } catch (err) {
      handleApiError(err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleTestFeature = async (featureId: string) => {
    setIsLoading(true);
    try {
      const res = await client.testFeature(featureId);
      setFeatureTestMap((prev) => ({ ...prev, [featureId]: res }));
    } catch (err) {
      handleApiError(err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleTestMedia = async (kind: 'image' | 'audio' | 'video') => {
    setIsLoading(true);
    try {
      const res = await client.testMedia(kind);
      setMediaTestResult(res);
      await loadSection('studio-media');
    } catch (err) {
      handleApiError(err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleClearLogs = async () => {
    if (!confirmClearLogs) {
      setBanner({
        kind: 'error',
        text: 'حدّد تأكيد المسح أولاً لتفادي مسح السجلات دون قصد.',
      });
      return;
    }
    setIsLoading(true);
    try {
      await client.clearLogs(true);
      setConfirmClearLogs(false);
      setBanner({ kind: 'info', text: 'تم مسح السجلات المؤقتة وتسجيل الحدث.' });
      await loadSection('logs');
    } catch (err) {
      handleApiError(err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleRunDiagnostic = async (
    suite: 'health' | 'connections' | 'typescript' | 'tests'
  ) => {
    setDiagBusy(suite);
    setBanner(null);
    try {
      const res = await client.runDiagnostic(suite);
      setDiagResult(res);
      setContinuityData(await client.fetchContinuity());
    } catch (err) {
      handleApiError(err);
    } finally {
      setDiagBusy(null);
    }
  };

  const handleToggleMaintenance = async (nextEnabled: boolean) => {
    if (!confirmMaintenance) {
      setBanner({
        kind: 'error',
        text: 'يرجى تأكيد تغيير وضع الصيانة من مربع الاختيار أولاً.',
      });
      return;
    }
    setIsLoading(true);
    try {
      const res = await client.setMaintenanceMode(nextEnabled, true);
      setConfirmMaintenance(false);
      setSettingsData((prev) =>
        prev ? { ...prev, maintenanceReadOnly: res.maintenanceReadOnly } : prev
      );
      setBanner({
        kind: 'info',
        text: res.maintenanceReadOnly
          ? 'تم تفعيل وضع الصيانة للقراءة فقط.'
          : 'تم إلغاء وضع الصيانة وإعادة السماح بالتعديل.',
      });
    } catch (err) {
      handleApiError(err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleAddJournalEntry = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setIsLoading(true);
    try {
      await client.addJournalEntry({
        title: journalTitle,
        summary: journalSummary,
        changedFiles: journalFiles
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        completedFeatures: journalCompleted
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        remainingItems: journalRemaining
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        testSummary: diagResult
          ? `${diagResult.suite}: ${diagResult.passed ? 'ناجح' : 'فشل'}`
          : undefined,
      });
      setJournalTitle('');
      setJournalSummary('');
      setJournalFiles('');
      setJournalCompleted('');
      setJournalRemaining('');
      setBanner({ kind: 'info', text: 'تم توثيق تحديث التطوير في سجل الاستمرارية.' });
      await loadSection('continuity');
    } catch (err) {
      handleApiError(err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleCreateCheckpoint = async () => {
    setIsLoading(true);
    try {
      const res = await client.createCheckpoint(
        checkpointLabel.trim() || `نقطة حفظ ${formatDateTime(Date.now())}`
      );
      setCheckpointLabel('');
      setBanner({
        kind: 'info',
        text: `تم إنشاء نقطة حفظ موثوقة (${res.checkpoint.label}).`,
      });
      await loadSection('continuity');
    } catch (err) {
      handleApiError(err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleRestoreCheckpoint = async (checkpointId: string) => {
    setIsLoading(true);
    try {
      const res = await client.restoreCheckpoint(checkpointId, true);
      setRestoreConfirmId(null);
      setBanner({
        kind: 'info',
        text: `تمت استعادة إعدادات التشغيل من نقطة الحفظ "${res.checkpoint.label}".`,
      });
      await onRefreshEngineHealth();
      await loadSection('continuity');
    } catch (err) {
      handleApiError(err);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <section
      id="droe-developer-center"
      aria-label="لوحة تحكم المطور في DROE"
      className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 px-3 py-4 sm:px-6"
    >
      {/* Top Developer Identity & Navigation Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white/95 p-4 backdrop-blur-md dark:border-white/10 dark:bg-[#0e1422]/95">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100 sm:text-lg">
              لوحة تحكم المطور — DROE Developer Control Center
            </h1>
            <span className="rounded-md bg-indigo-500/15 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
              وضع الاستخدام الشخصي
            </span>
          </div>
          <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
            وصول مباشر لصاحب التطبيق · المراقبة والتشخيص وإدارة البنية
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadSection(activeSection)}
            disabled={isLoading}
            className="min-h-[36px] rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.09]"
          >
            {isLoading ? 'جارٍ التحديث...' : 'تحديث القسم'}
          </button>
          <button
            type="button"
            onClick={onCloseToChat}
            className="min-h-[36px] rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.09]"
          >
            العودة إلى المحادثة
          </button>
        </div>
      </div>

      {banner && (
        <div
          role={banner.kind === 'error' ? 'alert' : 'status'}
          className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs ${
            banner.kind === 'error'
              ? 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-200'
              : 'border-indigo-200 bg-indigo-50 text-indigo-900 dark:border-indigo-400/30 dark:bg-[#151e32] dark:text-indigo-100'
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="shrink-0 font-semibold hover:underline"
          >
            إغلاق
          </button>
        </div>
      )}

      {/* Main Responsive Split: Section Navigation + Active Section Page */}
      <div className="flex flex-1 flex-col gap-4 lg:flex-row">
        {!hideSectionNav && (
          <aside className="shrink-0 lg:w-64">
            <div className="lg:hidden">
              <label htmlFor="droe-dev-section-select" className="sr-only">
                قسم لوحة المطور
              </label>
              <select
                id="droe-dev-section-select"
                value={activeSection}
                onChange={(e) => setActiveSection(e.target.value as DeveloperSectionId)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-semibold text-slate-900 dark:border-white/10 dark:bg-[#0e1422] dark:text-slate-100"
              >
                {SECTIONS.map((sec) => (
                  <option key={sec.id} value={sec.id}>
                    {sec.label}
                  </option>
                ))}
              </select>
            </div>

            <nav
              aria-label="أقسام لوحة المطور"
              className="hidden space-y-1 rounded-2xl border border-slate-200 bg-white/95 p-2 backdrop-blur-md dark:border-white/10 dark:bg-[#0e1422]/95 lg:block"
            >
              {SECTIONS.map((sec) => {
                const active = activeSection === sec.id;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    onClick={() => setActiveSection(sec.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`flex min-h-[38px] w-full items-center rounded-xl px-3 py-2 text-start text-xs font-medium transition-colors ${
                      active
                        ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                        : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/[0.06]'
                    }`}
                  >
                    {sec.label}
                  </button>
                );
              })}
            </nav>
          </aside>
        )}

        {/* Active Section Panel */}
        <div className="min-w-0 flex-1 rounded-2xl border border-slate-200 bg-white/95 p-4 backdrop-blur-md dark:border-white/10 dark:bg-[#0e1422]/95 sm:p-5">
          {/* 1. OVERVIEW */}
          {activeSection === 'overview' && (
            <div className="space-y-4">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                نظرة عامة على حالة DROE
              </h2>
              {overview ? (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 text-xs dark:border-white/10 dark:bg-white/[0.03]">
                      <p className="text-slate-500 dark:text-slate-400">حالة النظام</p>
                      <p className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                        يعمل ({overview.environment})
                      </p>
                      <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                        التشغيل: {formatDurationMs(overview.uptimeMs)} · الذاكرة:{' '}
                        {overview.memoryUsageMb.heapUsed} MB
                      </p>
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 text-xs dark:border-white/10 dark:bg-white/[0.03]">
                      <p className="text-slate-500 dark:text-slate-400">محرك الذكاء الاصطناعي</p>
                      <p className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {overview.engine.connected ? 'متصل وجاهز' : 'غير متصل (بانتظار المزود)'}
                      </p>
                      <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                        المزود: {overview.engine.activeProvider} · جلسات نشطة:{' '}
                        {overview.engine.sessionCount}
                      </p>
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 text-xs dark:border-white/10 dark:bg-white/[0.03]">
                      <p className="text-slate-500 dark:text-slate-400">التخزين والوسائط</p>
                      <p className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {overview.sync.provider}
                      </p>
                      <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                        الوسائط المهيأة: {overview.media.filter((m) => m.configured).length}/3 ·
                        أخطاء: {overview.counts.recentErrors}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    <div className="rounded-xl border border-slate-200 p-3.5 text-xs dark:border-white/10">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">
                        مزودو النماذج المسجلون
                      </p>
                      <ul className="mt-2 space-y-1.5">
                        {overview.engine.providers.map((p) => (
                          <li
                            key={p.id}
                            className="flex items-center justify-between rounded-lg bg-slate-50 px-2.5 py-1.5 dark:bg-white/[0.03]"
                          >
                            <span>{p.displayName}</span>
                            <span
                              className={
                                p.available
                                  ? 'font-medium text-emerald-600 dark:text-emerald-300'
                                  : 'text-slate-500 dark:text-slate-400'
                              }
                            >
                              {p.available ? 'متاح' : 'غير مضبوط'}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="rounded-xl border border-slate-200 p-3.5 text-xs dark:border-white/10">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">
                        آخر الأخطاء والتنبيهات
                      </p>
                      {overview.recentErrors.length === 0 ? (
                        <p className="mt-2 text-slate-500 dark:text-slate-400">
                          لا توجد أخطاء مسجلة منذ بدء الخادم.
                        </p>
                      ) : (
                        <ul className="mt-2 space-y-1.5">
                          {overview.recentErrors.map((err) => (
                            <li
                              key={err.id}
                              className="rounded-lg border border-rose-200 bg-rose-50/70 px-2.5 py-1.5 text-[11px] text-rose-800 dark:border-rose-400/20 dark:bg-rose-500/10 dark:text-rose-200"
                            >
                              [{err.source}] {err.code}: {err.messageAr}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>

                  {overview.latestJournal && (
                    <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 text-xs dark:border-white/10 dark:bg-white/[0.02]">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">
                        ملخص آخر عملية تطوير موثقة: {overview.latestJournal.title}
                      </p>
                      <p className="mt-1 text-slate-600 dark:text-slate-400">
                        {overview.latestJournal.summary}
                      </p>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-xs text-slate-500">جارٍ تحميل النظرة العامة...</p>
              )}
            </div>
          )}

          {/* 2. AI ENGINE */}
          {activeSection === 'engine' && (
            <div className="space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  إدارة محرك الذكاء الاصطناعي والنماذج
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    void handleProbeEngine();
                  }}
                  disabled={isLoading}
                  className="min-h-[36px] rounded-xl bg-indigo-600 px-3.5 py-1.5 font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  اختبار الاتصال الفعلي بالمزود
                </button>
              </div>

              {engineTestResult && (
                <div
                  className={`rounded-xl border p-3 ${
                    engineTestResult.ok
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-200'
                      : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-400/30 dark:bg-amber-500/15 dark:text-amber-200'
                  }`}
                >
                  <p className="font-semibold">
                    {engineTestResult.messageAr} ({engineTestResult.latencyMs}ms)
                  </p>
                  {engineTestResult.preview && (
                    <p className="mt-1 text-[11px]">الاستجابة: {engineTestResult.preview}</p>
                  )}
                </div>
              )}

              {engineData && (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="rounded-xl border border-slate-200 p-3 dark:border-white/10">
                      <p className="text-slate-500 dark:text-slate-400">المزود النشط</p>
                      <p className="mt-1 font-semibold">{engineData.status.activeProvider}</p>
                    </div>
                    <div className="rounded-xl border border-slate-200 p-3 dark:border-white/10">
                      <p className="text-slate-500 dark:text-slate-400">النموذج المستخدم</p>
                      <p className="mt-1 font-semibold">
                        {engineData.status.activeModel || 'غير محدد'}
                      </p>
                    </div>
                    <div className="rounded-xl border border-slate-200 p-3 dark:border-white/10">
                      <p className="text-slate-500 dark:text-slate-400">حالة التوليد</p>
                      <p className="mt-1 font-semibold">
                        بث نشط: {engineData.activeStreams} · جلسات: {engineData.sessions.length}
                      </p>
                    </div>
                  </div>

                  {/* Runtime Override Form (Requires explicit confirmation) */}
                  <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-white/10 dark:bg-white/[0.02]">
                    <p className="font-semibold text-slate-900 dark:text-slate-100">
                      توجيه المزود والنموذج تشغيلياً (على الخادم في الذاكرة)
                    </p>
                    {(() => {
                      const readyProviders = engineData.status.providers.filter(
                        (p) => p.id !== 'unconfigured' && p.available
                      );
                      const readyModels = engineData.status.models.filter(
                        (m) => m.isConfigured
                      );
                      const unconfiguredProviders = engineData.status.providers.filter(
                        (p) => p.id !== 'unconfigured' && !p.available
                      );
                      const hasRuntimeOverride = Boolean(
                        engineData.runtimeOverrides.providerId ||
                          engineData.runtimeOverrides.modelId
                      );

                      return (
                        <>
                          {readyProviders.length > 0 ? (
                            <>
                              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                <select
                                  value={overrideProviderId}
                                  onChange={(e) => {
                                    setOverrideProviderId(e.target.value);
                                    setOverrideModelId('');
                                  }}
                                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 dark:border-white/10 dark:bg-[#07090f]"
                                >
                                  {readyProviders.map((p) => (
                                    <option key={p.id} value={p.id}>
                                      {p.displayName} (متاح)
                                    </option>
                                  ))}
                                </select>
                                <select
                                  value={overrideModelId}
                                  onChange={(e) => setOverrideModelId(e.target.value)}
                                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 dark:border-white/10 dark:bg-[#07090f]"
                                >
                                  <option value="">النموذج الافتراضي للمزود</option>
                                  {readyModels
                                    .filter(
                                      (m) =>
                                        !overrideProviderId ||
                                        m.providerId === overrideProviderId
                                    )
                                    .map((m) => (
                                      <option key={`${m.providerId}:${m.id}`} value={m.id}>
                                        {m.name} ({m.providerId})
                                      </option>
                                    ))}
                                </select>
                              </div>
                              <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300">
                                <input
                                  type="checkbox"
                                  checked={confirmEngineOverride}
                                  onChange={(e) =>
                                    setConfirmEngineOverride(e.target.checked)
                                  }
                                />
                                <span>أؤكد تعديل مسار مزود الذكاء الاصطناعي التشغيلي.</span>
                              </label>
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  onClick={() => void handleApplyEngineConfig('set')}
                                  className="min-h-[34px] rounded-lg bg-indigo-600 px-3 py-1 font-medium text-white hover:bg-indigo-500"
                                >
                                  تطبيق التوجيه
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleApplyEngineConfig('reset')}
                                  className="min-h-[34px] rounded-lg border border-slate-200 px-3 py-1 font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:text-slate-300"
                                >
                                  استعادة إعداد البيئة
                                </button>
                              </div>
                            </>
                          ) : (
                            <div className="space-y-2">
                              <p className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-800 dark:border-amber-400/25 dark:bg-amber-500/10 dark:text-amber-200">
                                لا يوجد مزود أو نموذج مهيأ حالياً للتبديل التشغيلي. تُخفى الخيارات غير المهيأة من القوائم النشطة وتظهر تلقائياً فور ضبط متغيرات البيئة على الخادم.
                              </p>
                              {hasRuntimeOverride && (
                                <div className="space-y-2">
                                  <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300">
                                    <input
                                      type="checkbox"
                                      checked={confirmEngineOverride}
                                      onChange={(e) =>
                                        setConfirmEngineOverride(e.target.checked)
                                      }
                                    />
                                    <span>أؤكد مسح التوجيه التشغيلي واستعادة إعداد البيئة.</span>
                                  </label>
                                  <button
                                    type="button"
                                    onClick={() => void handleApplyEngineConfig('reset')}
                                    className="min-h-[34px] rounded-lg border border-slate-200 px-3 py-1 font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:text-slate-300"
                                  >
                                    استعادة إعداد البيئة
                                  </button>
                                </div>
                              )}
                            </div>
                          )}

                          {unconfiguredProviders.length > 0 && (
                            <div className="border-t border-slate-200/80 pt-2.5 dark:border-white/10">
                              <p className="mb-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-400">
                                مزودون قابلون للإعداد (مخفيون من الاستخدام حتى الضبط):
                              </p>
                              <ul className="space-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                                {unconfiguredProviders.map((p) => (
                                  <li
                                    key={p.id}
                                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/80 px-2.5 py-1.5 dark:bg-white/[0.03]"
                                  >
                                    <span>{p.displayName}</span>
                                    <span>يحتاج إعداد متغيرات البيئة على الخادم</span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>

                  {/* Engine Errors */}
                  <div className="space-y-1.5">
                    <p className="font-semibold">أخطاء المحرك الأخيرة</p>
                    {engineData.recentErrors.length === 0 ? (
                      <p className="text-slate-500">لا توجد أخطاء محرك مسجلة.</p>
                    ) : (
                      engineData.recentErrors.slice(0, 8).map((err) => (
                        <div
                          key={err.id}
                          className="rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-2 text-[11px] dark:border-rose-400/20 dark:bg-rose-500/10"
                        >
                          {formatDateTime(err.timestamp)} · {err.code} — {err.messageAr}
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* 3. FEATURES & TOOLS */}
          {activeSection === 'features' && (
            <div className="space-y-3 text-xs">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  إدارة الميزات والأدوات (فحص فعلي دون تفعيل شكلي)
                </h2>
                <p className="mt-0.5 text-slate-500 dark:text-slate-400">
                  تُعرض الحالة الحقيقية لكل ميزة مع ملفاتها المرتبطة؛ لا يُسمح بتغيير حالة الميزات الناقصة بصرياً.
                </p>
              </div>
              <div className="space-y-2.5">
                {features.map((feat) => {
                  const testRes = featureTestMap[feat.id];
                  return (
                    <div
                      key={feat.id}
                      className="rounded-xl border border-slate-200 p-3 dark:border-white/10"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {feat.nameAr}
                          </span>
                          <span
                            className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                              feat.status === 'working'
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : feat.status === 'needs_config'
                                  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                  : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                            }`}
                          >
                            {feat.status === 'working'
                              ? 'تعمل'
                              : feat.status === 'needs_config'
                                ? 'تحتاج إعداداً'
                                : 'متوقفة'}
                          </span>
                        </div>
                        {feat.testable && (
                          <button
                            type="button"
                            onClick={() => void handleTestFeature(feat.id)}
                            disabled={isLoading}
                            className="min-h-[32px] rounded-lg border border-indigo-400/40 bg-indigo-500/10 px-2.5 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-500/20 dark:text-indigo-200"
                          >
                            اختبار الميزة
                          </button>
                        )}
                      </div>
                      <p className="mt-1 text-slate-600 dark:text-slate-400">
                        {feat.statusReasonAr}
                      </p>
                      <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400" dir="ltr">
                        {feat.codeFiles.join(' · ')}
                      </p>
                      {testRes && (
                        <p
                          className={`mt-2 rounded-lg px-2.5 py-1.5 text-[11px] ${
                            testRes.passed
                              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                              : 'bg-amber-500/10 text-amber-800 dark:text-amber-200'
                          }`}
                        >
                          نتيجة الاختبار ({testRes.latencyMs}ms): {testRes.detailAr}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 4. AGENTS & MEMORY */}
          {activeSection === 'agents-memory' && (
            <div className="space-y-4 text-xs">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                مراقبة الوكلاء والذاكرة والاستمرارية
              </h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-slate-200 p-3 dark:border-white/10">
                  <p className="text-slate-500 dark:text-slate-400">سجلات الوكيل على الخادم</p>
                  <p className="mt-1 text-sm font-semibold">
                    {agentsData?.logs.length ?? 0} عملية · {agentsData?.plans.length ?? 0} خطة
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 p-3 dark:border-white/10">
                  <p className="text-slate-500 dark:text-slate-400">الذاكرة طويلة المدى (محلياً)</p>
                  <p className="mt-1 text-sm font-semibold">
                    معتمد: {localSnapshot.memories.length} · بانتظار الموافقة:{' '}
                    {localSnapshot.pendingMemories.length}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 p-3 dark:border-white/10">
                  <p className="text-slate-500 dark:text-slate-400">مشاريع الاستمرارية</p>
                  <p className="mt-1 text-sm font-semibold">
                    {localSnapshot.projects.length} مشروع · المرتبط:{' '}
                    {localSnapshot.linkedProjectName || 'لا يوجد'}
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                <p className="font-semibold">
                  خطط الوكيل النشطة والمنفذة على الخادم ({agentsData?.plans.length ?? 0})
                </p>
                {!agentsData || agentsData.plans.length === 0 ? (
                  <p className="text-slate-500">لا توجد خطط وكيل منشأة في جلسة الخادم الحالية.</p>
                ) : (
                  <div className="space-y-1.5">
                    {agentsData.plans.map((p) => (
                      <div
                        key={p.planId}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 p-2.5 dark:border-white/10"
                      >
                        <span className="font-medium">{p.goal}</span>
                        <span className="text-[11px] text-slate-500">
                          {p.status} · {p.stepsCount} خطوات · {formatDateTime(p.createdAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <p className="font-semibold">
                  جلسات محادثة المحرك المعزولة ({agentsData?.sessions.length ?? 0})
                </p>
                {!agentsData || agentsData.sessions.length === 0 ? (
                  <p className="text-slate-500">لا توجد جلسات حوار نشطة في ذاكرة المحرك حالياً.</p>
                ) : (
                  <div className="space-y-1.5">
                    {agentsData.sessions.map((s) => (
                      <div
                        key={s.sessionKey}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 p-2.5 dark:border-white/10"
                      >
                        <span className="font-mono text-[11px]" dir="ltr">
                          {s.sessionKey}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {s.messageCount} رسالة · آخر تحديث {formatDateTime(s.updatedAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <p className="font-semibold">عمليات الموافقة والتنفيذ الأخيرة للوكيل</p>
                {!agentsData || agentsData.logs.length === 0 ? (
                  <p className="text-slate-500">لا توجد عمليات منفذة أو مرفوضة في جلسة الخادم الحالية.</p>
                ) : (
                  agentsData.logs.map((log) => (
                    <div
                      key={log.id}
                      className="rounded-xl border border-slate-200 p-3 dark:border-white/10"
                    >
                      <p className="font-medium">
                        [{log.status}] {log.goal} — {log.message}
                      </p>
                      <p className="mt-1 text-[11px] text-slate-500">
                        {formatDateTime(log.timestamp)}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* 5. STUDIO & MEDIA */}
          {activeSection === 'studio-media' && (
            <div className="space-y-4 text-xs">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                إدارة الاستوديو وخدمات الوسائط (الصور / الفيديو / الصوت)
              </h2>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {(mediaData?.capabilities ?? []).map((cap) => (
                  <div
                    key={cap.kind}
                    className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-white/10"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">
                        {cap.kind === 'image'
                          ? 'الصور'
                          : cap.kind === 'audio'
                            ? 'الصوتيات'
                            : 'الفيديو'}
                      </span>
                      <span
                        className={
                          cap.configured
                            ? 'text-emerald-600 dark:text-emerald-300'
                            : 'text-amber-600 dark:text-amber-300'
                        }
                      >
                        {cap.configured ? 'مهيأ' : 'غير مضبوط'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400">
                      {cap.noteAr}
                    </p>
                    <button
                      type="button"
                      onClick={() => void handleTestMedia(cap.kind)}
                      disabled={isLoading}
                      className="min-h-[32px] w-full rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium hover:bg-slate-100 dark:border-white/10 dark:hover:bg-white/[0.06]"
                    >
                      اختبار خدمة {cap.kind}
                    </button>
                  </div>
                ))}
              </div>

              {mediaTestResult && (
                <div
                  className={`rounded-xl border p-3 ${
                    mediaTestResult.ok
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-200'
                      : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-400/30 dark:bg-amber-500/15 dark:text-amber-200'
                  }`}
                >
                  {mediaTestResult.messageAr} ({mediaTestResult.latencyMs}ms)
                </div>
              )}

              <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-white/10">
                <p className="font-semibold">
                  مسودات أستوديو المحتوى الإبداعي: {localSnapshot.studioItems.length} مسودة
                </p>
                <p className="text-slate-500 dark:text-slate-400">
                  يُمنع النشر التلقائي (autoPublishEnabled: false) في جميع المسودات.
                </p>
                {localSnapshot.studioItems.length > 0 && (
                  <ul className="space-y-1 pt-1">
                    {localSnapshot.studioItems.slice(0, 6).map((item) => (
                      <li
                        key={item.id}
                        className="flex items-center justify-between rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] dark:bg-white/[0.03]"
                      >
                        <span className="truncate font-medium">{item.title}</span>
                        <span className="shrink-0 text-slate-500">
                          {item.format} · {item.stage}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="space-y-1.5">
                <p className="font-semibold">
                  أخطاء وطلبات خدمات الوسائط ({mediaData?.errors.length ?? 0} أخطاء ·{' '}
                  {mediaData?.requests.length ?? 0} طلبات)
                </p>
                {mediaData && mediaData.errors.length > 0 ? (
                  mediaData.errors.slice(0, 6).map((err) => (
                    <div
                      key={err.id}
                      className="rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-2 text-[11px] dark:border-rose-400/20 dark:bg-rose-500/10"
                    >
                      {formatDateTime(err.timestamp)} · {err.code} — {err.messageAr}
                    </div>
                  ))
                ) : (
                  <p className="text-slate-500">لا توجد أخطاء وسائط مسجلة حالياً.</p>
                )}
              </div>
            </div>
          )}

          {/* 6. FILES & DATABASE */}
          {activeSection === 'storage-db' && (
            <div className="space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  الملفات والتخزين وقواعد البيانات والنسخ الاحتياطي
                </h2>
                <button
                  type="button"
                  onClick={onOpenBackupTab}
                  className="min-h-[34px] rounded-lg border border-indigo-400/40 bg-indigo-500/10 px-3 py-1 font-medium text-indigo-700 hover:bg-indigo-500/20 dark:text-indigo-200"
                >
                  فتح أداة النسخ الاحتياطي JSON
                </button>
              </div>

              {storageData && (
                <>
                  <div className="rounded-xl border border-slate-200 p-3.5 dark:border-white/10">
                    <p className="font-semibold">وضع قاعدة البيانات والمزامنة</p>
                    <p className="mt-1 text-slate-600 dark:text-slate-400">
                      {storageData.databaseStatus.noteAr}
                    </p>
                    <p className="mt-1 text-[11px] text-slate-500">
                      المزود: {storageData.syncStatus.provider} · الوضع:{' '}
                      {storageData.syncStatus.mode}
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-200 p-3.5 dark:border-white/10">
                    <p className="font-semibold">حماية الملفات المرفوعة والمخزن المحلي</p>
                    <p className="mt-1 text-slate-600 dark:text-slate-400">
                      الحد الأقصى للملف:{' '}
                      {(storageData.fileAnalyzerPolicy.maxBytes / 1024 / 1024).toFixed(0)} MB ·
                      الأنواع: {storageData.fileAnalyzerPolicy.allowedTypes.join(' / ')}
                    </p>
                    <p className="mt-1 text-[11px] text-slate-500">
                      المحادثات المحلية: {localSnapshot.conversationsCount} · المشاريع:{' '}
                      {localSnapshot.projects.length} · الذكريات: {localSnapshot.memories.length} ·
                      المظهر: {localSnapshot.theme === 'dark' ? 'داكن' : 'فاتح'}
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-200 p-3.5 dark:border-white/10">
                    <p className="font-semibold">ملفات حالة الخادم المحمية (.droe-data)</p>
                    {storageData.serverDataFiles.length === 0 ? (
                      <p className="mt-1 text-slate-500">لا توجد ملفات مخزنة على الخادم بعد.</p>
                    ) : (
                      <ul className="mt-2 space-y-1">
                        {storageData.serverDataFiles.map((f) => (
                          <li
                            key={f.name}
                            className="flex items-center justify-between rounded-lg bg-slate-50 px-2.5 py-1.5 dark:bg-white/[0.03]"
                          >
                            <span>{f.name}</span>
                            <span className="text-slate-500">{f.sizeBytes} بايت</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* 7. LOGS & ERRORS */}
          {activeSection === 'logs' && (
            <div className="space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  السجلات والأخطاء وطلبات الخدمات
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1.5 text-[11px]">
                    <input
                      type="checkbox"
                      checked={confirmClearLogs}
                      onChange={(e) => setConfirmClearLogs(e.target.checked)}
                    />
                    <span>تأكيد المسح</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleClearLogs()}
                    className="min-h-[32px] rounded-lg border border-rose-400/40 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-700 dark:text-rose-200"
                  >
                    مسح السجلات المؤقتة
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <select
                  aria-label="تصفية السجلات حسب الفئة"
                  value={logCategoryFilter}
                  onChange={(e) => setLogCategoryFilter(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 dark:border-white/10 dark:bg-[#07090f]"
                >
                  <option value="all">جميع الفئات</option>
                  <option value="engine">المحرك (engine)</option>
                  <option value="search">البحث (search)</option>
                  <option value="files">الملفات (files)</option>
                  <option value="media">الوسائط (media)</option>
                  <option value="agent">الوكلاء (agent)</option>
                  <option value="auth">المصادقة (auth)</option>
                  <option value="dev">المطور (dev)</option>
                </select>
                <input
                  type="text"
                  value={logSearchFilter}
                  onChange={(e) => setLogSearchFilter(e.target.value)}
                  placeholder="بحث في السجلات..."
                  className="min-w-[12rem] flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 dark:border-white/10 dark:bg-[#07090f]"
                />
                <button
                  type="button"
                  onClick={() => void loadSection('logs')}
                  className="min-h-[34px] rounded-lg bg-indigo-600 px-3 py-1 font-medium text-white"
                >
                  تطبيق التصفية
                </button>
              </div>

              {logsData && (
                <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                  <div className="space-y-1.5">
                    <p className="font-semibold">سجل الأخطاء ({logsData.errors.length})</p>
                    <div className="max-h-60 space-y-1.5 overflow-y-auto droe-scroll">
                      {logsData.errors.length === 0 ? (
                        <p className="text-slate-500">لا توجد أخطاء مطابقة.</p>
                      ) : (
                        logsData.errors.map((err) => (
                          <div
                            key={err.id}
                            className="rounded-lg border border-rose-200 bg-rose-50/70 p-2 text-[11px] dark:border-rose-400/20 dark:bg-rose-500/10"
                          >
                            <p className="font-medium">
                              [{err.source}] {err.code} · {formatDateTime(err.timestamp)}
                            </p>
                            <p>{err.messageAr}</p>
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <p className="font-semibold">سجل أحداث النظام ({logsData.events.length})</p>
                    <div className="max-h-60 space-y-1.5 overflow-y-auto droe-scroll">
                      {logsData.events.map((ev) => (
                        <div
                          key={ev.id}
                          className="rounded-lg border border-slate-200 p-2 text-[11px] dark:border-white/10"
                        >
                          <p className="font-medium">
                            [{ev.level}/{ev.category}] {ev.action} · {formatDateTime(ev.timestamp)}
                          </p>
                          <p className="text-slate-600 dark:text-slate-400">{ev.detail}</p>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5 xl:col-span-2">
                    <p className="font-semibold">سجل طلبات الخدمات ({logsData.requests.length})</p>
                    <div className="max-h-56 overflow-y-auto droe-scroll rounded-xl border border-slate-200 dark:border-white/10">
                      <table className="w-full text-start text-[11px]">
                        <thead className="bg-slate-50 dark:bg-white/[0.04]">
                          <tr>
                            <th className="px-2.5 py-1.5 text-start">الوقت</th>
                            <th className="px-2.5 py-1.5 text-start">الطريقة</th>
                            <th className="px-2.5 py-1.5 text-start">المسار</th>
                            <th className="px-2.5 py-1.5 text-start">الحالة</th>
                            <th className="px-2.5 py-1.5 text-start">المدة</th>
                          </tr>
                        </thead>
                        <tbody>
                          {logsData.requests.map((r) => (
                            <tr
                              key={r.id}
                              className="border-t border-slate-200/70 dark:border-white/[0.06]"
                            >
                              <td className="px-2.5 py-1.5">{formatDateTime(r.timestamp)}</td>
                              <td className="px-2.5 py-1.5">{r.method}</td>
                              <td className="px-2.5 py-1.5" dir="ltr">
                                {r.path}
                              </td>
                              <td className="px-2.5 py-1.5">{r.statusCode}</td>
                              <td className="px-2.5 py-1.5">{r.durationMs}ms</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 8. DIAGNOSTICS & TESTING */}
          {activeSection === 'diagnostics' && (
            <div className="space-y-4 text-xs">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                الاختبارات والتشخيص الفعلي
              </h2>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <button
                  type="button"
                  disabled={diagBusy !== null}
                  onClick={() => void handleRunDiagnostic('health')}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 py-2 font-medium hover:bg-slate-100 disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.04]"
                >
                  {diagBusy === 'health' ? 'يفحص...' : 'فحص صحة النظام'}
                </button>
                <button
                  type="button"
                  disabled={diagBusy !== null}
                  onClick={() => void handleRunDiagnostic('connections')}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 py-2 font-medium hover:bg-slate-100 disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.04]"
                >
                  {diagBusy === 'connections' ? 'يختبر...' : 'اختبار اتصالات الخدمات'}
                </button>
                <button
                  type="button"
                  disabled={diagBusy !== null}
                  onClick={() => void handleRunDiagnostic('typescript')}
                  className="min-h-[40px] rounded-xl border border-indigo-400/40 bg-indigo-500/10 px-3 py-2 font-medium text-indigo-700 hover:bg-indigo-500/20 disabled:opacity-50 dark:text-indigo-200"
                >
                  {diagBusy === 'typescript' ? 'يفحص tsc...' : 'فحص TypeScript'}
                </button>
                <button
                  type="button"
                  disabled={diagBusy !== null}
                  onClick={() => void handleRunDiagnostic('tests')}
                  className="min-h-[40px] rounded-xl bg-indigo-600 px-3 py-2 font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  {diagBusy === 'tests' ? 'يشغّل الاختبارات...' : 'تشغيل الاختبارات المتاحة'}
                </button>
              </div>

              {diagResult && (
                <div className="space-y-2 rounded-xl border border-slate-200 p-3.5 dark:border-white/10">
                  <p className="font-semibold">
                    تقرير التشخيص ({diagResult.suite}) —{' '}
                    {diagResult.passed ? 'ناجح' : 'غير مكتمل/فشل'} ({diagResult.durationMs}ms)
                  </p>
                  <ul className="space-y-1.5">
                    {diagResult.checks.map((chk, idx) => (
                      <li
                        key={idx}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 dark:bg-white/[0.03]"
                      >
                        <span className="font-medium">{chk.nameAr}</span>
                        <span
                          className={
                            chk.passed
                              ? 'text-emerald-600 dark:text-emerald-300'
                              : 'text-rose-600 dark:text-rose-300'
                          }
                        >
                          {chk.passed ? 'اجتاز' : 'فشل / غير مضبوط'} — {chk.detailAr}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {continuityData && continuityData.diagnosticsHistory.length > 0 && (
                <div className="space-y-1.5">
                  <p className="font-semibold">سجل الفحوصات السابقة</p>
                  {continuityData.diagnosticsHistory.slice(0, 6).map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-[11px] dark:border-white/10"
                    >
                      <span>
                        [{item.kind}] {item.summary}
                      </span>
                      <span className="text-slate-500">
                        {formatDateTime(item.timestamp)} ({item.durationMs}ms)
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 9. DEVELOPER SETTINGS */}
          {activeSection === 'settings' && (
            <div className="space-y-4 text-xs">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                إعدادات المطور والأمان ومتغيرات البيئة (بدون كشف الأسرار)
              </h2>

              {settingsData && (
                <>
                  <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-white/10 dark:bg-white/[0.02]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="font-semibold">وضع الصيانة للقراءة فقط</p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          يمنع تعديل إعدادات التشغيل أو مسح السجلات أو حفظ إدخالات تطوير جديدة مؤقتاً.
                        </p>
                      </div>
                      <span className="font-semibold">
                        {settingsData.maintenanceReadOnly ? 'مفعّل' : 'متوقف'}
                      </span>
                    </div>
                    <label className="flex items-center gap-2 text-[11px]">
                      <input
                        type="checkbox"
                        checked={confirmMaintenance}
                        onChange={(e) => setConfirmMaintenance(e.target.checked)}
                      />
                      <span>أؤكد تغيير وضع الصيانة الآن.</span>
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        void handleToggleMaintenance(!settingsData.maintenanceReadOnly)
                      }
                      className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-3 py-1 font-medium hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04]"
                    >
                      {settingsData.maintenanceReadOnly
                        ? 'تعطيل وضع الصيانة'
                        : 'تفعيل وضع الصيانة'}
                    </button>
                  </div>

                  <div className="rounded-xl border border-slate-200 p-3.5 dark:border-white/10">
                    <p className="font-semibold">حماية الأمان النشطة</p>
                    <ul className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      <li>وضع الوصول: شخصي مباشر لصاحب التطبيق</li>
                      <li>عزل الأسرار ومفاتيح API عن الواجهة وAPK: مفعّل</li>
                      <li>حماية بوابة الموافقة للوكلاء: مفعّلة</li>
                      <li>{settingsData.securityPosture.privateNetworkProtection}</li>
                    </ul>
                  </div>

                  <div className="max-h-72 overflow-y-auto droe-scroll rounded-xl border border-slate-200 dark:border-white/10">
                    <table className="w-full text-start text-[11px]">
                      <thead className="bg-slate-50 dark:bg-white/[0.04]">
                        <tr>
                          <th className="px-2.5 py-2 text-start">المتغير</th>
                          <th className="px-2.5 py-2 text-start">الفئة</th>
                          <th className="px-2.5 py-2 text-start">الحالة / القيمة الآمنة</th>
                          <th className="px-2.5 py-2 text-start">الغرض</th>
                        </tr>
                      </thead>
                      <tbody>
                        {settingsData.envMatrix.map((row) => (
                          <tr
                            key={row.name}
                            className="border-t border-slate-200/70 dark:border-white/[0.06]"
                          >
                            <td className="px-2.5 py-1.5 font-mono" dir="ltr">
                              {row.name}
                            </td>
                            <td className="px-2.5 py-1.5">{row.category}</td>
                            <td
                              className={`px-2.5 py-1.5 ${
                                row.isSet
                                  ? 'text-emerald-700 dark:text-emerald-300'
                                  : 'text-slate-500'
                              }`}
                            >
                              {row.valuePreview}
                            </td>
                            <td className="px-2.5 py-1.5">{row.purposeAr}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {/* 10. DEVELOPMENT CONTINUITY */}
          {activeSection === 'continuity' && (
            <div className="space-y-4 text-xs">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                سجل التطوير والاستمرارية ونقاط الحفظ الآمنة
              </h2>

              {/* Safe Checkpoints */}
              <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-white/10 dark:bg-white/[0.02]">
                <p className="font-semibold">نقاط الحفظ التشغيلية الآمنة</p>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={checkpointLabel}
                    onChange={(e) => setCheckpointLabel(e.target.value)}
                    placeholder="اسم نقطة الحفظ (اختياري)..."
                    className="min-w-[12rem] flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 dark:border-white/10 dark:bg-[#07090f]"
                  />
                  <button
                    type="button"
                    onClick={() => void handleCreateCheckpoint()}
                    disabled={isLoading}
                    className="min-h-[34px] rounded-lg bg-indigo-600 px-3 py-1 font-medium text-white"
                  >
                    إنشاء نقطة حفظ
                  </button>
                </div>

                {continuityData && continuityData.checkpoints.length > 0 && (
                  <div className="space-y-1.5">
                    {continuityData.checkpoints.map((cp) => (
                      <div
                        key={cp.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-white/10 dark:bg-[#07090f]"
                      >
                        <div>
                          <span className="font-medium">{cp.label}</span>
                          <span className="ms-2 text-[11px] text-slate-500">
                            [{cp.checksum}] · {formatDateTime(cp.createdAt)}
                          </span>
                        </div>
                        {restoreConfirmId === cp.id ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleRestoreCheckpoint(cp.id)}
                              className="rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] text-white"
                            >
                              تأكيد الاستعادة الآمنة
                            </button>
                            <button
                              type="button"
                              onClick={() => setRestoreConfirmId(null)}
                              className="rounded-md border border-slate-200 px-2 py-1 text-[11px]"
                            >
                              إلغاء
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setRestoreConfirmId(cp.id)}
                            className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] hover:bg-slate-100 dark:border-white/10"
                          >
                            استعادة النقطة
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Add Development Entry */}
              <form
                onSubmit={handleAddJournalEntry}
                className="space-y-2 rounded-xl border border-slate-200 p-3.5 dark:border-white/10"
              >
                <p className="font-semibold">توثيق تعديل تطويري جديد</p>
                <input
                  type="text"
                  required
                  value={journalTitle}
                  onChange={(e) => setJournalTitle(e.target.value)}
                  placeholder="عنوان التعديل أو المرحلة..."
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 dark:border-white/10 dark:bg-[#07090f]"
                />
                <textarea
                  rows={2}
                  value={journalSummary}
                  onChange={(e) => setJournalSummary(e.target.value)}
                  placeholder="وصف ما تم إنجازه..."
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 dark:border-white/10 dark:bg-[#07090f]"
                />
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <input
                    type="text"
                    value={journalFiles}
                    onChange={(e) => setJournalFiles(e.target.value)}
                    placeholder="الملفات المتغيرة (مفصولة بفاصلة)"
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 dark:border-white/10 dark:bg-[#07090f]"
                  />
                  <input
                    type="text"
                    value={journalCompleted}
                    onChange={(e) => setJournalCompleted(e.target.value)}
                    placeholder="الميزات المكتملة (مفصولة بفاصلة)"
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 dark:border-white/10 dark:bg-[#07090f]"
                  />
                  <input
                    type="text"
                    value={journalRemaining}
                    onChange={(e) => setJournalRemaining(e.target.value)}
                    placeholder="المتبقي (مفصولة بفاصلة)"
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 dark:border-white/10 dark:bg-[#07090f]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={isLoading || journalTitle.trim().length < 3}
                  className="min-h-[34px] rounded-lg bg-indigo-600 px-3.5 py-1 font-medium text-white disabled:opacity-50"
                >
                  حفظ في سجل التطوير
                </button>
              </form>

              {/* Journal History */}
              <div className="space-y-2">
                <p className="font-semibold">سجل مراحل التطوير ({continuityData?.journal.length ?? 0})</p>
                {(continuityData?.journal ?? []).map((entry) => (
                  <div
                    key={entry.id}
                    className="space-y-1 rounded-xl border border-slate-200 p-3 dark:border-white/10"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">{entry.title}</span>
                      <span className="text-[11px] text-slate-500">
                        {formatDateTime(entry.timestamp)}
                      </span>
                    </div>
                    {entry.summary && (
                      <p className="text-slate-600 dark:text-slate-400">{entry.summary}</p>
                    )}
                    {entry.changedFiles.length > 0 && (
                      <p className="text-[11px] text-slate-500" dir="ltr">
                        {entry.changedFiles.join(' · ')}
                      </p>
                    )}
                    {entry.testSummary && (
                      <p className="text-[11px] text-emerald-700 dark:text-emerald-300">
                        الاختبارات: {entry.testSummary}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
