import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { ContextManager } from '../core/ContextManager.ts';
import { DroeEngineError, ErrorHandler } from '../core/ErrorHandler.ts';
import { EngineManager } from '../core/EngineManager.ts';
import { PromptManager } from '../core/PromptManager.ts';
import { ResponseStreamHandler } from '../core/ResponseStreamHandler.ts';
import { ModelManager } from '../models/ModelManager.ts';
import { OpenWeightHttpProvider } from '../providers/OpenWeightHttpProvider.ts';
import { UnconfiguredProvider } from '../providers/UnconfiguredProvider.ts';
import { createEngineApiRouter } from '../server/apiRouter.ts';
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
    yield {
      type: 'start',
      requestId: input.requestId,
      providerId: this.id,
      modelId: input.modelId,
    };

    const chunks = ['مرحباً ', 'من ', 'DROE'];
    for (const part of chunks) {
      if (input.signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      await new Promise((r) => setTimeout(r, 10));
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
