import { useEffect, useState } from 'react';
import type { AppTheme } from '../../config/appConfig';
import type { DevControlClient } from '../../core/dev/devControlClient';
import type { CommandSubpage } from '../../core/navigation/navigationEngine';
import type { ContinuityProject } from '../../types/continuity';
import type { LongTermMemoryEntry, PendingMemoryCandidate } from '../../types/memory';
import type { CreatorStudioItem } from '../../types/studio';
import {
  DeveloperControlCenter,
  type DeveloperSectionId,
} from '../dev/DeveloperControlCenter';
import { PageShell } from './PageShell';

interface CommandControlPageProps {
  subpage: CommandSubpage;
  devClient: DevControlClient;
  localSnapshot: {
    theme: AppTheme;
    conversationsCount: number;
    projects: ContinuityProject[];
    linkedProjectName: string | null;
    memories: LongTermMemoryEntry[];
    pendingMemories: PendingMemoryCandidate[];
    studioItems: CreatorStudioItem[];
  };
  onSelectSubpage: (subpage: CommandSubpage) => void;
  onOpenDeveloperChat: () => void;
  onOpenMemorySettings: () => void;
  onOpenBackupTab: () => void;
  onBackToChat: () => void;
  onRefreshEngineHealth: () => Promise<unknown>;
}

const SUBPAGE_TO_DEV_SECTION: Record<CommandSubpage, DeveloperSectionId> = {
  engines: 'engine',
  resources: 'overview',
  memory: 'agents-memory',
  storage: 'storage-db',
  security: 'settings',
  lab: 'diagnostics',
  changelog: 'continuity',
};

const DEV_SECTION_TO_SUBPAGE: Partial<Record<DeveloperSectionId, CommandSubpage>> = {
  engine: 'engines',
  overview: 'resources',
  'agents-memory': 'memory',
  'storage-db': 'storage',
  settings: 'security',
  diagnostics: 'lab',
  continuity: 'changelog',
};

const EXTRA_DEV_PANELS: ReadonlyArray<{ id: DeveloperSectionId; label: string }> = [
  { id: 'features', label: 'فحص الميزات والأدوات الحية' },
  { id: 'studio-media', label: 'اختبار الاستوديو والوسائط' },
  { id: 'logs', label: 'السجلات والأخطاء والتدقيق' },
];

export function CommandControlPage({
  subpage,
  devClient,
  localSnapshot,
  onSelectSubpage,
  onOpenDeveloperChat,
  onOpenMemorySettings,
  onOpenBackupTab,
  onBackToChat,
  onRefreshEngineHealth,
}: CommandControlPageProps) {
  const [extraSection, setExtraSection] = useState<DeveloperSectionId | null>(null);

  useEffect(() => {
    setExtraSection(null);
  }, [subpage]);

  const controlledSection = extraSection ?? SUBPAGE_TO_DEV_SECTION[subpage];

  return (
    <PageShell
      section="command"
      subpage={subpage}
      scope="developer"
      primaryAction={
        <div className="flex flex-wrap items-center gap-2">
          {subpage === 'memory' && (
            <button
              type="button"
              onClick={onOpenMemorySettings}
              className="min-h-[38px] whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200"
            >
              إدارة الذاكرة المعتمدة
            </button>
          )}
          <button
            type="button"
            onClick={onOpenDeveloperChat}
            className="min-h-[38px] whitespace-nowrap rounded-xl bg-indigo-600 px-3.5 text-xs font-semibold text-white hover:bg-indigo-500 dark:bg-indigo-500"
          >
            فتح محادثة المطور
          </button>
        </div>
      }
      onSelectSubpage={(next) => {
        setExtraSection(null);
        onSelectSubpage(next);
      }}
      onBackToChat={onBackToChat}
    >
      {/* Quick access strip for the 3 additional real /api/dev/* panels */}
      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200/80 bg-white/80 p-2.5 dark:border-white/[0.08] dark:bg-white/[0.025]">
        <span className="px-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
          وحدات إضافية:
        </span>
        {EXTRA_DEV_PANELS.map((panel) => {
          const isCurrent = extraSection === panel.id;
          return (
            <button
              key={panel.id}
              type="button"
              onClick={() =>
                setExtraSection((prev) => (prev === panel.id ? null : panel.id))
              }
              className={`min-h-[32px] whitespace-nowrap rounded-lg px-3 text-xs font-medium transition-colors ${
                isCurrent
                  ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                  : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.08]'
              }`}
            >
              {panel.label}
            </button>
          );
        })}
        {extraSection && (
          <button
            type="button"
            onClick={() => setExtraSection(null)}
            className="text-xs font-medium text-indigo-600 underline underline-offset-2 dark:text-indigo-300"
          >
            العودة إلى التبويب الحالي
          </button>
        )}
      </div>

      {subpage === 'changelog' && !extraSection && (
        <div className="rounded-2xl border border-slate-200 bg-white/90 p-4 text-xs leading-6 text-slate-600 dark:border-white/[0.08] dark:bg-[#0d121d]/85 dark:text-slate-300">
          يعرض هذا القسم سجل التطوير والاستمرارية الحقيقي المخزّن في الخادم والمشاريع. (لا يوجد مستودع Git مباشر داخل بيئة التشغيل لعرض سجل commits حي.)
        </div>
      )}

      <DeveloperControlCenter
        client={devClient}
        localSnapshot={localSnapshot}
        controlledSection={controlledSection}
        onControlledSectionChange={(next) => {
          const mapped = DEV_SECTION_TO_SUBPAGE[next];
          if (mapped) {
            setExtraSection(null);
            onSelectSubpage(mapped);
          } else {
            setExtraSection(next);
          }
        }}
        hideSectionNav
        onCloseToChat={onOpenDeveloperChat}
        onOpenBackupTab={onOpenBackupTab}
        onRefreshEngineHealth={onRefreshEngineHealth}
      />
    </PageShell>
  );
}
