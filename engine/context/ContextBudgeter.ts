import type {
  ContextBudgetReport,
  EngineAttachmentContextItem,
  EngineMemoryContextItem,
  EngineMessage,
  EngineProjectContext,
  EngineWebSourceItem,
  TaskIntent,
} from '../types.ts';
import { tokenizeBilingual } from './ChunkIndexer.ts';

export interface ContextBudgetInput {
  intent: TaskIntent;
  userMessage: string;
  systemPromptChars: number;
  projectContext?: EngineProjectContext;
  memoryContext?: EngineMemoryContextItem[];
  attachmentContexts?: EngineAttachmentContextItem[];
  webSources?: EngineWebSourceItem[];
  history: EngineMessage[];
  sessionDigestText?: string;
  totalBudgetChars?: number;
}

export interface ContextBudgetResult {
  projectContext?: EngineProjectContext;
  memoryContext: EngineMemoryContextItem[];
  attachmentContexts: EngineAttachmentContextItem[];
  webSources: EngineWebSourceItem[];
  history: EngineMessage[];
  overflowHistory: EngineMessage[];
  sessionDigestText?: string;
  report: ContextBudgetReport;
}

interface IntentWeights {
  totalChars: number;
  projectShare: number;
  memoryShare: number;
  evidenceShare: number;
  historyShare: number;
  maxMemories: number;
  maxHistoryMessages: number;
}

const INTENT_BUDGET_PROFILES: Record<TaskIntent, IntentWeights> = {
  chat: {
    totalChars: 24_000,
    projectShare: 0.14,
    memoryShare: 0.1,
    evidenceShare: 0.32,
    historyShare: 0.44,
    maxMemories: 5,
    maxHistoryMessages: 20,
  },
  reasoning: {
    totalChars: 30_000,
    projectShare: 0.16,
    memoryShare: 0.1,
    evidenceShare: 0.36,
    historyShare: 0.38,
    maxMemories: 6,
    maxHistoryMessages: 20,
  },
  coding: {
    totalChars: 34_000,
    projectShare: 0.18,
    memoryShare: 0.08,
    evidenceShare: 0.44,
    historyShare: 0.3,
    maxMemories: 5,
    maxHistoryMessages: 16,
  },
  research: {
    totalChars: 32_000,
    projectShare: 0.1,
    memoryShare: 0.06,
    evidenceShare: 0.56,
    historyShare: 0.28,
    maxMemories: 4,
    maxHistoryMessages: 14,
  },
  multimodal: {
    totalChars: 24_000,
    projectShare: 0.12,
    memoryShare: 0.08,
    evidenceShare: 0.44,
    historyShare: 0.36,
    maxMemories: 4,
    maxHistoryMessages: 14,
  },
  studio: {
    totalChars: 28_000,
    projectShare: 0.14,
    memoryShare: 0.12,
    evidenceShare: 0.4,
    historyShare: 0.34,
    maxMemories: 6,
    maxHistoryMessages: 16,
  },
  agent: {
    totalChars: 30_000,
    projectShare: 0.2,
    memoryShare: 0.1,
    evidenceShare: 0.38,
    historyShare: 0.32,
    maxMemories: 5,
    maxHistoryMessages: 16,
  },
};

function computeLexicalOverlapScore(queryTerms: Set<string>, text: string): number {
  if (queryTerms.size === 0) return 0;
  const docTokens = tokenizeBilingual(text);
  let hits = 0;
  for (const token of docTokens) {
    if (queryTerms.has(token)) {
      hits += 1;
    }
  }
  return hits;
}

function measureProjectChars(project: EngineProjectContext): number {
  let total = project.name.length;
  total += project.mainGoal?.length ?? 0;
  total += project.lastDocumentedStage?.length ?? 0;
  total += project.nextStep?.length ?? 0;
  for (const dec of project.decisions ?? []) {
    total += dec.title.length + dec.rationale.length;
  }
  for (const issue of project.openIssues ?? []) {
    total += issue.title.length + issue.severity.length;
  }
  return total;
}

function fitProjectContext(
  project: EngineProjectContext | undefined,
  maxChars: number
): { projectContext?: EngineProjectContext; usedChars: number } {
  if (!project || maxChars <= 0) {
    return { projectContext: undefined, usedChars: 0 };
  }

  // Prioritize active high/critical issues and latest decisions first
  const sortedIssues = [...(project.openIssues ?? [])].sort((a, b) => {
    const rank = (sev: string) =>
      sev === 'critical' ? 0 : sev === 'high' ? 1 : sev === 'medium' ? 2 : 3;
    return rank(a.severity) - rank(b.severity);
  });

  const compacted: EngineProjectContext = {
    projectId: project.projectId,
    name: project.name.slice(0, 140),
    ...(project.mainGoal ? { mainGoal: project.mainGoal.slice(0, 400) } : {}),
    ...(project.lastDocumentedStage
      ? { lastDocumentedStage: project.lastDocumentedStage.slice(0, 260) }
      : {}),
    ...(project.nextStep ? { nextStep: project.nextStep.slice(0, 260) } : {}),
    decisions: (project.decisions ?? []).slice(0, 6),
    openIssues: sortedIssues.slice(0, 6),
  };

  while (measureProjectChars(compacted) > maxChars) {
    if (compacted.openIssues && compacted.openIssues.length > 1) {
      compacted.openIssues = compacted.openIssues.slice(0, -1);
    } else if (compacted.decisions && compacted.decisions.length > 1) {
      compacted.decisions = compacted.decisions.slice(0, -1);
    } else if (compacted.openIssues && compacted.openIssues.length > 0) {
      compacted.openIssues = [];
    } else if (compacted.decisions && compacted.decisions.length > 0) {
      compacted.decisions = [];
    } else {
      break;
    }
  }

  return {
    projectContext: compacted,
    usedChars: measureProjectChars(compacted),
  };
}

/**
 * Dynamic, priority-ordered context budgeter (< 1ms, deterministic, zero LLM calls).
 * Priority order per DROE_MASTER_ARCHITECTURE.md:
 *   1. Fixed system rules
 *   2. Active Continuity project summary
 *   3. Top approved memories matching the query
 *   4. Relevant file/chunk excerpts & verified web sources
 *   5. Recent conversation history window + SessionDigest for older turns
 */
export class ContextBudgeter {
  public buildPacket(input: ContextBudgetInput): ContextBudgetResult {
    const profile = INTENT_BUDGET_PROFILES[input.intent] ?? INTENT_BUDGET_PROFILES.chat;
    const totalBudgetChars = Math.max(
      2_000,
      input.totalBudgetChars ?? profile.totalChars
    );
    const queryTerms = new Set(tokenizeBilingual(input.userMessage));

    // Priority 1: Fixed system instructions (never dropped)
    const priority1Chars = Math.max(0, input.systemPromptChars);
    let remaining = Math.max(1_000, totalBudgetChars - priority1Chars);

    // Priority 2: Active Continuity project context
    const projectBudget = Math.floor(remaining * profile.projectShare);
    const { projectContext, usedChars: priority2Chars } = fitProjectContext(
      input.projectContext,
      Math.max(400, projectBudget)
    );
    remaining = Math.max(0, remaining - priority2Chars);

    // Priority 3: Top approved memories ranked by query overlap
    const memoryBudget = Math.max(
      0,
      Math.min(remaining, Math.floor(totalBudgetChars * profile.memoryShare))
    );
    const rankedMemories = (input.memoryContext ?? [])
      .map((item, idx) => ({
        item,
        score: computeLexicalOverlapScore(queryTerms, `${item.category} ${item.content}`),
        idx,
      }))
      .sort((a, b) => b.score - a.score || a.idx - b.idx);

    const memoryContext: EngineMemoryContextItem[] = [];
    let priority3Chars = 0;
    for (const candidate of rankedMemories) {
      if (memoryContext.length >= profile.maxMemories) break;
      const itemLen = candidate.item.category.length + candidate.item.content.length + 8;
      if (priority3Chars + itemLen > memoryBudget && memoryContext.length > 0) {
        continue;
      }
      if (priority3Chars + itemLen > remaining) {
        continue;
      }
      memoryContext.push(candidate.item);
      priority3Chars += itemLen;
    }
    remaining = Math.max(0, remaining - priority3Chars);

    // Priority 4: Attachments/chunks & web sources relevant to the query
    const evidenceBudget = Math.max(
      0,
      Math.min(remaining, Math.floor(totalBudgetChars * profile.evidenceShare))
    );
    let priority4Chars = 0;

    const attachmentContexts: EngineAttachmentContextItem[] = [];
    const rankedAttachments = (input.attachmentContexts ?? [])
      .map((item, idx) => ({
        item,
        score: computeLexicalOverlapScore(queryTerms, `${item.filename} ${item.extractedText}`),
        idx,
      }))
      .sort((a, b) => b.score - a.score || a.idx - b.idx);

    for (const candidate of rankedAttachments.slice(0, 6)) {
      const avail = evidenceBudget - priority4Chars;
      if (avail <= 120) break;
      const headerLen = candidate.item.filename.length + candidate.item.fileType.length + 24;
      const maxText = Math.max(80, avail - headerLen);
      const clipped =
        candidate.item.extractedText.length > maxText
          ? `${candidate.item.extractedText.slice(0, maxText - 1).trimEnd()}…`
          : candidate.item.extractedText;
      attachmentContexts.push({
        ...candidate.item,
        extractedText: clipped,
      });
      priority4Chars += headerLen + clipped.length;
    }

    const webSources: EngineWebSourceItem[] = [];
    const rankedSources = (input.webSources ?? [])
      .map((item, idx) => ({
        item,
        score: computeLexicalOverlapScore(queryTerms, `${item.title} ${item.snippet}`),
        idx,
      }))
      .sort((a, b) => b.score - a.score || a.idx - b.idx);

    for (const candidate of rankedSources.slice(0, 6)) {
      const avail = evidenceBudget - priority4Chars;
      if (avail <= 100) break;
      const baseLen = candidate.item.title.length + candidate.item.url.length + 24;
      if (baseLen >= avail) continue;
      const maxSnippet = Math.max(40, avail - baseLen);
      const clippedSnippet =
        candidate.item.snippet.length > maxSnippet
          ? `${candidate.item.snippet.slice(0, maxSnippet - 1).trimEnd()}…`
          : candidate.item.snippet;
      webSources.push({
        ...candidate.item,
        snippet: clippedSnippet,
      });
      priority4Chars += baseLen + clippedSnippet.length;
    }
    remaining = Math.max(0, remaining - priority4Chars);

    // Priority 5: SessionDigest + Recent conversation window
    let sessionDigestText: string | undefined;
    let priority5Chars = 0;
    if (input.sessionDigestText?.trim() && remaining > 240) {
      const maxDigest = Math.min(1_800, Math.floor(remaining * 0.35));
      const trimmed = input.sessionDigestText.trim();
      sessionDigestText =
        trimmed.length > maxDigest
          ? `${trimmed.slice(0, maxDigest - 1).trimEnd()}…`
          : trimmed;
      priority5Chars += sessionDigestText.length;
    }

    const historyBudget = Math.max(0, remaining - priority5Chars);
    const boundedRecent: EngineMessage[] = [];
    let runningHistoryChars = 0;
    const minCutIndex = Math.max(0, input.history.length - profile.maxHistoryMessages);

    for (let i = input.history.length - 1; i >= minCutIndex; i -= 1) {
      const msg = input.history[i];
      if (runningHistoryChars + msg.content.length > historyBudget && boundedRecent.length > 0) {
        break;
      }
      runningHistoryChars += msg.content.length;
      boundedRecent.unshift(msg);
    }
    priority5Chars += runningHistoryChars;

    const overflowCount = Math.max(0, input.history.length - boundedRecent.length);
    const overflowHistory = overflowCount > 0 ? input.history.slice(0, overflowCount) : [];

    const usedChars =
      priority1Chars + priority2Chars + priority3Chars + priority4Chars + priority5Chars;

    return {
      projectContext,
      memoryContext,
      attachmentContexts,
      webSources,
      history: boundedRecent,
      overflowHistory,
      sessionDigestText,
      report: {
        intent: input.intent,
        totalBudgetChars,
        usedChars,
        priority1Chars,
        priority2Chars,
        priority3Chars,
        priority4Chars,
        priority5Chars,
        includedMemories: memoryContext.length,
        includedAttachments: attachmentContexts.length,
        includedSources: webSources.length,
        includedHistoryMessages: boundedRecent.length,
        compressedHistoryMessages: overflowHistory.length,
        hasSessionDigest: Boolean(sessionDigestText),
      },
    };
  }
}
