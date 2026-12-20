import { APP_CONFIG } from '../config/appConfig';
import type {
  CreatorStudioItem,
  StudioContentFormat,
  StudioDraftStage,
} from '../types/studio';

const VALID_FORMATS = new Set<StudioContentFormat>(['script', 'post', 'article']);
const VALID_STAGES = new Set<StudioDraftStage>([
  'idea',
  'draft',
  'review',
  'approved',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeStudioItems(raw: unknown): CreatorStudioItem[] {
  if (!Array.isArray(raw)) return [];
  const items: CreatorStudioItem[] = [];
  const seen = new Set<string>();

  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    if (typeof entry.id !== 'string' || !entry.id.trim()) continue;
    if (typeof entry.title !== 'string' || !entry.title.trim()) continue;
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);

    const format = VALID_FORMATS.has(entry.format as StudioContentFormat)
      ? (entry.format as StudioContentFormat)
      : 'article';
    const stage = VALID_STAGES.has(entry.stage as StudioDraftStage)
      ? (entry.stage as StudioDraftStage)
      : 'idea';
    const createdAt =
      typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)
        ? entry.createdAt
        : Date.now();

    items.push({
      id: entry.id.trim(),
      title: entry.title.trim(),
      format,
      stage,
      body: typeof entry.body === 'string' ? entry.body : '',
      projectId:
        typeof entry.projectId === 'string' && entry.projectId.trim()
          ? entry.projectId.trim()
          : undefined,
      autoPublishEnabled: false,
      createdAt,
      updatedAt:
        typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)
          ? entry.updatedAt
          : createdAt,
    });
  }

  return items;
}

export function loadCreatorStudioItems(
  storage: Pick<Storage, 'getItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): CreatorStudioItem[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(APP_CONFIG.storageKeys.creatorStudioDrafts);
    if (!raw) return [];
    return normalizeStudioItems(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveCreatorStudioItems(
  items: CreatorStudioItem[],
  storage: Pick<Storage, 'setItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): { ok: boolean; errorMessage: string | null } {
  if (!storage) {
    return { ok: false, errorMessage: 'التخزين المحلي غير متاح.' };
  }
  try {
    storage.setItem(APP_CONFIG.storageKeys.creatorStudioDrafts, JSON.stringify(items));
    return { ok: true, errorMessage: null };
  } catch {
    return {
      ok: false,
      errorMessage: 'تعذر حفظ مسودات الاستوديو في التخزين المحلي.',
    };
  }
}
