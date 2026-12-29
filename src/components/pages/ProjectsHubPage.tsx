import type { ContinuityActionResult } from '../../hooks/useContinuity';
import type {
  CreateProjectInput,
  StageProposalInput,
  UpdateProjectMetadataInput,
} from '../../core/continuity/continuityService';
import type {
  NavigationScope,
  ProjectsSubpage,
} from '../../core/navigation/navigationEngine';
import type {
  ContinuityProject,
  IssueSeverity,
  ReferenceType,
  TaskPriority,
  TaskStatus,
} from '../../types/continuity';
import { WorkspaceView } from '../continuity/WorkspaceView';
import { PageShell } from './PageShell';

interface ProjectsHubPageProps {
  scope: NavigationScope;
  subpage: ProjectsSubpage;
  projects: ContinuityProject[];
  activeProject: ContinuityProject | null;
  hasCompletedWelcome: boolean;
  storageError: string | null;
  noticeMessage: string | null;
  onSelectSubpage: (subpage: ProjectsSubpage) => void;
  onBackToChat: () => void;
  onSwitchScope: () => void;
  onOpenBackupSettings: () => void;
  onClearNotice: () => void;
  onCompleteWelcome: () => void;
  onCreateProject: (
    input: CreateProjectInput
  ) => ContinuityActionResult & { projectId?: string };
  onOpenProject: (projectId: string) => void;
  onCloseProject: () => void;
  onUpdateMetadata: (
    projectId: string,
    patch: UpdateProjectMetadataInput
  ) => ContinuityActionResult;
  onArchiveProject: (projectId: string) => ContinuityActionResult;
  onRestoreProject: (projectId: string) => ContinuityActionResult;
  onAddDecision: (
    projectId: string,
    input: { title: string; rationale: string }
  ) => ContinuityActionResult;
  onReviseDecision: (
    projectId: string,
    decisionId: string,
    input: { title: string; rationale: string; reason?: string }
  ) => ContinuityActionResult;
  onSupersedeDecision: (
    projectId: string,
    decisionId: string,
    reason: string
  ) => ContinuityActionResult;
  onAddIssue: (
    projectId: string,
    input: { title: string; details?: string; severity?: IssueSeverity }
  ) => ContinuityActionResult;
  onResolveIssue: (
    projectId: string,
    issueId: string,
    resolutionNote: string
  ) => ContinuityActionResult;
  onAddTask: (
    projectId: string,
    input: { title: string; notes?: string; priority?: TaskPriority }
  ) => ContinuityActionResult;
  onSetTaskStatus: (
    projectId: string,
    taskId: string,
    status: TaskStatus
  ) => ContinuityActionResult;
  onCompleteTaskWithEvidence: (
    projectId: string,
    taskId: string,
    input: { evidence: string; confirmedByUser: boolean }
  ) => ContinuityActionResult;
  onAddAchievement: (
    projectId: string,
    input: { title: string; evidence: string; confirmedByUser: boolean }
  ) => ContinuityActionResult;
  onAddReference: (
    projectId: string,
    input: { label: string; type: ReferenceType; target: string; note?: string }
  ) => ContinuityActionResult;
  onRemoveReference: (
    projectId: string,
    referenceId: string
  ) => ContinuityActionResult;
  onStageProposal: (
    projectId: string,
    input: StageProposalInput
  ) => ContinuityActionResult;
  onApproveProposal: (
    projectId: string,
    proposalId: string
  ) => ContinuityActionResult;
  onRejectProposal: (
    projectId: string,
    proposalId: string
  ) => ContinuityActionResult;
}

const PRIORITY_LABELS: Record<TaskPriority, string> = {
  high: 'مرتفعة',
  medium: 'متوسطة',
  low: 'منخفضة',
};

const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  pending: 'معلّقة',
  in_progress: 'قيد التنفيذ',
};

export function ProjectsHubPage({
  scope,
  subpage,
  projects,
  activeProject,
  hasCompletedWelcome,
  storageError,
  noticeMessage,
  onSelectSubpage,
  onBackToChat,
  onSwitchScope,
  onOpenBackupSettings,
  onClearNotice,
  onCompleteWelcome,
  onCreateProject,
  onOpenProject,
  onCloseProject,
  onUpdateMetadata,
  onArchiveProject,
  onRestoreProject,
  onAddDecision,
  onReviseDecision,
  onSupersedeDecision,
  onAddIssue,
  onResolveIssue,
  onAddTask,
  onSetTaskStatus,
  onCompleteTaskWithEvidence,
  onAddAchievement,
  onAddReference,
  onRemoveReference,
  onStageProposal,
  onApproveProposal,
  onRejectProposal,
}: ProjectsHubPageProps) {
  const allTasks = projects.flatMap((project) =>
    project.upcomingTasks.map((task) => ({
      projectId: project.id,
      projectName: project.name,
      task,
    }))
  );
  const allAchievements = projects.flatMap((project) =>
    project.verifiedAchievements.map((achievement) => ({
      projectId: project.id,
      projectName: project.name,
      achievement,
    }))
  );
  const allDecisions = projects.flatMap((project) =>
    project.decisions.map((decision) => ({
      projectId: project.id,
      projectName: project.name,
      decision,
    }))
  );

  const renderContent = () => {
    if (subpage === 'tasks') {
      return (
        <div className="space-y-6">
          {/* Tasks summary strip */}
          <div className="grid grid-cols-1 gap-3 border-b border-slate-200 pb-5 dark:border-white/[0.08] sm:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-white/90 p-4 dark:border-white/[0.08] dark:bg-[#0d121d]/85">
              <p className="text-xs text-slate-500 dark:text-slate-400">المهام المفتوحة</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                {allTasks.length}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white/90 p-4 dark:border-white/[0.08] dark:bg-[#0d121d]/85">
              <p className="text-xs text-slate-500 dark:text-slate-400">القرارات الموثقة</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                {allDecisions.length}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white/90 p-4 dark:border-white/[0.08] dark:bg-[#0d121d]/85">
              <p className="text-xs text-slate-500 dark:text-slate-400">الإنجازات والإصدارات الموثقة</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                {allAchievements.length}
              </p>
            </div>
          </div>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                مهام المشاريع الحالية
              </h2>
              <button
                type="button"
                onClick={() => onSelectSubpage('new')}
                className="min-h-[36px] whitespace-nowrap rounded-lg px-3 text-xs font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-300 dark:hover:bg-indigo-500/10"
              >
                إنشاء مشروع جديد
              </button>
            </div>

            {allTasks.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white/70 p-8 text-center dark:border-white/10 dark:bg-white/[0.02]">
                <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                  لا توجد مهام مسجلة في مشاريعك بعد.
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  افتح أي مشروع لإضافة المهام والقرارات ومتابعة التنفيذ.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white/90 dark:border-white/[0.08] dark:bg-[#0d121d]/85">
                <table className="w-full min-w-[560px] text-right text-xs">
                  <thead className="border-b border-slate-200 text-slate-500 dark:border-white/[0.08] dark:text-slate-400">
                    <tr>
                      <th className="px-4 py-3 font-semibold">المهمة</th>
                      <th className="px-4 py-3 font-semibold">المشروع</th>
                      <th className="px-4 py-3 font-semibold">الأولوية</th>
                      <th className="px-4 py-3 font-semibold">الحالة</th>
                      <th className="px-4 py-3 font-semibold">إجراء</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70 dark:divide-white/[0.06]">
                    {allTasks.map(({ projectId, projectName, task }) => (
                      <tr
                        key={`${projectId}-${task.id}`}
                        className="hover:bg-slate-50/80 dark:hover:bg-white/[0.03]"
                      >
                        <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100">
                          {task.title}
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                          {projectName}
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                          {PRIORITY_LABELS[task.priority]}
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                          <button
                            type="button"
                            onClick={() =>
                              onSetTaskStatus(
                                projectId,
                                task.id,
                                task.status === 'pending' ? 'in_progress' : 'pending'
                              )
                            }
                            title="تغيير حالة المهمة"
                            className="rounded-md border border-slate-200/80 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:border-indigo-400/40 dark:hover:bg-indigo-500/15 dark:hover:text-indigo-200"
                          >
                            {TASK_STATUS_LABELS[task.status]}
                          </button>
                        </td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => onOpenProject(projectId)}
                            className="font-medium text-indigo-600 hover:underline dark:text-indigo-300"
                          >
                            فتح المشروع
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="space-y-3">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              الإنجازات الموثقة بالأدلة
            </h2>
            {allAchievements.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-slate-300 bg-white/70 p-6 text-center text-xs text-slate-500 dark:border-white/10 dark:bg-white/[0.02] dark:text-slate-400">
                لم يتم توثيق أي إنجاز أو إصدار بعد.
              </p>
            ) : (
              <ul className="divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white/90 dark:divide-white/[0.06] dark:border-white/[0.08] dark:bg-[#0d121d]/85">
                {allAchievements.map(({ projectId, projectName, achievement }) => (
                  <li key={`${projectId}-${achievement.id}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs">
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 dark:text-slate-100">
                        {achievement.title}
                      </p>
                      <p className="mt-0.5 text-slate-500 dark:text-slate-400">
                        {projectName} · {achievement.evidence}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenProject(projectId)}
                      className="shrink-0 font-medium text-indigo-600 hover:underline dark:text-indigo-300"
                    >
                      عرض المشروع
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      );
    }

    if (subpage === 'backups') {
      return (
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white/90 p-5 dark:border-white/[0.08] dark:bg-[#0d121d]/85">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              النسخ الاحتياطي والاستعادة المحلية (JSON)
            </h2>
            <p className="mt-1.5 max-w-2xl text-sm leading-6 text-slate-600 dark:text-slate-400">
              يتضمن التصدير الحالي المحادثات، ومشاريع الاستمرارية، والذاكرة طويلة المدى المعتمدة، ومسودات استوديو المحتوى في ملف JSON واحد يمكنك استعادته بأمان على أي جهاز.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
              <span>
                عدد المشاريع الحالية:{' '}
                <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {projects.length}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>التخزين: محلي داخل المتصفح (لا توجد مزامنة سحابية تلقائية بعد)</span>
            </div>
            <div className="mt-5">
              <button
                type="button"
                onClick={onOpenBackupSettings}
                className="min-h-[42px] whitespace-nowrap rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white transition-colors hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
              >
                فتح أداة التصدير والاستيراد (JSON)
              </button>
            </div>
          </div>

          <div className="rounded-2xl border border-amber-200/80 bg-amber-50/70 p-4 text-xs leading-6 text-amber-900 dark:border-amber-400/25 dark:bg-amber-500/[0.08] dark:text-amber-100/90">
            ملاحظة معمارية: ملفات المكتبة المفهرسة على الخادم (`AssetStorePort`) وسجلات الوكيل محفوظة بشكل مستقل في مجلد بيانات الخادم، ولا تُدرج تلقائياً بعد داخل نسخة JSON المحلية للمتصفح.
          </div>
        </div>
      );
    }

    if (subpage === 'detail' && !activeProject) {
      return (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white/80 p-8 text-center dark:border-white/10 dark:bg-white/[0.02]">
          <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            لم يتم اختيار مشروع لعرض تفاصيله.
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            اختر مشروعاً من القائمة لفتح جميع القرارات والمهام والمشكلات والسجل الزمني.
          </p>
          <button
            type="button"
            onClick={() => onSelectSubpage('all')}
            className="mt-4 min-h-[40px] rounded-xl bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500"
          >
            استعراض جميع المشاريع
          </button>
        </div>
      );
    }

    return (
      <WorkspaceView
        projects={projects}
        activeProject={subpage === 'detail' ? activeProject : null}
        hasCompletedWelcome={hasCompletedWelcome}
        storageError={storageError}
        noticeMessage={noticeMessage}
        initialCreateOpen={subpage === 'new'}
        onClearNotice={onClearNotice}
        onCompleteWelcome={onCompleteWelcome}
        onBackToChat={onBackToChat}
        onCreateProject={onCreateProject}
        onOpenProject={onOpenProject}
        onCloseProject={onCloseProject}
        onUpdateMetadata={onUpdateMetadata}
        onArchiveProject={onArchiveProject}
        onRestoreProject={onRestoreProject}
        onAddDecision={onAddDecision}
        onReviseDecision={onReviseDecision}
        onSupersedeDecision={onSupersedeDecision}
        onAddIssue={onAddIssue}
        onResolveIssue={onResolveIssue}
        onAddTask={onAddTask}
        onSetTaskStatus={onSetTaskStatus}
        onCompleteTaskWithEvidence={onCompleteTaskWithEvidence}
        onAddAchievement={onAddAchievement}
        onAddReference={onAddReference}
        onRemoveReference={onRemoveReference}
        onStageProposal={onStageProposal}
        onApproveProposal={onApproveProposal}
        onRejectProposal={onRejectProposal}
      />
    );
  };

  return (
    <PageShell
      section="projects"
      subpage={subpage}
      scope={scope}
      onSelectSubpage={(next) => {
        if (next === 'all') {
          onCloseProject();
        }
        onSelectSubpage(next);
      }}
      onBackToChat={onBackToChat}
      onSwitchScope={onSwitchScope}
    >
      {renderContent()}
    </PageShell>
  );
}
