import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { ContinuityActionResult } from '../../hooks/useContinuity';
import type { StageProposalInput, UpdateProjectMetadataInput } from '../../core/continuity/continuityService';
import type {
  ContinuityProject,
  IssueSeverity,
  ProjectDecision,
  ProjectStatus,
  ProposalTargetSection,
  ReferenceType,
  TaskPriority,
  TaskStatus,
} from '../../types/continuity';
import { detectTextDirection } from '../../utils/textDirection';

interface ProjectDetailViewProps {
  project: ContinuityProject;
  noticeMessage: string | null;
  onClearNotice: () => void;
  onBackToList: () => void;
  onBackToChat: () => void;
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

const STATUS_LABELS: Record<ProjectStatus, string> = {
  active: 'نشط',
  paused: 'متوقف مؤقتاً',
  completed: 'مكتمل',
  archived: 'مؤرشف',
};

const SEVERITY_LABELS: Record<IssueSeverity, string> = {
  low: 'منخفضة',
  medium: 'متوسطة',
  high: 'عالية',
};

const PRIORITY_LABELS: Record<TaskPriority, string> = {
  high: 'أولوية عالية',
  medium: 'أولوية متوسطة',
  low: 'أولوية منخفضة',
};

function formatDateTime(ts: number): string {
  return new Intl.DateTimeFormat('en-GB', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ts));
}

export function ProjectDetailView({
  project,
  noticeMessage,
  onClearNotice,
  onBackToList,
  onBackToChat,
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
}: ProjectDetailViewProps) {
  const [formError, setFormError] = useState<string | null>(null);

  // Edit metadata toggle & state
  const [isEditingMeta, setIsEditingMeta] = useState(false);
  const [metaName, setMetaName] = useState(project.name);
  const [metaDescription, setMetaDescription] = useState(project.description);
  const [metaMainGoal, setMetaMainGoal] = useState(project.mainGoal);
  const [metaStatus, setMetaStatus] = useState<ProjectStatus>(project.status);
  const [metaStage, setMetaStage] = useState(project.lastDocumentedStage);
  const [metaNextStep, setMetaNextStep] = useState(project.nextStep);

  useEffect(() => {
    setIsEditingMeta(false);
    setMetaName(project.name);
    setMetaDescription(project.description);
    setMetaMainGoal(project.mainGoal);
    setMetaStatus(project.status);
    setMetaStage(project.lastDocumentedStage);
    setMetaNextStep(project.nextStep);
    setFormError(null);
  }, [
    project.id,
    project.name,
    project.description,
    project.mainGoal,
    project.status,
    project.lastDocumentedStage,
    project.nextStep,
  ]);

  // Stage proposal state
  const [isStagingProposal, setIsStagingProposal] = useState(false);
  const [proposalTarget, setProposalTarget] =
    useState<ProposalTargetSection>('next_step');
  const [proposalTitle, setProposalTitle] = useState('');
  const [proposalDetails, setProposalDetails] = useState('');
  const [proposalEvidence, setProposalEvidence] = useState('');
  const [proposalDecisionId, setProposalDecisionId] = useState('');

  // Verified achievement form
  const [isAddingAchievement, setIsAddingAchievement] = useState(false);
  const [achTitle, setAchTitle] = useState('');
  const [achEvidence, setAchEvidence] = useState('');
  const [achConfirmed, setAchConfirmed] = useState(false);

  // Task completion confirmation state
  const [completingTaskId, setCompletingTaskId] = useState<string | null>(null);
  const [taskCompletionEvidence, setTaskCompletionEvidence] = useState('');
  const [taskCompletionConfirmed, setTaskCompletionConfirmed] = useState(false);

  // New task form
  const [isAddingTask, setIsAddingTask] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskNotes, setTaskNotes] = useState('');
  const [taskPriority, setTaskPriority] = useState<TaskPriority>('medium');

  // Decisions forms
  const [isAddingDecision, setIsAddingDecision] = useState(false);
  const [decisionTitle, setDecisionTitle] = useState('');
  const [decisionRationale, setDecisionRationale] = useState('');
  const [editingDecision, setEditingDecision] = useState<ProjectDecision | null>(null);
  const [revTitle, setRevTitle] = useState('');
  const [revRationale, setRevRationale] = useState('');
  const [revReason, setRevReason] = useState('');
  const [supersedingDecisionId, setSupersedingDecisionId] = useState<string | null>(
    null
  );
  const [supersedeReason, setSupersedeReason] = useState('');

  // Issues forms
  const [isAddingIssue, setIsAddingIssue] = useState(false);
  const [issueTitle, setIssueTitle] = useState('');
  const [issueDetails, setIssueDetails] = useState('');
  const [issueSeverity, setIssueSeverity] = useState<IssueSeverity>('medium');
  const [resolvingIssueId, setResolvingIssueId] = useState<string | null>(null);
  const [resolutionNote, setResolutionNote] = useState('');

  // References form
  const [isAddingRef, setIsAddingRef] = useState(false);
  const [refType, setRefType] = useState<ReferenceType>('file');
  const [refLabel, setRefLabel] = useState('');
  const [refTarget, setRefTarget] = useState('');
  const [refNote, setRefNote] = useState('');

  const openIssues = project.openIssues.filter((i) => i.status === 'open');
  const resolvedIssues = project.openIssues.filter((i) => i.status === 'resolved');
  const activeDecisions = project.decisions.filter((d) => d.status !== 'superseded');

  const runAction = (action: () => ContinuityActionResult, onSuccess?: () => void) => {
    setFormError(null);
    const result = action();
    if (!result.ok) {
      setFormError(result.errorMessage ?? 'تعذر إتمام الإجراء.');
      return;
    }
    onSuccess?.();
  };

  const handleSaveMetadata = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    runAction(
      () =>
        onUpdateMetadata(project.id, {
          name: metaName,
          description: metaDescription,
          mainGoal: metaMainGoal,
          status: metaStatus,
          lastDocumentedStage: metaStage,
          nextStep: metaNextStep,
        }),
      () => setIsEditingMeta(false)
    );
  };

  const handleStageProposalSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    runAction(
      () =>
        onStageProposal(project.id, {
          targetSection: proposalTarget,
          proposedTitle: proposalTitle,
          proposedDetails: proposalDetails,
          targetEntityId:
            proposalTarget === 'revise_decision'
              ? proposalDecisionId || activeDecisions[0]?.id
              : undefined,
          evidence:
            proposalTarget === 'verify_achievement' ? proposalEvidence : undefined,
          sourceLabel: 'اقتراح مسجل للمراجعة',
        }),
      () => {
        setProposalTitle('');
        setProposalDetails('');
        setProposalEvidence('');
        setIsStagingProposal(false);
      }
    );
  };

  const handleAddAchievementSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    runAction(
      () =>
        onAddAchievement(project.id, {
          title: achTitle,
          evidence: achEvidence,
          confirmedByUser: achConfirmed,
        }),
      () => {
        setAchTitle('');
        setAchEvidence('');
        setAchConfirmed(false);
        setIsAddingAchievement(false);
      }
    );
  };

  const handleAddTaskSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    runAction(
      () =>
        onAddTask(project.id, {
          title: taskTitle,
          notes: taskNotes,
          priority: taskPriority,
        }),
      () => {
        setTaskTitle('');
        setTaskNotes('');
        setTaskPriority('medium');
        setIsAddingTask(false);
      }
    );
  };

  const handleCompleteTaskSubmit = (
    event: FormEvent<HTMLFormElement>,
    taskId: string
  ) => {
    event.preventDefault();
    runAction(
      () =>
        onCompleteTaskWithEvidence(project.id, taskId, {
          evidence: taskCompletionEvidence,
          confirmedByUser: taskCompletionConfirmed,
        }),
      () => {
        setCompletingTaskId(null);
        setTaskCompletionEvidence('');
        setTaskCompletionConfirmed(false);
      }
    );
  };

  const handleAddDecisionSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    runAction(
      () =>
        onAddDecision(project.id, {
          title: decisionTitle,
          rationale: decisionRationale,
        }),
      () => {
        setDecisionTitle('');
        setDecisionRationale('');
        setIsAddingDecision(false);
      }
    );
  };

  const handleReviseDecisionSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingDecision) return;
    runAction(
      () =>
        onReviseDecision(project.id, editingDecision.id, {
          title: revTitle,
          rationale: revRationale,
          reason: revReason,
        }),
      () => {
        setEditingDecision(null);
        setRevTitle('');
        setRevRationale('');
        setRevReason('');
      }
    );
  };

  const handleSupersedeDecisionSubmit = (
    event: FormEvent<HTMLFormElement>,
    decisionId: string
  ) => {
    event.preventDefault();
    runAction(
      () => onSupersedeDecision(project.id, decisionId, supersedeReason),
      () => {
        setSupersedingDecisionId(null);
        setSupersedeReason('');
      }
    );
  };

  const handleAddIssueSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    runAction(
      () =>
        onAddIssue(project.id, {
          title: issueTitle,
          details: issueDetails,
          severity: issueSeverity,
        }),
      () => {
        setIssueTitle('');
        setIssueDetails('');
        setIssueSeverity('medium');
        setIsAddingIssue(false);
      }
    );
  };

  const handleResolveIssueSubmit = (
    event: FormEvent<HTMLFormElement>,
    issueId: string
  ) => {
    event.preventDefault();
    runAction(
      () => onResolveIssue(project.id, issueId, resolutionNote),
      () => {
        setResolvingIssueId(null);
        setResolutionNote('');
      }
    );
  };

  const handleAddReferenceSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    runAction(
      () =>
        onAddReference(project.id, {
          label: refLabel,
          type: refType,
          target: refTarget,
          note: refNote,
        }),
      () => {
        setRefLabel('');
        setRefTarget('');
        setRefNote('');
        setIsAddingRef(false);
      }
    );
  };

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 px-3.5 py-5 sm:px-6 sm:py-7">
      {/* Header & Navigation */}
      <div className="rounded-2xl border border-slate-200/90 bg-white/90 p-4 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#0d121d]/85 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-200/80 pb-3.5 dark:border-white/[0.08]">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onBackToList}
              className="min-h-[38px] rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.09]"
            >
              كل المشاريع
            </button>
            <button
              type="button"
              onClick={onBackToChat}
              className="min-h-[38px] rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.09]"
            >
              العودة للمحادثة
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setIsEditingMeta((prev) => !prev)}
              className="min-h-[38px] rounded-lg border border-indigo-500/30 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-100 dark:border-indigo-400/30 dark:bg-indigo-500/15 dark:text-indigo-200 dark:hover:bg-indigo-500/25"
            >
              {isEditingMeta ? 'إلغاء التعديل' : 'تعديل بيانات المشروع'}
            </button>

            <button
              type="button"
              onClick={() => setIsStagingProposal((prev) => !prev)}
              className="min-h-[38px] rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.09]"
            >
              {isStagingProposal ? 'إغلاق نموذج الاقتراح' : 'اقتراح تحديث للمراجعة'}
            </button>

            {project.status === 'archived' ? (
              <button
                type="button"
                onClick={() => runAction(() => onRestoreProject(project.id))}
                className="min-h-[38px] rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.09]"
              >
                استعادة المشروع
              </button>
            ) : (
              <button
                type="button"
                onClick={() => runAction(() => onArchiveProject(project.id))}
                className="min-h-[38px] rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.09]"
              >
                أرشفة المشروع
              </button>
            )}
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1
                dir={detectTextDirection(project.name)}
                className="text-xl font-semibold text-slate-900 dark:text-slate-50 sm:text-2xl"
              >
                {project.name}
              </h1>
              <span className="rounded-md border border-indigo-200 bg-indigo-50/80 px-2 py-0.5 text-xs font-medium text-indigo-700 dark:border-indigo-400/25 dark:bg-indigo-500/15 dark:text-indigo-200">
                {STATUS_LABELS[project.status]}
              </span>
            </div>

            {project.description && (
              <p
                dir={detectTextDirection(project.description)}
                className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300"
              >
                {project.description}
              </p>
            )}
          </div>

          <div className="shrink-0 text-xs text-slate-500 dark:text-slate-400">
            <p>
              آخر تحديث:{' '}
              <time className="font-mono tabular-nums">
                {formatDateTime(project.updatedAt)}
              </time>
            </p>
            <p className="mt-1">
              تاريخ الإنشاء:{' '}
              <time className="font-mono tabular-nums">
                {formatDateTime(project.createdAt)}
              </time>
            </p>
          </div>
        </div>

        {/* Immediate Continuity Strip: Goal, Last Stage, Next Step */}
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/90 p-3.5 dark:border-white/[0.07] dark:bg-white/[0.03]">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              الهدف الرئيسي
            </p>
            <p
              dir={detectTextDirection(project.mainGoal || 'غير محدد')}
              className="mt-1.5 text-sm font-medium leading-relaxed text-slate-900 dark:text-slate-100"
            >
              {project.mainGoal || 'لم يتم تحديد هدف رئيسي بعد.'}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200/80 bg-slate-50/90 p-3.5 dark:border-white/[0.07] dark:bg-white/[0.03]">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              آخر نقطة موثقة
            </p>
            <p
              dir={detectTextDirection(project.lastDocumentedStage || 'غير محددة')}
              className="mt-1.5 text-sm font-medium leading-relaxed text-slate-900 dark:text-slate-100"
            >
              {project.lastDocumentedStage || 'غير محددة بعد.'}
            </p>
          </div>

          <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/70 p-3.5 dark:border-indigo-400/20 dark:bg-[#151e32]/75">
            <p className="text-xs font-medium text-indigo-700 dark:text-indigo-300">
              الخطوة التالية المقترحة
            </p>
            <p
              dir={detectTextDirection(project.nextStep || 'غير محددة')}
              className="mt-1.5 text-sm font-medium leading-relaxed text-slate-900 dark:text-slate-100"
            >
              {project.nextStep || 'أضف الخطوة التالية لاستكمال العمل.'}
            </p>
          </div>
        </div>
      </div>

      {/* Feedback & Errors */}
      {(formError || noticeMessage) && (
        <div
          role={formError ? 'alert' : 'status'}
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${
            formError
              ? 'border-rose-300 bg-rose-50/90 text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-200'
              : 'border-indigo-200 bg-indigo-50/90 text-indigo-900 dark:border-indigo-400/30 dark:bg-[#151e32] dark:text-indigo-100'
          }`}
        >
          <span>{formError || noticeMessage}</span>
          <button
            type="button"
            onClick={() => {
              setFormError(null);
              onClearNotice();
            }}
            className="shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium underline-offset-2 hover:underline"
          >
            إخفاء
          </button>
        </div>
      )}

      {/* Edit Project Metadata Form */}
      {isEditingMeta && (
        <form
          onSubmit={handleSaveMetadata}
          aria-label="تعديل بيانات المشروع"
          className="rounded-2xl border border-indigo-200 bg-white/95 p-4 dark:border-indigo-400/25 dark:bg-[#0d121d]/95 sm:p-5"
        >
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            تعديل بيانات المشروع الأساسية
          </h2>
          <div className="mt-4 grid gap-3.5 sm:grid-cols-2">
            <div>
              <label
                htmlFor="edit-project-name"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                اسم المشروع
              </label>
              <input
                id="edit-project-name"
                type="text"
                required
                value={metaName}
                onChange={(e) => setMetaName(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
              />
            </div>

            <div>
              <label
                htmlFor="edit-project-status"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                حالة المشروع
              </label>
              <select
                id="edit-project-status"
                value={metaStatus}
                onChange={(e) => setMetaStatus(e.target.value as ProjectStatus)}
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
              >
                <option value="active">نشط</option>
                <option value="paused">متوقف مؤقتاً</option>
                <option value="completed">مكتمل</option>
                <option value="archived">مؤرشف</option>
              </select>
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="edit-project-desc"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                وصف المشروع
              </label>
              <textarea
                id="edit-project-desc"
                rows={2}
                value={metaDescription}
                onChange={(e) => setMetaDescription(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
              />
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="edit-project-goal"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                الهدف الرئيسي
              </label>
              <input
                id="edit-project-goal"
                type="text"
                value={metaMainGoal}
                onChange={(e) => setMetaMainGoal(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
              />
            </div>

            <div>
              <label
                htmlFor="edit-project-stage"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                آخر مرحلة موثقة
              </label>
              <input
                id="edit-project-stage"
                type="text"
                value={metaStage}
                onChange={(e) => setMetaStage(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
              />
            </div>

            <div>
              <label
                htmlFor="edit-project-next"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                الخطوة القادمة
              </label>
              <input
                id="edit-project-next"
                type="text"
                value={metaNextStep}
                onChange={(e) => setMetaNextStep(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
              />
            </div>
          </div>

          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setIsEditingMeta(false)}
              className="min-h-[40px] rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.07]"
            >
              إلغاء
            </button>
            <button
              type="submit"
              className="min-h-[40px] rounded-xl bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              حفظ التعديلات
            </button>
          </div>
        </form>
      )}

      {/* Stage Proposal Form (Explicit Approval Control) */}
      {isStagingProposal && (
        <form
          onSubmit={handleStageProposalSubmit}
          aria-label="اقتراح تحديث للمراجعة"
          className="rounded-2xl border border-indigo-200 bg-white/95 p-4 dark:border-indigo-400/25 dark:bg-[#0d121d]/95 sm:p-5"
        >
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            إضافة تحديث مقترح للمراجعة
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            لا يتم تعديل ذاكرة المشروع تلقائياً؛ سيظهر الاقتراح في قائمة المراجعة لتقبله أو ترفضه.
          </p>

          <div className="mt-3.5 grid gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="proposal-target-select"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                نوع التحديث المقترح
              </label>
              <select
                id="proposal-target-select"
                value={proposalTarget}
                onChange={(e) =>
                  setProposalTarget(e.target.value as ProposalTargetSection)
                }
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
              >
                <option value="next_step">تحديث الخطوة القادمة</option>
                <option value="last_stage">تحديث آخر مرحلة موثقة</option>
                <option value="main_goal">تحديث الهدف الرئيسي</option>
                <option value="add_task">إضافة مهمة قادمة مقترحة</option>
                <option value="add_decision">إضافة قرار جديد مقترح</option>
                <option value="revise_decision" disabled={activeDecisions.length === 0}>
                  تعديل قرار سابق
                </option>
                <option value="add_issue">إضافة مشكلة مفتوحة مقترحة</option>
                <option value="verify_achievement">توثيق إنجاز محقق</option>
              </select>
            </div>

            {proposalTarget === 'revise_decision' && activeDecisions.length > 0 && (
              <div>
                <label
                  htmlFor="proposal-decision-id"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  القرار المستهدف
                </label>
                <select
                  id="proposal-decision-id"
                  value={proposalDecisionId || activeDecisions[0].id}
                  onChange={(e) => setProposalDecisionId(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
                >
                  {activeDecisions.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="sm:col-span-2">
              <label
                htmlFor="proposal-title-input"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                المحتوى المقترح
              </label>
              <input
                id="proposal-title-input"
                type="text"
                required
                value={proposalTitle}
                onChange={(e) => setProposalTitle(e.target.value)}
                placeholder="اكتب التحديث أو القرار أو المهمة المقترحة..."
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
              />
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="proposal-details-input"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                التفاصيل أو السبب (مطلوب للقرارات)
              </label>
              <textarea
                id="proposal-details-input"
                rows={2}
                value={proposalDetails}
                onChange={(e) => setProposalDetails(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
              />
            </div>

            {proposalTarget === 'verify_achievement' && (
              <div className="sm:col-span-2">
                <label
                  htmlFor="proposal-evidence-input"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  دليل التحقق المطلوب
                </label>
                <input
                  id="proposal-evidence-input"
                  type="text"
                  required
                  value={proposalEvidence}
                  onChange={(e) => setProposalEvidence(e.target.value)}
                  placeholder="مثال: نتيجة اختبار، رابط مراجعة، أو تأكيد تنفيذي"
                  className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
                />
              </div>
            )}
          </div>

          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setIsStagingProposal(false)}
              className="min-h-[40px] rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.07]"
            >
              إلغاء
            </button>
            <button
              type="submit"
              className="min-h-[40px] rounded-xl bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              إرسال لقائمة المراجعة
            </button>
          </div>
        </form>
      )}

      {/* Pending Proposals Queue (Explicit Approval Control) */}
      <section
        aria-labelledby="continuity-proposals-heading"
        className="rounded-2xl border border-slate-200/90 bg-white/90 p-4 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#0d121d]/85 sm:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2
              id="continuity-proposals-heading"
              className="text-base font-semibold text-slate-900 dark:text-slate-100"
            >
              التحديثات والمهام المقترحة بانتظار الموافقة ({project.pendingProposals.length})
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              قسم منفصل للمراجعة: لا يدخل أي اقتراح إلى ذاكرة المشروع أو الإنجازات إلا بعد موافقتك الصريحة.
            </p>
          </div>
        </div>

        {project.pendingProposals.length === 0 ? (
          <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
            لا توجد تحديثات معلقة للمراجعة حالياً.
          </p>
        ) : (
          <ul className="mt-3.5 space-y-3">
            {project.pendingProposals.map((proposal) => (
              <li
                key={proposal.id}
                className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3.5 dark:border-indigo-400/25 dark:bg-[#151e32]/80"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-indigo-700 dark:text-indigo-300">
                    {proposal.summary} · {proposal.sourceLabel}
                  </span>
                  <time className="font-mono text-xs text-slate-500 dark:text-slate-400">
                    {formatDateTime(proposal.createdAt)}
                  </time>
                </div>

                <p
                  dir={detectTextDirection(proposal.proposedTitle)}
                  className="mt-1.5 text-sm font-medium text-slate-900 dark:text-slate-100"
                >
                  {proposal.proposedTitle}
                </p>

                {proposal.proposedDetails && (
                  <p
                    dir={detectTextDirection(proposal.proposedDetails)}
                    className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300"
                  >
                    {proposal.proposedDetails}
                  </p>
                )}

                {proposal.evidence && (
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                    الدليل المقترح: {proposal.evidence}
                  </p>
                )}

                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      runAction(() => onApproveProposal(project.id, proposal.id))
                    }
                    className="min-h-[38px] rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
                  >
                    اعتماد التغيير
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      runAction(() => onRejectProposal(project.id, proposal.id))
                    }
                    className="min-h-[38px] rounded-lg border border-rose-300 bg-white px-3.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-400/30 dark:bg-transparent dark:text-rose-300 dark:hover:bg-rose-500/15"
                  >
                    رفض الاقتراح
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Main Split: Verified Achievements vs Upcoming Tasks */}
      <div className="grid gap-5 lg:grid-cols-2">
        {/* Verified Achievements */}
        <section
          aria-labelledby="continuity-achievements-heading"
          className="rounded-2xl border border-slate-200/90 bg-white/90 p-4 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#0d121d]/85 sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2
                id="continuity-achievements-heading"
                className="text-base font-semibold text-slate-900 dark:text-slate-100"
              >
                ما تم إنجازه فعلياً ({project.verifiedAchievements.length})
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                الإنجازات التي تم التحقق منها بدليل وتأكيد صريح فقط.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsAddingAchievement((prev) => !prev)}
              className="min-h-[36px] rounded-lg border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.09]"
            >
              {isAddingAchievement ? 'إلغاء' : 'توثيق إنجاز'}
            </button>
          </div>

          {isAddingAchievement && (
            <form
              onSubmit={handleAddAchievementSubmit}
              className="mt-3.5 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/90 p-3 dark:border-white/10 dark:bg-white/[0.03]"
            >
              <input
                type="text"
                required
                value={achTitle}
                onChange={(e) => setAchTitle(e.target.value)}
                placeholder="عنوان الإنجاز المكتمل..."
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
              />
              <input
                type="text"
                required
                value={achEvidence}
                onChange={(e) => setAchEvidence(e.target.value)}
                placeholder="الدليل أو نتيجة التحقق (إلزامي)..."
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
              />
              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={achConfirmed}
                  onChange={(e) => setAchConfirmed(e.target.checked)}
                />
                <span>أؤكد أن هذا الإنجاز قد تم التحقق منه فعلياً.</span>
              </label>
              <button
                type="submit"
                className="min-h-[38px] rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
              >
                حفظ الإنجاز المحقق
              </button>
            </form>
          )}

          {project.verifiedAchievements.length === 0 ? (
            <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
              لم يتم توثيق إنجازات محققة بعد.
            </p>
          ) : (
            <ul className="mt-3.5 space-y-2.5">
              {project.verifiedAchievements.map((item) => (
                <li
                  key={item.id}
                  className="rounded-xl border border-slate-200/80 bg-slate-50/75 p-3 dark:border-white/[0.07] dark:bg-white/[0.03]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p
                      dir={detectTextDirection(item.title)}
                      className="text-sm font-medium text-slate-900 dark:text-slate-100"
                    >
                      {item.title}
                    </p>
                    <time className="font-mono text-xs text-slate-500 dark:text-slate-400">
                      {formatDateTime(item.verifiedAt)}
                    </time>
                  </div>
                  <p
                    dir={detectTextDirection(item.evidence)}
                    className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300"
                  >
                    الدليل: {item.evidence}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Upcoming Tasks (Not yet executed) */}
        <section
          aria-labelledby="continuity-tasks-heading"
          className="rounded-2xl border border-slate-200/90 bg-white/90 p-4 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#0d121d]/85 sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2
                id="continuity-tasks-heading"
                className="text-base font-semibold text-slate-900 dark:text-slate-100"
              >
                المهام القادمة ({project.upcomingTasks.length})
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                مهام لم تُنفّذ بعد؛ تتحول لإنجاز محقق فقط بعد الدليل وتأكيدك.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsAddingTask((prev) => !prev)}
              className="min-h-[36px] rounded-lg border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.09]"
            >
              {isAddingTask ? 'إلغاء' : 'إضافة مهمة'}
            </button>
          </div>

          {isAddingTask && (
            <form
              onSubmit={handleAddTaskSubmit}
              className="mt-3.5 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/90 p-3 dark:border-white/10 dark:bg-white/[0.03]"
            >
              <input
                type="text"
                required
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
                placeholder="عنوان المهمة القادمة..."
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
              />
              <input
                type="text"
                value={taskNotes}
                onChange={(e) => setTaskNotes(e.target.value)}
                placeholder="ملاحظات إضافية (اختياري)..."
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <select
                  value={taskPriority}
                  onChange={(e) => setTaskPriority(e.target.value as TaskPriority)}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
                >
                  <option value="high">أولوية عالية</option>
                  <option value="medium">أولوية متوسطة</option>
                  <option value="low">أولوية منخفضة</option>
                </select>
                <button
                  type="submit"
                  className="min-h-[38px] rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
                >
                  إضافة للمهام القادمة
                </button>
              </div>
            </form>
          )}

          {project.upcomingTasks.length === 0 ? (
            <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
              لا توجد مهام قادمة مسجلة حالياً.
            </p>
          ) : (
            <ul className="mt-3.5 space-y-2.5">
              {project.upcomingTasks.map((task) => {
                const isConfirming = completingTaskId === task.id;
                return (
                  <li
                    key={task.id}
                    className="rounded-xl border border-slate-200/80 bg-slate-50/75 p-3 dark:border-white/[0.07] dark:bg-white/[0.03]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p
                        dir={detectTextDirection(task.title)}
                        className="text-sm font-medium text-slate-900 dark:text-slate-100"
                      >
                        {task.title}
                      </p>
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        {PRIORITY_LABELS[task.priority]} ·{' '}
                        {task.status === 'in_progress' ? 'قيد التنفيذ' : 'قيد الانتظار'}
                      </span>
                    </div>

                    {task.notes && (
                      <p
                        dir={detectTextDirection(task.notes)}
                        className="mt-1 text-xs text-slate-600 dark:text-slate-300"
                      >
                        {task.notes}
                      </p>
                    )}

                    <div className="mt-2.5 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          runAction(() =>
                            onSetTaskStatus(
                              project.id,
                              task.id,
                              task.status === 'pending' ? 'in_progress' : 'pending'
                            )
                          )
                        }
                        className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.08]"
                      >
                        {task.status === 'pending' ? 'بدء التنفيذ' : 'إرجاع للانتظار'}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setCompletingTaskId(isConfirming ? null : task.id);
                          setTaskCompletionEvidence('');
                          setTaskCompletionConfirmed(false);
                        }}
                        className="min-h-[34px] rounded-lg border border-indigo-200 bg-indigo-50/90 px-2.5 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-400/25 dark:bg-indigo-500/15 dark:text-indigo-200 dark:hover:bg-indigo-500/25"
                      >
                        {isConfirming ? 'إلغاء التأكيد' : 'اعتماد كإنجاز محقق'}
                      </button>
                    </div>

                    {isConfirming && (
                      <form
                        onSubmit={(e) => handleCompleteTaskSubmit(e, task.id)}
                        className="mt-3 space-y-2 rounded-lg border border-indigo-200 bg-white p-2.5 dark:border-indigo-400/25 dark:bg-[#0b0f19]"
                      >
                        <input
                          type="text"
                          required
                          value={taskCompletionEvidence}
                          onChange={(e) => setTaskCompletionEvidence(e.target.value)}
                          placeholder="أدخل دليل التحقق أو نتيجة التنفيذ..."
                          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
                        />
                        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                          <input
                            type="checkbox"
                            checked={taskCompletionConfirmed}
                            onChange={(e) => setTaskCompletionConfirmed(e.target.checked)}
                          />
                          <span>أؤكد إتمام هذه المهمة والتحقق من نتيجتها.</span>
                        </label>
                        <button
                          type="submit"
                          className="min-h-[34px] rounded-lg bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500"
                        >
                          تأكيد الإنجاز
                        </button>
                      </form>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {/* Decisions Section (No silent deletion, preserves revision history) */}
      <section
        aria-labelledby="continuity-decisions-heading"
        className="rounded-2xl border border-slate-200/90 bg-white/90 p-4 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#0d121d]/85 sm:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2
              id="continuity-decisions-heading"
              className="text-base font-semibold text-slate-900 dark:text-slate-100"
            >
              القرارات المتخذة وأسبابها ({project.decisions.length})
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              لا يتم حذف القرارات السابقة بصمت؛ كل تعديل أو استبدال يحتفظ بالنسخة السابقة وسببه.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setIsAddingDecision((prev) => !prev)}
            className="min-h-[36px] rounded-lg border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.09]"
          >
            {isAddingDecision ? 'إلغاء' : 'إضافة قرار'}
          </button>
        </div>

        {isAddingDecision && (
          <form
            onSubmit={handleAddDecisionSubmit}
            className="mt-3.5 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/90 p-3 dark:border-white/10 dark:bg-white/[0.03]"
          >
            <input
              type="text"
              required
              value={decisionTitle}
              onChange={(e) => setDecisionTitle(e.target.value)}
              placeholder="نص القرار..."
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
            />
            <textarea
              rows={2}
              required
              value={decisionRationale}
              onChange={(e) => setDecisionRationale(e.target.value)}
              placeholder="سبب القرار والمبررات..."
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
            />
            <button
              type="submit"
              className="min-h-[38px] rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              توثيق القرار
            </button>
          </form>
        )}

        {project.decisions.length === 0 ? (
          <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
            لا توجد قرارات موثقة بعد.
          </p>
        ) : (
          <ul className="mt-3.5 space-y-3">
            {project.decisions.map((decision) => {
              const isEditingThis = editingDecision?.id === decision.id;
              const isSupersedingThis = supersedingDecisionId === decision.id;
              const statusLabel =
                decision.status === 'active'
                  ? 'معتمد'
                  : decision.status === 'revised'
                    ? 'معدّل'
                    : 'مستبدل / متوقف';

              return (
                <li
                  key={decision.id}
                  className="rounded-xl border border-slate-200/80 bg-slate-50/75 p-3.5 dark:border-white/[0.07] dark:bg-white/[0.03]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <p
                        dir={detectTextDirection(decision.title)}
                        className="text-sm font-semibold text-slate-900 dark:text-slate-100"
                      >
                        {decision.title}
                      </p>
                      <span className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-xs text-slate-600 dark:border-white/10 dark:bg-white/[0.05] dark:text-slate-300">
                        {statusLabel}
                      </span>
                    </div>
                    <time className="font-mono text-xs text-slate-500 dark:text-slate-400">
                      {formatDateTime(decision.updatedAt)}
                    </time>
                  </div>

                  <p
                    dir={detectTextDirection(decision.rationale)}
                    className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300"
                  >
                    السبب: {decision.rationale}
                  </p>

                  {decision.revisionHistory.length > 0 && (
                    <div className="mt-2.5 rounded-lg border border-slate-200/70 bg-white/70 p-2.5 text-xs dark:border-white/[0.06] dark:bg-[#0b0f19]/70">
                      <p className="font-medium text-slate-600 dark:text-slate-300">
                        النسخ السابقة المحفوظة ({decision.revisionHistory.length}):
                      </p>
                      <ul className="mt-1.5 space-y-1.5">
                        {decision.revisionHistory.map((rev, idx) => (
                          <li
                            key={`${decision.id}-rev-${idx}`}
                            className="border-r-2 border-slate-300 pr-2 text-slate-500 dark:border-white/15 dark:text-slate-400"
                          >
                            <p>القرار السابق: {rev.previousTitle}</p>
                            <p>السبب السابق: {rev.previousRationale}</p>
                            {rev.reason && <p>سبب التعديل: {rev.reason}</p>}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {decision.status !== 'superseded' && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (isEditingThis) {
                            setEditingDecision(null);
                          } else {
                            setEditingDecision(decision);
                            setRevTitle(decision.title);
                            setRevRationale(decision.rationale);
                            setRevReason('');
                            setSupersedingDecisionId(null);
                          }
                        }}
                        className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.08]"
                      >
                        {isEditingThis ? 'إلغاء التعديل' : 'تعديل القرار'}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setSupersedingDecisionId(
                            isSupersedingThis ? null : decision.id
                          );
                          setSupersedeReason('');
                          setEditingDecision(null);
                        }}
                        className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.08]"
                      >
                        {isSupersedingThis ? 'إلغاء' : 'استبدال / إيقاف القرار'}
                      </button>
                    </div>
                  )}

                  {isEditingThis && (
                    <form
                      onSubmit={handleReviseDecisionSubmit}
                      className="mt-3 space-y-2 rounded-lg border border-indigo-200 bg-white p-3 dark:border-indigo-400/25 dark:bg-[#0b0f19]"
                    >
                      <input
                        type="text"
                        required
                        value={revTitle}
                        onChange={(e) => setRevTitle(e.target.value)}
                        placeholder="نص القرار المعدل..."
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
                      />
                      <textarea
                        rows={2}
                        required
                        value={revRationale}
                        onChange={(e) => setRevRationale(e.target.value)}
                        placeholder="السبب المحدث..."
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
                      />
                      <input
                        type="text"
                        value={revReason}
                        onChange={(e) => setRevReason(e.target.value)}
                        placeholder="سبب التعديل (اختياري)..."
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
                      />
                      <button
                        type="submit"
                        className="min-h-[34px] rounded-lg bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500"
                      >
                        حفظ تعديل القرار
                      </button>
                    </form>
                  )}

                  {isSupersedingThis && (
                    <form
                      onSubmit={(e) => handleSupersedeDecisionSubmit(e, decision.id)}
                      className="mt-3 space-y-2 rounded-lg border border-rose-200 bg-white p-3 dark:border-rose-400/25 dark:bg-[#0b0f19]"
                    >
                      <input
                        type="text"
                        required
                        value={supersedeReason}
                        onChange={(e) => setSupersedeReason(e.target.value)}
                        placeholder="سبب استبدال أو إيقاف القرار..."
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
                      />
                      <button
                        type="submit"
                        className="min-h-[34px] rounded-lg bg-rose-600 px-3 py-1 text-xs font-medium text-white hover:bg-rose-500"
                      >
                        تأكيد إيقاف القرار
                      </button>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Open Issues & Project References */}
      <div className="grid gap-5 lg:grid-cols-2">
        {/* Open Issues */}
        <section
          aria-labelledby="continuity-issues-heading"
          className="rounded-2xl border border-slate-200/90 bg-white/90 p-4 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#0d121d]/85 sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2
                id="continuity-issues-heading"
                className="text-base font-semibold text-slate-900 dark:text-slate-100"
              >
                المشكلات التي لم تُحل ({openIssues.length})
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                العقبات والمشكلات المفتوحة التي تحتاج متابعة أو حلاً.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsAddingIssue((prev) => !prev)}
              className="min-h-[36px] rounded-lg border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.09]"
            >
              {isAddingIssue ? 'إلغاء' : 'إضافة مشكلة'}
            </button>
          </div>

          {isAddingIssue && (
            <form
              onSubmit={handleAddIssueSubmit}
              className="mt-3.5 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/90 p-3 dark:border-white/10 dark:bg-white/[0.03]"
            >
              <input
                type="text"
                required
                value={issueTitle}
                onChange={(e) => setIssueTitle(e.target.value)}
                placeholder="عنوان المشكلة..."
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
              />
              <textarea
                rows={2}
                value={issueDetails}
                onChange={(e) => setIssueDetails(e.target.value)}
                placeholder="تفاصيل المشكلة وأثرها..."
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <select
                  value={issueSeverity}
                  onChange={(e) =>
                    setIssueSeverity(e.target.value as IssueSeverity)
                  }
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
                >
                  <option value="low">خطورة منخفضة</option>
                  <option value="medium">خطورة متوسطة</option>
                  <option value="high">خطورة عالية</option>
                </select>
                <button
                  type="submit"
                  className="min-h-[38px] rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500"
                >
                  تسجيل المشكلة
                </button>
              </div>
            </form>
          )}

          {openIssues.length === 0 ? (
            <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
              لا توجد مشكلات مفتوحة حالياً.
            </p>
          ) : (
            <ul className="mt-3.5 space-y-2.5">
              {openIssues.map((issue) => {
                const isResolving = resolvingIssueId === issue.id;
                return (
                  <li
                    key={issue.id}
                    className="rounded-xl border border-slate-200/80 bg-slate-50/75 p-3 dark:border-white/[0.07] dark:bg-white/[0.03]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p
                        dir={detectTextDirection(issue.title)}
                        className="text-sm font-medium text-slate-900 dark:text-slate-100"
                      >
                        {issue.title}
                      </p>
                      <span className="text-xs text-rose-600 dark:text-rose-300">
                        خطورة {SEVERITY_LABELS[issue.severity]}
                      </span>
                    </div>
                    {issue.details && (
                      <p
                        dir={detectTextDirection(issue.details)}
                        className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300"
                      >
                        {issue.details}
                      </p>
                    )}

                    <div className="mt-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          setResolvingIssueId(isResolving ? null : issue.id);
                          setResolutionNote('');
                        }}
                        className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.08]"
                      >
                        {isResolving ? 'إلغاء' : 'توثيق الحل'}
                      </button>
                    </div>

                    {isResolving && (
                      <form
                        onSubmit={(e) => handleResolveIssueSubmit(e, issue.id)}
                        className="mt-2.5 space-y-2 rounded-lg border border-slate-200 bg-white p-2.5 dark:border-white/10 dark:bg-[#0b0f19]"
                      >
                        <input
                          type="text"
                          required
                          value={resolutionNote}
                          onChange={(e) => setResolutionNote(e.target.value)}
                          placeholder="كيف تم حل المشكلة؟"
                          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100"
                        />
                        <button
                          type="submit"
                          className="min-h-[34px] rounded-lg bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500"
                        >
                          حفظ الحل وإغلاق المشكلة
                        </button>
                      </form>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {resolvedIssues.length > 0 && (
            <div className="mt-4 border-t border-slate-200/80 pt-3 dark:border-white/[0.08]">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                مشكلات تم حلها ({resolvedIssues.length}):
              </p>
              <ul className="mt-2 space-y-1.5">
                {resolvedIssues.map((issue) => (
                  <li
                    key={issue.id}
                    className="rounded-lg border border-slate-200/60 bg-slate-50/50 p-2 text-xs text-slate-600 dark:border-white/[0.05] dark:bg-white/[0.02] dark:text-slate-400"
                  >
                    <p className="font-medium">{issue.title}</p>
                    {issue.resolutionNote && <p>الحل: {issue.resolutionNote}</p>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        {/* Project References (Files & Links) */}
        <section
          aria-labelledby="continuity-refs-heading"
          className="rounded-2xl border border-slate-200/90 bg-white/90 p-4 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#0d121d]/85 sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2
                id="continuity-refs-heading"
                className="text-base font-semibold text-slate-900 dark:text-slate-100"
              >
                الملفات والروابط المرتبطة ({project.references.length})
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                المسارات والروابط المرجعية الخاصة بهذا المشروع.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsAddingRef((prev) => !prev)}
              className="min-h-[36px] rounded-lg border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.09]"
            >
              {isAddingRef ? 'إلغاء' : 'إضافة مرجع'}
            </button>
          </div>

          {isAddingRef && (
            <form
              onSubmit={handleAddReferenceSubmit}
              className="mt-3.5 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/90 p-3 dark:border-white/10 dark:bg-white/[0.03]"
            >
              <div className="grid grid-cols-3 gap-2">
                <select
                  value={refType}
                  onChange={(e) => setRefType(e.target.value as ReferenceType)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
                >
                  <option value="file">ملف</option>
                  <option value="link">رابط</option>
                </select>
                <input
                  type="text"
                  required
                  value={refLabel}
                  onChange={(e) => setRefLabel(e.target.value)}
                  placeholder="الاسم أو الوصف..."
                  className="col-span-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
                />
              </div>
              <input
                type="text"
                required
                dir="ltr"
                value={refTarget}
                onChange={(e) => setRefTarget(e.target.value)}
                placeholder={
                  refType === 'link'
                    ? 'https://example.com/spec'
                    : 'src/core/continuity/continuityService.ts'
                }
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
              />
              <input
                type="text"
                value={refNote}
                onChange={(e) => setRefNote(e.target.value)}
                placeholder="ملاحظة (اختياري)..."
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100"
              />
              <button
                type="submit"
                className="min-h-[38px] rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500"
              >
                حفظ المرجع
              </button>
            </form>
          )}

          {project.references.length === 0 ? (
            <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
              لا توجد ملفات أو روابط مرتبطة بعد.
            </p>
          ) : (
            <ul className="mt-3.5 space-y-2.5">
              {project.references.map((ref) => (
                <li
                  key={ref.id}
                  className="flex items-start justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/75 p-3 dark:border-white/[0.07] dark:bg-white/[0.03]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-indigo-600 dark:text-indigo-300">
                        {ref.type === 'link' ? 'رابط' : 'ملف'}
                      </span>
                      <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
                        {ref.label}
                      </span>
                    </div>
                    {ref.type === 'link' ? (
                      <a
                        href={ref.target}
                        target="_blank"
                        rel="noopener noreferrer"
                        dir="ltr"
                        className="mt-1 block truncate text-left font-mono text-xs text-indigo-600 underline underline-offset-2 dark:text-indigo-300"
                      >
                        {ref.target}
                      </a>
                    ) : (
                      <p
                        dir="ltr"
                        className="mt-1 truncate text-left font-mono text-xs text-slate-600 dark:text-slate-300"
                      >
                        {ref.target}
                      </p>
                    )}
                    {ref.note && (
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        {ref.note}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => runAction(() => onRemoveReference(project.id, ref.id))}
                    className="min-h-[32px] shrink-0 rounded-lg px-2 py-1 text-xs text-slate-500 hover:bg-rose-50 hover:text-rose-700 dark:text-slate-400 dark:hover:bg-rose-500/15 dark:hover:text-rose-300"
                  >
                    إزالة
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Chronological Evolution & Approved Changes Timeline */}
      <section
        aria-labelledby="continuity-timeline-heading"
        className="rounded-2xl border border-slate-200/90 bg-white/90 p-4 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#0d121d]/85 sm:p-5"
      >
        <h2
          id="continuity-timeline-heading"
          className="text-base font-semibold text-slate-900 dark:text-slate-100"
        >
          سجل تطور المشروع والتعديلات المعتمدة ({project.timeline.length})
        </h2>
        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
          سجل زمني موثق لجميع التعديلات والقرارات والإنجازات المعتمدة.
        </p>

        <ol className="mt-4 space-y-3">
          {project.timeline.map((entry) => (
            <li
              key={entry.id}
              className="border-r-2 border-indigo-400/50 pr-3.5 dark:border-indigo-400/40"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p
                  dir={detectTextDirection(entry.summary)}
                  className="text-sm font-medium text-slate-900 dark:text-slate-100"
                >
                  {entry.summary}
                </p>
                <time className="font-mono text-xs text-slate-500 dark:text-slate-400">
                  {formatDateTime(entry.timestamp)}
                </time>
              </div>
              {entry.details && (
                <p
                  dir={detectTextDirection(entry.details)}
                  className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300"
                >
                  {entry.details}
                </p>
              )}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
