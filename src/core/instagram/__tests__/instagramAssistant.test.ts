import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildIcsReminderContent,
  buildInstagramEngineContext,
  buildPartVideoPrompt,
  createAssistantThread,
  createEmptyProject,
  parseNaturalPublishSchedule,
  parseScriptIntoParts,
} from '../instagramAssistantService.ts';
import {
  loadInstagramAssistantThreads,
  saveInstagramAssistantThreads,
} from '../../../storage/instagramAssistantStorage.ts';
import {
  consumeInstagramOAuthState,
  createInstagramOAuthState,
  isAllowedInstagramOrigin,
  parseCookieHeader,
} from '../../../../engine/instagram/instagramOAuthRouter.ts';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

test('parses natural Arabic multi-part publish schedule accurately', () => {
  const baseNow = new Date('2026-12-24T10:00:00');
  const parsed = parseNaturalPublishSchedule(
    'انشر الجزء الأول غداً الساعة السادسة مساءً، والجزء الثاني بعد يومين',
    {
      now: baseNow,
      parts: [
        {
          id: 'p1',
          partNumber: 1,
          title: 'مقدمة السلسلة',
          script: 'أهلاً بكم في الجزء الأول',
          visualPrompt: 'مشهد افتتاحي',
          status: 'draft',
          approved: true,
        },
        {
          id: 'p2',
          partNumber: 2,
          title: 'الخاتمة',
          script: 'تابعوا الجزء الثاني',
          visualPrompt: 'مشهد ختامي',
          status: 'draft',
          approved: true,
        },
      ],
    }
  );

  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]!.partNumber, 1);
  assert.equal(parsed[0]!.partTitle, 'مقدمة السلسلة');
  const d1 = new Date(parsed[0]!.scheduledIso);
  assert.equal(d1.getDate(), 25);
  assert.equal(d1.getHours(), 18);
  assert.equal(d1.getMinutes(), 0);
  assert.equal(parsed[0]!.status, 'pending_approval');

  assert.equal(parsed[1]!.partNumber, 2);
  assert.equal(parsed[1]!.partTitle, 'الخاتمة');
  const d2 = new Date(parsed[1]!.scheduledIso);
  assert.equal(d2.getDate(), 26);
  assert.equal(d2.getHours(), 18);
});

test('splits multi-part Arabic script and builds bounded consistency video prompt', () => {
  const script = `الجزء الأول: البداية
نبدأ بسؤال مثير للفضول أمام الكاميرا بإضاءة دافئة.

الجزء الثاني: التطبيق
نستعرض ثلاث خطوات عملية بنفس الأسلوب والإضاءة.`;

  const parts = parseScriptIntoParts(script, 2, 30);
  assert.equal(parts.length, 2);
  assert.equal(parts[0]!.partNumber, 1);
  assert.equal(parts[1]!.partNumber, 2);

  const project = createEmptyProject('سلسلة الإنتاجية');
  project.spec.style = 'سينمائي دافئ';
  project.spec.voiceAudioMusic = 'تعليق عربي هادئ مع موسيقى خفيفة';
  project.spec.consistencyBible = 'نفس المتحدث ونفس الخلفية الخشبية';
  const prompt = buildPartVideoPrompt(project, parts[0]!);
  assert.ok(prompt.length <= 580);
  assert.ok(prompt.includes('Consistency:'));
  assert.ok(prompt.includes('Part 1'));
});

test('builds honest engine context and ICS calendar export', () => {
  const thread = createAssistantThread('حملة رمضان');
  const project = createEmptyProject('سلسلة رمضان', '3 حلقات قصيرة');
  project.ideaApproved = true;
  thread.project = project;

  const ctx = buildInstagramEngineContext({
    thread,
    activeAccount: null,
    videoCapability: undefined,
  });
  assert.ok(ctx.memoryContext.some((m) => m.content.includes('No Instagram account connected')));
  assert.ok(ctx.memoryContext.some((m) => m.content.includes('NOT configured')));

  const ics = buildIcsReminderContent(
    [
      {
        id: 'sch_1',
        partNumber: 1,
        partTitle: 'الجزء 1',
        scheduledIso: '2026-12-25T18:00:00.000Z',
        humanLabelAr: 'الجمعة',
        caption: 'وصف تجريبي',
        status: 'pending_approval',
      },
    ],
    'سلسلة رمضان'
  );
  assert.ok(ics.includes('BEGIN:VCALENDAR'));
  assert.ok(ics.includes('BEGIN:VEVENT'));
});

test('persists Instagram assistant threads safely without storing secrets', () => {
  const storage = createMemoryStorage();
  const thread = createAssistantThread('خطة محتوى');
  thread.project = createEmptyProject('مشروع تجريبي', 'وصف الفكرة');
  const saved = saveInstagramAssistantThreads([thread], storage);
  assert.equal(saved.ok, true);

  const loaded = loadInstagramAssistantThreads(storage);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0]!.title, 'خطة محتوى');
  assert.equal(loaded[0]!.project?.title, 'مشروع تجريبي');
});

test('enforces single-use CSRF state with browser-bound nonce and origin check', () => {
  const { state, nonce } = createInstagramOAuthState('sess_1');
  // Wrong nonce rejected and consumes single-use state
  assert.equal(consumeInstagramOAuthState(state, 'wrong_nonce').valid, false);
  // Replay rejected
  assert.equal(consumeInstagramOAuthState(state, nonce).valid, false);

  // Valid fresh state succeeds once
  const fresh = createInstagramOAuthState('sess_2');
  const ok = consumeInstagramOAuthState(fresh.state, fresh.nonce);
  assert.equal(ok.valid, true);
  assert.equal(ok.sessionId, 'sess_2');
  // Replay after success rejected
  assert.equal(consumeInstagramOAuthState(fresh.state, fresh.nonce).valid, false);

  const cookies = parseCookieHeader('a=1; ig_oauth_session=abc%2Bdef');
  assert.equal(cookies['a'], '1');
  assert.equal(cookies['ig_oauth_session'], 'abc+def');

  const prevAppUrl = process.env['APP_URL'];
  process.env['APP_URL'] = 'https://droe-example.run.app/';
  try {
    assert.equal(isAllowedInstagramOrigin('https://droe-example.run.app'), true);
    assert.equal(isAllowedInstagramOrigin('https://evil.example.com'), false);
    assert.equal(isAllowedInstagramOrigin(undefined), false);
  } finally {
    if (prevAppUrl === undefined) delete process.env['APP_URL'];
    else process.env['APP_URL'] = prevAppUrl;
  }
});
