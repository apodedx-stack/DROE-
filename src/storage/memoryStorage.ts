import { APP_CONFIG } from '../config/appConfig';
import type {
  LongTermMemoryEntry,
  MemoryCategory,
  PendingMemoryCandidate,
} from '../types/memory';

const VALID_CATEGORIES = new Set<MemoryCategory>([
  'preference',
  'project_fact',
  'workflow',
  'general',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeMemoryEntries(raw: unknown): LongTermMemoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: LongTermMemoryEntry[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (typeof item.id !== 'string' || !item.id.trim()) continue;
    if (typeof item.content !== 'string' || !item.content.trim()) continue;
    if (item.approvedByUser !== true) continue;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const category = VALID_CATEGORIES.has(item.category as MemoryCategory)
      ? (item.category as MemoryCategory)
      : 'general';
    const createdAt =
      typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
        ? item.createdAt
        : Date.now();
    entries.push({
      id: item.id.trim(),
      userId:
        typeof item.userId === 'string' && item.userId.trim()
          ? item.userId.trim()
          : 'local-user',
      projectId:
        typeof item.projectId === 'string' && item.projectId.trim()
          ? item.projectId.trim()
          : 'global',
      category,
      content: item.content.trim(),
      sourceConversationId:
        typeof item.sourceConversationId === 'string'
          ? item.sourceConversationId
          : undefined,
      approvedByUser: true,
      createdAt,
      updatedAt:
        typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
          ? item.updatedAt
          : createdAt,
    });
  }
  return entries;
}

export function normalizePendingMemoryQueue(raw: unknown): PendingMemoryCandidate[] {
  if (!Array.isArray(raw)) return [];
  const list: PendingMemoryCandidate[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (typeof item.id !== 'string' || !item.id.trim()) continue;
    if (typeof item.content !== 'string' || !item.content.trim()) continue;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const category = VALID_CATEGORIES.has(item.category as MemoryCategory)
      ? (item.category as MemoryCategory)
      : 'general';
    list.push({
      id: item.id.trim(),
      userId:
        typeof item.userId === 'string' && item.userId.trim()
          ? item.userId.trim()
          : 'local-user',
      projectId:
        typeof item.projectId === 'string' && item.projectId.trim()
          ? item.projectId.trim()
          : 'global',
      category,
      content: item.content.trim(),
      reason:
        typeof item.reason === 'string' && item.reason.trim()
          ? item.reason.trim()
          : 'معلومة مرشحة للحفظ الدائم',
      sourceConversationId:
        typeof item.sourceConversationId === 'string'
          ? item.sourceConversationId
          : undefined,
      createdAt:
        typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
          ? item.createdAt
          : Date.now(),
    });
  }
  return list;
}

export function loadLongTermMemories(
  storage: Pick<Storage, 'getItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): LongTermMemoryEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(APP_CONFIG.storageKeys.longTermMemory);
    if (!raw) return [];
    return normalizeMemoryEntries(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveLongTermMemories(
  entries: LongTermMemoryEntry[],
  storage: Pick<Storage, 'setItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): { ok: boolean; errorMessage: string | null } {
  if (!storage) {
    return { ok: false, errorMessage: 'التخزين المحلي غير متاح.' };
  }
  try {
    storage.setItem(APP_CONFIG.storageKeys.longTermMemory, JSON.stringify(entries));
    return { ok: true, errorMessage: null };
  } catch {
    return {
      ok: false,
      errorMessage: 'تعذر حفظ عناصر الذاكرة طويلة المدى في التخزين المحلي.',
    };
  }
}

export function loadPendingMemoryQueue(
  storage: Pick<Storage, 'getItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): PendingMemoryCandidate[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(APP_CONFIG.storageKeys.memoryConsentQueue);
    if (!raw) return [];
    return normalizePendingMemoryQueue(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function savePendingMemoryQueue(
  queue: PendingMemoryCandidate[],
  storage: Pick<Storage, 'setItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): { ok: boolean; errorMessage: string | null } {
  if (!storage) {
    return { ok: false, errorMessage: 'التخزين المحلي غير متاح.' };
  }
  try {
    storage.setItem(APP_CONFIG.storageKeys.memoryConsentQueue, JSON.stringify(queue));
    return { ok: true, errorMessage: null };
  } catch {
    return {
      ok: false,
      errorMessage: 'تعذر حفظ قائمة انتظار موافقة الذاكرة.',
    };
  }
}
