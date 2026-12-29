import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { ContinuityActionResult } from '../../hooks/useContinuity';
import type {
  CreateProjectInput,
  StageProposalInput,
  UpdateProjectMetadataInput,
} from '../../core/continuity/continuityService';
import type {
  ContinuityProject,
  IssueSeverity,
  ProjectStatus,
  ReferenceType,
  TaskPriority,
  TaskStatus,
} from '../../types/continuity';
import { detectTextDirection } from '../../utils/textDirection';
import { ProjectDetailView } from './ProjectDetailView';
import { WorkspaceWelcomeView } from './WorkspaceWelcomeView';

interface WorkspaceViewProps {
  projects: ContinuityProject[];
  activeProject: ContinuityProject | null;
  hasCompletedWelcome: boolean;
  storageError: string | null;
  noticeMessage: string | null;
  onClearNotice: () => void;
  onCompleteWelcome: () => void;
  onBackToChat: () => void;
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
  initialCreateOpen?: boolean;
}

const STATUS_LABELS: Record<ProjectStatus, string> = {
  active: 'نشط',
  paused: 'متوقف مؤقتاً',
  completed: 'مكتمل',
  archived: 'مؤرشف',
};

function formatDateLabel(timestamp: number): string {
  return new Intl.DateTimeFormat('en-GB', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestamp));
}

export function WorkspaceView({
  projects,
  activeProject,
  hasCompletedWelcome,
  storageError,
  noticeMessage,
  onClearNotice,
  onCompleteWelcome,
  onBackToChat,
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
  initialCreateOpen = false,
}: WorkspaceViewProps) {
  const [filterMode, setFilterMode] = useState<'active' | 'archived'>('active');
  const [isCreating, setIsCreating] = useState(initialCreateOpen);
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    if (initialCreateOpen) {
      setIsCreating(true);
    }
  }, [initialCreateOpen]);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [mainGoal, setMainGoal] = useState('');
  const [lastDocumentedStage, setLastDocumentedStage] = useState('');
  const [nextStep, setNextStep] = useState('');
  const [status, setStatus] = useState<Exclude<ProjectStatus, 'archived'>>('active');

  if (!hasCompletedWelcome) {
    return (
      <WorkspaceWelcomeView
        onStartWorkspace={onCompleteWelcome}
        onBackToChat={onBackToChat}
      />
    );
  }

  if (activeProject) {
    return (
      <ProjectDetailView
        project={activeProject}
        noticeMessage={storageError || noticeMessage}
        onClearNotice={onClearNotice}
        onBackToList={onCloseProject}
        onBackToChat={onBackToChat}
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
  }

  const activeProjects = projects.filter((p) => p.status !== 'archived');
  const archivedProjects = projects.filter((p) => p.status === 'archived');
  const visibleProjects =
    filterMode === 'archived' ? archivedProjects : activeProjects;

  const handleCreateSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setCreateError(null);
    const result = onCreateProject({
      name,
      description,
      mainGoal,
      status,
      lastDocumentedStage,
      nextStep,
    });
    if (!result.ok) {
      setCreateError(result.errorMessage ?? 'تعذر إنشاء المشروع.');
      return;
    }
    setName('');
    setDescription('');
    setMainGoal('');
    setLastDocumentedStage('');
    setNextStep('');
    setStatus('active');
    setIsCreating(false);
  };

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 px-3.5 py-5 sm:px-6 sm:py-7">
      {/* Header */}
      <div className="rounded-2xl border border-slate-200/90 bg-white/90 p-4 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#0d121d]/85 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-50 sm:text-2xl">
              مساحة عملي
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              ذاكرة العمل الحية لمشاريعك المستمرة: الأهداف، المراحل، القرارات، المشكلات، والخطوة القادمة.
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              تُحفظ ملفات المشاريع محلياً على هذا الجهاز بشكل مستقل عن سجل المحادثات (دون مزامنة سحابية في هذه المرحلة).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setCreateError(null);
                setIsCreating((prev) => !prev);
              }}
              className="min-h-[40px] rounded-xl bg-indigo-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              {isCreating ? 'إغلاق النموذج' : 'إنشاء مشروع جديد'}
            </button>
            <button
              type="button"
              onClick={onBackToChat}
              className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.09]"
            >
              العودة للمحادثة
            </button>
          </div>
        </div>

        {/* Filter Tabs */}
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-200/80 pt-3.5 dark:border-white/[0.08]">
          <button
            type="button"
            onClick={() => setFilterMode('active')}
            className={`min-h-[38px] rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors ${
              filterMode === 'active'
                ? 'bg-slate-900 text-white dark:bg-indigo-500'
                : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.08]'
            }`}
          >
            المشاريع النشطة ({activeProjects.length})
          </button>
          <button
            type="button"
            onClick={() => setFilterMode('archived')}
            className={`min-h-[38px] rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors ${
              filterMode === 'archived'
                ? 'bg-slate-900 text-white dark:bg-indigo-500'
                : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.08]'
            }`}
          >
            المؤرشفة ({archivedProjects.length})
          </button>
        </div>
      </div>

      {/* Notices or Storage Errors */}
      {(storageError || noticeMessage || createError) && (
        <div
          role={storageError || createError ? 'alert' : 'status'}
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${
            storageError || createError
              ? 'border-rose-300 bg-rose-50/90 text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-200'
              : 'border-indigo-200 bg-indigo-50/90 text-indigo-900 dark:border-indigo-400/30 dark:bg-[#151e32] dark:text-indigo-100'
          }`}
        >
          <span>{createError || storageError || noticeMessage}</span>
          <button
            type="button"
            onClick={() => {
              setCreateError(null);
              onClearNotice();
            }}
            className="shrink-0 text-xs font-medium underline-offset-2 hover:underline"
          >
            إخفاء
          </button>
        </div>
      )}

      {/* New Project Form */}
      {isCreating && (
        <form
          onSubmit={handleCreateSubmit}
          aria-label="نموذج إنشاء مشروع جديد"
          className="rounded-2xl border border-indigo-200 bg-white/95 p-4 dark:border-indigo-400/25 dark:bg-[#0d121d]/95 sm:p-5"
        >
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            إنشاء ملف مشروع حي جديد
          </h2>
          <div className="mt-4 grid gap-3.5 sm:grid-cols-2">
            <div>
              <label
                htmlFor="new-project-name"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                اسم المشروع *
              </label>
              <input
                id="new-project-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="مثال: تطوير نواة DROE"
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
              />
            </div>

            <div>
              <label
                htmlFor="new-project-status"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                حالة المشروع
              </label>
              <select
                id="new-project-status"
                value={status}
                onChange={(e) =>
                  setStatus(e.target.value as Exclude<ProjectStatus, 'archived'>)
                }
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
              >
                <option value="active">نشط</option>
                <option value="paused">متوقف مؤقتاً</option>
                <option value="completed">مكتمل</option>
              </select>
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="new-project-description"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                وصف المشروع
              </label>
              <textarea
                id="new-project-description"
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="نبذة موجزة عن المشروع ونطاقه..."
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
              />
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="new-project-goal"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                الهدف الرئيسي
              </label>
              <input
                id="new-project-goal"
                type="text"
                value={mainGoal}
                onChange={(e) => setMainGoal(e.target.value)}
                placeholder="ما النتيجة النهائية التي تسعى لتحقيقها؟"
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
              />
            </div>

            <div>
              <label
                htmlFor="new-project-stage"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                آخر مرحلة موثقة
              </label>
              <input
                id="new-project-stage"
                type="text"
                value={lastDocumentedStage}
                onChange={(e) => setLastDocumentedStage(e.target.value)}
                placeholder="مثال: المرحلة الأولى — التأسيس"
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
              />
            </div>

            <div>
              <label
                htmlFor="new-project-next"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                الخطوة القادمة
              </label>
              <input
                id="new-project-next"
                type="text"
                value={nextStep}
                onChange={(e) => setNextStep(e.target.value)}
                placeholder="ما الخطوة المباشرة التالية؟"
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
              />
            </div>
          </div>

          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setIsCreating(false)}
              className="min-h-[40px] rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.07]"
            >
              إلغاء
            </button>
            <button
              type="submit"
              className="min-h-[40px] rounded-xl bg-indigo-600 px-5 py-2 text-xs font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              إنشاء وفتح المشروع
            </button>
          </div>
        </form>
      )}

      {/* Projects List */}
      {visibleProjects.length === 0 ? (
        <div className="rounded-2xl border border-slate-200/80 bg-white/85 px-5 py-10 text-center dark:border-white/[0.08] dark:bg-[#0d121d]/80">
          <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
            {filterMode === 'archived'
              ? 'لا توجد مشاريع مؤرشفة حالياً.'
              : 'لا توجد مشاريع محفوظة في مساحة عملك بعد.'}
          </p>
          {filterMode === 'active' && (
            <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
              اضغط على «إنشاء مشروع جديد» لحفظ أهدافك وقراراتك وتقدمك والعودة إليها في أي وقت.
            </p>
          )}
        </div>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2">
          {visibleProjects.map((project) => (
            <li
              key={project.id}
              className="flex flex-col justify-between rounded-2xl border border-slate-200/90 bg-white/90 p-4 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#0d121d]/85"
            >
              <div>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h2
                    dir={detectTextDirection(project.name)}
                    className="text-base font-semibold text-slate-900 dark:text-slate-100"
                  >
                    {project.name}
                  </h2>
                  <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-medium text-slate-700 dark:border-white/10 dark:bg-white/[0.05] dark:text-slate-200">
                    {STATUS_LABELS[project.status]}
                  </span>
                </div>

                {project.description && (
                  <p
                    dir={detectTextDirection(project.description)}
                    className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300"
                  >
                    {project.description}
                  </p>
                )}

                <div className="mt-3 space-y-1.5 rounded-xl border border-slate-200/70 bg-slate-50/75 p-3 text-xs dark:border-white/[0.06] dark:bg-white/[0.03]">
                  <p className="text-slate-700 dark:text-slate-200">
                    <span className="font-medium text-slate-500 dark:text-slate-400">
                      آخر مرحلة:{' '}
                    </span>
                    {project.lastDocumentedStage || 'غير محددة'}
                  </p>
                  <p className="text-slate-700 dark:text-slate-200">
                    <span className="font-medium text-indigo-700 dark:text-indigo-300">
                      الخطوة القادمة:{' '}
                    </span>
                    {project.nextStep || 'لم تُحدد بعد'}
                  </p>
                  <p className="text-slate-500 dark:text-slate-400">
                    آخر تحديث:{' '}
                    <time className="font-mono tabular-nums">
                      {formatDateLabel(project.updatedAt)}
                    </time>
                  </p>
                </div>

                {project.pendingProposals.length > 0 && (
                  <p className="mt-2 text-xs font-medium text-indigo-700 dark:text-indigo-300">
                    يوجد {project.pendingProposals.length} تحديث مقترح بانتظار موافقتك
                  </p>
                )}
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-3 dark:border-white/[0.07]">
                <button
                  type="button"
                  onClick={() => onOpenProject(project.id)}
                  className="min-h-[38px] flex-1 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
                >
                  فتح المشروع
                </button>

                {project.status === 'archived' ? (
                  <button
                    type="button"
                    onClick={() => onRestoreProject(project.id)}
                    className="min-h-[38px] rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.08]"
                  >
                    استعادة
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onArchiveProject(project.id)}
                    className="min-h-[38px] rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.08]"
                  >
                    أرشفة
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
