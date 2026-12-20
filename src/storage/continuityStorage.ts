import { APP_CONFIG } from '../config/appConfig';
import type {
  ContinuityProject,
  ContinuityProposal,
  ContinuityStorageEnvelope,
  ContinuityStorageLoadResult,
  DecisionRevisionRecord,
  DecisionStatus,
  IssueSeverity,
  IssueStatus,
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
} from '../types/continuity';

const VALID_PROJECT_STATUSES: ReadonlySet<ProjectStatus> = new Set([
  'active',
  'paused',
  'completed',
  'archived',
]);

const VALID_DECISION_STATUSES: ReadonlySet<DecisionStatus> = new Set([
  'active',
  'revised',
  'superseded',
]);

const VALID_ISSUE_SEVERITIES: ReadonlySet<IssueSeverity> = new Set([
  'low',
  'medium',
  'high',
]);

const VALID_ISSUE_STATUSES: ReadonlySet<IssueStatus> = new Set([
  'open',
  'resolved',
]);

const VALID_TASK_PRIORITIES: ReadonlySet<TaskPriority> = new Set([
  'high',
  'medium',
  'low',
]);

const VALID_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set([
  'pending',
  'in_progress',
]);

const VALID_REFERENCE_TYPES: ReadonlySet<ReferenceType> = new Set([
  'file',
  'link',
]);

const VALID_PROPOSAL_TARGETS: ReadonlySet<ProposalTargetSection> = new Set([
  'main_goal',
  'last_stage',
  'next_step',
  'add_decision',
  'revise_decision',
  'add_issue',
  'add_task',
  'verify_achievement',
]);

const VALID_TIMELINE_KINDS: ReadonlySet<TimelineEntryKind> = new Set([
  'created',
  'manual_update',
  'proposal_approved',
  'decision_added',
  'decision_revised',
  'decision_superseded',
  'issue_added',
  'issue_resolved',
  'task_added',
  'task_updated',
  'achievement_verified',
  'reference_added',
  'reference_removed',
  'archived',
  'restored',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asTimestamp(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

function normalizeRevisions(raw: unknown): DecisionRevisionRecord[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: DecisionRevisionRecord[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const previousTitle = asNonEmptyString(item.previousTitle);
    if (!previousTitle) continue;
    result.push({
      previousTitle,
      previousRationale: asString(item.previousRationale),
      changedAt: asTimestamp(item.changedAt, Date.now()),
      reason: asString(item.reason).trim() || undefined,
    });
  }
  return result;
}

function normalizeDecisions(raw: unknown): ProjectDecision[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: ProjectDecision[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = asNonEmptyString(item.id);
    const title = asNonEmptyString(item.title);
    if (!id || !title) continue;
    const status = VALID_DECISION_STATUSES.has(item.status as DecisionStatus)
      ? (item.status as DecisionStatus)
      : 'active';
    const createdAt = asTimestamp(item.createdAt, Date.now());
    result.push({
      id,
      title,
      rationale: asString(item.rationale),
      status,
      createdAt,
      updatedAt: asTimestamp(item.updatedAt, createdAt),
      revisionHistory: normalizeRevisions(item.revisionHistory),
    });
  }
  return result;
}

function normalizeIssues(raw: unknown): ProjectIssue[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: ProjectIssue[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = asNonEmptyString(item.id);
    const title = asNonEmptyString(item.title);
    if (!id || !title) continue;
    const severity = VALID_ISSUE_SEVERITIES.has(item.severity as IssueSeverity)
      ? (item.severity as IssueSeverity)
      : 'medium';
    const status = VALID_ISSUE_STATUSES.has(item.status as IssueStatus)
      ? (item.status as IssueStatus)
      : 'open';
    const createdAt = asTimestamp(item.createdAt, Date.now());
    result.push({
      id,
      title,
      details: asString(item.details),
      severity,
      status,
      resolutionNote: asString(item.resolutionNote).trim() || undefined,
      createdAt,
      updatedAt: asTimestamp(item.updatedAt, createdAt),
    });
  }
  return result;
}

function normalizeTasks(raw: unknown): ProjectTask[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: ProjectTask[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = asNonEmptyString(item.id);
    const title = asNonEmptyString(item.title);
    if (!id || !title) continue;
    const priority = VALID_TASK_PRIORITIES.has(item.priority as TaskPriority)
      ? (item.priority as TaskPriority)
      : 'medium';
    const status = VALID_TASK_STATUSES.has(item.status as TaskStatus)
      ? (item.status as TaskStatus)
      : 'pending';
    const createdAt = asTimestamp(item.createdAt, Date.now());
    result.push({
      id,
      title,
      notes: asString(item.notes),
      priority,
      status,
      createdAt,
      updatedAt: asTimestamp(item.updatedAt, createdAt),
    });
  }
  return result;
}

function normalizeAchievements(raw: unknown): VerifiedAchievement[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: VerifiedAchievement[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = asNonEmptyString(item.id);
    const title = asNonEmptyString(item.title);
    const evidence = asNonEmptyString(item.evidence);
    if (!id || !title || !evidence || item.confirmedByUser !== true) continue;
    result.push({
      id,
      title,
      evidence,
      verifiedAt: asTimestamp(item.verifiedAt, Date.now()),
      confirmedByUser: true,
      sourceTaskId: asNonEmptyString(item.sourceTaskId) ?? undefined,
    });
  }
  return result;
}

function normalizeReferences(raw: unknown): ProjectReference[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: ProjectReference[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = asNonEmptyString(item.id);
    const label = asNonEmptyString(item.label);
    const target = asNonEmptyString(item.target);
    if (!id || !label || !target) continue;
    const type = VALID_REFERENCE_TYPES.has(item.type as ReferenceType)
      ? (item.type as ReferenceType)
      : 'file';
    result.push({
      id,
      label,
      type,
      target,
      note: asString(item.note),
      addedAt: asTimestamp(item.addedAt, Date.now()),
    });
  }
  return result;
}

function normalizeProposals(raw: unknown): ContinuityProposal[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: ContinuityProposal[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = asNonEmptyString(item.id);
    const summary = asNonEmptyString(item.summary);
    const proposedTitle = asNonEmptyString(item.proposedTitle);
    const targetSection = item.targetSection as ProposalTargetSection;
    if (!id || !summary || !proposedTitle || !VALID_PROPOSAL_TARGETS.has(targetSection)) {
      continue;
    }
    result.push({
      id,
      targetSection,
      summary,
      proposedTitle,
      proposedDetails: asString(item.proposedDetails),
      targetEntityId: asNonEmptyString(item.targetEntityId) ?? undefined,
      proposedSeverity: VALID_ISSUE_SEVERITIES.has(item.proposedSeverity as IssueSeverity)
        ? (item.proposedSeverity as IssueSeverity)
        : undefined,
      proposedPriority: VALID_TASK_PRIORITIES.has(item.proposedPriority as TaskPriority)
        ? (item.proposedPriority as TaskPriority)
        : undefined,
      evidence: asNonEmptyString(item.evidence) ?? undefined,
      sourceLabel: asNonEmptyString(item.sourceLabel) ?? 'اقتراح مراجعة',
      createdAt: asTimestamp(item.createdAt, Date.now()),
    });
  }
  return result;
}

function normalizeTimeline(raw: unknown): TimelineEntry[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: TimelineEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = asNonEmptyString(item.id);
    const summary = asNonEmptyString(item.summary);
    if (!id || !summary) continue;
    const kind = VALID_TIMELINE_KINDS.has(item.kind as TimelineEntryKind)
      ? (item.kind as TimelineEntryKind)
      : 'manual_update';
    result.push({
      id,
      timestamp: asTimestamp(item.timestamp, Date.now()),
      kind,
      summary,
      details: asString(item.details).trim() || undefined,
      approvedByUser: item.approvedByUser !== false,
    });
  }
  return result;
}

export function normalizeStoredProject(raw: unknown): ContinuityProject | null {
  if (!isRecord(raw)) {
    return null;
  }
  const id = asNonEmptyString(raw.id);
  const name = asNonEmptyString(raw.name);
  if (!id || !name) {
    return null;
  }

  const now = Date.now();
  const createdAt = asTimestamp(raw.createdAt, now);
  const updatedAt = asTimestamp(raw.updatedAt, createdAt);
  const status = VALID_PROJECT_STATUSES.has(raw.status as ProjectStatus)
    ? (raw.status as ProjectStatus)
    : 'active';

  const prevStatus = raw.previousStatusBeforeArchive;
  const normalizedPrev =
    prevStatus === 'active' || prevStatus === 'paused' || prevStatus === 'completed'
      ? prevStatus
      : undefined;

  return {
    id,
    name,
    description: asString(raw.description),
    mainGoal: asString(raw.mainGoal),
    status,
    previousStatusBeforeArchive: normalizedPrev,
    lastDocumentedStage: asString(raw.lastDocumentedStage),
    nextStep: asString(raw.nextStep),
    verifiedAchievements: normalizeAchievements(raw.verifiedAchievements),
    decisions: normalizeDecisions(raw.decisions),
    openIssues: normalizeIssues(raw.openIssues),
    upcomingTasks: normalizeTasks(raw.upcomingTasks),
    references: normalizeReferences(raw.references),
    pendingProposals: normalizeProposals(raw.pendingProposals),
    timeline: normalizeTimeline(raw.timeline),
    createdAt,
    updatedAt,
  };
}

export function parseContinuityPayload(raw: string | null): ContinuityStorageLoadResult {
  if (!raw) {
    return { projects: [], errorMessage: null };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      projects: [],
      errorMessage:
        'تعذر قراءة بيانات المشاريع المحفوظة محلياً لأن الصيغة تالفة. لم يتم حذف أي محادثات.',
    };
  }

  const rawList = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.projects)
      ? parsed.projects
      : null;

  if (!rawList) {
    return {
      projects: [],
      errorMessage:
        'بنية ملف المشاريع المحفوظ غير متوافقة. لم يتم تعديل بيانات المحادثات.',
    };
  }

  const seenIds = new Set<string>();
  const projects: ContinuityProject[] = [];
  let skippedCount = 0;

  for (const item of rawList) {
    const normalized = normalizeStoredProject(item);
    if (!normalized || seenIds.has(normalized.id)) {
      skippedCount += 1;
      continue;
    }
    seenIds.add(normalized.id);
    projects.push(normalized);
  }

  return {
    projects,
    errorMessage:
      skippedCount > 0
        ? 'تم تجاهل بعض السجلات غير الصالحة أثناء تحميل مساحة العمل للحفاظ على سلامة البيانات.'
        : null,
  };
}

export function loadContinuityProjects(
  storage: Pick<Storage, 'getItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): ContinuityStorageLoadResult {
  if (!storage) {
    return { projects: [], errorMessage: null };
  }
  try {
    const raw = storage.getItem(APP_CONFIG.storageKeys.continuityProjects);
    return parseContinuityPayload(raw);
  } catch {
    return {
      projects: [],
      errorMessage: 'تعذر الوصول إلى التخزين المحلي للمتصفح عند قراءة المشاريع.',
    };
  }
}

export function saveContinuityProjects(
  projects: ContinuityProject[],
  storage: Pick<Storage, 'setItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): { ok: boolean; errorMessage: string | null } {
  if (!storage) {
    return { ok: false, errorMessage: 'التخزين المحلي غير متاح في هذه البيئة.' };
  }

  const envelope: ContinuityStorageEnvelope = {
    schemaVersion: 1,
    projects,
  };

  try {
    storage.setItem(
      APP_CONFIG.storageKeys.continuityProjects,
      JSON.stringify(envelope)
    );
    return { ok: true, errorMessage: null };
  } catch {
    return {
      ok: false,
      errorMessage:
        'تعذر حفظ تغييرات المشاريع في التخزين المحلي. تحقق من مساحة التخزين المتاحة.',
    };
  }
}

export function loadActiveContinuityProjectId(
  storage: Pick<Storage, 'getItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): string | null {
  if (!storage) {
    return null;
  }
  try {
    return storage.getItem(APP_CONFIG.storageKeys.continuityActiveProjectId);
  } catch {
    return null;
  }
}

export function saveActiveContinuityProjectId(
  projectId: string | null,
  storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): void {
  if (!storage) {
    return;
  }
  try {
    if (projectId) {
      storage.setItem(APP_CONFIG.storageKeys.continuityActiveProjectId, projectId);
    } else {
      storage.removeItem(APP_CONFIG.storageKeys.continuityActiveProjectId);
    }
  } catch {
    // Ignore storage quota or private-mode restrictions cleanly
  }
}

export function loadContinuityWelcomeCompleted(
  storage: Pick<Storage, 'getItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): boolean {
  if (!storage) {
    return false;
  }
  try {
    return storage.getItem(APP_CONFIG.storageKeys.continuityWelcomeCompleted) === '1';
  } catch {
    return false;
  }
}

export function saveContinuityWelcomeCompleted(
  completed: boolean,
  storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): void {
  if (!storage) {
    return;
  }
  try {
    if (completed) {
      storage.setItem(APP_CONFIG.storageKeys.continuityWelcomeCompleted, '1');
    } else {
      storage.removeItem(APP_CONFIG.storageKeys.continuityWelcomeCompleted);
    }
  } catch {
    // Ignore storage quota or private-mode restrictions cleanly
  }
}
