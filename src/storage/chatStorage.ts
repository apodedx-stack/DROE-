import { APP_CONFIG, type AppTheme } from '../config/appConfig';
import type { ChatMessage, Conversation } from '../types/chat';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeMessage(raw: unknown): ChatMessage | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (raw.role !== 'user' && raw.role !== 'assistant') return null;
  if (typeof raw.content !== 'string') return null;
  const direction = raw.direction === 'ltr' ? 'ltr' : 'rtl';
  const timestamp =
    typeof raw.timestamp === 'string' && raw.timestamp.trim()
      ? raw.timestamp
      : '';
  return {
    id: raw.id.trim(),
    role: raw.role,
    content: raw.content,
    direction,
    timestamp,
    isError: raw.isError === true ? true : undefined,
  };
}

export function normalizeStoredConversation(raw: unknown): Conversation | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (typeof raw.title !== 'string') return null;
  if (!Array.isArray(raw.messages)) return null;

  const messages: ChatMessage[] = [];
  for (const item of raw.messages) {
    const normalized = normalizeMessage(item);
    if (normalized) {
      messages.push(normalized);
    }
  }

  const now = Date.now();
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
      ? raw.createdAt
      : now;
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
      ? raw.updatedAt
      : createdAt;

  const kind = raw.kind === 'developer' ? 'developer' : undefined;
  const projectId =
    typeof raw.projectId === 'string' && raw.projectId.trim()
      ? raw.projectId.trim()
      : undefined;
  const pinned = raw.pinned === true;

  return {
    id: raw.id.trim(),
    title: raw.title.trim() || 'محادثة محفوظة',
    messages,
    createdAt,
    updatedAt,
    ...(kind ? { kind } : {}),
    ...(projectId ? { projectId } : {}),
    ...(pinned ? { pinned: true } : {}),
  };
}

export function parseStoredConversations(raw: string | null): {
  conversations: Conversation[];
  errorMessage: string | null;
} {
  if (!raw) {
    return { conversations: [], errorMessage: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      conversations: [],
      errorMessage: 'تعذر قراءة سجل المحادثات المحفوظ محلياً لأن الصيغة تالفة.',
    };
  }
  if (!Array.isArray(parsed)) {
    return {
      conversations: [],
      errorMessage: 'بنية سجل المحادثات غير صالحة.',
    };
  }

  const seen = new Set<string>();
  const conversations: Conversation[] = [];
  let skipped = 0;

  for (const item of parsed) {
    const normalized = normalizeStoredConversation(item);
    if (!normalized || seen.has(normalized.id)) {
      skipped += 1;
      continue;
    }
    seen.add(normalized.id);
    conversations.push(normalized);
  }

  return {
    conversations,
    errorMessage:
      skipped > 0
        ? 'تم تجاهل بعض سجلات المحادثات غير الصالحة للحفاظ على سلامة البيانات.'
        : null,
  };
}

export function loadStoredTheme(): AppTheme {
  try {
    const raw = window.localStorage.getItem(APP_CONFIG.storageKeys.theme);
    return raw === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function saveStoredTheme(theme: AppTheme): void {
  try {
    window.localStorage.setItem(APP_CONFIG.storageKeys.theme, theme);
  } catch {
    // Ignore theme preference write restriction gracefully
  }
}

export function loadStoredConversationsWithReport(
  storage: Pick<Storage, 'getItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): { conversations: Conversation[]; errorMessage: string | null } {
  if (!storage) {
    return { conversations: [], errorMessage: null };
  }
  try {
    const raw = storage.getItem(APP_CONFIG.storageKeys.conversations);
    return parseStoredConversations(raw);
  } catch {
    return {
      conversations: [],
      errorMessage: 'تعذر الوصول إلى التخزين المحلي عند تحميل المحادثات.',
    };
  }
}

export function loadStoredConversations(): Conversation[] {
  return loadStoredConversationsWithReport().conversations;
}

export function saveStoredConversations(
  conversations: Conversation[],
  storage: Pick<Storage, 'setItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): { ok: boolean; errorMessage: string | null } {
  if (!storage) {
    return { ok: false, errorMessage: 'التخزين المحلي غير متاح.' };
  }
  try {
    storage.setItem(
      APP_CONFIG.storageKeys.conversations,
      JSON.stringify(conversations)
    );
    return { ok: true, errorMessage: null };
  } catch {
    return {
      ok: false,
      errorMessage:
        'تعذر حفظ المحادثات في التخزين المحلي. قد تكون مساحة التخزين ممتلئة.',
    };
  }
}

export function loadActiveConversationId(): string | null {
  try {
    return window.localStorage.getItem(APP_CONFIG.storageKeys.activeConversationId);
  } catch {
    return null;
  }
}

export function saveActiveConversationId(id: string | null): void {
  try {
    if (id) {
      window.localStorage.setItem(APP_CONFIG.storageKeys.activeConversationId, id);
    } else {
      window.localStorage.removeItem(APP_CONFIG.storageKeys.activeConversationId);
    }
  } catch {
    // Ignore active ID storage error gracefully
  }
}

export function loadActiveDeveloperConversationId(): string | null {
  try {
    return window.localStorage.getItem(
      APP_CONFIG.storageKeys.activeDeveloperConversationId
    );
  } catch {
    return null;
  }
}

export function saveActiveDeveloperConversationId(id: string | null): void {
  try {
    if (id) {
      window.localStorage.setItem(
        APP_CONFIG.storageKeys.activeDeveloperConversationId,
        id
      );
    } else {
      window.localStorage.removeItem(
        APP_CONFIG.storageKeys.activeDeveloperConversationId
      );
    }
  } catch {
    // Ignore active developer ID storage error gracefully
  }
}
