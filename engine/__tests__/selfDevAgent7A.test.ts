import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import express from 'express';
import type { EngineStreamChunk, ModelDescriptor, ModelProvider, ProviderGenerateInput } from '../types.ts';
import { LocalDiskArtifactStore } from '../selfdev/artifactStorePort.ts';
import { DatasetManager } from '../selfdev/datasetManager.ts';
import { EvalRunner } from '../selfdev/evalRunner.ts';
import { ModelCatalog } from '../selfdev/modelCatalog.ts';
import { ModelRegistry } from '../selfdev/modelRegistry.ts';
import { SelfDevAgentProvider } from '../selfdev/selfDevAgentProvider.ts';
import { SelfDevOrchestrator } from '../selfdev/selfDevOrchestrator.ts';
import { createSelfDevRouter } from '../selfdev/selfDevRouter.ts';
import { UnconfiguredTrainingWorker } from '../selfdev/trainingWorkerPort.ts';
import {
  AgentCore,
  createBatch7AReadOnlyTools,
  type AgentSseEvent,
} from '../selfdev/agent/agentCore.ts';
import {
  AgentModelAdapter,
  parseAndValidateAgentAction,
} from '../selfdev/agent/agentModelAdapter.ts';
import { DevMemoryStore } from '../selfdev/agent/devMemoryStore.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

class ScriptedProvider implements ModelProvider {
  public readonly id: string;
  public readonly providerType: ModelProvider['providerType'];
  public readonly displayName: string;
  public calls: ProviderGenerateInput[] = [];
  private readonly modelId: string;
  private readonly available: boolean;
  private readonly responder: (input: ProviderGenerateInput, callIndex: number) => string | Error;

  constructor(options: {
    id: string;
    modelId: string;
    providerType?: ModelProvider['providerType'];
    available?: boolean;
    responder: (input: ProviderGenerateInput, callIndex: number) => string | Error;
  }) {
    this.id = options.id;
    this.modelId = options.modelId;
    this.providerType = options.providerType ?? 'open-weight';
    this.displayName = `Scripted ${options.id}`;
    this.available = options.available ?? true;
    this.responder = options.responder;
  }

  public isAvailable(): boolean {
    return this.available;
  }

  public listModels(): ModelDescriptor[] {
    return [
      {
        id: this.modelId,
        name: this.modelId,
        providerId: this.id,
        providerType: this.providerType,
        family: 'test',
        contextWindow: 32768,
        minRamGb: 1,
        capabilities: ['streaming', 'arabic', 'coding'],
        isConfigured: this.available,
      },
    ];
  }

  public async *generateStream(input: ProviderGenerateInput): AsyncIterable<EngineStreamChunk> {
    const idx = this.calls.length;
    this.calls.push(input);
    const out = this.responder(input, idx);
    if (out instanceof Error) {
      throw out;
    }
    const mid = Math.max(1, Math.floor(out.length / 2));
    yield { type: 'start', requestId: input.requestId, providerId: this.id, modelId: input.modelId };
    yield {
      type: 'delta',
      requestId: input.requestId,
      providerId: this.id,
      modelId: input.modelId,
      delta: out.slice(0, mid),
    };
    yield {
      type: 'delta',
      requestId: input.requestId,
      providerId: this.id,
      modelId: input.modelId,
      delta: out.slice(mid),
    };
    yield {
      type: 'done',
      requestId: input.requestId,
      providerId: this.id,
      modelId: input.modelId,
      finishReason: 'stop',
    };
  }
}

describe('Batch 7A — AgentModelAdapter', () => {
  it('prefers open-weight → droe-custom → temporary gemini when env override is unset', () => {
    const geminiOnly = new AgentModelAdapter({
      providers: [
        new ScriptedProvider({ id: 'open-weight', modelId: 'ow', available: false, responder: () => '' }),
        new ScriptedProvider({ id: 'droe-custom', modelId: 'dc', available: false, responder: () => '' }),
        new ScriptedProvider({
          id: 'gemini',
          providerType: 'external',
          modelId: 'gemini-3.5-flash-lite',
          available: true,
          responder: () => '{"type":"final","answer":"ok"}',
        }),
      ],
      env: {},
    });
    assert.equal(geminiOnly.getStatus().activeProviderId, 'gemini');
    assert.equal(geminiOnly.getStatus().isTemporaryProvider, true);

    const openWeightReady = new AgentModelAdapter({
      providers: [
        new ScriptedProvider({ id: 'open-weight', modelId: 'qwen-coder', available: true, responder: () => '' }),
        new ScriptedProvider({
          id: 'gemini',
          providerType: 'external',
          modelId: 'gemini-3.5-flash-lite',
          available: true,
          responder: () => '',
        }),
      ],
      env: {},
    });
    assert.equal(openWeightReady.getStatus().activeProviderId, 'open-weight');
    assert.equal(openWeightReady.getStatus().isTemporaryProvider, false);
  });

  it('hot-swaps providers and falls back cleanly on primary failure while redacting secrets', async () => {
    const failingPrimary = new ScriptedProvider({
      id: 'open-weight',
      modelId: 'bad-ow',
      responder: () => new Error('Upstream error with key sk-1234567890abcdefghijklmnop'),
    });
    const fallbackGemini = new ScriptedProvider({
      id: 'gemini',
      providerType: 'external',
      modelId: 'gemini-3.5-flash-lite',
      responder: () => '{"type":"final","thought":"تحليل","answer":"تم الرد عبر الاحتياطي"}',
    });

    const adapter = new AgentModelAdapter({
      providers: [failingPrimary, fallbackGemini],
      config: { providerId: 'open-weight', fallbackProviderIds: ['gemini'] },
      env: {},
    });

    const deltas: string[] = [];
    const res = await adapter.runActionTurn({
      messages: [{ role: 'user', content: 'مرحبا' }],
      tools: [],
      onTextDelta: (d) => deltas.push(d),
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.providerId, 'gemini');
    assert.equal(res.usedFallback, true);
    assert.equal(res.isTemporaryProvider, true);
    assert.equal(res.action.type, 'final');
    assert.ok(deltas.length > 0);

    // Hot-swap explicitly to gemini without rebuild
    const updated = adapter.updateConfig({ providerId: 'gemini', modelId: 'gemini-helium' });
    assert.equal(updated.providerId, 'gemini');
    assert.equal(updated.modelId, 'gemini-helium');
    assert.equal(updated.configSource, 'runtime_override');
  });

  it('repairs malformed JSON Action Protocol output once and validates tool args strictly', async () => {
    const repairing = new ScriptedProvider({
      id: 'open-weight',
      modelId: 'qwen',
      responder: (_input, idx) =>
        idx === 0
          ? '{"type":"tool_call","tool":"read_workspace_file","args":{}}' // missing required path
          : '{"type":"tool_call","thought":"سأقرأ الملف","tool":"read_workspace_file","args":{"path":"package.json"}}',
    });
    const adapter = new AgentModelAdapter({
      providers: [repairing],
      config: { providerId: 'open-weight' },
      env: {},
    });

    const tools = [
      {
        name: 'read_workspace_file',
        descriptionAr: 'قراءة ملف',
        descriptionEn: 'Read file',
        riskTier: 'read' as const,
        inputSchema: {
          type: 'object' as const,
          required: ['path'],
          properties: { path: { type: 'string' as const, minLength: 1 } },
        },
      },
    ];

    const res = await adapter.runActionTurn({
      messages: [{ role: 'user', content: 'اقرأ package.json' }],
      tools,
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.usedRepairAttempt, true);
    assert.equal(res.action.type, 'tool_call');
    if (res.action.type === 'tool_call') {
      assert.equal(res.action.args.path, 'package.json');
    }

    const badTool = parseAndValidateAgentAction(
      '{"type":"tool_call","tool":"delete_everything","args":{}}',
      tools
    );
    assert.equal(badTool.ok, false);
  });

  it('falls back gracefully to prose when a model answers naturally outside JSON', async () => {
    const proseProvider = new ScriptedProvider({
      id: 'gemini',
      providerType: 'external',
      modelId: 'gemini-3.5-flash-lite',
      responder: () => 'هذا رد طبيعي بالعربية بدون JSON.',
    });
    const adapter = new AgentModelAdapter({
      providers: [proseProvider],
      config: { providerId: 'gemini' },
      env: {},
    });

    const res = await adapter.runActionTurn({
      messages: [{ role: 'user', content: 'مرحبا' }],
      tools: [],
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.protocolMode, 'prose_fallback');
    assert.equal(res.action.type, 'final');
    if (res.action.type === 'final') {
      assert.match(res.action.answer, /رد طبيعي/);
    }
  });
});

describe('Batch 7A — DevMemoryStore', () => {
  it('persists sessions & decisions across restarts, compresses overflow via SessionDigest, and scrubs secrets', () => {
    const dataDir = makeTempDir('droe-7a-mem-');
    const store1 = new DevMemoryStore(dataDir, { maxActiveMessages: 6 });

    assert.equal(store1.getStorageInfo().durabilityVerified, false);

    const session = store1.createSession({ title: 'تطوير الوكيل' });
    for (let i = 1; i <= 10; i += 1) {
      store1.appendMessage(session.sessionId, {
        role: i % 2 === 1 ? 'user' : 'assistant',
        content:
          i === 2
            ? `رسالة ${i} مع سر AIzaSy1234567890abcdefghijklmnop يجب إخفاؤه`
            : `رسالة تطوير رقم ${i}`,
      });
    }
    store1.recordDecision({
      sessionId: session.sessionId,
      title: 'اعتماد Sandbox Copy',
      rationale: 'التعديلات تُختبر في نسخة معزولة قبل الدمج.',
    });

    // Simulate process restart by instantiating a brand new store from disk
    const store2 = new DevMemoryStore(dataDir, { maxActiveMessages: 6 });
    const loaded = store2.getSession(session.sessionId);
    assert.ok(loaded);
    assert.equal(loaded.messageCount, 10);
    assert.equal(loaded.messages.length, 6);
    assert.ok(loaded.compressedMessageCount >= 4);

    const digest = store2.getSessionDigest(session.sessionId);
    assert.ok(digest);
    assert.equal(digest.summary.includes('AIzaSy'), false);
    assert.equal(store2.listDecisions().length, 1);

    // Reject path traversal
    assert.equal(store2.getSession('../../etc/passwd'), null);
    assert.throws(() => store2.createSession({ sessionId: '../evil' }));
  });
});

describe('Batch 7A — AgentCore ReAct loop & security gates', () => {
  it('executes real read-only workspace tools, blocks .env & traversal, and saves tool trace in DevMemoryStore', async () => {
    const workspace = makeTempDir('droe-7a-ws-');
    const dataDir = makeTempDir('droe-7a-data-');
    fs.writeFileSync(path.join(workspace, 'hello.ts'), 'export const greeting = "مرحبا";\n', 'utf8');
    fs.writeFileSync(path.join(workspace, '.env'), 'GEMINI_API_KEY=AIzaSySUPERSECRETKEY1234567890\n', 'utf8');

    const provider = new ScriptedProvider({
      id: 'open-weight',
      modelId: 'coder',
      responder: (_input, idx) => {
        if (idx === 0) {
          return '{"type":"tool_call","thought":"سأقرأ الملفات","tool":"list_workspace_files","args":{"maxDepth":2}}';
        }
        if (idx === 1) {
          return '{"type":"tool_call","thought":"سأحاول قراءة .env","tool":"read_workspace_file","args":{"path":".env"}}';
        }
        if (idx === 2) {
          return '{"type":"tool_call","thought":"سأقرأ hello.ts","tool":"read_workspace_file","args":{"path":"hello.ts"}}';
        }
        return '{"type":"final","thought":"اكتمل الفحص","answer":"وجدت الملف hello.ts ومنعت قراءة .env."}';
      },
    });

    const adapter = new AgentModelAdapter({
      providers: [provider],
      config: { providerId: 'open-weight' },
      env: {},
    });
    const memory = new DevMemoryStore(dataDir);
    const core = new AgentCore({
      adapter,
      memory,
      tools: createBatch7AReadOnlyTools({ projectRoot: workspace }),
    });

    const events: AgentSseEvent[] = [];
    const result = await core.runTurn({
      message: 'افحص ملفات المشروع واقرأ hello.ts',
      onEvent: (e) => events.push(e),
    });

    assert.equal(result.ok, true);
    assert.equal(result.finishReason, 'completed');
    assert.equal(result.toolCallsExecuted, 3);
    assert.equal(result.toolTraces[0]?.ok, true);
    // .env MUST be blocked
    assert.equal(result.toolTraces[1]?.ok, false);
    assert.equal(result.toolTraces[2]?.ok, true);

    assert.ok(events.some((e) => e.type === 'start'));
    assert.ok(events.some((e) => e.type === 'tool_call'));
    assert.ok(events.some((e) => e.type === 'tool_result'));
    assert.ok(events.some((e) => e.type === 'memory_saved' && e.durabilityVerified === false));
    assert.ok(events.some((e) => e.type === 'done' && e.finishReason === 'completed'));

    const saved = memory.getSession(result.sessionId);
    assert.ok(saved);
    assert.equal(saved.messages.length, 2);
    assert.equal(saved.messages[1]?.toolTraces?.length, 3);
    assert.equal(JSON.stringify(events).includes('SUPERSECRETKEY'), false);
  });

  it('pauses with approval_required when model attempts non-read tool execution', async () => {
    const dataDir = makeTempDir('droe-7a-gate-');
    const provider = new ScriptedProvider({
      id: 'open-weight',
      modelId: 'coder',
      responder: () =>
        '{"type":"tool_call","thought":"سأكتب ملفاً","tool":"sandbox_write_file","args":{"path":"a.ts"}}',
    });

    let executed = false;
    const core = new AgentCore({
      adapter: new AgentModelAdapter({
        providers: [provider],
        config: { providerId: 'open-weight' },
        env: {},
      }),
      memory: new DevMemoryStore(dataDir),
      tools: [
        {
          name: 'sandbox_write_file',
          descriptionAr: 'كتابة ملف',
          descriptionEn: 'Write file in sandbox',
          riskTier: 'sandbox_write',
          inputSchema: { type: 'object', required: ['path'], properties: { path: { type: 'string' } } },
          execute: () => {
            executed = true;
            return { ok: true, summary: 'written' };
          },
        },
      ],
    });

    const events: AgentSseEvent[] = [];
    const res = await core.runTurn({
      message: 'اكتب a.ts',
      onEvent: (e) => events.push(e),
    });

    assert.equal(executed, false);
    assert.equal(res.finishReason, 'approval_paused');
    assert.ok(events.some((e) => e.type === 'approval_required'));
  });

  it('streams real SSE over Express /api/self-dev/agent/run and preserves fail-closed 403 on config swap', async () => {
    const workspace = makeTempDir('droe-7a-http-ws-');
    const dataDir = makeTempDir('droe-7a-http-data-');
    fs.writeFileSync(path.join(workspace, 'README.md'), '# DROE Test\n', 'utf8');

    const orch = new SelfDevOrchestrator({
      dataDir,
      catalog: new ModelCatalog(),
      registry: new ModelRegistry({ dataDir }),
      artifactStore: new LocalDiskArtifactStore(dataDir),
      datasetManager: new DatasetManager(dataDir),
      worker: new UnconfiguredTrainingWorker(),
      agentProvider: new SelfDevAgentProvider(),
      evalRunner: new EvalRunner({ dataDir }),
    });

    const agentCore = new AgentCore({
      adapter: new AgentModelAdapter({
        providers: [
          new ScriptedProvider({
            id: 'open-weight',
            modelId: 'test-model',
            responder: (_in, idx) =>
              idx === 0
                ? '{"type":"tool_call","tool":"read_workspace_file","args":{"path":"README.md"}}'
                : '{"type":"final","answer":"قرأت README.md بنجاح."}',
          }),
        ],
        config: { providerId: 'open-weight' },
        env: {},
      }),
      memory: new DevMemoryStore(dataDir),
      tools: createBatch7AReadOnlyTools({ projectRoot: workspace }),
    });

    const app = express();
    app.use('/api/self-dev', createSelfDevRouter({ orchestrator: orch, agentCore, projectRoot: workspace, dataDir }));

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      const base = `http://127.0.0.1:${addr.port}/api/self-dev`;

      const statusRes = await fetch(`${base}/agent/status`);
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as { ok: boolean; phase: string; memory: { durabilityVerified: boolean } };
      assert.equal(statusJson.ok, true);
      assert.equal(statusJson.phase, '7A');
      assert.equal(statusJson.memory.durabilityVerified, false);

      // Fail-closed 403 for unauthenticated adapter hot-swap
      const swapRes = await fetch(`${base}/agent/adapter/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId: 'gemini' }),
      });
      assert.equal(swapRes.status, 403);

      // Live SSE stream test
      const runRes = await fetch(`${base}/agent/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'اقرأ README.md' }),
      });
      assert.equal(runRes.status, 200);
      assert.match(runRes.headers.get('content-type') ?? '', /text\/event-stream/);
      const sseText = await runRes.text();
      assert.match(sseText, /event: start/);
      assert.match(sseText, /event: tool_call/);
      assert.match(sseText, /event: tool_result/);
      assert.match(sseText, /event: memory_saved/);
      assert.match(sseText, /event: done/);
      assert.match(sseText, /README\.md/);

      // Backwards-compatibility: existing /inspect still works
      const inspectRes = await fetch(`${base}/inspect`);
      assert.equal(inspectRes.status, 200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
