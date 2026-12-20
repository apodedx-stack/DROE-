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
