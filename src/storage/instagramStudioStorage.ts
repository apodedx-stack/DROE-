import { APP_CONFIG } from '../config/appConfig';
import {
  isValidIsoDate,
  isValidTime,
  mergeHashtags,
} from '../core/instagram/instagramStudioService';
import type {
  InstagramContentItem,
  InstagramContentType,
  InstagramDraftStage,
} from '../types/instagram';

const VALID_TYPES = new Set<InstagramContentType>([
  'post',
  'reel',
  'story',
  'carousel',
  'idea',
]);
const VALID_STAGES = new Set<InstagramDraftStage>([
  'idea',
  'draft',
  'review',
  'ready',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeInstagramItems(raw: unknown): InstagramContentItem[] {
  if (!Array.isArray(raw)) return [];
  const items: InstagramContentItem[] = [];
  const seen = new Set<string>();

  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    if (typeof entry.id !== 'string' || !entry.id.trim()) continue;
    if (typeof entry.title !== 'string' || !entry.title.trim()) continue;
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);

    const type = VALID_TYPES.has(entry.type as InstagramContentType)
      ? (entry.type as InstagramContentType)
      : 'post';
    const stage = VALID_STAGES.has(entry.stage as InstagramDraftStage)
      ? (entry.stage as InstagramDraftStage)
      : 'draft';
    const createdAt =
      typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)
        ? entry.createdAt
        : Date.now();
    const rawChecklist = isRecord(entry.checklist) ? entry.checklist : {};

    items.push({
      id: entry.id.trim(),
      title: entry.title.trim(),
      type,
      stage,
      hook: typeof entry.hook === 'string' ? entry.hook : '',
      caption: typeof entry.caption === 'string' ? entry.caption : '',
      hashtags: Array.isArray(entry.hashtags)
        ? mergeHashtags(
            [],
            entry.hashtags.filter((h): h is string => typeof h === 'string')
          )
        : [],
      scenesOrSlides:
        typeof entry.scenesOrSlides === 'string' ? entry.scenesOrSlides : '',
      visualBrief: typeof entry.visualBrief === 'string' ? entry.visualBrief : '',
      cta: typeof entry.cta === 'string' ? entry.cta : '',
      scheduledDate:
        typeof entry.scheduledDate === 'string' && isValidIsoDate(entry.scheduledDate)
          ? entry.scheduledDate
          : undefined,
      scheduledTime:
        typeof entry.scheduledTime === 'string' && isValidTime(entry.scheduledTime)
          ? entry.scheduledTime
          : undefined,
      checklist: {
        mediaBriefReady: Boolean(rawChecklist.mediaBriefReady),
        captionReviewed: Boolean(rawChecklist.captionReviewed),
        hashtagsReviewed: Boolean(rawChecklist.hashtagsReviewed),
        ctaIncluded: Boolean(rawChecklist.ctaIncluded),
      },
      directPublishEnabled: false,
      createdAt,
      updatedAt:
        typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)
          ? entry.updatedAt
          : createdAt,
    });
  }

  return items;
}

export function loadInstagramItems(
  storage: Pick<Storage, 'getItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): InstagramContentItem[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(APP_CONFIG.storageKeys.instagramStudioDrafts);
    if (!raw) return [];
    return normalizeInstagramItems(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveInstagramItems(
  items: InstagramContentItem[],
  storage: Pick<Storage, 'setItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): { ok: boolean; errorMessage: string | null } {
  if (!storage) {
    return { ok: false, errorMessage: 'التخزين المحلي غير متاح.' };
  }
  try {
    storage.setItem(APP_CONFIG.storageKeys.instagramStudioDrafts, JSON.stringify(items));
    return { ok: true, errorMessage: null };
  } catch {
    return {
      ok: false,
      errorMessage: 'تعذر حفظ محتوى إنستغرام في التخزين المحلي.',
    };
  }
}
