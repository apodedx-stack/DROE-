import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildInstagramPackageText,
  createInstagramContentItem,
  duplicateInstagramContentItem,
  evaluateReadiness,
  extractHashtagsFromText,
  formatFullInstagramCaption,
  getMonthCalendarDays,
  groupItemsByScheduledDate,
  importFromCreatorStudioItem,
  parseHashtagsInput,
  updateInstagramContentItem,
} from '../instagramStudioService.ts';
import {
  loadInstagramItems,
  saveInstagramItems,
} from '../../../storage/instagramStudioStorage.ts';
import {
  loadSavedResearchSources,
  saveResearchSources,
} from '../../../storage/researchStorage.ts';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

test('creates, updates, duplicates, and keeps directPublishEnabled strictly false', () => {
  const created = createInstagramContentItem({
    title: 'إطلاق ميزة جديدة',
    type: 'post',
    hook: 'هل جربت هذا الاختصار؟',
    caption: 'شرح سريع في 3 خطوات.',
    hashtags: ['تقنية', '#برمجة', 'تقنية'],
    cta: 'احفظ المنشور للرجوع إليه لاحقاً.',
    scheduledDate: '2026-12-28',
    scheduledTime: '18:30',
  });

  assert.equal(created.directPublishEnabled, false);
  assert.deepEqual(created.hashtags, ['#تقنية', '#برمجة']);
  assert.equal(created.scheduledDate, '2026-12-28');
  assert.equal(created.scheduledTime, '18:30');

  const updated = updateInstagramContentItem(created, {
    stage: 'ready',
    checklist: {
      mediaBriefReady: true,
      captionReviewed: true,
      hashtagsReviewed: true,
      ctaIncluded: true,
    },
  });
  assert.equal(updated.directPublishEnabled, false);
  assert.equal(evaluateReadiness(updated).percent, 100);
  assert.equal(evaluateReadiness(updated).isComplete, true);

  const dup = duplicateInstagramContentItem(updated);
  assert.notEqual(dup.id, updated.id);
  assert.equal(dup.scheduledDate, undefined);
  assert.equal(dup.stage, 'draft');
  assert.equal(dup.directPublishEnabled, false);
});

test('normalizes Arabic/English hashtags and builds full caption & export package', () => {
  assert.deepEqual(parseHashtagsInput('AI, #تطوير_ذاتي، برمجة #ai'), [
    '#AI',
    '#تطوير_ذاتي',
    '#برمجة',
  ]);
  assert.deepEqual(
    extractHashtagsFromText('تجربة اليوم #DROE و #محتوى_رقمي #droe'),
    ['#DROE', '#محتوى_رقمي']
  );

  const item = createInstagramContentItem({
    title: 'ريلز نصائح البرمجة',
    type: 'reel',
    hook: 'أهم 3 أخطاء يقع فيها المبتدئون',
    caption: 'شاهد للنهاية.',
    cta: 'تابع الحساب للمزيد.',
    hashtags: ['#برمجة', '#Reels'],
    scenesOrSlides: 'المشهد 1: الخطاف\nالمشهد 2: الشرح',
  });

  const fullCaption = formatFullInstagramCaption(item);
  assert.match(fullCaption, /أهم 3 أخطاء/);
  assert.match(fullCaption, /#برمجة #Reels/);

  const pkg = buildInstagramPackageText(item);
  assert.match(pkg, /النشر المباشر غير مفعّل/);
  assert.match(pkg, /المشهد 1: الخطاف/);
});

test('imports drafts from Creative Studio and groups items accurately on calendar grid', () => {
  const imported = importFromCreatorStudioItem({
    id: 'studio_1',
    title: 'سكريبت ريلز',
    format: 'script',
    stage: 'approved',
    body: 'مقدمة سريعة #إنتاجية',
    autoPublishEnabled: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  assert.equal(imported.type, 'reel');
  assert.equal(imported.stage, 'ready');
  assert.deepEqual(imported.hashtags, ['#إنتاجية']);
  assert.equal(imported.directPublishEnabled, false);

  const cells = getMonthCalendarDays(2026, 11); // December 2026
  assert.equal(cells.length % 7, 0);
  const validDays = cells.filter((c) => c.isoDate !== null);
  assert.equal(validDays.length, 31);

  const scheduled = updateInstagramContentItem(imported, {
    scheduledDate: '2026-12-30',
    scheduledTime: '14:00',
  });
  const grouped = groupItemsByScheduledDate([scheduled]);
  assert.equal(grouped.get('2026-12-30')?.length, 1);
});

test('persists and restores Instagram items and saved research sources safely', () => {
  const mem = createMemoryStorage();
  const item = createInstagramContentItem({
    title: 'منشور محفوظ',
    type: 'post',
    caption: 'محتوى تجريبي لاختبار الحفظ.',
    hashtags: ['#اختبار'],
  });
  const igSaved = saveInstagramItems([item], mem);
  assert.equal(igSaved.ok, true);
  const igLoaded = loadInstagramItems(mem);
  assert.equal(igLoaded.length, 1);
  assert.equal(igLoaded[0]?.title, 'منشور محفوظ');
  assert.equal(igLoaded[0]?.directPublishEnabled, false);

  const resSaved = saveResearchSources(
    [
      {
        title: 'مرجع موثوق',
        url: 'https://example.com/article',
        snippet: 'ملخص قصير',
        sourceName: 'Example',
        verified: true,
        savedAt: Date.now(),
      },
      {
        title: 'رابط غير آمن يجب تجاهله',
        url: 'javascript:alert(1)',
        snippet: '',
        sourceName: 'Bad',
        verified: true,
        savedAt: Date.now(),
      },
    ],
    mem
  );
  assert.equal(resSaved.ok, true);
  const resLoaded = loadSavedResearchSources(mem);
  assert.equal(resLoaded.length, 1);
  assert.equal(resLoaded[0]?.url, 'https://example.com/article');
});
