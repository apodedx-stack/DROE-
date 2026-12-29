import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import * as XLSX from 'xlsx';
import { ActionApprovalGate } from '../agent/actionApprovalGate.ts';
import { EngineManager } from '../core/EngineManager.ts';
import { DevTelemetryService } from '../dev/devTelemetryService.ts';
import { DroeEngineError, sanitizePublicMessage } from '../core/ErrorHandler.ts';
import { analyzeUploadedBuffer } from '../files/fileAnalyzer.ts';
import {
  normalizeOpenAiChatCompletionsUrl,
  OpenWeightHttpProvider,
} from '../providers/OpenWeightHttpProvider.ts';
import { createEngineApiRouter } from '../server/apiRouter.ts';
import { validateChatStreamRequestBody } from '../server/inputValidator.ts';
import type {
  EngineStreamChunk,
  ModelDescriptor,
  ModelProvider,
  ProviderGenerateInput,
} from '../types.ts';

test('OpenWeightHttpProvider normalizes OpenAI-compatible URLs and enforces RFC-1918 private network policy', () => {
  assert.equal(
    normalizeOpenAiChatCompletionsUrl('https://api.example.com/v1'),
    'https://api.example.com/v1/chat/completions'
  );
  assert.equal(
    normalizeOpenAiChatCompletionsUrl('https://api.example.com/v1/chat/completions'),
    'https://api.example.com/v1/chat/completions'
  );

  const privateIpProvider = new OpenWeightHttpProvider({
    endpointUrl: 'http://192.168.1.50:11434/v1',
    defaultModelId: 'qwen2.5:3b',
    allowPrivateEndpoints: false,
  });
  assert.equal(privateIpProvider.isAvailable(), false);

  const optedInPrivateProvider = new OpenWeightHttpProvider({
    endpointUrl: 'http://192.168.1.50:11434/v1',
    defaultModelId: 'qwen2.5:3b',
    allowPrivateEndpoints: true,
  });
  assert.equal(optedInPrivateProvider.isAvailable(), true);
});

test('OpenWeightHttpProvider retries transient 503 before first token and fails safely on HTTP 200 inline JSON error', async () => {
  let attemptCount = 0;
  const mockServer = http.createServer((req, res) => {
    attemptCount += 1;
    if (req.url === '/retry/v1/chat/completions' && attemptCount === 1) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Temporary overload' } }));
      return;
    }

    if (req.url === '/retry/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"تم "}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"الرد"}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    if (req.url === '/inline-error/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: { message: 'Model quota exhausted with Bearer sk-secretkey999999' },
        })
      );
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));

  try {
    const addr = mockServer.address();
    assert.ok(addr && typeof addr === 'object');

    const retryProvider = new OpenWeightHttpProvider({
      endpointUrl: `http://127.0.0.1:${addr.port}/retry/v1`,
      defaultModelId: 'test-model',
    });

    const controller = new AbortController();
    let collected = '';
    for await (const chunk of retryProvider.generateStream({
      requestId: 'r1',
      modelId: 'test-model',
      messages: [{ role: 'user', content: 'مرحباً' }],
      signal: controller.signal,
    })) {
      if (chunk.type === 'delta' && chunk.delta) {
        collected += chunk.delta;
      }
    }
    assert.equal(attemptCount, 2);
    assert.equal(collected, 'تم الرد');

    const errorProvider = new OpenWeightHttpProvider({
      endpointUrl: `http://127.0.0.1:${addr.port}/inline-error/v1`,
      defaultModelId: 'test-model',
    });

    await assert.rejects(
      async () => {
        for await (const _chunk of errorProvider.generateStream({
          requestId: 'r2',
          modelId: 'test-model',
          messages: [{ role: 'user', content: 'اختبار' }],
          signal: controller.signal,
        })) {
          // Consume stream
        }
      },
      (err: unknown) =>
        err instanceof DroeEngineError &&
        err.code === 'PROVIDER_UNAVAILABLE' &&
        !err.messageEn.includes('sk-secretkey999999')
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      mockServer.close((err) => (err ? reject(err) : resolve()))
    );
  }
});

test('ConversationOrchestrator isolates sessions across userId and Continuity projectId', async () => {
  const capturedSystemPrompts: string[] = [];

  class EchoProvider implements ModelProvider {
    public readonly id = 'echo-test';
    public readonly providerType = 'open-weight' as const;
    public readonly displayName = 'Echo';
    public isAvailable() {
      return true;
    }
    public listModels(): ModelDescriptor[] {
      return [
        {
          id: 'echo-1',
          name: 'Echo 1',
          providerId: this.id,
          providerType: this.providerType,
          family: 'test',
          contextWindow: 4096,
          minRamGb: 1,
          capabilities: ['streaming'],
          isConfigured: true,
        },
      ];
    }
    public async *generateStream(input: ProviderGenerateInput): AsyncIterable<EngineStreamChunk> {
      capturedSystemPrompts.push(input.messages[0]?.content ?? '');
      yield { type: 'start', requestId: input.requestId, providerId: this.id, modelId: input.modelId };
      yield { type: 'delta', requestId: input.requestId, providerId: this.id, modelId: input.modelId, delta: 'OK' };
      yield { type: 'done', requestId: input.requestId, providerId: this.id, modelId: input.modelId, finishReason: 'stop' };
    }
  }

  const engine = new EngineManager({
    defaultProviderId: 'echo-test',
    defaultModelId: 'echo-1',
    providers: [new EchoProvider()],
  });

  await engine.streamChat({
    conversationId: 'shared-conv-id',
    userId: 'user-A',
    message: 'مرحباً في مشروع ألف',
    projectContext: {
      projectId: 'proj-alpha',
      name: 'مشروع ألف',
      nextStep: 'خطوة ألف',
    },
  });

  await engine.streamChat({
    conversationId: 'shared-conv-id',
    userId: 'user-A',
    message: 'مرحباً في مشروع باء',
    projectContext: {
      projectId: 'proj-beta',
      name: 'مشروع باء',
      nextStep: 'خطوة باء',
    },
  });

  const sessionA = engine.orchestrator.getSession('shared-conv-id', 'user-A', 'proj-alpha');
  const sessionB = engine.orchestrator.getSession('shared-conv-id', 'user-A', 'proj-beta');
  assert.ok(sessionA && sessionB);
  assert.equal(sessionA.messages.length, 2);
  assert.equal(sessionB.messages.length, 2);
  assert.ok(capturedSystemPrompts[0].includes('مشروع ألف'));
  assert.equal(capturedSystemPrompts[1].includes('مشروع ألف'), false);
  assert.ok(capturedSystemPrompts[1].includes('مشروع باء'));
});

test('FileAnalyzer extracts CSV, XLSX, validates PNG magic bytes, and blocks executables and spoofed signatures', async () => {
  // Valid CSV
  const csvRes = await analyzeUploadedBuffer({
    filename: 'report.csv',
    mimeType: 'text/csv',
    base64Content: Buffer.from('name,score\nDROE,100', 'utf8').toString('base64'),
  });
  assert.equal(csvRes.fileType, 'csv');
  assert.ok(csvRes.extractedText.includes('DROE,100'));

  // Valid XLSX generated dynamically in memory
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['Item', 'Count'],
    ['Tasks', 12],
  ]);
  XLSX.utils.book_append_sheet(wb, ws, 'Summary');
  const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  const xlsxRes = await analyzeUploadedBuffer({
    filename: 'sheet.xlsx',
    base64Content: xlsxBuf.toString('base64'),
  });
  assert.equal(xlsxRes.fileType, 'xlsx');
  assert.ok(xlsxRes.extractedText.includes('Tasks,12'));

  // Valid PNG header
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  const pngRes = await analyzeUploadedBuffer({
    filename: 'preview.png',
    mimeType: 'image/png',
    base64Content: pngHeader.toString('base64'),
  });
  assert.equal(pngRes.fileType, 'image');
  assert.equal(pngRes.mimeType, 'image/png');

  // Spoofed PNG (plain text pretending to be PNG)
  await assert.rejects(
    () =>
      analyzeUploadedBuffer({
        filename: 'fake.png',
        mimeType: 'image/png',
        base64Content: Buffer.from('not a png', 'utf8').toString('base64'),
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'INVALID_INPUT'
  );

  // Blocked Windows PE executable disguised as txt
  const mzHeader = Buffer.from([0x4d, 0x5a, 0x90, 0x00]);
  await assert.rejects(
    () =>
      analyzeUploadedBuffer({
        filename: 'payload.txt',
        base64Content: mzHeader.toString('base64'),
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'INVALID_INPUT'
  );
});

test('ActionApprovalGate enforces 403 APPROVAL_REQUIRED, blocks legacy bulk execute, and enforces scoped single-use step tokens', async () => {
  const gate = new ActionApprovalGate();

  assert.throws(
    () =>
      gate.createPlan({
        goal: 'run rm -rf /tmp/test',
        mode: 'default',
        conversationId: 'conv_sec_1',
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
  );

  const app = express();
  app.use('/api/engine', createEngineApiRouter(new EngineManager()));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const scope = { mode: 'default', conversationId: 'conv_sec_1' };

    // 1. Plan scoped to mode + conversationId
    const planRes = await fetch(`${baseUrl}/api/engine/agent/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        goal: 'تجهيز قائمة إطلاق النسخة الأولى',
        projectId: 'p1',
        ...scope,
      }),
    });
    assert.equal(planRes.status, 200);
    const { plan } = (await planRes.json()) as {
      plan: {
        planId: string;
        steps: Array<{ stepId: string; actionType: string; approvalToken?: string }>;
      };
    };
    const draftStep = plan.steps.find((s) => s.actionType === 'create_studio_draft')!;
    const taskStep = plan.steps.find((s) => s.actionType === 'create_continuity_task')!;
    assert.ok(draftStep.approvalToken);
    assert.ok(taskStep.approvalToken);

    // 2. Legacy bulk execution endpoint MUST always return 403 APPROVAL_REQUIRED
    const legacyRes = await fetch(`${baseUrl}/api/engine/agent/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        planId: plan.planId,
        ...scope,
        approvalToken: draftStep.approvalToken,
        approved: true,
      }),
    });
    assert.equal(legacyRes.status, 403);
    const legacyBody = (await legacyRes.json()) as { error: { code: string } };
    assert.equal(legacyBody.error.code, 'APPROVAL_REQUIRED');

    // 3. Approved per-step execution for draftStep -> 200 with studio_draft
    const draftRes = await fetch(`${baseUrl}/api/engine/agent/step/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        planId: plan.planId,
        stepId: draftStep.stepId,
        ...scope,
        approvalToken: draftStep.approvalToken,
        approved: true,
      }),
    });
    assert.equal(draftRes.status, 200);
    const draftJson = (await draftRes.json()) as {
      log: { status: string; outputs: string[] };
      appliedActions: Array<{ kind: string; projectId?: string }>;
    };
    assert.equal(draftJson.log.status, 'executed');
    assert.ok(draftJson.appliedActions.some((a) => a.kind === 'studio_draft'));

    // 4. Approved per-step execution for taskStep -> 200 with continuity_task
    const taskRes = await fetch(`${baseUrl}/api/engine/agent/step/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        planId: plan.planId,
        stepId: taskStep.stepId,
        ...scope,
        approvalToken: taskStep.approvalToken,
        approved: true,
      }),
    });
    assert.equal(taskRes.status, 200);
    const taskJson = (await taskRes.json()) as {
      appliedActions: Array<{ kind: string; projectId?: string }>;
    };
    assert.ok(
      taskJson.appliedActions.some((a) => a.kind === 'continuity_task' && a.projectId === 'p1')
    );

    // 5. Token replay -> 403 APPROVAL_REQUIRED
    const replayRes = await fetch(`${baseUrl}/api/engine/agent/step/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        planId: plan.planId,
        stepId: draftStep.stepId,
        ...scope,
        approvalToken: draftStep.approvalToken,
        approved: true,
      }),
    });
    assert.equal(replayRes.status, 403);

    // 6. Scoped logs endpoint captures blocked + executed entries
    const logsRes = await fetch(
      `${baseUrl}/api/engine/agent/logs?mode=default&conversationId=conv_sec_1`
    );
    assert.equal(logsRes.status, 200);
    const logsJson = (await logsRes.json()) as { logs: Array<{ status: string }> };
    assert.ok(logsJson.logs.some((l) => l.status === 'blocked'));
    assert.ok(logsJson.logs.some((l) => l.status === 'executed'));
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
});

test('Live /api/engine/search returns verified multi-source HTTPS web results and timestamps', async () => {
  const app = express();
  app.use('/api/engine', createEngineApiRouter(new EngineManager()));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const arRes = await fetch(`${baseUrl}/api/engine/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'الذكاء الاصطناعي', limit: 3 }),
    });
    assert.equal(arRes.status, 200);
    const arPayload = (await arRes.json()) as {
      sources: Array<{ title: string; url: string; date: string; sourceName: string; verified: boolean }>;
    };
    assert.ok(Array.isArray(arPayload.sources));
    assert.ok(arPayload.sources.length >= 1);
    assert.ok(arPayload.sources[0].url.startsWith('https://'));
    assert.equal(arPayload.sources[0].verified, true);
    assert.match(arPayload.sources[0].date, /^\d{4}-\d{2}-\d{2}$/);

    const enRes = await fetch(`${baseUrl}/api/engine/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'TypeScript', limit: 6 }),
    });
    assert.equal(enRes.status, 200);
    const enPayload = (await enRes.json()) as {
      sources: Array<{ title: string; url: string; sourceName: string; verified: boolean }>;
    };
    assert.ok(enPayload.sources.length >= 2);
    assert.ok(
      enPayload.sources.some((s) => !s.url.includes('wikipedia.org')),
      'Expected general multi-source web results beyond Wikipedia'
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
});

test('Studio AI generate, Media status/generate, and Sync status behave honestly when unconfigured and succeed with configured endpoints', async () => {
  const prevImgEndpoint = process.env.DROE_MEDIA_IMAGE_ENDPOINT;
  const prevImgModel = process.env.DROE_MEDIA_IMAGE_MODEL;
  const prevSyncProvider = process.env.DROE_SYNC_PROVIDER;
  const prevSyncEndpoint = process.env.DROE_SYNC_ENDPOINT;
  delete process.env.DROE_MEDIA_IMAGE_ENDPOINT;
  delete process.env.DROE_MEDIA_IMAGE_MODEL;
  delete process.env.DROE_SYNC_PROVIDER;
  delete process.env.DROE_SYNC_ENDPOINT;

  // Mock connected chat provider + mock image media endpoint
  class StudioEchoProvider implements ModelProvider {
    public readonly id = 'open-weight';
    public readonly providerType = 'open-weight' as const;
    public readonly displayName = 'Studio Test';
    public isAvailable() {
      return true;
    }
    public listModels(): ModelDescriptor[] {
      return [
        {
          id: 'studio-model',
          name: 'Studio Model',
          providerId: this.id,
          providerType: this.providerType,
          family: 'test',
          contextWindow: 4096,
          minRamGb: 1,
          capabilities: ['streaming'],
          isConfigured: true,
        },
      ];
    }
    public async *generateStream(input: ProviderGenerateInput): AsyncIterable<EngineStreamChunk> {
      yield { type: 'start', requestId: input.requestId, providerId: this.id, modelId: input.modelId };
      yield {
        type: 'delta',
        requestId: input.requestId,
        providerId: this.id,
        modelId: input.modelId,
        delta: 'عنوان تجريبي\nفقرة أولى جاهزة للمراجعة.',
      };
      yield { type: 'done', requestId: input.requestId, providerId: this.id, modelId: input.modelId, finishReason: 'stop' };
    }
  }

  const mockMediaServer = http.createServer((req, res) => {
    if (req.url === '/images/generations' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [{ b64_json: Buffer.from('fake-png-bytes').toString('base64') }],
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => mockMediaServer.listen(0, '127.0.0.1', resolve));

  const unconfiguredApp = express();
  unconfiguredApp.use('/api/engine', createEngineApiRouter(new EngineManager()));
  const unconfiguredServer = http.createServer(unconfiguredApp);
  await new Promise<void>((resolve) => unconfiguredServer.listen(0, '127.0.0.1', resolve));

  const connectedApp = express();
  connectedApp.use(
    '/api/engine',
    createEngineApiRouter(
      new EngineManager({
        defaultProviderId: 'open-weight',
        defaultModelId: 'studio-model',
        providers: [new StudioEchoProvider()],
      })
    )
  );
  const connectedServer = http.createServer(connectedApp);
  await new Promise<void>((resolve) => connectedServer.listen(0, '127.0.0.1', resolve));

  try {
    const uAddr = unconfiguredServer.address();
    const cAddr = connectedServer.address();
    const mAddr = mockMediaServer.address();
    assert.ok(uAddr && typeof uAddr === 'object');
    assert.ok(cAddr && typeof cAddr === 'object');
    assert.ok(mAddr && typeof mAddr === 'object');

    const unconfiguredBase = `http://127.0.0.1:${uAddr.port}`;
    const connectedBase = `http://127.0.0.1:${cAddr.port}`;

    // Unconfigured sync & media status
    const syncRes = await fetch(`${unconfiguredBase}/api/engine/sync/status`);
    assert.equal(syncRes.status, 200);
    const syncJson = (await syncRes.json()) as { mode: string; syncActive: boolean };
    assert.equal(syncJson.mode, 'local-only');
    assert.equal(syncJson.syncActive, false);

    const mediaStatusRes = await fetch(`${unconfiguredBase}/api/engine/media/status`);
    assert.equal(mediaStatusRes.status, 200);
    const mediaStatusJson = (await mediaStatusRes.json()) as {
      capabilities: Array<{ kind: string; configured: boolean }>;
    };
    assert.equal(mediaStatusJson.capabilities.every((c) => c.configured === false), true);

    // Unconfigured studio & media generate return honest 503
    const studioUnconfRes = await fetch(`${unconfiguredBase}/api/engine/studio/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: 'إطلاق تحديث دروي', format: 'article' }),
    });
    assert.equal(studioUnconfRes.status, 503);

    const mediaUnconfRes = await fetch(`${unconfiguredBase}/api/engine/media/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'image', prompt: 'تصميم شعار بسيط' }),
    });
    assert.equal(mediaUnconfRes.status, 503);

    // Connected studio generate
    const studioOkRes = await fetch(`${connectedBase}/api/engine/studio/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: 'إطلاق تحديث دروي', format: 'article' }),
    });
    assert.equal(studioOkRes.status, 200);
    const studioOkJson = (await studioOkRes.json()) as {
      title: string;
      body: string;
      autoPublishEnabled: boolean;
    };
    assert.equal(studioOkJson.title, 'عنوان تجريبي');
    assert.ok(studioOkJson.body.includes('فقرة أولى'));
    assert.equal(studioOkJson.autoPublishEnabled, false);

    // Configured media endpoint test
    process.env.DROE_MEDIA_IMAGE_ENDPOINT = `http://127.0.0.1:${mAddr.port}/images/generations`;
    process.env.DROE_MEDIA_IMAGE_MODEL = 'test-img-v1';

    const mediaConfiguredStatus = await fetch(`${connectedBase}/api/engine/media/status`);
    const mediaCfgJson = (await mediaConfiguredStatus.json()) as {
      capabilities: Array<{ kind: string; configured: boolean }>;
    };
    assert.equal(mediaCfgJson.capabilities.find((c) => c.kind === 'image')?.configured, true);

    const mediaOkRes = await fetch(`${connectedBase}/api/engine/media/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'image', prompt: 'تصميم شعار بسيط' }),
    });
    assert.equal(mediaOkRes.status, 200);
    const mediaOkJson = (await mediaOkRes.json()) as { kind: string; dataUrl: string };
    assert.equal(mediaOkJson.kind, 'image');
    assert.ok(mediaOkJson.dataUrl.startsWith('data:image/png;base64,'));
  } finally {
    if (prevImgEndpoint === undefined) delete process.env.DROE_MEDIA_IMAGE_ENDPOINT;
    else process.env.DROE_MEDIA_IMAGE_ENDPOINT = prevImgEndpoint;
    if (prevImgModel === undefined) delete process.env.DROE_MEDIA_IMAGE_MODEL;
    else process.env.DROE_MEDIA_IMAGE_MODEL = prevImgModel;
    if (prevSyncProvider === undefined) delete process.env.DROE_SYNC_PROVIDER;
    else process.env.DROE_SYNC_PROVIDER = prevSyncProvider;
    if (prevSyncEndpoint === undefined) delete process.env.DROE_SYNC_ENDPOINT;
    else process.env.DROE_SYNC_ENDPOINT = prevSyncEndpoint;

    await Promise.all([
      new Promise<void>((resolve, reject) =>
        unconfiguredServer.close((err) => (err ? reject(err) : resolve()))
      ),
      new Promise<void>((resolve, reject) =>
        connectedServer.close((err) => (err ? reject(err) : resolve()))
      ),
      new Promise<void>((resolve, reject) =>
        mockMediaServer.close((err) => (err ? reject(err) : resolve()))
      ),
    ]);
  }
});

test('InputValidator accepts slash-scoped Groq/OpenRouter model IDs and rejects malformed or dangerous IDs', () => {
  const validModelIds = [
    'qwen/qwen3.8-27b',
    'openai/gpt-oss-120b',
    'openai/gpt-oss-20b',
    'meta-llama/llama-3.3-70b-instruct:free',
    'open-weight/qwen2.5-1.5b-instruct',
    'droe-core-custom-v1',
  ];

  for (const modelId of validModelIds) {
    const parsed = validateChatStreamRequestBody({
      conversationId: 'conv-1',
      message: 'مرحباً',
      modelId,
    });
    assert.equal(parsed.modelId, modelId);
  }

  const invalidModelIds = [
    '../etc/passwd',
    'qwen/../secret',
    '/qwen/qwen3.8-27b',
    'qwen/qwen3.8-27b/',
    'qwen//qwen3.8-27b',
    'qwen/.hidden',
    'qwen/:invalid',
    'qwen/model?api_key=123',
    'qwen/model#fragment',
    'qwen/model;rm -rf /',
    'qwen model',
    'qwen/model\nInjected',
    'https://evil.example/model',
    'a'.repeat(101),
  ];

  for (const modelId of invalidModelIds) {
    assert.throws(
      () =>
        validateChatStreamRequestBody({
          conversationId: 'conv-1',
          message: 'اختبار',
          modelId,
        }),
      (err: unknown) => err instanceof DroeEngineError && err.code === 'INVALID_INPUT',
      `Expected modelId to be rejected: ${JSON.stringify(modelId)}`
    );
  }

  // Ensure slashes remain strictly rejected on non-model identifiers
  assert.throws(
    () =>
      validateChatStreamRequestBody({
        conversationId: 'bad/conv-id',
        message: 'اختبار',
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'INVALID_INPUT'
  );
  assert.throws(
    () =>
      validateChatStreamRequestBody({
        conversationId: 'conv-1',
        providerId: 'open-weight/extra',
        message: 'اختبار',
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'INVALID_INPUT'
  );
  assert.throws(
    () =>
      validateChatStreamRequestBody({
        conversationId: 'conv-1',
        userId: 'user/123',
        message: 'اختبار',
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'INVALID_INPUT'
  );
});

test('Groq readiness: gsk_ secret redaction, URL normalization, SSE streaming, abort, and 401/403/429 handling', async () => {
  const testGroqKey = 'gsk_TestOnlyMockValue_998877665544';
  const redacted = sanitizePublicMessage(
    `Auth failed with key ${testGroqKey} and Bearer ${testGroqKey}`,
    'fallback'
  );
  assert.equal(redacted.includes(testGroqKey), false);
  assert.ok(redacted.includes('[REDACTED]'));

  const groqErr = new DroeEngineError({
    code: 'MODEL_NOT_CONFIGURED',
    messageAr: `تعذر الاتصال بالمفتاح ${testGroqKey}`,
    messageEn: `Failed using ${testGroqKey}`,
    retryable: false,
  });
  assert.equal(groqErr.messageAr.includes(testGroqKey), false);
  assert.equal(groqErr.messageEn.includes(testGroqKey), false);

  assert.equal(
    normalizeOpenAiChatCompletionsUrl('https://api.groq.com/openai/v1'),
    'https://api.groq.com/openai/v1/chat/completions'
  );

  let mode: 'stream' | 'abort' | 'status401' | 'status403' | 'status429' = 'stream';
  let upstreamHits = 0;
  let lastAuthHeader = '';
  let lastPayload: { model?: string; messages?: Array<{ role: string; content: unknown }> } | null =
    null;

  const mockGroq = http.createServer((req, res) => {
    upstreamHits += 1;
    lastAuthHeader = req.headers.authorization ?? '';
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      lastPayload = JSON.parse(raw) as typeof lastPayload;

      if (mode === 'status401' || mode === 'status403' || mode === 'status429') {
        const status = mode === 'status401' ? 401 : mode === 'status403' ? 403 : 429;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: { message: `Rejected key ${testGroqKey}` },
          })
        );
        return;
      }

      if (mode === 'abort') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'بداية ' } }] })}\n\n`);
        const timer = setInterval(() => {
          if (res.destroyed) {
            clearInterval(timer);
            return;
          }
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'مستمر ' } }] })}\n\n`);
        }, 40);
        req.on('close', () => clearInterval(timer));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'مرحباً ' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'من DROE' } }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise<void>((resolve) => mockGroq.listen(0, '127.0.0.1', resolve));

  try {
    const addr = mockGroq.address();
    assert.ok(addr && typeof addr === 'object');

    const devTelemetry = new DevTelemetryService();
    const provider = new OpenWeightHttpProvider({
      endpointUrl: `http://127.0.0.1:${addr.port}/openai/v1`,
      apiKey: testGroqKey,
      defaultModelId: 'qwen/qwen3.8-27b',
    });
    const engine = new EngineManager({
      defaultProviderId: 'open-weight',
      defaultModelId: 'qwen/qwen3.8-27b',
      providers: [provider],
    });
    const app = express();
    app.use('/api/engine', createEngineApiRouter(engine, { devTelemetry }));
    const apiServer = http.createServer(app);
    await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));

    try {
      const apiAddr = apiServer.address();
      assert.ok(apiAddr && typeof apiAddr === 'object');
      const base = `http://127.0.0.1:${apiAddr.port}`;

      // 1. Streaming with primary slash model ID sends text-only messages + server-side Bearer header
      mode = 'stream';
      const okRes = await fetch(`${base}/api/engine/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: 'groq-sse-1',
          modelId: 'qwen/qwen3.8-27b',
          message: 'اختبار بث',
        }),
      });
      const okSse = await okRes.text();
      assert.equal(okRes.status, 200);
      assert.ok(okSse.includes('event: start'));
      assert.ok(okSse.includes('مرحباً '));
      assert.ok(okSse.includes('من DROE'));
      assert.ok(okSse.includes('event: done'));
      assert.equal(lastAuthHeader, `Bearer ${testGroqKey}`);
      const payloadAfterStream = lastPayload as {
        model?: string;
        messages?: Array<{ role: string; content: unknown }>;
      } | null;
      assert.equal(payloadAfterStream?.model, 'qwen/qwen3.8-27b');
      assert.ok(payloadAfterStream?.messages?.every((m) => typeof m.content === 'string'));
      assert.equal(okSse.includes(testGroqKey), false);

      // 2. Fallback model ID openai/gpt-oss-120b works identically
      const fbRes = await fetch(`${base}/api/engine/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: 'groq-sse-fb',
          modelId: 'openai/gpt-oss-120b',
          message: 'اختبار النموذج الاحتياطي',
        }),
      });
      assert.equal(fbRes.status, 200);
      await fbRes.text();
      const payloadAfterFallback = lastPayload as { model?: string } | null;
      assert.equal(payloadAfterFallback?.model, 'openai/gpt-oss-120b');

      // 3. 401, 403, 429 return clean errors with ZERO retries and ZERO key leakage
      for (const [m, expectedCode] of [
        ['status401', 'MODEL_NOT_CONFIGURED'],
        ['status403', 'MODEL_NOT_CONFIGURED'],
        ['status429', 'RATE_LIMITED'],
      ] as const) {
        mode = m;
        upstreamHits = 0;
        const errRes = await fetch(`${base}/api/engine/chat/stream`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            conversationId: `groq-${m}`,
            modelId: 'qwen/qwen3.8-27b',
            message: 'اختبار خطأ',
          }),
        });
        const errBody = await errRes.text();
        assert.equal(upstreamHits, 1, `Expected no retry for ${m}`);
        assert.ok(errBody.includes(expectedCode), `Expected ${expectedCode} for ${m}`);
        assert.equal(errBody.includes(testGroqKey), false);
      }

      // 4. Dev telemetry logs must contain zero secret values
      const errorLogs = devTelemetry.getLogs().errors;
      assert.ok(errorLogs.length >= 3);
      assert.equal(JSON.stringify(errorLogs).includes(testGroqKey), false);

      // 5. Abort / stop halts an active stream cleanly
      mode = 'abort';
      const abortController = new AbortController();
      const abortRes = await fetch(`${base}/api/engine/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abortController.signal,
        body: JSON.stringify({
          conversationId: 'groq-abort',
          modelId: 'qwen/qwen3.8-27b',
          message: 'اختبار إيقاف البث',
        }),
      });
      const reader = abortRes.body?.getReader();
      assert.ok(reader);
      const firstChunk = await reader.read();
      const firstText = new TextDecoder().decode(firstChunk.value);
      assert.ok(firstText.includes('event: start') || firstText.includes('بداية'));
      abortController.abort();
      await reader.cancel().catch(() => {});
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(engine.getActiveRequestCount(), 0);
      assert.equal(
        devTelemetry.getLogs().errors.some((e) => e.code === 'ABORTED'),
        false
      );
    } finally {
      await new Promise<void>((resolve, reject) =>
        apiServer.close((err) => (err ? reject(err) : resolve()))
      );
    }
  } finally {
    await new Promise<void>((resolve, reject) =>
      mockGroq.close((err) => (err ? reject(err) : resolve()))
    );
  }
});

test('CORS allows Capacitor and configured trusted origins only and blocks untrusted origins', async () => {
  const prevOrigins = process.env.DROE_CORS_ALLOWED_ORIGINS;
  process.env.DROE_CORS_ALLOWED_ORIGINS = 'https://droe.example.com, *';

  const app = express();
  app.use('/api/engine', createEngineApiRouter(new EngineManager()));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const base = `http://127.0.0.1:${addr.port}`;

    // 1. Trusted Capacitor origins allowed on preflight and GET
    for (const origin of ['https://localhost', 'capacitor://localhost', 'https://droe.example.com']) {
      const preflight = await fetch(`${base}/api/engine/health`, {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Content-Type, Accept',
        },
      });
      assert.equal(preflight.status, 204, `Expected 204 for ${origin}`);
      assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
      assert.equal(preflight.headers.get('access-control-allow-credentials'), null);
      assert.equal(preflight.headers.get('vary'), 'Origin');

      const getRes = await fetch(`${base}/api/engine/health`, {
        headers: { Origin: origin },
      });
      assert.equal(getRes.status, 200);
      assert.equal(getRes.headers.get('access-control-allow-origin'), origin);
    }

    // 2. Untrusted origins blocked on preflight and receive no ACAO header on GET
    for (const evilOrigin of ['https://evil.example', 'https://localhost.evil.example', 'null']) {
      const preflight = await fetch(`${base}/api/engine/health`, {
        method: 'OPTIONS',
        headers: {
          Origin: evilOrigin,
          'Access-Control-Request-Method': 'POST',
        },
      });
      assert.equal(preflight.status, 403, `Expected 403 for ${evilOrigin}`);
      assert.equal(preflight.headers.get('access-control-allow-origin'), null);

      const getRes = await fetch(`${base}/api/engine/health`, {
        headers: { Origin: evilOrigin },
      });
      assert.equal(getRes.headers.get('access-control-allow-origin'), null);
    }

    // 3. Same-origin / no Origin header works without emitting ACAO wildcard
    const noOriginRes = await fetch(`${base}/api/engine/health`);
    assert.equal(noOriginRes.status, 200);
    assert.equal(noOriginRes.headers.get('access-control-allow-origin'), null);
  } finally {
    if (prevOrigins === undefined) delete process.env.DROE_CORS_ALLOWED_ORIGINS;
    else process.env.DROE_CORS_ALLOWED_ORIGINS = prevOrigins;
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
});

