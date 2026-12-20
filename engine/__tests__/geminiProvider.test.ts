import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import type { Interactions } from '@google/genai';
import { ActionApprovalGate } from '../agent/actionApprovalGate.ts';
import { EngineManager } from '../core/EngineManager.ts';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import { createDevControlRouter } from '../dev/devControlRouter.ts';
import { DevTelemetryService } from '../dev/devTelemetryService.ts';
import {
  convertMessagesToGeminiInput,
  DEFAULT_GEMINI_MODEL,
  GeminiApiProvider,
  type GeminiInteractionsClientLike,
} from '../providers/GeminiApiProvider.ts';
import { createEngineApiRouter } from '../server/apiRouter.ts';

test('convertMessagesToGeminiInput handles system prompts, single-turn, multi-turn, merging, and leading assistant cleanup', () => {
  const single = convertMessagesToGeminiInput([
    { role: 'system', content: 'تعليمات النظام' },
    { role: 'user', content: 'مرحباً' },
  ]);
  assert.equal(single.systemInstruction, 'تعليمات النظام');
  assert.equal(single.input, 'مرحباً');

  const multi = convertMessagesToGeminiInput([
    { role: 'system', content: 'القاعدة 1' },
    { role: 'system', content: 'القاعدة 2' },
    { role: 'assistant', content: 'رد متروك في البداية' },
    { role: 'user', content: 'السؤال الأول' },
    { role: 'user', content: 'تفصيل إضافي' },
    { role: 'assistant', content: 'الإجابة الأولى' },
    { role: 'user', content: '   ' },
    { role: 'user', content: 'السؤال الثاني' },
  ]);

  assert.equal(multi.systemInstruction, 'القاعدة 1\n\nالقاعدة 2');
  assert.ok(Array.isArray(multi.input));
  assert.deepEqual(multi.input, [
    {
      type: 'user_input',
      content: [{ type: 'text', text: 'السؤال الأول\n\nتفصيل إضافي' }],
    },
    {
      type: 'model_output',
      content: [{ type: 'text', text: 'الإجابة الأولى' }],
    },
    {
      type: 'user_input',
      content: [{ type: 'text', text: 'السؤال الثاني' }],
    },
  ]);
});

test('GeminiApiProvider defaults to gemini-3.5-flash-lite, respects DROE_GEMINI_MODEL, and prioritizes GEMINI_API_KEY over DROE_GEMINI_API_KEY', () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevFallbackKey = process.env.DROE_GEMINI_API_KEY;
  const prevModel = process.env.DROE_GEMINI_MODEL;

  try {
    delete process.env.GEMINI_API_KEY;
    delete process.env.DROE_GEMINI_API_KEY;
    delete process.env.DROE_GEMINI_MODEL;

    const provider = new GeminiApiProvider();
    assert.equal(provider.isAvailable(), false);
    assert.equal(provider.getDefaultModelId(), DEFAULT_GEMINI_MODEL);
    assert.equal(DEFAULT_GEMINI_MODEL, 'gemini-3.5-flash-lite');
    assert.equal(provider.listModels()[0]?.id, 'gemini-3.5-flash-lite');
    assert.equal(provider.listModels()[0]?.isConfigured, false);
    assert.ok(provider.listModels().some((m) => m.id === 'gemini-helium'));

    // Fallback key activates Gemini when GEMINI_API_KEY is unset
    process.env.DROE_GEMINI_API_KEY = 'AIzaFallbackOnlyNotReal_1234567890';
    assert.equal(provider.isAvailable(), true);
    assert.equal(
      (provider as unknown as { getApiKey: () => string }).getApiKey(),
      'AIzaFallbackOnlyNotReal_1234567890'
    );

    // Explicit pinned empty key remains unconfigured even when fallback env var is set
    const pinnedEmpty = new GeminiApiProvider({ apiKey: '' });
    assert.equal(pinnedEmpty.isAvailable(), false);

    // Native GEMINI_API_KEY always takes precedence over fallback
    process.env.GEMINI_API_KEY = 'AIzaPrimaryOnlyNotReal_1234567890';
    process.env.DROE_GEMINI_MODEL = 'gemini-helium';
    assert.equal(provider.isAvailable(), true);
    assert.equal(
      (provider as unknown as { getApiKey: () => string }).getApiKey(),
      'AIzaPrimaryOnlyNotReal_1234567890'
    );
    assert.equal(provider.getDefaultModelId(), 'gemini-helium');
    assert.equal(provider.listModels()[0]?.id, 'gemini-helium');
    assert.equal(provider.listModels()[0]?.isConfigured, true);
  } finally {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
    if (prevFallbackKey === undefined) delete process.env.DROE_GEMINI_API_KEY;
    else process.env.DROE_GEMINI_API_KEY = prevFallbackKey;
    if (prevModel === undefined) delete process.env.DROE_GEMINI_MODEL;
    else process.env.DROE_GEMINI_MODEL = prevModel;
  }
});

test('GeminiApiProvider streams SSE, omits deprecated params, supports abort/timeout, maps errors, and never leaks GEMINI_API_KEY', async () => {
  const fakeKey = 'AIzaSyFakeKeyForUnitTestOnly987654321';
  const capturedCalls: Array<{
    params: Record<string, unknown>;
    options?: { signal?: AbortSignal; timeout_ms?: number; maxRetries?: number };
  }> = [];
  type MockMode =
    | 'stream'
    | 'abort'
    | 'timeout'
    | 'err400Key'
    | 'err401'
    | 'err403'
    | 'err429Rate'
    | 'err429Billing'
    | 'err404'
    | 'inlineErr';
  let mode: MockMode = 'stream';
  let iteratorReturned = false;

  const mockClient: GeminiInteractionsClientLike = {
    interactions: {
      async create(params, options) {
        capturedCalls.push({
          params: params as unknown as Record<string, unknown>,
          options,
        });

        if (mode === 'err400Key') {
          const e = new Error(`API_KEY_INVALID: API key not valid (${fakeKey})`) as Error & {
            status: number;
          };
          e.status = 400;
          throw e;
        }
        if (mode === 'err401') {
          const e = new Error(`Unauthorized key ${fakeKey}`) as Error & {
            status: number;
          };
          e.status = 401;
          throw e;
        }
        if (mode === 'err403') {
          const e = new Error(`PERMISSION_DENIED for key ${fakeKey}`) as Error & {
            status: number;
          };
          e.status = 403;
          throw e;
        }
        if (mode === 'err429Rate') {
          const e = new Error(`Too many requests for key ${fakeKey}`) as Error & {
            status: number;
          };
          e.status = 429;
          throw e;
        }
        if (mode === 'err429Billing') {
          const e = new Error(
            `RESOURCE_EXHAUSTED quota exceeded, limit: 0 for key ${fakeKey}`
          ) as Error & {
            status: number;
          };
          e.status = 429;
          throw e;
        }
        if (mode === 'err404') {
          const e = new Error('NOT_FOUND model') as Error & { status: number };
          e.status = 404;
          throw e;
        }
        if (mode === 'timeout') {
          await new Promise((_, reject) => {
            options?.signal?.addEventListener(
              'abort',
              () => reject(new DOMException('Timeout', 'AbortError')),
              { once: true }
            );
          });
        }

        const events = async function* (): AsyncGenerator<Interactions.InteractionSSEEvent> {
          try {
            if (mode === 'inlineErr') {
              yield {
                event_type: 'error',
                error: { code: 'RESOURCE_EXHAUSTED', message: `key ${fakeKey}` },
              } as unknown as Interactions.InteractionSSEEvent;
              return;
            }
            if (mode === 'abort') {
              yield {
                event_type: 'step.delta',
                delta: { type: 'text', text: 'بداية ' },
              } as unknown as Interactions.InteractionSSEEvent;
              await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, 10_000);
                options?.signal?.addEventListener(
                  'abort',
                  () => {
                    clearTimeout(timer);
                    resolve();
                  },
                  { once: true }
                );
              });
              yield {
                event_type: 'step.delta',
                delta: { type: 'text', text: 'لا يجب أن يظهر' },
              } as unknown as Interactions.InteractionSSEEvent;
              return;
            }

            yield {
              event_type: 'interaction.created',
            } as unknown as Interactions.InteractionSSEEvent;
            yield {
              event_type: 'step.delta',
              delta: { type: 'text', text: 'مرحباً ' },
            } as unknown as Interactions.InteractionSSEEvent;
            yield {
              event_type: 'step.delta',
              delta: { type: 'text', text: 'من Gemini' },
            } as unknown as Interactions.InteractionSSEEvent;
            yield {
              event_type: 'interaction.completed',
            } as unknown as Interactions.InteractionSSEEvent;
          } finally {
            iteratorReturned = true;
          }
        };

        return events();
      },
    },
  };

  const devTelemetry = new DevTelemetryService();
  const provider = new GeminiApiProvider({
    apiKey: fakeKey,
    client: mockClient,
    timeoutMs: 600,
  });
  const engine = new EngineManager({
    defaultProviderId: 'gemini',
    providers: [provider],
  });

  const app = express();
  app.use('/api/engine', createEngineApiRouter(engine, { devTelemetry }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const base = `http://127.0.0.1:${addr.port}`;

    // 1. Default streaming call (gemini-3.5-flash-lite, minimal thinking, stateless, no deprecated params)
    mode = 'stream';
    const res1 = await fetch(`${base}/api/engine/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'gem-1',
        history: [
          { role: 'user', content: 'سؤال سابق' },
          { role: 'assistant', content: 'جواب سابق' },
        ],
        message: 'اختبار البث',
      }),
    });
    const sse1 = await res1.text();
    assert.equal(res1.status, 200);
    assert.ok(sse1.includes('event: start'));
    assert.ok(sse1.includes('مرحباً '));
    assert.ok(sse1.includes('من Gemini'));
    assert.ok(sse1.includes('event: done'));
    assert.equal(sse1.includes(fakeKey), false);

    const call1 = capturedCalls[0];
    assert.equal(call1.params.model, 'gemini-3.5-flash-lite');
    assert.equal(call1.params.stream, true);
    assert.equal(call1.params.store, false);
    assert.deepEqual(call1.params.generation_config, { thinking_level: 'minimal' });
    assert.equal(typeof call1.params.system_instruction, 'string');
    assert.ok(Array.isArray(call1.params.input));
    assert.equal(call1.options?.maxRetries, 0);
    assert.ok(call1.options?.signal instanceof AbortSignal);

    // 2. Studio generate works with Gemini and does NOT clamp max_output_tokens or pass temperature
    const studioRes = await fetch(`${base}/api/engine/studio/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: 'خطة إطلاق DROE', format: 'article' }),
    });
    assert.equal(studioRes.status, 200);
    const call2 = capturedCalls[1];
    assert.equal(
      (call2.params.generation_config as Record<string, unknown> | undefined)?.temperature,
      undefined
    );
    assert.equal(
      (call2.params.generation_config as Record<string, unknown> | undefined)
        ?.max_output_tokens,
      undefined
    );

    // 3. Explicit gemini-helium model selection uses thinking_level: 'low'
    const heliumRes = await fetch(`${base}/api/engine/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'gem-helium',
        modelId: 'gemini-helium',
        message: 'اختبار هيليوم',
      }),
    });
    assert.equal(heliumRes.status, 200);
    await heliumRes.text();
    assert.equal(capturedCalls[2].params.model, 'gemini-helium');
    assert.deepEqual(capturedCalls[2].params.generation_config, { thinking_level: 'low' });

    // 4. Distinct error mapping (invalid key, 401, 403, rate limit, quota/billing, 404, inline stream error) with zero key leakage
    const errorCases: Array<{
      mode: MockMode;
      expectedCode: string;
      expectedSnippet: string;
      expectedRetryable: boolean;
    }> = [
      {
        mode: 'err400Key',
        expectedCode: 'MODEL_NOT_CONFIGURED',
        expectedSnippet: 'مفتاح غير صالح',
        expectedRetryable: false,
      },
      {
        mode: 'err401',
        expectedCode: 'MODEL_NOT_CONFIGURED',
        expectedSnippet: 'مفتاح غير صالح',
        expectedRetryable: false,
      },
      {
        mode: 'err403',
        expectedCode: 'MODEL_NOT_CONFIGURED',
        expectedSnippet: 'Generative Language API',
        expectedRetryable: false,
      },
      {
        mode: 'err429Rate',
        expectedCode: 'RATE_LIMITED',
        expectedSnippet: 'حد الطلبات المؤقت',
        expectedRetryable: true,
      },
      {
        mode: 'err429Billing',
        expectedCode: 'RATE_LIMITED',
        expectedSnippet: 'الفوترة',
        expectedRetryable: false,
      },
      {
        mode: 'err404',
        expectedCode: 'MODEL_NOT_CONFIGURED',
        expectedSnippet: 'DROE_GEMINI_MODEL',
        expectedRetryable: false,
      },
      {
        mode: 'inlineErr',
        expectedCode: 'RATE_LIMITED',
        expectedSnippet: '429',
        expectedRetryable: true,
      },
    ];

    for (const tc of errorCases) {
      mode = tc.mode;
      const errRes = await fetch(`${base}/api/engine/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: `gem-${tc.mode}`, message: 'اختبار' }),
      });
      const errBody = await errRes.text();
      assert.ok(errBody.includes(tc.expectedCode), `Expected ${tc.expectedCode} for ${tc.mode}`);
      assert.ok(
        errBody.includes(tc.expectedSnippet),
        `Expected "${tc.expectedSnippet}" for ${tc.mode}, got: ${errBody}`
      );
      assert.ok(
        errBody.includes(`"retryable":${tc.expectedRetryable}`),
        `Expected retryable=${tc.expectedRetryable} for ${tc.mode}`
      );
      assert.equal(errBody.includes(fakeKey), false);
    }

    const telemetryErrors = JSON.stringify(devTelemetry.getLogs().errors);
    assert.equal(telemetryErrors.includes(fakeKey), false);

    // 5. Timeout maps to TIMEOUT cleanly
    mode = 'timeout';
    const timeoutRes = await fetch(`${base}/api/engine/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: 'gem-timeout', message: 'اختبار مهلة' }),
    });
    const timeoutSse = await timeoutRes.text();
    assert.ok(timeoutSse.includes('TIMEOUT'));

    // 6. Instant abort halts stream and closes iterator cleanly
    mode = 'abort';
    iteratorReturned = false;
    const ac = new AbortController();
    const abortRes = await fetch(`${base}/api/engine/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ac.signal,
      body: JSON.stringify({ conversationId: 'gem-abort', message: 'اختبار إيقاف' }),
    });
    const reader = abortRes.body?.getReader();
    assert.ok(reader);
    const first = new TextDecoder().decode((await reader.read()).value);
    assert.ok(first.includes('event: start') || first.includes('بداية'));
    ac.abort();
    await reader.cancel().catch(() => {});
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(iteratorReturned, true);
    assert.equal(engine.getActiveRequestCount(), 0);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
});

test('EngineManager preserves all providers alongside Gemini and masks both Gemini keys in /api/dev/settings', async () => {
  const prev = {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    DROE_GEMINI_API_KEY: process.env.DROE_GEMINI_API_KEY,
    DROE_ACTIVE_PROVIDER: process.env.DROE_ACTIVE_PROVIDER,
    DROE_ACTIVE_MODEL: process.env.DROE_ACTIVE_MODEL,
    DROE_OPEN_WEIGHT_ENDPOINT: process.env.DROE_OPEN_WEIGHT_ENDPOINT,
    DROE_OPEN_WEIGHT_MODEL: process.env.DROE_OPEN_WEIGHT_MODEL,
  };
  const fakePrimaryKey = 'AIzaSySecretMaskedCheck_123456789';
  const fakeFallbackKey = 'AIzaSyFallbackMaskedCheck_987654321';
  const fakeMisplacedKey = 'AIzaSyAccidentallyPlaced_555555555';

  try {
    delete process.env.GEMINI_API_KEY;
    delete process.env.DROE_ACTIVE_PROVIDER;
    delete process.env.DROE_OPEN_WEIGHT_ENDPOINT;
    delete process.env.DROE_OPEN_WEIGHT_MODEL;
    process.env.DROE_GEMINI_API_KEY = fakeFallbackKey;

    const engine = new EngineManager();
    const fallbackStatus = engine.getStatus();
    assert.equal(fallbackStatus.connected, true);
    assert.equal(fallbackStatus.activeProvider, 'gemini');
    assert.equal(fallbackStatus.activeModel, 'gemini-3.5-flash-lite');

    process.env.GEMINI_API_KEY = fakePrimaryKey;
    process.env.DROE_ACTIVE_MODEL = `bad-${fakeMisplacedKey}`;

    const status = engine.getStatus();
    const providerIds = status.providers.map((p) => p.id);
    assert.ok(providerIds.includes('unconfigured'));
    assert.ok(providerIds.includes('gemini'));
    assert.ok(providerIds.includes('open-weight'));
    assert.ok(providerIds.includes('droe-custom'));
    assert.equal(status.connected, true);
    assert.equal(status.activeProvider, 'gemini');

    // Open-weight takes priority automatically when configured (easy replacement)
    process.env.DROE_OPEN_WEIGHT_ENDPOINT = 'https://api.groq.com/openai/v1';
    process.env.DROE_OPEN_WEIGHT_MODEL = 'qwen/qwen3.8-27b';
    assert.equal(engine.getStatus().activeProvider, 'open-weight');

    // Explicit override switches back to Gemini cleanly
    process.env.DROE_ACTIVE_PROVIDER = 'gemini';
    assert.equal(engine.getStatus().activeProvider, 'gemini');

    // /api/dev/settings masks GEMINI_API_KEY, DROE_GEMINI_API_KEY, and accidental secret values in non-secret fields
    const app = express();
    app.use(
      '/api/dev',
      createDevControlRouter({
        engineManager: engine,
        actionGate: new ActionApprovalGate(),
        devTelemetry: new DevTelemetryService(),
      })
    );
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      const rawText = await (
        await fetch(`http://127.0.0.1:${addr.port}/api/dev/settings`)
      ).text();
      assert.equal(rawText.includes(fakePrimaryKey), false);
      assert.equal(rawText.includes(fakeFallbackKey), false);
      assert.equal(rawText.includes(fakeMisplacedKey), false);
      const parsed = JSON.parse(rawText) as {
        envMatrix: Array<{
          name: string;
          isSecret: boolean;
          isSet: boolean;
          valuePreview: string;
        }>;
      };
      const primaryEntry = parsed.envMatrix.find((e) => e.name === 'GEMINI_API_KEY');
      assert.ok(primaryEntry);
      assert.equal(primaryEntry.isSecret, true);
      assert.equal(primaryEntry.isSet, true);

      const fallbackEntry = parsed.envMatrix.find((e) => e.name === 'DROE_GEMINI_API_KEY');
      assert.ok(fallbackEntry);
      assert.equal(fallbackEntry.isSecret, true);
      assert.equal(fallbackEntry.isSet, true);

      const misplacedEntry = parsed.envMatrix.find((e) => e.name === 'DROE_ACTIVE_MODEL');
      assert.ok(misplacedEntry);
      assert.ok(misplacedEntry.valuePreview.includes('[REDACTED]'));
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('GeminiApiProvider throws DroeEngineError MODEL_NOT_CONFIGURED when unconfigured', async () => {
  const provider = new GeminiApiProvider({ apiKey: '' });
  await assert.rejects(
    async () => {
      for await (const _chunk of provider.generateStream({
        requestId: 'req-empty',
        modelId: 'gemini-3.5-flash-lite',
        messages: [{ role: 'user', content: 'مرحباً' }],
        signal: new AbortController().signal,
      })) {
        // Consume
      }
    },
    (err: unknown) =>
      err instanceof DroeEngineError && err.code === 'MODEL_NOT_CONFIGURED'
  );
});
