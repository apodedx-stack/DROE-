import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createApprovedMemoryEntry,
  extractMemoryCandidateFromPrompt,
  retrieveRelevantMemories,
} from '../../core/memory/memoryService';
import {
  advanceCreatorStudioStage,
  createCreatorStudioDraft,
} from '../../core/studio/creatorStudioService';
import {
  buildDroeBackupEnvelope,
  validateDroeBackupJson,
} from '../backupService';
import {
  parseStoredConversations,
  saveStoredConversations,
} from '../chatStorage';
import { UI_COPY } from '../../constants/copy';
import { createContinuityProject } from '../../core/continuity/continuityService';
import { saveContinuityProjects } from '../continuityStorage';

test('chatStorage validates records and surfaces quota write errors cleanly', () => {
  const parsed = parseStoredConversations(
    JSON.stringify([
      {
        id: 'conv-1',
        title: 'محادثة صالحة',
        messages: [
          { id: 'm1', role: 'user', content: 'مرحباً', direction: 'rtl', timestamp: '10:00' },
          { invalid: true },
        ],
        createdAt: 1000,
        updatedAt: 1000,
      },
      { id: '', title: 'invalid' },
    ])
  );
  assert.equal(parsed.conversations.length, 1);
  assert.equal(parsed.conversations[0].messages.length, 1);
  assert.ok(parsed.errorMessage);

  const failingStorage = {
    setItem() {
      throw new Error('QuotaExceededError');
    },
  };
  const chatSaveRes = saveStoredConversations(parsed.conversations, failingStorage);
  assert.equal(chatSaveRes.ok, false);
  assert.ok(chatSaveRes.errorMessage);

  const projSaveRes = saveContinuityProjects([], failingStorage);
  assert.equal(projSaveRes.ok, false);
  assert.ok(projSaveRes.errorMessage);
});

test('Long-Term Memory rejects secrets, requires consent queue, and isolates per user and project', () => {
  assert.throws(() =>
    createApprovedMemoryEntry({
      content: 'مفتاحي هو sk-secret1234567890abcdef',
    })
  );
  assert.throws(() =>
    createApprovedMemoryEntry({
      content: 'password=mySecretPassword123',
    })
  );

  // Prompt containing secret is never queued
  assert.equal(
    extractMemoryCandidateFromPrompt('تذكر أن AIzaSyDummySecretKey1234567890'),
    null
  );

  // Normal prompt triggers candidate for explicit consent (not saved yet)
  const cand = extractMemoryCandidateFromPrompt(
    'تذكر أن أفضّل اللغة العربية الفصحى المختصرة'
  );
  assert.ok(cand);
  assert.equal(cand.category, 'preference');

  const mUser1Global = createApprovedMemoryEntry({
    userId: 'user-1',
    projectId: 'global',
    content: 'أفضل الأكواد المكتوبة بـ TypeScript',
  });
  const mUser1ProjA = createApprovedMemoryEntry({
    userId: 'user-1',
    projectId: 'proj-a',
    content: 'قاعدة مشروع أ هي تقليل حجم الحزمة',
  });
  const mUser1ProjB = createApprovedMemoryEntry({
    userId: 'user-1',
    projectId: 'proj-b',
    content: 'مشروع ب يستخدم قاعدة بيانات أخرى',
  });
  const mUser2Global = createApprovedMemoryEntry({
    userId: 'user-2',
    projectId: 'global',
    content: 'تفضيل مستخدم آخر لا يجب أن يظهر',
  });

  const retrievedForProjA = retrieveRelevantMemories(
    [mUser1Global, mUser1ProjA, mUser1ProjB, mUser2Global],
    'تقليل حجم الحزمة TypeScript',
    { userId: 'user-1', projectId: 'proj-a' }
  );

  const ids = retrievedForProjA.map((m) => m.id);
  assert.ok(ids.includes(mUser1ProjA.id));
  assert.ok(ids.includes(mUser1Global.id));
  assert.equal(ids.includes(mUser1ProjB.id), false);
  assert.equal(ids.includes(mUser2Global.id), false);
});

test('Creator Studio maintains manual workflow stages with autoPublishEnabled strictly false', () => {
  let item = createCreatorStudioDraft({
    title: 'إعلان إطلاق DROE',
    format: 'post',
    body: 'مسودة أولى',
  });
  assert.equal(item.stage, 'idea');
  assert.equal(item.autoPublishEnabled, false);

  item = advanceCreatorStudioStage(item, 'review', 'مسودة منقحة');
  assert.equal(item.stage, 'review');
  assert.equal(item.body, 'مسودة منقحة');
  assert.equal(item.autoPublishEnabled, false);
});

test('Backup service exports valid envelope and rejects corrupt or malformed restore payloads', () => {
  const project = createContinuityProject({ name: 'مشروع النسخ' });
  const memory = createApprovedMemoryEntry({ content: 'تفضيل الرد بالعربية' });
  const studio = createCreatorStudioDraft({ title: 'فكرة مقال', format: 'article' });
  const conv = {
    id: 'c-backup-1',
    title: 'محادثة اختبارية',
    messages: [],
    createdAt: 1000,
    updatedAt: 1000,
  };

  const envelope = buildDroeBackupEnvelope({
    conversations: [conv],
    continuityProjects: [project],
    longTermMemories: [memory],
    creatorStudioItems: [studio],
  });

  const validRes = validateDroeBackupJson(JSON.stringify(envelope));
  assert.equal(validRes.ok, true);
  assert.equal(validRes.summary?.conversationsCount, 1);
  assert.equal(validRes.summary?.projectsCount, 1);
  assert.equal(validRes.summary?.memoriesCount, 1);
  assert.equal(validRes.summary?.studioCount, 1);

  const badJson = validateDroeBackupJson('{broken');
  assert.equal(badJson.ok, false);
  assert.ok(badJson.errorMessage);

  const wrongSchema = validateDroeBackupJson(
    JSON.stringify({ app: 'OTHER', schemaVersion: 1, data: {} })
  );
  assert.equal(wrongSchema.ok, false);
});

test('DROE greeting matches spec and developer conversations stay separate from legacy regular chats', () => {
  assert.equal(
    UI_COPY.welcomeTitle,
    'أهلاً يا مطور! أنا دروي، جاهز نبدأ. ما الذي سنعمل عليه اليوم؟'
  );

  const parsed = parseStoredConversations(
    JSON.stringify([
      {
        id: 'legacy-chat-1',
        title: 'محادثة قديمة',
        messages: [
          {
            id: 'm1',
            role: 'user',
            content: 'مرحباً',
            direction: 'rtl',
            timestamp: '10:00',
          },
        ],
        createdAt: 1000,
        updatedAt: 1000,
      },
      {
        id: 'dev-chat-1',
        title: 'مراجعة معمارية DROE',
        kind: 'developer',
        projectId: 'proj-droe-1',
        messages: [
          {
            id: 'm2',
            role: 'user',
            content: 'راجع مساحة المطور',
            direction: 'rtl',
            timestamp: '10:05',
          },
        ],
        createdAt: 2000,
        updatedAt: 2000,
      },
    ])
  );

  assert.equal(parsed.conversations.length, 2);
  const regularChats = parsed.conversations.filter((c) => c.kind !== 'developer');
  const developerChats = parsed.conversations.filter((c) => c.kind === 'developer');
  assert.equal(regularChats.length, 1);
  assert.equal(regularChats[0].id, 'legacy-chat-1');
  assert.equal(developerChats.length, 1);
  assert.equal(developerChats[0].id, 'dev-chat-1');
  assert.equal(developerChats[0].projectId, 'proj-droe-1');

  const envelope = buildDroeBackupEnvelope({
    conversations: parsed.conversations,
    continuityProjects: [],
    longTermMemories: [],
    creatorStudioItems: [],
  });
  const validated = validateDroeBackupJson(JSON.stringify(envelope));
  assert.equal(validated.ok, true);
  assert.equal(validated.summary?.conversationsCount, 2);
  assert.equal(validated.envelope?.data.conversations[1].kind, 'developer');
});

test('Conversation pinned flag preserves legacy compatibility, rejects invalid values, isolates scopes, and survives backup round-trip', () => {
  const parsed = parseStoredConversations(
    JSON.stringify([
      {
        id: 'legacy-unpinned',
        title: 'محادثة قديمة بدون تثبيت',
        messages: [],
        createdAt: 1000,
        updatedAt: 1000,
      },
      {
        id: 'pinned-regular',
        title: 'محادثة مثبتة',
        pinned: true,
        messages: [],
        createdAt: 1500,
        updatedAt: 2000,
      },
      {
        id: 'invalid-pinned',
        title: 'قيمة تثبيت غير صالحة',
        pinned: 'yes',
        messages: [],
        createdAt: 1600,
        updatedAt: 1600,
      },
      {
        id: 'false-pinned',
        title: 'غير مثبتة صراحة',
        pinned: false,
        messages: [],
        createdAt: 1700,
        updatedAt: 1700,
      },
      {
        id: 'pinned-dev',
        title: 'محادثة مطور مثبتة',
        kind: 'developer',
        pinned: true,
        messages: [],
        createdAt: 1800,
        updatedAt: 2500,
      },
    ])
  );

  assert.equal(parsed.conversations.length, 5);
  assert.equal(parsed.errorMessage, null);

  const byId = new Map(parsed.conversations.map((c) => [c.id, c]));
  assert.equal(byId.get('legacy-unpinned')?.pinned, undefined);
  assert.equal(byId.get('pinned-regular')?.pinned, true);
  assert.equal(byId.get('invalid-pinned')?.pinned, undefined);
  assert.equal(byId.get('false-pinned')?.pinned, undefined);
  assert.equal(byId.get('pinned-dev')?.pinned, true);

  const regularPinned = parsed.conversations.filter(
    (c) => c.kind !== 'developer' && c.pinned === true
  );
  const devPinned = parsed.conversations.filter(
    (c) => c.kind === 'developer' && c.pinned === true
  );
  assert.deepEqual(
    regularPinned.map((c) => c.id),
    ['pinned-regular']
  );
  assert.deepEqual(
    devPinned.map((c) => c.id),
    ['pinned-dev']
  );

  const envelope = buildDroeBackupEnvelope({
    conversations: parsed.conversations,
    continuityProjects: [],
    longTermMemories: [],
    creatorStudioItems: [],
  });
  const restored = validateDroeBackupJson(JSON.stringify(envelope));
  assert.equal(restored.ok, true);
  const restoredById = new Map(
    (restored.envelope?.data.conversations ?? []).map((c) => [c.id, c])
  );
  assert.equal(restoredById.get('pinned-regular')?.pinned, true);
  assert.equal(restoredById.get('pinned-dev')?.pinned, true);
  assert.equal(restoredById.get('legacy-unpinned')?.pinned, undefined);
  assert.equal(restoredById.get('invalid-pinned')?.pinned, undefined);
});
