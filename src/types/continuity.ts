export type ProjectStatus = 'active' | 'paused' | 'completed' | 'archived';

export type DecisionStatus = 'active' | 'revised' | 'superseded';

export type IssueSeverity = 'low' | 'medium' | 'high';

export type IssueStatus = 'open' | 'resolved';

export type TaskPriority = 'high' | 'medium' | 'low';

export type TaskStatus = 'pending' | 'in_progress';

export type ReferenceType = 'file' | 'link';

export type TimelineEntryKind =
  | 'created'
  | 'manual_update'
  | 'proposal_approved'
  | 'decision_added'
  | 'decision_revised'
  | 'decision_superseded'
  | 'issue_added'
  | 'issue_resolved'
  | 'task_added'
  | 'task_updated'
  | 'achievement_verified'
  | 'reference_added'
  | 'reference_removed'
  | 'archived'
  | 'restored';

export interface DecisionRevisionRecord {
  previousTitle: string;
  previousRationale: string;
  changedAt: number;
  reason?: string;
}

export interface ProjectDecision {
  id: string;
  title: string;
  rationale: string;
  status: DecisionStatus;
  createdAt: number;
  updatedAt: number;
  revisionHistory: DecisionRevisionRecord[];
}

export interface ProjectIssue {
  id: string;
  title: string;
  details: string;
  severity: IssueSeverity;
  status: IssueStatus;
  resolutionNote?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectTask {
  id: string;
  title: string;
  notes: string;
  priority: TaskPriority;
  status: TaskStatus;
  createdAt: number;
  updatedAt: number;
}

export interface VerifiedAchievement {
  id: string;
  title: string;
  evidence: string;
  verifiedAt: number;
  confirmedByUser: true;
  sourceTaskId?: string;
}

export interface ProjectReference {
  id: string;
  label: string;
  type: ReferenceType;
  target: string;
  note: string;
  addedAt: number;
}

export interface TimelineEntry {
  id: string;
  timestamp: number;
  kind: TimelineEntryKind;
  summary: string;
  details?: string;
  approvedByUser: boolean;
}

export type ProposalTargetSection =
  | 'main_goal'
  | 'last_stage'
  | 'next_step'
  | 'add_decision'
  | 'revise_decision'
  | 'add_issue'
  | 'add_task'
  | 'verify_achievement';

export interface ContinuityProposal {
  id: string;
  targetSection: ProposalTargetSection;
  summary: string;
  proposedTitle: string;
  proposedDetails: string;
  targetEntityId?: string;
  proposedSeverity?: IssueSeverity;
  proposedPriority?: TaskPriority;
  evidence?: string;
  sourceLabel: string;
  createdAt: number;
}

export interface ContinuityProject {
  id: string;
  name: string;
  description: string;
  mainGoal: string;
  status: ProjectStatus;
  previousStatusBeforeArchive?: Exclude<ProjectStatus, 'archived'>;
  lastDocumentedStage: string;
  nextStep: string;
  verifiedAchievements: VerifiedAchievement[];
  decisions: ProjectDecision[];
  openIssues: ProjectIssue[];
  upcomingTasks: ProjectTask[];
  references: ProjectReference[];
  pendingProposals: ContinuityProposal[];
  timeline: TimelineEntry[];
  createdAt: number;
  updatedAt: number;
}

export interface ContinuityStorageEnvelope {
  schemaVersion: 1;
  projects: ContinuityProject[];
}

export interface ContinuityStorageLoadResult {
  projects: ContinuityProject[];
  errorMessage: string | null;
}
