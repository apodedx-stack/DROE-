import type {
  LongTermMemoryEntry,
  MemoryCategory,
  PendingMemoryCandidate,
} from '../../types/memory';

const SENSITIVE_MEMORY_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9_-]{8,}/i,
  /AIza[A-Za-z0-9_-]{12,}/i,
  /gh[pous]_[A-Za-z0-9]{10,}/i,
  /Bearer\s+[A-Za-z0-9._-]{8,}/i,
  /(?:api[_-]?key|secret[_-]?key|password|passcode|token)\s*[:=]\s*\S+/i,
  /كلمة\s*المرور\s*[:=]/i,
  /-----BEGIN\s+[A-Z ]*PRIVATE\s+KEY-----/i,
];

function createId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function containsSensitiveSecret(content: string): boolean {
  return SENSITIVE_MEMORY_PATTERNS.some((pattern) => pattern.test(content));
}

export function assertSafeMemoryContent(content: string): string {
  const trimmed = content.replace(/\s+/g, ' ').trim();
  if (!trimmed || trimmed.length < 4 || trimmed.length > 480) {
    throw new Error('يجب أن يتراوح طول عنصر الذاكرة بين 4 و480 حرفاً.');
  }
  if (containsSensitiveSecret(trimmed)) {
    throw new Error(
      'ممنوع حفظ مفاتيح API أو كلمات المرور أو الرموز السرية داخل الذاكرة طويلة المدى.'
    );
  }
  return trimmed;
}

export function createApprovedMemoryEntry(input: {
  content: string;
  category?: MemoryCategory;
  projectId?: string | 'global';
  userId?: string;
  sourceConversationId?: string;
}): LongTermMemoryEntry {
  const safeContent = assertSafeMemoryContent(input.content);
  const now = Date.now();
  return {
    id: createId('mem'),
    userId: input.userId?.trim() || 'local-user',
    projectId: input.projectId?.trim() || 'global',
    category: input.category ?? 'general',
    content: safeContent,
    sourceConversationId: input.sourceConversationId,
    approvedByUser: true,
    createdAt: now,
    updatedAt: now,
  };
}

export function createPendingMemoryCandidate(input: {
  content: string;
  reason: string;
  category?: MemoryCategory;
  projectId?: string | 'global';
  userId?: string;
  sourceConversationId?: string;
}): PendingMemoryCandidate | null {
  const trimmed = input.content.replace(/\s+/g, ' ').trim();
  if (trimmed.length < 6 || trimmed.length > 420) {
    return null;
  }
  if (containsSensitiveSecret(trimmed)) {
    return null;
  }
  return {
    id: createId('mem_cand'),
    userId: input.userId?.trim() || 'local-user',
    projectId: input.projectId?.trim() || 'global',
    category: input.category ?? 'preference',
    content: trimmed,
    reason: input.reason.trim() || 'تفضيل أو حقيقة عمل مفيدة للمتابعة لاحقاً',
    sourceConversationId: input.sourceConversationId,
    createdAt: Date.now(),
  };
}

/**
 * Extracts explicit user preferences or persistent rules from a user prompt
 * into the consent queue (never auto-saves without explicit confirmation).
 */
export function extractMemoryCandidateFromPrompt(
  prompt: string,
  context: {
    userId?: string;
    projectId?: string | 'global';
    conversationId?: string;
  } = {}
): PendingMemoryCandidate | null {
  const cleaned = prompt.replace(/\s+/g, ' ').trim();
  if (!cleaned || containsSensitiveSecret(cleaned)) {
    return null;
  }

  const triggerMatch = cleaned.match(
    /(?:تذكر أن|احفظ أن|فضّل دائما|دائماً أفضّل|remember that|prefer always|keep in mind)\s+(.{6,240})/i
  );
  if (!triggerMatch) {
    return null;
  }

  const captured = triggerMatch[1].replace(/[.!?؟]+$/, '').trim();
  return createPendingMemoryCandidate({
    content: captured,
    reason: 'طلب المستخدم الصريح بالاحتفاظ بهذا التفضيل (ينتظر الموافقة)',
    category: 'preference',
    projectId: context.projectId ?? 'global',
    userId: context.userId ?? 'local-user',
    sourceConversationId: context.conversationId,
  });
}

/**
 * Retrieves relevant memories strictly scoped to userId and either the active project
 * or global user memories (preventing cross-project/cross-user leakage).
 */
export function retrieveRelevantMemories(
  entries: LongTermMemoryEntry[],
  query: string,
  options: {
    userId?: string;
    projectId?: string | null;
    limit?: number;
  } = {}
): LongTermMemoryEntry[] {
  const targetUser = options.userId?.trim() || 'local-user';
  const targetProject = options.projectId?.trim() || null;
  const limit = Math.max(1, Math.min(8, options.limit ?? 5));

  const scoped = entries.filter((entry) => {
    if (entry.userId !== targetUser) return false;
    if (entry.projectId === 'global') return true;
    return targetProject !== null && entry.projectId === targetProject;
  });

  if (scoped.length === 0) return [];

  const tokens = query
    .toLowerCase()
    .split(/[\s,.;:!?؟]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);

  const scored = scoped.map((entry) => {
    const lowerContent = entry.content.toLowerCase();
    let score = entry.projectId === targetProject ? 2 : 1;
    for (const token of tokens) {
      if (lowerContent.includes(token)) {
        score += 3;
      }
    }
    return { entry, score };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.entry.updatedAt - a.entry.updatedAt;
  });

  return scored.slice(0, limit).map((item) => item.entry);
}
