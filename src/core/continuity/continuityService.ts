import type {
  ContinuityProject,
  ContinuityProposal,
  IssueSeverity,
  ProjectDecision,
  ProjectIssue,
  ProjectReference,
  ProjectStatus,
  ProjectTask,
  ProposalTargetSection,
  ReferenceType,
  TaskPriority,
  TaskStatus,
  TimelineEntry,
  TimelineEntryKind,
  VerifiedAchievement,
} from '../../types/continuity';

function createEntityId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function appendTimeline(
  project: ContinuityProject,
  kind: TimelineEntryKind,
  summary: string,
  details?: string,
  timestamp: number = Date.now()
): TimelineEntry[] {
  const entry: TimelineEntry = {
    id: createEntityId(),
    timestamp,
    kind,
    summary,
    details: details?.trim() || undefined,
    approvedByUser: true,
  };
  return [entry, ...project.timeline];
}

export function assertValidSafeReferenceTarget(
  type: ReferenceType,
  rawTarget: string
): string {
  const target = rawTarget.trim();
  if (!target) {
    throw new Error('مسار الملف أو الرابط مطلوب.');
  }
  if (type === 'link') {
    let parsed: URL;
    try {
      parsed = new URL(target);
    } catch {
      throw new Error('يرجى إدخال رابط صحيح يبدأ بـ https:// أو http://');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('يُسمح فقط بروابط http أو https لحماية الأمان.');
    }
    return parsed.toString();
  }
  if (target.length > 300) {
    throw new Error('مسار الملف طويل جداً (الحد الأقصى 300 حرف).');
  }
  return target;
}

export interface CreateProjectInput {
  name: string;
  description?: string;
  mainGoal?: string;
  status?: Exclude<ProjectStatus, 'archived'>;
  lastDocumentedStage?: string;
  nextStep?: string;
}

export function createContinuityProject(
  input: CreateProjectInput,
  now: number = Date.now()
): ContinuityProject {
  const name = input.name.trim();
  if (!name) {
    throw new Error('اسم المشروع مطلوب.');
  }

  const description = (input.description ?? '').trim();
  const mainGoal = (input.mainGoal ?? '').trim();
  const lastDocumentedStage =
    (input.lastDocumentedStage ?? '').trim() || 'تأسيس المشروع في مساحة العمل';
  const nextStep = (input.nextStep ?? '').trim();
  const status: ProjectStatus = input.status ?? 'active';

  const initialEntry: TimelineEntry = {
    id: createEntityId(),
    timestamp: now,
    kind: 'created',
    summary: `إنشاء مشروع "${name}"`,
    details: mainGoal ? `الهدف الرئيسي: ${mainGoal}` : undefined,
    approvedByUser: true,
  };

  return {
    id: createEntityId(),
    name,
    description,
    mainGoal,
    status,
    lastDocumentedStage,
    nextStep,
    verifiedAchievements: [],
    decisions: [],
    openIssues: [],
    upcomingTasks: [],
    references: [],
    pendingProposals: [],
    timeline: [initialEntry],
    createdAt: now,
    updatedAt: now,
  };
}

export interface UpdateProjectMetadataInput {
  name?: string;
  description?: string;
  mainGoal?: string;
  status?: ProjectStatus;
  lastDocumentedStage?: string;
  nextStep?: string;
}

export function updateContinuityProjectMetadata(
  project: ContinuityProject,
  patch: UpdateProjectMetadataInput,
  now: number = Date.now()
): ContinuityProject {
  const nextName =
    patch.name !== undefined ? patch.name.trim() : project.name;
  if (!nextName) {
    throw new Error('اسم المشروع لا يمكن أن يكون فارغاً.');
  }

  const nextDescription =
    patch.description !== undefined ? patch.description.trim() : project.description;
  const nextMainGoal =
    patch.mainGoal !== undefined ? patch.mainGoal.trim() : project.mainGoal;
  const nextStage =
    patch.lastDocumentedStage !== undefined
      ? patch.lastDocumentedStage.trim()
      : project.lastDocumentedStage;
  const nextStep =
    patch.nextStep !== undefined ? patch.nextStep.trim() : project.nextStep;
  const nextStatus = patch.status ?? project.status;

  const changedFields: string[] = [];
  if (nextName !== project.name) changedFields.push('الاسم');
  if (nextDescription !== project.description) changedFields.push('الوصف');
  if (nextMainGoal !== project.mainGoal) changedFields.push('الهدف الرئيسي');
  if (nextStatus !== project.status) changedFields.push('الحالة');
  if (nextStage !== project.lastDocumentedStage) changedFields.push('آخر مرحلة موثقة');
  if (nextStep !== project.nextStep) changedFields.push('الخطوة القادمة');

  if (changedFields.length === 0) {
    return project;
  }

  const updated: ContinuityProject = {
    ...project,
    name: nextName,
    description: nextDescription,
    mainGoal: nextMainGoal,
    status: nextStatus,
    lastDocumentedStage: nextStage,
    nextStep,
    updatedAt: now,
  };

  return {
    ...updated,
    timeline: appendTimeline(
      updated,
      'manual_update',
      `تحديث بيانات المشروع (${changedFields.join('، ')})`,
      nextStage !== project.lastDocumentedStage
        ? `المرحلة الحالية: ${nextStage}`
        : undefined,
      now
    ),
  };
}

export function archiveContinuityProject(
  project: ContinuityProject,
  now: number = Date.now()
): ContinuityProject {
  if (project.status === 'archived') {
    return project;
  }
  const previousStatusBeforeArchive =
    project.status === 'paused' || project.status === 'completed'
      ? project.status
      : 'active';

  const updated: ContinuityProject = {
    ...project,
    status: 'archived',
    previousStatusBeforeArchive,
    updatedAt: now,
  };

  return {
    ...updated,
    timeline: appendTimeline(
      updated,
      'archived',
      'أرشفة المشروع مع الاحتفاظ بجميع بياناته وسجلاته',
      undefined,
      now
    ),
  };
}

export function restoreContinuityProject(
  project: ContinuityProject,
  now: number = Date.now()
): ContinuityProject {
  if (project.status !== 'archived') {
    return project;
  }
  const restoredStatus = project.previousStatusBeforeArchive ?? 'active';

  const updated: ContinuityProject = {
    ...project,
    status: restoredStatus,
    previousStatusBeforeArchive: undefined,
    updatedAt: now,
  };

  return {
    ...updated,
    timeline: appendTimeline(
      updated,
      'restored',
      'استعادة المشروع من الأرشيف',
      undefined,
      now
    ),
  };
}

export function addProjectDecision(
  project: ContinuityProject,
  input: { title: string; rationale: string },
  now: number = Date.now()
): ContinuityProject {
  const title = input.title.trim();
  const rationale = input.rationale.trim();
  if (!title) {
    throw new Error('نص القرار مطلوب.');
  }
  if (!rationale) {
    throw new Error('سبب القرار مطلوب لتوثيقه في ذاكرة المشروع.');
  }

  const decision: ProjectDecision = {
    id: createEntityId(),
    title,
    rationale,
    status: 'active',
    createdAt: now,
    updatedAt: now,
    revisionHistory: [],
  };

  const updated: ContinuityProject = {
    ...project,
    decisions: [decision, ...project.decisions],
    updatedAt: now,
  };

  return {
    ...updated,
    timeline: appendTimeline(
      updated,
      'decision_added',
      `توثيق قرار جديد: ${title}`,
      `السبب: ${rationale}`,
      now
    ),
  };
}

export function reviseProjectDecision(
  project: ContinuityProject,
  decisionId: string,
  input: { title: string; rationale: string; reason?: string },
  now: number = Date.now()
): ContinuityProject {
  const target = project.decisions.find((d) => d.id === decisionId);
  if (!target) {
    throw new Error('القرار المطلوب تعديله غير موجود.');
  }

  const nextTitle = input.title.trim();
  const nextRationale = input.rationale.trim();
  const revisionReason = (input.reason ?? '').trim();

  if (!nextTitle) {
    throw new Error('نص القرار المعدل لا يمكن أن يكون فارغاً.');
  }
  if (!nextRationale) {
    throw new Error('سبب القرار لا يمكن أن يكون فارغاً.');
  }
  if (nextTitle === target.title && nextRationale === target.rationale) {
    return project;
  }

  const updatedDecisions: ProjectDecision[] = project.decisions.map((decision) => {
    if (decision.id !== decisionId) {
      return decision;
    }
    return {
      ...decision,
      title: nextTitle,
      rationale: nextRationale,
      status: 'revised',
      updatedAt: now,
      revisionHistory: [
        {
          previousTitle: decision.title,
          previousRationale: decision.rationale,
          changedAt: now,
          reason: revisionReason || undefined,
        },
        ...decision.revisionHistory,
      ],
    };
  });

  const updated: ContinuityProject = {
    ...project,
    decisions: updatedDecisions,
    updatedAt: now,
  };

  return {
    ...updated,
    timeline: appendTimeline(
      updated,
      'decision_revised',
      `تعديل قرار سابق: ${nextTitle}`,
      `النسخة السابقة المحفوظة: ${target.title}${revisionReason ? ` — سبب التعديل: ${revisionReason}` : ''}`,
      now
    ),
  };
}

export function supersedeProjectDecision(
  project: ContinuityProject,
  decisionId: string,
  reason: string,
  now: number = Date.now()
): ContinuityProject {
  const target = project.decisions.find((d) => d.id === decisionId);
  if (!target) {
    throw new Error('القرار غير موجود.');
  }
  if (target.status === 'superseded') {
    return project;
  }

  const cleanReason = reason.trim();
  if (!cleanReason) {
    throw new Error('يرجى ذكر سبب استبدال أو إيقاف القرار؛ لا يتم حذف القرارات بصمت.');
  }

  const updatedDecisions: ProjectDecision[] = project.decisions.map((d) =>
    d.id === decisionId
      ? {
          ...d,
          status: 'superseded',
          updatedAt: now,
          revisionHistory: [
            {
              previousTitle: d.title,
              previousRationale: d.rationale,
              changedAt: now,
              reason: `تم إيقاف/استبدال العمل بالقرار: ${cleanReason}`,
            },
            ...d.revisionHistory,
          ],
        }
      : d
  );

  const updated: ContinuityProject = {
    ...project,
    decisions: updatedDecisions,
    updatedAt: now,
  };

  return {
    ...updated,
    timeline: appendTimeline(
      updated,
      'decision_superseded',
      `استبدال / أرشفة قرار: ${target.title}`,
      `السبب: ${cleanReason}`,
      now
    ),
  };
}

export function addProjectIssue(
  project: ContinuityProject,
  input: { title: string; details?: string; severity?: IssueSeverity },
  now: number = Date.now()
): ContinuityProject {
  const title = input.title.trim();
  if (!title) {
    throw new Error('عنوان المشكلة مطلوب.');
  }
  const details = (input.details ?? '').trim();
  const severity: IssueSeverity = input.severity ?? 'medium';

  const issue: ProjectIssue = {
    id: createEntityId(),
    title,
    details,
    severity,
    status: 'open',
    createdAt: now,
    updatedAt: now,
  };

  const updated: ContinuityProject = {
    ...project,
    openIssues: [issue, ...project.openIssues],
    updatedAt: now,
  };

  return {
    ...updated,
    timeline: appendTimeline(
      updated,
      'issue_added',
      `تسجيل مشكلة مفتوحة: ${title}`,
      details || undefined,
      now
    ),
  };
}

export function resolveProjectIssue(
  project: ContinuityProject,
  issueId: string,
  resolutionNote: string,
  now: number = Date.now()
): ContinuityProject {
  const target = project.openIssues.find((issue) => issue.id === issueId);
  if (!target) {
    throw new Error('المشكلة غير موجودة.');
  }
  const cleanNote = resolutionNote.trim();
  if (!cleanNote) {
    throw new Error('يرجى كتابة كيف تم حل المشكلة قبل إغلاقها.');
  }

  const updatedIssues: ProjectIssue[] = project.openIssues.map((issue) =>
    issue.id === issueId
      ? {
          ...issue,
          status: 'resolved',
          resolutionNote: cleanNote,
          updatedAt: now,
        }
      : issue
  );

  const updated: ContinuityProject = {
    ...project,
    openIssues: updatedIssues,
    updatedAt: now,
  };

  return {
    ...updated,
    timeline: appendTimeline(
      updated,
      'issue_resolved',
      `حل مشكلة: ${target.title}`,
      `ملاحظة الحل: ${cleanNote}`,
      now
    ),
  };
}

export function addProjectTask(
  project: ContinuityProject,
  input: { title: string; notes?: string; priority?: TaskPriority },
  now: number = Date.now()
): ContinuityProject {
  const title = input.title.trim();
  if (!title) {
    throw new Error('عنوان المهمة القادمة مطلوب.');
  }
  const task: ProjectTask = {
    id: createEntityId(),
    title,
    notes: (input.notes ?? '').trim(),
    priority: input.priority ?? 'medium',
    status: 'pending',
    createdAt: now,
    updatedAt: now,
  };

  const updated: ContinuityProject = {
    ...project,
    upcomingTasks: [...project.upcomingTasks, task],
    updatedAt: now,
  };

  return {
    ...updated,
    timeline: appendTimeline(
      updated,
      'task_added',
      `إضافة مهمة قادمة: ${title}`,
      task.notes || undefined,
      now
    ),
  };
}

export function updateProjectTaskStatus(
  project: ContinuityProject,
  taskId: string,
  status: TaskStatus,
  now: number = Date.now()
): ContinuityProject {
  const target = project.upcomingTasks.find((t) => t.id === taskId);
  if (!target || target.status === status) {
    return project;
  }

  const updated: ContinuityProject = {
    ...project,
    upcomingTasks: project.upcomingTasks.map((t) =>
      t.id === taskId ? { ...t, status, updatedAt: now } : t
    ),
    updatedAt: now,
  };

  return {
    ...updated,
    timeline: appendTimeline(
      updated,
      'task_updated',
      `تحديث حالة مهمة "${target.title}" إلى ${status === 'in_progress' ? 'قيد التنفيذ' : 'قيد الانتظار'}`,
      undefined,
      now
    ),
  };
}

export function completeTaskAsVerifiedAchievement(
  project: ContinuityProject,
  taskId: string,
  input: { evidence: string; confirmedByUser: boolean },
  now: number = Date.now()
): ContinuityProject {
  if (!input.confirmedByUser) {
    throw new Error('لا يمكن تسجيل المهمة كمكتملة دون تأكيد صريح من المستخدم.');
  }
  const evidence = input.evidence.trim();
  if (!evidence) {
    throw new Error('يجب إدخال دليل التحقق أو نتيجة التنفيذ قبل اعتماد الإنجاز.');
  }

  const task = project.upcomingTasks.find((t) => t.id === taskId);
  if (!task) {
    throw new Error('المهمة المطلوب اعتمادها غير موجودة.');
  }

  const achievement: VerifiedAchievement = {
    id: createEntityId(),
    title: task.title,
    evidence,
    verifiedAt: now,
    confirmedByUser: true,
    sourceTaskId: task.id,
  };

  const updated: ContinuityProject = {
    ...project,
    upcomingTasks: project.upcomingTasks.filter((t) => t.id !== taskId),
    verifiedAchievements: [achievement, ...project.verifiedAchievements],
    updatedAt: now,
  };

  return {
    ...updated,
    timeline: appendTimeline(
      updated,
      'achievement_verified',
      `اعتماد إنجاز محقق: ${achievement.title}`,
      `الدليل: ${evidence}`,
      now
    ),
  };
}

export function addVerifiedAchievement(
  project: ContinuityProject,
  input: { title: string; evidence: string; confirmedByUser: boolean },
  now: number = Date.now()
): ContinuityProject {
  if (!input.confirmedByUser) {
    throw new Error('لا يمكن توثيق إنجاز دون تأكيد صريح من المستخدم.');
  }
  const title = input.title.trim();
  const evidence = input.evidence.trim();
  if (!title) {
    throw new Error('عنوان الإنجاز مطلوب.');
  }
  if (!evidence) {
    throw new Error('دليل التحقق مطلوب لتوثيق الإنجاز.');
  }

  const achievement: VerifiedAchievement = {
    id: createEntityId(),
    title,
    evidence,
    verifiedAt: now,
    confirmedByUser: true,
  };

  const updated: ContinuityProject = {
    ...project,
    verifiedAchievements: [achievement, ...project.verifiedAchievements],
    updatedAt: now,
  };

  return {
    ...updated,
    timeline: appendTimeline(
      updated,
      'achievement_verified',
      `توثيق إنجاز محقق: ${title}`,
      `الدليل: ${evidence}`,
      now
    ),
  };
}

export function addProjectReference(
  project: ContinuityProject,
  input: { label: string; type: ReferenceType; target: string; note?: string },
  now: number = Date.now()
): ContinuityProject {
  const label = input.label.trim();
  if (!label) {
    throw new Error('اسم الملف أو الرابط مطلوب.');
  }
  const safeTarget = assertValidSafeReferenceTarget(input.type, input.target);

  const reference: ProjectReference = {
    id: createEntityId(),
    label,
    type: input.type,
    target: safeTarget,
    note: (input.note ?? '').trim(),
    addedAt: now,
  };

  const updated: ContinuityProject = {
    ...project,
    references: [reference, ...project.references],
    updatedAt: now,
  };

  return {
    ...updated,
    timeline: appendTimeline(
      updated,
      'reference_added',
      `ربط ${input.type === 'link' ? 'رابط' : 'ملف'}: ${label}`,
      safeTarget,
      now
    ),
  };
}

export function removeProjectReference(
  project: ContinuityProject,
  referenceId: string,
  now: number = Date.now()
): ContinuityProject {
  const target = project.references.find((r) => r.id === referenceId);
  if (!target) {
    return project;
  }

  const updated: ContinuityProject = {
    ...project,
    references: project.references.filter((r) => r.id !== referenceId),
    updatedAt: now,
  };

  return {
    ...updated,
    timeline: appendTimeline(
      updated,
      'reference_removed',
      `إزالة مرجع مرتبط: ${target.label}`,
      target.target,
      now
    ),
  };
}

export interface StageProposalInput {
  targetSection: ProposalTargetSection;
  proposedTitle: string;
  proposedDetails?: string;
  targetEntityId?: string;
  proposedSeverity?: IssueSeverity;
  proposedPriority?: TaskPriority;
  evidence?: string;
  sourceLabel?: string;
}

/**
 * Stages a proposed memory update WITHOUT mutating live project fields.
 * Live memory changes only if the user explicitly approves it via approveProposal().
 */
export function stageContinuityProposal(
  project: ContinuityProject,
  input: StageProposalInput,
  now: number = Date.now()
): ContinuityProject {
  const proposedTitle = input.proposedTitle.trim();
  const proposedDetails = (input.proposedDetails ?? '').trim();
  const evidence = (input.evidence ?? '').trim();

  if (!proposedTitle) {
    throw new Error('محتوى التحديث المقترح مطلوب.');
  }

  if (
    (input.targetSection === 'add_decision' ||
      input.targetSection === 'revise_decision') &&
    !proposedDetails
  ) {
    throw new Error('القرارات المقترحة تتطلب ذكر السبب أو التبرير.');
  }

  if (input.targetSection === 'verify_achievement' && !evidence) {
    throw new Error('اقتراح توثيق إنجاز يتطلب إدخال الدليل الداعم.');
  }

  const sectionLabelMap: Record<ProposalTargetSection, string> = {
    main_goal: 'تحديث الهدف الرئيسي',
    last_stage: 'تحديث آخر مرحلة موثقة',
    next_step: 'تحديث الخطوة القادمة',
    add_decision: 'إضافة قرار مقترح',
    revise_decision: 'تعديل قرار سابق',
    add_issue: 'إضافة مشكلة مقترحة',
    add_task: 'إضافة مهمة قادمة مقترحة',
    verify_achievement: 'توثيق إنجاز محقق',
  };

  const proposal: ContinuityProposal = {
    id: createEntityId(),
    targetSection: input.targetSection,
    summary: sectionLabelMap[input.targetSection],
    proposedTitle,
    proposedDetails,
    targetEntityId: input.targetEntityId,
    proposedSeverity: input.proposedSeverity,
    proposedPriority: input.proposedPriority,
    evidence: evidence || undefined,
    sourceLabel: (input.sourceLabel ?? '').trim() || 'اقتراح بانتظار المراجعة',
    createdAt: now,
  };

  return {
    ...project,
    pendingProposals: [proposal, ...project.pendingProposals],
  };
}

export function approveContinuityProposal(
  project: ContinuityProject,
  proposalId: string,
  now: number = Date.now()
): ContinuityProject {
  const proposal = project.pendingProposals.find((p) => p.id === proposalId);
  if (!proposal) {
    throw new Error('التحديث المقترح غير موجود أو تمت معالجته.');
  }

  const remainingProposals = project.pendingProposals.filter(
    (p) => p.id !== proposalId
  );
  let nextProject: ContinuityProject = {
    ...project,
    pendingProposals: remainingProposals,
  };

  switch (proposal.targetSection) {
    case 'main_goal':
      nextProject = {
        ...nextProject,
        mainGoal: proposal.proposedTitle,
        updatedAt: now,
      };
      break;
    case 'last_stage':
      nextProject = {
        ...nextProject,
        lastDocumentedStage: proposal.proposedTitle,
        updatedAt: now,
      };
      break;
    case 'next_step':
      nextProject = {
        ...nextProject,
        nextStep: proposal.proposedTitle,
        updatedAt: now,
      };
      break;
    case 'add_decision':
      nextProject = addProjectDecision(
        nextProject,
        {
          title: proposal.proposedTitle,
          rationale: proposal.proposedDetails || 'تم الاعتماد من قائمة المراجعة',
        },
        now
      );
      break;
    case 'revise_decision': {
      const targetId =
        proposal.targetEntityId ??
        nextProject.decisions.find((d) => d.status !== 'superseded')?.id;
      if (!targetId) {
        throw new Error('لا يوجد قرار محدد لتعديله.');
      }
      nextProject = reviseProjectDecision(
        nextProject,
        targetId,
        {
          title: proposal.proposedTitle,
          rationale: proposal.proposedDetails || 'تم التعديل بعد مراجعة المستخدم',
          reason: 'اعتماد اقتراح مراجعة',
        },
        now
      );
      break;
    }
    case 'add_issue':
      nextProject = addProjectIssue(
        nextProject,
        {
          title: proposal.proposedTitle,
          details: proposal.proposedDetails,
          severity: proposal.proposedSeverity ?? 'medium',
        },
        now
      );
      break;
    case 'add_task':
      nextProject = addProjectTask(
        nextProject,
        {
          title: proposal.proposedTitle,
          notes: proposal.proposedDetails,
          priority: proposal.proposedPriority ?? 'medium',
        },
        now
      );
      break;
    case 'verify_achievement':
      nextProject = addVerifiedAchievement(
        nextProject,
        {
          title: proposal.proposedTitle,
          evidence: proposal.evidence || proposal.proposedDetails || 'تم التحقق',
          confirmedByUser: true,
        },
        now
      );
      break;
  }

  return {
    ...nextProject,
    timeline: appendTimeline(
      nextProject,
      'proposal_approved',
      `اعتماد اقتراح: ${proposal.summary} — ${proposal.proposedTitle}`,
      proposal.proposedDetails || proposal.evidence || undefined,
      now
    ),
  };
}

/**
 * Rejects a proposed update cleanly WITHOUT applying any modification
 * to live project memory or approved timeline history.
 */
export function rejectContinuityProposal(
  project: ContinuityProject,
  proposalId: string
): ContinuityProject {
  const exists = project.pendingProposals.some((p) => p.id === proposalId);
  if (!exists) {
    return project;
  }
  return {
    ...project,
    pendingProposals: project.pendingProposals.filter((p) => p.id !== proposalId),
  };
}
