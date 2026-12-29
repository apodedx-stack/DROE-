import type {
  InstagramChecklist,
  InstagramContentItem,
  InstagramContentType,
  InstagramDraftStage,
} from '../../types/instagram';
import type { CreatorStudioItem } from '../../types/studio';

function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `ig_${crypto.randomUUID()}`;
  }
  return `ig_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export const EMPTY_INSTAGRAM_CHECKLIST: InstagramChecklist = {
  mediaBriefReady: false,
  captionReviewed: false,
  hashtagsReviewed: false,
  ctaIncluded: false,
};

export function normalizeHashtag(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^#+/, '')
    .replace(/\s+/g, '_')
    .replace(/[^\p{L}\p{N}_]/gu, '');
  return cleaned ? `#${cleaned}` : '';
}

export function parseHashtagsInput(raw: string): string[] {
  if (!raw.trim()) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of raw.split(/[\s,،]+/)) {
    const tag = normalizeHashtag(token);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

export function extractHashtagsFromText(text: string): string[] {
  const matches = text.match(/#[\p{L}\p{N}_]+/gu) ?? [];
  return parseHashtagsInput(matches.join(' '));
}

export function mergeHashtags(existing: string[], incoming: string[]): string[] {
  return parseHashtagsInput([...existing, ...incoming].join(' '));
}

export function formatFullInstagramCaption(item: {
  hook?: string;
  caption: string;
  cta?: string;
  hashtags: string[];
}): string {
  const sections: string[] = [];
  if (item.hook?.trim()) sections.push(item.hook.trim());
  if (item.caption.trim()) sections.push(item.caption.trim());
  if (item.cta?.trim()) sections.push(item.cta.trim());
  if (item.hashtags.length > 0) sections.push(item.hashtags.join(' '));
  return sections.join('\n\n').trim();
}

export function createInstagramContentItem(input: {
  title: string;
  type: InstagramContentType;
  stage?: InstagramDraftStage;
  hook?: string;
  caption?: string;
  hashtags?: string[];
  scenesOrSlides?: string;
  visualBrief?: string;
  cta?: string;
  scheduledDate?: string;
  scheduledTime?: string;
  checklist?: Partial<InstagramChecklist>;
}): InstagramContentItem {
  const title = input.title.trim();
  if (title.length < 2) {
    throw new Error('عنوان المحتوى يجب أن يتكون من حرفين على الأقل.');
  }
  const now = Date.now();
  return {
    id: createId(),
    title,
    type: input.type,
    stage: input.stage ?? (input.type === 'idea' ? 'idea' : 'draft'),
    hook: (input.hook ?? '').trim(),
    caption: (input.caption ?? '').trim(),
    hashtags: mergeHashtags([], input.hashtags ?? []),
    scenesOrSlides: (input.scenesOrSlides ?? '').trim(),
    visualBrief: (input.visualBrief ?? '').trim(),
    cta: (input.cta ?? '').trim(),
    scheduledDate: isValidIsoDate(input.scheduledDate) ? input.scheduledDate : undefined,
    scheduledTime: isValidTime(input.scheduledTime) ? input.scheduledTime : undefined,
    checklist: {
      mediaBriefReady: Boolean(input.checklist?.mediaBriefReady),
      captionReviewed: Boolean(input.checklist?.captionReviewed),
      hashtagsReviewed: Boolean(input.checklist?.hashtagsReviewed),
      ctaIncluded: Boolean(input.checklist?.ctaIncluded),
    },
    directPublishEnabled: false,
    createdAt: now,
    updatedAt: now,
  };
}

export function updateInstagramContentItem(
  item: InstagramContentItem,
  patch: Partial<Omit<InstagramContentItem, 'id' | 'createdAt' | 'directPublishEnabled'>>
): InstagramContentItem {
  const nextTitle = patch.title !== undefined ? patch.title.trim() : item.title;
  if (nextTitle.length < 2) {
    throw new Error('عنوان المحتوى يجب أن يتكون من حرفين على الأقل.');
  }

  return {
    ...item,
    title: nextTitle,
    type: patch.type ?? item.type,
    stage: patch.stage ?? item.stage,
    hook: patch.hook !== undefined ? patch.hook.trim() : item.hook,
    caption: patch.caption !== undefined ? patch.caption : item.caption,
    hashtags:
      patch.hashtags !== undefined ? mergeHashtags([], patch.hashtags) : item.hashtags,
    scenesOrSlides:
      patch.scenesOrSlides !== undefined ? patch.scenesOrSlides : item.scenesOrSlides,
    visualBrief:
      patch.visualBrief !== undefined ? patch.visualBrief : item.visualBrief,
    cta: patch.cta !== undefined ? patch.cta : item.cta,
    scheduledDate:
      patch.scheduledDate === undefined
        ? item.scheduledDate
        : isValidIsoDate(patch.scheduledDate)
          ? patch.scheduledDate
          : undefined,
    scheduledTime:
      patch.scheduledTime === undefined
        ? item.scheduledTime
        : isValidTime(patch.scheduledTime)
          ? patch.scheduledTime
          : undefined,
    checklist: patch.checklist
      ? {
          mediaBriefReady: Boolean(patch.checklist.mediaBriefReady),
          captionReviewed: Boolean(patch.checklist.captionReviewed),
          hashtagsReviewed: Boolean(patch.checklist.hashtagsReviewed),
          ctaIncluded: Boolean(patch.checklist.ctaIncluded),
        }
      : item.checklist,
    directPublishEnabled: false,
    updatedAt: Date.now(),
  };
}

export function duplicateInstagramContentItem(
  item: InstagramContentItem
): InstagramContentItem {
  const now = Date.now();
  return {
    ...item,
    id: createId(),
    title: `${item.title} (نسخة)`,
    stage: 'draft',
    scheduledDate: undefined,
    scheduledTime: undefined,
    checklist: { ...item.checklist },
    hashtags: [...item.hashtags],
    directPublishEnabled: false,
    createdAt: now,
    updatedAt: now,
  };
}

export function importFromCreatorStudioItem(
  studioItem: CreatorStudioItem
): InstagramContentItem {
  const type: InstagramContentType =
    studioItem.format === 'script' ? 'reel' : 'post';
  const tags = extractHashtagsFromText(studioItem.body);
  return createInstagramContentItem({
    title: studioItem.title,
    type,
    stage: studioItem.stage === 'approved' ? 'ready' : studioItem.stage,
    caption: type === 'post' ? studioItem.body : '',
    scenesOrSlides: type === 'reel' ? studioItem.body : '',
    hashtags: tags,
  });
}

export function evaluateReadiness(item: InstagramContentItem): {
  completed: number;
  total: number;
  percent: number;
  isComplete: boolean;
} {
  const checks = [
    item.checklist.mediaBriefReady,
    item.checklist.captionReviewed,
    item.checklist.hashtagsReviewed,
    item.checklist.ctaIncluded,
  ];
  const completed = checks.filter(Boolean).length;
  const total = checks.length;
  return {
    completed,
    total,
    percent: Math.round((completed / total) * 100),
    isComplete: completed === total,
  };
}

export function isValidIsoDate(value?: string): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (!y || !m || !d || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function isValidTime(value?: string): value is string {
  return Boolean(value && /^([01]\d|2[0-3]):[0-5]\d$/.test(value));
}

export function buildInstagramPackageText(item: InstagramContentItem): string {
  const lines: string[] = [
    `العنوان: ${item.title}`,
    `النوع: ${item.type}`,
    `المرحلة: ${item.stage}`,
    item.scheduledDate
      ? `الموعد المخطط: ${item.scheduledDate}${item.scheduledTime ? ` ${item.scheduledTime}` : ''}`
      : 'الموعد المخطط: غير مجدول',
    '',
  ];

  if (item.hook.trim()) {
    lines.push('--- الخطاف الافتتاحي (Hook) ---', item.hook.trim(), '');
  }
  if (item.visualBrief.trim()) {
    lines.push('--- توجيهات الصورة / الفيديو ---', item.visualBrief.trim(), '');
  }
  if (item.scenesOrSlides.trim()) {
    lines.push('--- المشاهد / الشرائح ---', item.scenesOrSlides.trim(), '');
  }
  lines.push('--- الوصف والهاشتاغات الجاهزة للنسخ ---');
  lines.push(formatFullInstagramCaption(item) || '(لا يوجد وصف بعد)');
  lines.push('');
  lines.push(
    'ملاحظة: النشر المباشر غير مفعّل. انسخ المحتوى وارفعه يدوياً حتى توفر تكامل رسمي مع Instagram API.'
  );
  return lines.join('\n');
}

export function getMonthCalendarDays(year: number, monthIndex: number): Array<{
  isoDate: string | null;
  dayNumber: number | null;
}> {
  const firstDay = new Date(Date.UTC(year, monthIndex, 1));
  // Start week on Saturday for Arabic calendar familiarity (Sat=0 .. Fri=6)
  const jsWeekday = firstDay.getUTCDay(); // Sun=0 .. Sat=6
  const leadingEmpty = (jsWeekday + 1) % 7;
  const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();

  const cells: Array<{ isoDate: string | null; dayNumber: number | null }> = [];
  for (let i = 0; i < leadingEmpty; i += 1) {
    cells.push({ isoDate: null, dayNumber: null });
  }
  const mm = String(monthIndex + 1).padStart(2, '0');
  for (let day = 1; day <= daysInMonth; day += 1) {
    const dd = String(day).padStart(2, '0');
    cells.push({ isoDate: `${year}-${mm}-${dd}`, dayNumber: day });
  }
  while (cells.length % 7 !== 0) {
    cells.push({ isoDate: null, dayNumber: null });
  }
  return cells;
}

export function groupItemsByScheduledDate(
  items: InstagramContentItem[]
): Map<string, InstagramContentItem[]> {
  const map = new Map<string, InstagramContentItem[]>();
  for (const item of items) {
    if (!item.scheduledDate) continue;
    const bucket = map.get(item.scheduledDate) ?? [];
    bucket.push(item);
    bucket.sort((a, b) => (a.scheduledTime ?? '').localeCompare(b.scheduledTime ?? ''));
    map.set(item.scheduledDate, bucket);
  }
  return map;
}
