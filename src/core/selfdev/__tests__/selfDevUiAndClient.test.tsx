import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  SelfDevClient,
  SelfDevClientError,
  classifyCatalogReadiness,
  classifyStorageStatus,
  classifyWorkerStatus,
  formatByteSize,
  formatModalityAr,
  mapHttpErrorToArabic,
  type SelfDevCatalogItem,
} from '../selfDevClient';
import {
  INITIAL_SELF_DEV_WELCOME_TEXT,
  SelfDevelopmentPage,
  shouldSubmitSelfDevKeyDown,
} from '../../../components/pages/SelfDevelopmentPage';

describe('SelfDevClient — HTTP contracts & security hygiene', () => {
  it('builds expected URLs including read-only /chat and /inspect and optional in-memory Bearer token', async () => {
    const calls: Array<{ url: string; method: string; auth?: string; body?: string }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        auth: headers.Authorization,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      return new Response(
        JSON.stringify({
          ok: true,
          intent: 'models_overview',
          replyAr: 'تقرير حي',
          readOnly: true,
          approvalRequired: false,
          inspectedAt: '2026-12-27T00:00:00.000Z',
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    };

    const clientNoAuth = new SelfDevClient({ baseUrl: '/api/self-dev/', fetchImpl: fakeFetch });
    const chatRes = await clientNoAuth.sendChatMessage('اكشف لي عن حالة جميع النماذج', [
      { role: 'user', content: 'مرحبا' },
    ]);
    await clientNoAuth.inspectSystem();
    await clientNoAuth.getCatalog({ runnableOnly: true, modality: 'text' });

    const clientWithToken = new SelfDevClient({
      baseUrl: '/api/self-dev',
      fetchImpl: fakeFetch,
      getBearerToken: () => 'memory-only-session-ref',
    });
    await clientWithToken.approveModel('ver-1', 'proj-1', true);

    assert.equal(chatRes.readOnly, true);
    assert.equal(calls[0]?.url, '/api/self-dev/chat');
    assert.equal(calls[0]?.method, 'POST');
    assert.equal(calls[0]?.auth, undefined);
    assert.deepEqual(JSON.parse(calls[0]?.body ?? '{}'), {
      message: 'اكشف لي عن حالة جميع النماذج',
      history: [{ role: 'user', content: 'مرحبا' }],
    });

    assert.equal(calls[1]?.url, '/api/self-dev/inspect');
    assert.equal(calls[1]?.method, 'GET');

    assert.equal(calls[2]?.url, '/api/self-dev/catalog?runnableOnly=true&modality=text');
    assert.equal(calls[2]?.method, 'GET');

    assert.equal(calls[3]?.url, '/api/self-dev/models/ver-1/approve');
    assert.equal(calls[3]?.method, 'POST');
    assert.equal(calls[3]?.auth, 'Bearer memory-only-session-ref');
  });

  it('maps 401, 403, 413, 429, 503, and network errors to clear Arabic messages with accurate retryability', async () => {
    for (const [status, expectedCode, expectedRetryable] of [
      [401, 'UNAUTHORIZED', false],
      [403, 'FORBIDDEN', false],
      [413, 'PAYLOAD_TOO_LARGE', false],
      [429, 'RATE_LIMITED', true],
      [503, 'SERVICE_UNAVAILABLE', true],
    ] as const) {
      const mapped = mapHttpErrorToArabic(status);
      assert.equal(mapped.code, expectedCode);
      assert.equal(mapped.retryable, expectedRetryable);
      assert.ok(mapped.messageAr.length > 10);
    }

    const failingFetch: typeof fetch = async () => {
      throw new TypeError('Failed to fetch');
    };
    const client = new SelfDevClient({ fetchImpl: failingFetch });
    await assert.rejects(
      () => client.sendChatMessage('حالة النماذج'),
      (err: unknown) => {
        assert.ok(err instanceof SelfDevClientError);
        assert.equal(err.code, 'NETWORK_ERROR');
        assert.equal(err.retryable, true);
        assert.match(err.messageAr, /تعذر الاتصال/);
        return true;
      }
    );
  });

  it('never references localStorage, sessionStorage, dangerouslySetInnerHTML, or admin secrets in client or UI source', () => {
    const clientSrc = readFileSync('src/core/selfdev/selfDevClient.ts', 'utf8');
    const pageSrc = readFileSync('src/components/pages/SelfDevelopmentPage.tsx', 'utf8');
    for (const [name, src] of [
      ['selfDevClient.ts', clientSrc],
      ['SelfDevelopmentPage.tsx', pageSrc],
    ] as const) {
      assert.doesNotMatch(src, /DROE_SELFDEV_ADMIN_TOKEN/, `${name} must not contain admin token name`);
      assert.doesNotMatch(src, /localStorage\.(get|set|remove)Item/, `${name} must not use localStorage`);
      assert.doesNotMatch(src, /sessionStorage\.(get|set|remove)Item/, `${name} must not use sessionStorage`);
      assert.doesNotMatch(src, /dangerouslySetInnerHTML/, `${name} must not inject raw HTML`);
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      assert.doesNotMatch(codeOnly, /\bwindow\.(alert|confirm|open)\s*\(/, `${name} must not call native dialogs`);
    }
  });
});

describe('SelfDev honesty helpers', () => {
  it('distinguishes unconfigured worker, local-only storage, and unverified catalog models honestly', () => {
    const unconfiguredWorker = classifyWorkerStatus({
      workerId: 'unconfigured-worker',
      mode: 'unconfigured',
      gpuModel: null,
      availableVramGb: null,
      supportsResume: false,
    });
    assert.equal(unconfiguredWorker.connected, false);
    assert.equal(unconfiguredWorker.label, 'يحتاج إلى عامل خارجي');

    const connectedWorker = classifyWorkerStatus({
      workerId: 'gpu-1',
      mode: 'remote_http',
      gpuModel: 'L40S',
      availableVramGb: 48,
      supportsResume: true,
    });
    assert.equal(connectedWorker.connected, true);
    assert.equal(connectedWorker.label, 'متاح ويعمل فعلياً');

    assert.equal(
      classifyStorageStatus({ storeId: 'local-disk', durableExternal: false }).label,
      'متاح محلياً فقط'
    );
    assert.equal(
      classifyStorageStatus({ storeId: 'unconfigured', durableExternal: false }).label,
      'يحتاج إلى تخزين سحابي'
    );
    assert.equal(
      classifyStorageStatus({ storeId: 'r2', durableExternal: true }).label,
      'متاح ويعمل فعلياً'
    );

    const baseItem: SelfDevCatalogItem = {
      baseModelId: 'org/model-1',
      revision: 'unpinned',
      displayName: 'Model 1',
      modality: 'text',
      parameterCountB: 7,
      approxVramGb: 16,
      arabicSupport: 'strong',
      supportedMethods: ['qlora'],
      sourceUrl: 'https://example.com/model',
      license: {
        spdxId: 'Apache-2.0',
        sourceUrl: 'https://example.com/license',
        commercialUseAllowed: true,
        redistributionAllowed: true,
        attributionRequired: true,
        licenseStatus: 'review_required',
      },
    };
    assert.equal(classifyCatalogReadiness(baseItem).runnable, false);
    assert.equal(classifyCatalogReadiness(baseItem).label, 'يحتاج إلى مراجعة الترخيص');

    const unpinnedVerified: SelfDevCatalogItem = {
      ...baseItem,
      license: { ...baseItem.license, licenseStatus: 'verified', verifiedAt: 1700000000000 },
    };
    assert.equal(classifyCatalogReadiness(unpinnedVerified).runnable, false);
    assert.equal(classifyCatalogReadiness(unpinnedVerified).label, 'غير متحقق منه بعد');

    const fullyVerified: SelfDevCatalogItem = {
      ...unpinnedVerified,
      revision: 'abc123def456',
    };
    assert.equal(classifyCatalogReadiness(fullyVerified).runnable, true);
    assert.equal(classifyCatalogReadiness(fullyVerified).label, 'متاح ويعمل فعلياً');

    assert.equal(formatByteSize(0), '0 B');
    assert.equal(formatByteSize(2048), '2.0 KB');
    assert.equal(formatModalityAr('audio'), 'صوت');
  });
});

describe('SelfDevelopmentPage natural Arabic RTL chat & 40x40 Send button', () => {
  it('starts with a short welcome message only (no auto-summary, no tabs/menus/suggestions) and always-visible 40x40 circular Send button', () => {
    const html = renderToStaticMarkup(<SelfDevelopmentPage onBackToChat={() => undefined} />);

    assert.match(html, /dir="rtl"/);
    assert.ok(html.includes(INITIAL_SELF_DEV_WELCOME_TEXT), 'Must render short DROE welcome message');
    assert.doesNotMatch(html, /كشف حيّ لحالة جميع النماذج/, 'Must not auto-dump inspection report on open');
    assert.doesNotMatch(html, /role="tab"/i);
    assert.doesNotMatch(html, /role="tablist"/i);
    assert.doesNotMatch(html, /role="menu"/i);
    assert.doesNotMatch(html, /<select\b/i);

    // Exactly one submit button: 40x40 circular indigo button with white upward arrow, visible in light & dark & all viewports
    const buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/gi) ?? [];
    assert.equal(buttons.length, 1, 'Expected only the single Send button');
    const sendBtn = buttons[0]!;
    assert.match(sendBtn, /id="droe-selfdev-send-trigger"/);
    assert.match(sendBtn, /type="submit"/);
    assert.match(sendBtn, /\bh-10\b/);
    assert.match(sendBtn, /\bw-10\b/);
    assert.match(sendBtn, /min-h-\[40px\]/);
    assert.match(sendBtn, /min-w-\[40px\]/);
    assert.match(sendBtn, /rounded-full/);
    assert.match(sendBtn, /shrink-0/);
    assert.match(sendBtn, /bg-indigo-600/);
    assert.match(sendBtn, /dark:bg-indigo-500/);
    assert.match(sendBtn, /text-white/);
    const btnClassMatch = sendBtn.match(/\bclass="([^"]*)"/);
    assert.ok(btnClassMatch, 'Send button must have class attribute');
    assert.doesNotMatch(
      btnClassMatch[1]!,
      /(?:^|\s)(?:sm:|md:|lg:|xl:)?hidden(?:\s|$)/,
      'Send button must never carry a hidden CSS class'
    );
    assert.match(sendBtn, /M12 19V5/);
    assert.match(sendBtn, /M6 11l6-6 6 6/);

    // Textarea supports Enter submit inside a form
    assert.match(html, /<form\b/);
    assert.match(html, /<textarea[^>]*id="droe-selfdev-chat-input"/);
    assert.match(html, /enterKeyHint="send"|enterkeyhint="send"/i);
    assert.doesNotMatch(html, /DROE_SELFDEV_ADMIN_TOKEN/);
  });

  it('handles Enter to send, Shift+Enter for newline, and ignores IME composing', () => {
    assert.equal(shouldSubmitSelfDevKeyDown({ key: 'Enter', shiftKey: false }), true);
    assert.equal(shouldSubmitSelfDevKeyDown({ key: 'Enter', shiftKey: true }), false);
    assert.equal(
      shouldSubmitSelfDevKeyDown({ key: 'Enter', shiftKey: false, isComposing: true }),
      false
    );
    assert.equal(shouldSubmitSelfDevKeyDown({ key: 'a', shiftKey: false }), false);
  });

  it('renders natural-language user and assistant bubbles with the Send button still present', () => {
    const html = renderToStaticMarkup(
      <SelfDevelopmentPage
        initialMessages={[
          {
            id: 'm1',
            role: 'user',
            content: 'هل يمكنك تطوير ذاتك؟',
            timestamp: '10:15',
            direction: 'rtl',
          },
          {
            id: 'm2',
            role: 'assistant',
            content: 'لا أستطيع تطوير أو تدريب نفسي تلقائياً الآن دون عامل GPU خارجي.',
            timestamp: '10:15',
            direction: 'rtl',
          },
        ]}
      />
    );

    assert.match(html, /هل يمكنك تطوير ذاتك؟/);
    assert.match(html, /لا أستطيع تطوير أو تدريب نفسي تلقائياً/);
    assert.match(html, /id="droe-selfdev-send-trigger"/);
  });
});
