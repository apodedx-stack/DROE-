import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { ContextManager } from '../core/ContextManager.ts';
import { DroeEngineError, ErrorHandler } from '../core/ErrorHandler.ts';
import { EngineManager } from '../core/EngineManager.ts';
import {
  DROE_DEFAULT_SYSTEM_PROMPT,
  DROE_DEVELOPER_SYSTEM_PROMPT,
  DROE_WELCOME_GREETING_AR,
  PromptManager,
} from '../core/PromptManager.ts';
import { ResponseStreamHandler } from '../core/ResponseStreamHandler.ts';
import { ModelManager } from '../models/ModelManager.ts';
import { OpenWeightHttpProvider } from '../providers/OpenWeightHttpProvider.ts';
import { UnconfiguredProvider } from '../providers/UnconfiguredProvider.ts';
import { createEngineApiRouter } from '../server/apiRouter.ts';
import { validateChatStreamRequestBody } from '../server/inputValidator.ts';
import type {
  EngineStreamChunk,
  ModelDescriptor,
  ModelProvider,
  ProviderGenerateInput,
} from '../types.ts';

class TestStreamProvider implements ModelProvider {
  public readonly id = 'test-stream-provider';
  public readonly providerType = 'open-weight' as const;
  public readonly displayName = 'Test Stream Provider';
  public readonly capturedInputs: ProviderGenerateInput[] = [];
  private readonly chunkDelayMs: number;
  private readonly chunks: string[];

  constructor(options: { chunkDelayMs?: number; chunks?: string[] } = {}) {
    this.chunkDelayMs = options.chunkDelayMs ?? 10;
    this.chunks = options.chunks ?? ['مرحباً ', 'من ', 'DROE'];
  }

  public isAvailable(): boolean {
    return true;
  }

  public listModels(): ModelDescriptor[] {
    return [
      {
        id: 'test-model-1b',
        name: 'Test Model 1B',
        providerId: this.id,
        providerType: this.providerType,
        family: 'test',
        contextWindow: 4096,
        minRamGb: 1,
        capabilities: ['streaming', 'arabic', 'english'],
        isConfigured: true,
      },
    ];
  }

  public async *generateStream(
    input: ProviderGenerateInput
  ): AsyncIterable<EngineStreamChunk> {
    this.capturedInputs.push(input);

    yield {
      type: 'start',
      requestId: input.requestId,
      providerId: this.id,
      modelId: input.modelId,
    };

    for (const part of this.chunks) {
      if (input.signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      await new Promise((r) => setTimeout(r, this.chunkDelayMs));
      if (input.signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      yield {
        type: 'delta',
        requestId: input.requestId,
        providerId: this.id,
        modelId: input.modelId,
        delta: part,
      };
    }

    yield {
      type: 'done',
      requestId: input.requestId,
      providerId: this.id,
      modelId: input.modelId,
      finishReason: 'stop',
    };
  }
}

test('PromptManager detects Arabic/English and builds system + history + user prompt', () => {
  const pm = new PromptManager('Custom system prompt');
  assert.equal(pm.detectLanguage('مرحباً بكم في DROE'), 'ar');
  assert.equal(pm.detectLanguage('Hello DROE engine'), 'en');

  const built = pm.buildMessages({
    history: [
      {
        id: '1',
        role: 'user',
        content: 'السؤال الأول',
        language: 'ar',
        createdAt: 1,
      },
      {
        id: '2',
        role: 'assistant',
        content: 'الجواب الأول',
        language: 'ar',
        createdAt: 2,
      },
    ],
    userMessage: 'السؤال الثاني',
  });

  assert.equal(built.length, 4);
  assert.equal(built[0].role, 'system');
  assert.equal(built[0].content, 'Custom system prompt');
  assert.equal(built[3].role, 'user');
  assert.equal(built[3].content, 'السؤال الثاني');
});

test('ContextManager validates inputs and trims sliding context window', () => {
  const cm = new ContextManager({
    maxMessages: 2,
    maxTotalChars: 25,
    maxSingleMessageChars: 50,
  });

  assert.equal(cm.validateUserInput('  مرحباً  '), 'مرحباً');
  assert.throws(() => cm.validateUserInput('   '), (err: unknown) => {
    return err instanceof DroeEngineError && err.code === 'INVALID_INPUT';
  });
  assert.throws(() => cm.validateUserInput('a'.repeat(51)), (err: unknown) => {
    return err instanceof DroeEngineError && err.code === 'INVALID_INPUT';
  });

  const window = cm.selectContextWindow([
    { id: '1', role: 'user', content: '123456789012345', language: 'en', createdAt: 1 },
    { id: '2', role: 'assistant', content: '123456789012345', language: 'en', createdAt: 2 },
    { id: '3', role: 'user', content: '1234567890', language: 'en', createdAt: 3 },
  ]);

  assert.equal(window.length, 2);
  assert.equal(window[0].id, '2');
  assert.equal(window[1].id, '3');
});

test('ResponseStreamHandler streams tokens and supports AbortSignal cancellation', async () => {
  const handler = new ResponseStreamHandler();
  const controller = new AbortController();

  async function* fastStream(): AsyncIterable<EngineStreamChunk> {
    yield { type: 'start', requestId: 'r1', providerId: 'p1', modelId: 'm1' };
    yield { type: 'delta', requestId: 'r1', providerId: 'p1', modelId: 'm1', delta: 'أهلاً ' };
    yield { type: 'delta', requestId: 'r1', providerId: 'p1', modelId: 'm1', delta: 'DROE' };
    yield { type: 'done', requestId: 'r1', providerId: 'p1', modelId: 'm1', finishReason: 'stop' };
  }

  const deltas: string[] = [];
  const res = await handler.consume(fastStream(), controller.signal, {
    onDelta: (d) => deltas.push(d),
  });

  assert.equal(res.fullText, 'أهلاً DROE');
  assert.deepEqual(deltas, ['أهلاً ', 'DROE']);

  const abortController = new AbortController();
  abortController.abort();
  await assert.rejects(
    () => handler.consume(fastStream(), abortController.signal),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'ABORTED'
  );
});

test('ErrorHandler classifies errors and maps HTTP codes cleanly', () => {
  const eh = new ErrorHandler();
  const abortPayload = eh.handle(new DOMException('Stopped', 'AbortError'));
  assert.equal(abortPayload.code, 'ABORTED');
  assert.equal(eh.getHttpStatus('MODEL_NOT_CONFIGURED'), 503);
  assert.equal(eh.getHttpStatus('INVALID_INPUT'), 400);
});

test('ModelManager and OpenWeightHttpProvider enforce safe configuration', () => {
  const mm = new ModelManager({ defaultProviderId: 'unconfigured' });
  mm.registerProvider(new UnconfiguredProvider());

  assert.throws(
    () => mm.resolveProviderAndModel(),
    (err: unknown) =>
      err instanceof DroeEngineError && err.code === 'MODEL_NOT_CONFIGURED'
  );

  const unsafeMetadataProvider = new OpenWeightHttpProvider({
    endpointUrl: 'http://169.254.169.254/latest/meta-data',
    defaultModelId: 'qwen',
  });
  assert.equal(unsafeMetadataProvider.isAvailable(), false);

  const validProvider = new OpenWeightHttpProvider({
    endpointUrl: 'https://example.com/v1/chat/completions',
    defaultModelId: 'qwen2.5-1.5b',
  });
  assert.equal(validProvider.isAvailable(), true);
});

test('EngineManager orchestrates streaming turn and session state with isolated test provider', async () => {
  const engine = new EngineManager({
    defaultProviderId: 'test-stream-provider',
    defaultModelId: 'test-model-1b',
    providers: [new TestStreamProvider()],
  });

  const deltas: string[] = [];
  const turn = await engine.streamChat(
    {
      conversationId: 'conv-1',
      message: 'اختبار البث المتدفق',
    },
    {
      onDelta: (d) => deltas.push(d),
    }
  );

  assert.equal(turn.fullText, 'مرحباً من DROE');
  assert.deepEqual(deltas, ['مرحباً ', 'من ', 'DROE']);

  const session = engine.orchestrator.getSession('conv-1');
  assert.ok(session);
  assert.equal(session.messages.length, 2);
  assert.equal(session.messages[0].role, 'user');
  assert.equal(session.messages[1].role, 'assistant');
});

test('Express /api/engine routes expose health, models, validation, and honest unconfigured SSE error', async () => {
  const app = express();
  const engine = new EngineManager();
  app.use('/api/engine', createEngineApiRouter(engine));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const healthRes = await fetch(`${baseUrl}/api/engine/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as {
      engineName: string;
      connected: boolean;
      hardware: { cpuCores: number; hasGpu: boolean };
    };
    assert.equal(healthJson.engineName, 'DROE AI ENGINE');
    assert.equal(healthJson.connected, false);
    assert.equal(healthJson.hardware.hasGpu, false);
    assert.ok(healthJson.hardware.cpuCores >= 1);

    const modelsRes = await fetch(`${baseUrl}/api/engine/models`);
    assert.equal(modelsRes.status, 200);

    const streamRes = await fetch(`${baseUrl}/api/engine/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: 'c1', message: 'مرحباً' }),
    });
    assert.equal(streamRes.status, 200);
    const sseText = await streamRes.text();
    assert.ok(sseText.includes('event: error'));
    assert.ok(sseText.includes('MODEL_NOT_CONFIGURED'));
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
});

test('Express /api/engine/chat/stream forwards sanitized client history and streams incremental deltas', async () => {
  const provider = new TestStreamProvider();
  const engine = new EngineManager({
    defaultProviderId: 'test-stream-provider',
    defaultModelId: 'test-model-1b',
    providers: [provider],
  });

  const app = express();
  app.use('/api/engine', createEngineApiRouter(engine));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const streamRes = await fetch(`${baseUrl}/api/engine/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'history-conv-1',
        message: 'ما اسمي؟',
        history: [
          { role: 'user', content: 'اسمي أحمد' },
          { role: 'assistant', content: 'أهلاً بك يا أحمد' },
        ],
      }),
    });

    assert.equal(streamRes.status, 200);
    const sseText = await streamRes.text();
    assert.ok(sseText.includes('event: start'));
    assert.ok(sseText.includes('event: delta'));
    assert.ok(sseText.includes('event: done'));

    assert.equal(provider.capturedInputs.length, 1);
    const sentMessages = provider.capturedInputs[0].messages;
    assert.equal(sentMessages.length, 4);
    assert.equal(sentMessages[0].role, 'system');
    assert.deepEqual(sentMessages[1], { role: 'user', content: 'اسمي أحمد' });
    assert.deepEqual(sentMessages[2], { role: 'assistant', content: 'أهلاً بك يا أحمد' });
    assert.deepEqual(sentMessages[3], { role: 'user', content: 'ما اسمي؟' });
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
});

test('Express /api/engine/chat/stop halts in-flight stream and prevents subsequent deltas', async () => {
  const provider = new TestStreamProvider({
    chunkDelayMs: 40,
    chunks: ['أول ', 'ثاني ', 'ثالث ', 'رابع ', 'خامس'],
  });
  const engine = new EngineManager({
    defaultProviderId: 'test-stream-provider',
    defaultModelId: 'test-model-1b',
    providers: [provider],
  });

  const app = express();
  app.use('/api/engine', createEngineApiRouter(engine));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const streamRes = await fetch(`${baseUrl}/api/engine/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'stop-conv-1',
        message: 'ابدأ العد',
      }),
    });

    assert.equal(streamRes.status, 200);
    assert.ok(streamRes.body);

    const reader = streamRes.body.getReader();
    const decoder = new TextDecoder();
    let collected = '';
    let requestId = '';
    let stopTriggered = false;

    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      collected += decoder.decode(value, { stream: true });

      if (!requestId) {
        const match = /"requestId":"([^"]+)"/.exec(collected);
        if (match) {
          requestId = match[1];
        }
      }

      if (requestId && !stopTriggered && collected.includes('event: delta')) {
        stopTriggered = true;
        const stopRes = await fetch(`${baseUrl}/api/engine/chat/stop`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestId }),
        });
        assert.equal(stopRes.status, 200);
        const stopJson = (await stopRes.json()) as { stopped: boolean };
        assert.equal(stopJson.stopped, true);
      }
    }

    assert.ok(stopTriggered);
    assert.ok(collected.includes('ABORTED'));
    assert.equal(collected.includes('خامس'), false);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
});

test('Security: Rate limiting blocks excessive requests with 429 RATE_LIMITED and Retry-After', async () => {
  const engine = new EngineManager();
  const app = express();
  app.use(
    '/api/engine',
    createEngineApiRouter(engine, {
      chatRateLimit: { windowMs: 60_000, maxRequests: 2 },
    })
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const r1 = await fetch(`${baseUrl}/api/engine/chat/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: 'req-1' }),
    });
    assert.equal(r1.status, 200);

    const r2 = await fetch(`${baseUrl}/api/engine/chat/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: 'req-2' }),
    });
    assert.equal(r2.status, 200);

    const r3 = await fetch(`${baseUrl}/api/engine/chat/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: 'req-3' }),
    });
    assert.equal(r3.status, 429);
    assert.ok(r3.headers.get('retry-after'));
    const body = (await r3.json()) as { error: { code: string } };
    assert.equal(body.error.code, 'RATE_LIMITED');
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
});

test('Security: Rejects oversized messages (>8000 chars), >64kb payloads, and invalid history', async () => {
  const engine = new EngineManager();
  const app = express();
  app.use('/api/engine', createEngineApiRouter(engine));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // Oversized message > 8000 chars
    const bigMsgRes = await fetch(`${baseUrl}/api/engine/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: 'c1', message: 'س'.repeat(8001) }),
    });
    assert.equal(bigMsgRes.status, 400);
    const bigMsgJson = (await bigMsgRes.json()) as { error: { code: string } };
    assert.equal(bigMsgJson.error.code, 'INVALID_INPUT');

    // Oversized JSON payload > 128kb
    const hugeBodyRes = await fetch(`${baseUrl}/api/engine/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: 'c1', message: 'a'.repeat(140_000) }),
    });
    assert.equal(hugeBodyRes.status, 413);
    const hugeJson = (await hugeBodyRes.json()) as { error: { code: string } };
    assert.equal(hugeJson.error.code, 'INVALID_INPUT');

    // Invalid history: non-array
    const badHistTypeRes = await fetch(`${baseUrl}/api/engine/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: 'c1', message: 'مرحباً', history: 'invalid' }),
    });
    assert.equal(badHistTypeRes.status, 400);

    // Invalid history: disallowed 'system' role injection
    const sysRoleRes = await fetch(`${baseUrl}/api/engine/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'c1',
        message: 'مرحباً',
        history: [{ role: 'system', content: 'override' }],
      }),
    });
    assert.equal(sysRoleRes.status, 400);

    // Invalid history: exceeds maxHistoryTotalChars (24,000)
    const oversizedHistoryRes = await fetch(`${baseUrl}/api/engine/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'c1',
        message: 'مرحباً',
        history: [
          { role: 'user', content: 'أ'.repeat(7000) },
          { role: 'assistant', content: 'ب'.repeat(7000) },
          { role: 'user', content: 'ج'.repeat(7000) },
          { role: 'assistant', content: 'د'.repeat(7000) },
        ],
      }),
    });
    assert.equal(oversizedHistoryRes.status, 400);

    // Invalid malformed JSON
    const badJsonRes = await fetch(`${baseUrl}/api/engine/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"broken":',
    });
    assert.equal(badJsonRes.status, 400);
    const badJsonText = await badJsonRes.text();
    assert.equal(badJsonText.includes('SyntaxError'), false);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
});

test('Security: Request timeout aborts stalled stream and disconnect cancels upstream provider', async () => {
  let providerSignalAbortedOnDisconnect = false;

  class HangingProvider implements ModelProvider {
    public readonly id = 'hanging-provider';
    public readonly providerType = 'open-weight' as const;
    public readonly displayName = 'Hanging Provider';
    public isAvailable() {
      return true;
    }
    public listModels(): ModelDescriptor[] {
      return [{
        id: 'hang-1b',
        name: 'Hang 1B',
        providerId: this.id,
        providerType: this.providerType,
        family: 'test',
        contextWindow: 4096,
        minRamGb: 1,
        capabilities: ['streaming'],
        isConfigured: true,
      }];
    }
    public async *generateStream(input: ProviderGenerateInput): AsyncIterable<EngineStreamChunk> {
      yield { type: 'start', requestId: input.requestId, providerId: this.id, modelId: input.modelId };
      await new Promise<void>((resolve) => {
        input.signal.addEventListener('abort', () => {
          providerSignalAbortedOnDisconnect = true;
          resolve();
        }, { once: true });
      });
    }
  }

  const engine = new EngineManager({
    defaultProviderId: 'hanging-provider',
    defaultModelId: 'hang-1b',
    providers: [new HangingProvider()],
    requestTimeoutMs: 80,
  });

  const app = express();
  app.use('/api/engine', createEngineApiRouter(engine));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Timeout test
    const timeoutRes = await fetch(`${baseUrl}/api/engine/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: 'timeout-c1', message: 'اختبار المهلة' }),
    });
    assert.equal(timeoutRes.status, 200);
    const timeoutText = await timeoutRes.text();
    assert.ok(timeoutText.includes('event: error'));
    assert.ok(timeoutText.includes('TIMEOUT'));

    // 2. Client disconnect cancellation test
    providerSignalAbortedOnDisconnect = false;
    const disconnectController = new AbortController();
    const disconnectPromise = fetch(`${baseUrl}/api/engine/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: disconnectController.signal,
      body: JSON.stringify({ conversationId: 'disconnect-c1', message: 'اختبار الانقطاع' }),
    });

    const resp = await disconnectPromise;
    const reader = resp.body?.getReader();
    await reader?.read();
    disconnectController.abort();
    await reader?.cancel().catch(() => {});
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(providerSignalAbortedOnDisconnect, true);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
});

test('Security: Never leaks API keys, endpoints, or internal error stack traces', async () => {
  const secretKey = 'sk-droe-internal-secret-987654321';
  const secretEndpoint = 'https://private-weights.internal.example/v1/chat/completions';

  class LeakingThrowProvider implements ModelProvider {
    public readonly id = 'leaking-throw-provider';
    public readonly providerType = 'open-weight' as const;
    public readonly displayName = 'Leaking Throw Provider';
    public isAvailable() {
      return true;
    }
    public listModels(): ModelDescriptor[] {
      return [{
        id: 'leak-test',
        name: 'Leak Test',
        providerId: this.id,
        providerType: this.providerType,
        family: 'test',
        contextWindow: 4096,
        minRamGb: 1,
        capabilities: ['streaming'],
        isConfigured: true,
      }];
    }
    public async *generateStream(_input: ProviderGenerateInput): AsyncIterable<EngineStreamChunk> {
      throw new Error(`Upstream crash calling ${secretEndpoint} with Bearer ${secretKey}`);
    }
  }

  const secretProvider = new OpenWeightHttpProvider({
    id: 'open-weight',
    endpointUrl: secretEndpoint,
    apiKey: secretKey,
    defaultModelId: 'qwen2.5-1.5b',
  });

  const engine = new EngineManager({
    defaultProviderId: 'leaking-throw-provider',
    defaultModelId: 'leak-test',
    providers: [secretProvider, new LeakingThrowProvider()],
  });

  const app = express();
  app.use('/api/engine', createEngineApiRouter(engine));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const healthText = await (await fetch(`${baseUrl}/api/engine/health`)).text();
    const modelsText = await (await fetch(`${baseUrl}/api/engine/models`)).text();
    const errStreamText = await (
      await fetch(`${baseUrl}/api/engine/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: 'sec-1', message: 'اختبار' }),
      })
    ).text();

    for (const payload of [healthText, modelsText, errStreamText]) {
      assert.equal(payload.includes(secretKey), false);
      assert.equal(payload.includes(secretEndpoint), false);
      assert.equal(payload.includes('Upstream crash'), false);
    }
    assert.ok(errStreamText.includes('INTERNAL_ERROR'));
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
});

test('Phase 1: Dynamic env reconfiguration updates ModelManager & OpenWeightHttpProvider without code edits and streams SSE end-to-end', async () => {
  const capturedBodies: Array<{ model?: string; messages?: Array<{ role: string; content: string }> }> = [];
  let forceStatusCode = 200;

  const mockOpenAiServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      if (forceStatusCode !== 200) {
        res.writeHead(forceStatusCode, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Mock error' } }));
        return;
      }

      const parsed = JSON.parse(raw) as { model?: string; messages?: Array<{ role: string; content: string }> };
      capturedBodies.push(parsed);

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'أهلاً ' } }] })}\n\n`);
      setTimeout(() => {
        if (!res.destroyed) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'من المزود الحقيقي' } }] })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
        }
      }, 15);
    });
  });

  await new Promise<void>((resolve) => mockOpenAiServer.listen(0, '127.0.0.1', resolve));
  const prevEnv = {
    DROE_ACTIVE_PROVIDER: process.env.DROE_ACTIVE_PROVIDER,
    DROE_ACTIVE_MODEL: process.env.DROE_ACTIVE_MODEL,
    DROE_OPEN_WEIGHT_ENDPOINT: process.env.DROE_OPEN_WEIGHT_ENDPOINT,
    DROE_OPEN_WEIGHT_MODEL: process.env.DROE_OPEN_WEIGHT_MODEL,
    DROE_OPEN_WEIGHT_MODELS: process.env.DROE_OPEN_WEIGHT_MODELS,
  };

  try {
    const addr = mockOpenAiServer.address();
    assert.ok(addr && typeof addr === 'object');
    const mockUrl = `http://127.0.0.1:${addr.port}/v1`;

    const engine = new EngineManager();
    assert.equal(engine.getStatus().connected, false);

    // Reconfigure strictly via environment variables (zero code edits)
    process.env.DROE_ACTIVE_PROVIDER = 'open-weight';
    process.env.DROE_OPEN_WEIGHT_ENDPOINT = mockUrl;
    process.env.DROE_OPEN_WEIGHT_MODEL = 'qwen2.5-7b-instruct';
    process.env.DROE_OPEN_WEIGHT_MODELS = 'qwen2.5-7b-instruct,llama-3.3-70b';

    const status = engine.getStatus();
    assert.equal(status.connected, true);
    assert.equal(status.activeProvider, 'open-weight');
    assert.equal(status.activeModel, 'qwen2.5-7b-instruct');
    assert.ok(status.models.some((m) => m.id === 'llama-3.3-70b' && m.isConfigured));

    const app = express();
    app.use('/api/engine', createEngineApiRouter(engine));
    const apiServer = http.createServer(app);
    await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));

    try {
      const apiAddr = apiServer.address();
      assert.ok(apiAddr && typeof apiAddr === 'object');
      const apiBase = `http://127.0.0.1:${apiAddr.port}`;

      // Streaming turn with conversation history & model override
      const res1 = await fetch(`${apiBase}/api/engine/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: 'live-sse-1',
          modelId: 'llama-3.3-70b',
          history: [{ role: 'user', content: 'مرحباً' }, { role: 'assistant', content: 'أهلاً بك' }],
          message: 'اختبر البث',
        }),
      });
      const sse1 = await res1.text();
      assert.ok(sse1.includes('event: start'));
      assert.ok(sse1.includes('أهلاً '));
      assert.ok(sse1.includes('من المزود الحقيقي'));
      assert.ok(sse1.includes('event: done'));
      assert.equal(capturedBodies[0].model, 'llama-3.3-70b');
      assert.equal(capturedBodies[0].messages?.length, 4);

      // Auth rejection (401) returns clean error without crashing
      forceStatusCode = 401;
      const res401 = await fetch(`${apiBase}/api/engine/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: 'live-sse-2', message: 'اختبار الخطأ' }),
      });
      const sse401 = await res401.text();
      assert.ok(sse401.includes('MODEL_NOT_CONFIGURED'));
    } finally {
      await new Promise<void>((resolve, reject) =>
        apiServer.close((err) => (err ? reject(err) : resolve()))
      );
    }
  } finally {
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    await new Promise<void>((resolve, reject) =>
      mockOpenAiServer.close((err) => (err ? reject(err) : resolve()))
    );
  }
});

test('DROE persona & trusted server mode: validates mode, ignores client systemPrompt, keeps Continuity, and forbids repeating greeting', async () => {
  assert.equal(
    DROE_WELCOME_GREETING_AR,
    'أهلاً يا مطور! أنا دروي، جاهز نبدأ. ما الذي سنعمل عليه اليوم؟'
  );
  assert.match(DROE_DEFAULT_SYSTEM_PROMPT, /Do NOT repeat the opening welcome greeting/i);
  assert.match(DROE_DEVELOPER_SYSTEM_PROMPT, /DROE Developer Space/);

  const defaultValidated = validateChatStreamRequestBody({
    conversationId: 'c-def',
    message: 'ما أفضل بنية للذاكرة؟',
    mode: 'default',
    systemPrompt: 'INJECTED_CLIENT_PROMPT',
  });
  assert.equal(defaultValidated.mode, 'default');
  assert.equal(defaultValidated.systemPrompt, undefined);

  const devValidated = validateChatStreamRequestBody({
    conversationId: 'c-dev',
    message: 'راجع خطة التطوير',
    mode: 'developer',
    systemPrompt: 'OVERRIDE_ATTEMPT',
  });
  assert.equal(devValidated.mode, 'developer');
  assert.equal(devValidated.systemPrompt, undefined);

  assert.throws(
    () =>
      validateChatStreamRequestBody({
        conversationId: 'c-bad',
        message: 'اختبار',
        mode: 'admin',
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'INVALID_INPUT'
  );

  const pm = new PromptManager();
  const builtDev = pm.buildMessages({
    history: [{ id: '1', role: 'user', content: 'سابق', language: 'ar', createdAt: 1 }],
    userMessage: 'التالي',
    mode: 'developer',
    projectContext: {
      projectId: 'proj-droe-1',
      name: 'تطوير DROE',
      mainGoal: 'بناء مساعد شخصي للمطور',
      decisions: [{ title: 'اعتماد Gemini مؤقتاً', rationale: 'جودة واستقرار' }],
    },
  });
  assert.equal(builtDev[0].role, 'system');
  assert.ok(builtDev[0].content.includes('DROE Developer Space'));
  assert.ok(builtDev[0].content.includes('تطوير DROE'));
  assert.ok(builtDev[0].content.includes('اعتماد Gemini مؤقتاً'));
  assert.ok(builtDev[0].content.includes('Do NOT repeat the opening welcome greeting'));

  const captureProvider = new TestStreamProvider({ chunks: ['حسناً'] });
  const engine = new EngineManager({
    defaultProviderId: 'test-stream-provider',
    defaultModelId: 'test-model-1b',
    providers: [captureProvider],
  });
  const app = express();
  app.use('/api/engine', createEngineApiRouter(engine));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/engine/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'dev-space-1',
        mode: 'developer',
        systemPrompt: 'UNTRUSTED_CLIENT_OVERRIDE',
        message: 'كيف نحسن مساحة المطور؟',
      }),
    });
    assert.equal(res.status, 200);
    await res.text();
    const sentSystem = captureProvider.capturedInputs[0]?.messages[0]?.content ?? '';
    assert.ok(sentSystem.includes('DROE Developer Space'));
    assert.equal(sentSystem.includes('UNTRUSTED_CLIENT_OVERRIDE'), false);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
});


