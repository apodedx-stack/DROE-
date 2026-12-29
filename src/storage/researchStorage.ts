import { APP_CONFIG } from '../config/appConfig';
import type { VerifiedWebSearchSource } from '../core/engine/AIEnginePort';

export interface SavedResearchSource extends VerifiedWebSearchSource {
  savedAt: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeSavedResearchSources(raw: unknown): SavedResearchSource[] {
  if (!Array.isArray(raw)) return [];
  const items: SavedResearchSource[] = [];
  const seen = new Set<string>();

  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    if (typeof entry.url !== 'string' || !entry.url.trim()) continue;
    if (typeof entry.title !== 'string' || !entry.title.trim()) continue;
    const url = entry.url.trim();
    if (!url.startsWith('https://') && !url.startsWith('http://')) continue;
    if (seen.has(url)) continue;
    seen.add(url);

    if (entry.verified !== true) continue;

    items.push({
      url,
      title: entry.title.trim(),
      snippet: typeof entry.snippet === 'string' ? entry.snippet : '',
      sourceName:
        typeof entry.sourceName === 'string' && entry.sourceName.trim()
          ? entry.sourceName.trim()
          : url,
      date: typeof entry.date === 'string' && entry.date.trim() ? entry.date.trim() : undefined,
      verified: true,
      savedAt:
        typeof entry.savedAt === 'number' && Number.isFinite(entry.savedAt)
          ? entry.savedAt
          : Date.now(),
    });
  }

  return items;
}

export function loadSavedResearchSources(
  storage: Pick<Storage, 'getItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): SavedResearchSource[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(APP_CONFIG.storageKeys.researchSaved);
    if (!raw) return [];
    return normalizeSavedResearchSources(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveResearchSources(
  items: SavedResearchSource[],
  storage: Pick<Storage, 'setItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): { ok: boolean; errorMessage: string | null } {
  if (!storage) {
    return { ok: false, errorMessage: 'التخزين المحلي غير متاح.' };
  }
  try {
    storage.setItem(APP_CONFIG.storageKeys.researchSaved, JSON.stringify(items));
    return { ok: true, errorMessage: null };
  } catch {
    return {
      ok: false,
      errorMessage: 'تعذر حفظ المصادر البحثية في التخزين المحلي.',
    };
  }
}
