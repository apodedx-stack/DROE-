import type { StageProposalInput } from './continuityService';
import type { ContinuityProject } from '../../types/continuity';

function normalizeTitle(line: string): string {
  return line
    .replace(/^[-*•\d.)\s]+/, '')
    .replace(
      /^(?:قرار|تم اختيار|مشكلة|عائق|مهمة|الخطوة القادمة|Decision|Issue|Task|Next step)\s*[:：-]\s*/i,
      ''
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function alreadyExistsInProject(
  project: ContinuityProject,
  candidateTitle: string
): boolean {
  const target = candidateTitle.toLowerCase();
  const existingTitles = [
    project.nextStep,
    project.lastDocumentedStage,
    ...project.decisions.map((d) => d.title),
    ...project.openIssues.map((i) => i.title),
    ...project.upcomingTasks.map((t) => t.title),
    ...project.pendingProposals.map((p) => p.proposedTitle),
  ];
  return existingTitles.some((text) => text && text.trim().toLowerCase() === target);
}

/**
 * Inspects a completed conversation turn linked to a Continuity project and extracts
 * conservative candidate proposals into `pendingProposals`.
 * NEVER mutates approved project sections directly.
 */
export function extractContinuityProposalsFromTurn(input: {
  project: ContinuityProject;
  userPrompt: string;
  assistantReply: string;
}): StageProposalInput[] {
  const { project, userPrompt, assistantReply } = input;
  const combinedLines = `${userPrompt}\n${assistantReply}`
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length >= 10 && line.length <= 260);

  const candidates: StageProposalInput[] = [];
  const seenLocal = new Set<string>();

  const pushCandidate = (proposal: StageProposalInput) => {
    const key = `${proposal.targetSection}::${proposal.proposedTitle.toLowerCase()}`;
    if (seenLocal.has(key)) return;
    if (alreadyExistsInProject(project, proposal.proposedTitle)) return;
    seenLocal.add(key);
    candidates.push(proposal);
  };

  for (const line of combinedLines) {
    if (candidates.length >= 3) break;

    if (/^(?:قرار|تم اعتماد|تم اختيار|Decision\s*:)/i.test(line)) {
      const title = normalizeTitle(line);
      if (title.length >= 8) {
        pushCandidate({
          targetSection: 'add_decision',
          proposedTitle: title.slice(0, 140),
          proposedDetails: 'مستخلص تلقائياً من المحادثة للمراجعة قبل الاعتماد.',
          sourceLabel: 'محادثة DROE المرتبطة',
        });
      }
      continue;
    }

    if (/^(?:مشكلة|عائق|تحذير|خطأ|Issue\s*:|Blocker\s*:)/i.test(line)) {
      const title = normalizeTitle(line);
      if (title.length >= 8) {
        pushCandidate({
          targetSection: 'add_issue',
          proposedTitle: title.slice(0, 140),
          proposedDetails: line.slice(0, 260),
          proposedSeverity: 'medium',
          sourceLabel: 'محادثة DROE المرتبطة',
        });
      }
      continue;
    }

    if (/^(?:الخطوة القادمة|Next step\s*:)/i.test(line)) {
      const title = normalizeTitle(line);
      if (title.length >= 8) {
        pushCandidate({
          targetSection: 'next_step',
          proposedTitle: title.slice(0, 180),
          proposedDetails: '',
          sourceLabel: 'محادثة DROE المرتبطة',
        });
      }
      continue;
    }

    if (/^(?:مهمة|المهمة القادمة|Task\s*:|TODO\s*:)/i.test(line)) {
      const title = normalizeTitle(line);
      if (title.length >= 8) {
        pushCandidate({
          targetSection: 'add_task',
          proposedTitle: title.slice(0, 140),
          proposedDetails: '',
          proposedPriority: 'medium',
          sourceLabel: 'محادثة DROE المرتبطة',
        });
      }
    }
  }

  return candidates;
}
