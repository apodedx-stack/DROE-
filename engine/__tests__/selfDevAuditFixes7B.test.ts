import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import type {
  EngineStreamChunk,
  ModelDescriptor,
  ModelProvider,
  ProviderGenerateInput,
} from '../types.ts';
import {
  AgentCore,
  createBatch7BReadOnlyTools,
  type AgentSseEvent,
} from '../selfdev/agent/agentCore.ts';
import {
  AgentModelAdapter,
  classifyProviderError,
  parseAndValidateAgentAction,
} from '../selfdev/agent/agentModelAdapter.ts';
import { extractJsonPayload } from '../selfdev/selfDevAgentProvider.ts';
import { DevMemoryStore } from '../selfdev/agent/devMemoryStore.ts';
import {
  ProjectIndexer,
  inferTaskScope,
} from '../selfdev/agent/projectIndexer.ts';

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

class ControlledProvider implements ModelProvider {
  public readonly id: string;
  public readonly providerType: ModelProvider['providerType'];
  public readonly displayName: string;
  public callCount = 0;
  public capturedPrompts: string[] = [];
  private readonly modelId: string;
  private readonly responder: (
    input: ProviderGenerateInput,
    callIndex: number
  ) => string | Error;

  constructor(options: {
    id: string;
    modelId: string;
    providerType?: ModelProvider['providerType'];
    responder: (input: ProviderGenerateInput, callIndex: number) => string | Error;
  }) {
    this.id = options.id;
    this.modelId = options.modelId;
    this.providerType = options.providerType ?? 'external';
    this.displayName = `Controlled ${options.id}`;
    this.responder = options.responder;
  }

  public isAvailable(): boolean {
    return true;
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
        isConfigured: true,
      },
    ];
  }

  public async *generateStream(input: ProviderGenerateInput): AsyncIterable<EngineStreamChunk> {
    const idx = this.callCount++;
    this.capturedPrompts.push(input.messages.map((m) => m.content).join('\n'));
    const out = this.responder(input, idx);
    if (out instanceof Error) {
      throw out;
    }
    yield { type: 'start', requestId: input.requestId, providerId: this.id, modelId: input.modelId };
    yield { type: 'delta', requestId: input.requestId, providerId: this.id, modelId: input.modelId, delta: out };
    yield { type: 'done', requestId: input.requestId, providerId: this.id, modelId: input.modelId, finishReason: 'stop' };
  }
}

describe('Pre-7C Audit Fix 1 — Scope Awareness & Scope Drift detection', () => {
  function buildScopeWorkspace(): string {
    const ws = makeTempDir('droe-scope-ws-');
    fs.mkdirSync(path.join(ws, 'engine/selfdev'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'engine/dev'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'engine/server'), { recursive: true });

    fs.writeFileSync(
      path.join(ws, 'engine/selfdev/selfDevInspector.ts'),
      `export function collectSelfDevDiagnosticSnapshot() {\n  return { ok: true, diagnostic: 'selfdev-json' };\n}\n`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(ws, 'engine/dev/devControlRouter.ts'),
      `export function runDiagnostic() {\n  return { ok: true, diagnostic: 'dev-control', diagnosticExtra: 'diagnostic' };\n}\n`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(ws, 'engine/server/unrelated.ts'),
      `export const diagnostic = 'unrelated';\n`,
      'utf8'
    );
    return ws;
  }

  it('infers explicit paths, API routes, and Arabic/English domains accurately', () => {
    const selfDevArabic = inferTaskScope('كيف نضيف تصدير تقارير فحص JSON داخل «تطوير ذاتي»؟');
    assert.ok(selfDevArabic.matchedDomainIds.includes('selfdev'));
    assert.ok(selfDevArabic.preferredSubpaths.includes('engine/selfdev/'));
    assert.ok(selfDevArabic.competingSubpaths.includes('engine/dev/'));
    assert.equal(selfDevArabic.strict, true);

    const explicitPath = inferTaskScope('راجع الملف engine/selfdev/selfDevInspector.ts واشرح الدوال');
    assert.deepEqual(explicitPath.explicitPaths, ['engine/selfdev/selfDevInspector.ts']);
    assert.ok(explicitPath.preferredSubpaths.includes('engine/selfdev/'));
    assert.ok(explicitPath.competingSubpaths.includes('engine/dev/'));

    const devControl = inferTaskScope('افحص مسار /api/dev/diagnostics/run في مركز تحكم المطور');
    assert.ok(devControl.matchedDomainIds.includes('dev_control'));
    assert.ok(devControl.preferredSubpaths.includes('engine/dev/'));
    assert.ok(devControl.competingSubpaths.includes('engine/selfdev/'));

    const both = inferTaskScope('قارن بين engine/selfdev/selfDevInspector.ts و engine/dev/devControlRouter.ts');
    assert.equal(both.competingSubpaths.length, 0);
  });

  it('prioritizes in-scope files in searchCode and warns inside ReAct when reading a competing module', async () => {
    const ws = buildScopeWorkspace();
    const dataDir = makeTempDir('droe-scope-data-');
    const indexer = new ProjectIndexer(ws);

    // Without scope hints, devControlRouter.ts has more occurrences of "diagnostic"
    const unscopedHits = indexer.searchCode('diagnostic');
    assert.equal(unscopedHits[0]?.path, 'engine/dev/devControlRouter.ts');

    // With scope hints for selfdev, selfDevInspector.ts MUST rank #1
    const scopedHits = indexer.searchCode('diagnostic', {
      preferSubpaths: ['engine/selfdev/'],
      preferCategories: ['selfdev'],
    });
    assert.equal(scopedHits[0]?.path, 'engine/selfdev/selfDevInspector.ts');
    assert.equal(scopedHits[0]?.inPreferredScope, true);

    // End-to-end ReAct test: agent searches "diagnostic", then tries reading engine/dev/devControlRouter.ts
    // -> must get an explicit scopeWarning AND see selfdev scope block in system prompt
    const events: AgentSseEvent[] = [];
    const provider = new ControlledProvider({
      id: 'gemini',
      modelId: 'gemini-test',
      responder: (_input, idx) => {
        if (idx === 0) {
          return JSON.stringify({
            type: 'tool_call',
            thought: 'سأبحث عن diagnostic',
            tool: 'search_project_code',
            args: { query: 'diagnostic' },
          });
        }
        if (idx === 1) {
          return JSON.stringify({
            type: 'tool_call',
            thought: 'محاولة قراءة وحدة مختلفة',
            tool: 'read_workspace_file',
            args: { path: 'engine/dev/devControlRouter.ts', startLine: 1, endLine: 20 },
          });
        }
        return JSON.stringify({
          type: 'final',
          answer: 'تم تحديد ملف التطوير الذاتي الصحيح: engine/selfdev/selfDevInspector.ts',
        });
      },
    });

    const agent = new AgentCore({
      adapter: new AgentModelAdapter({
        providers: [provider],
        config: { providerId: 'gemini' },
        env: {},
      }),
      memory: new DevMemoryStore(dataDir),
      tools: createBatch7BReadOnlyTools({ projectRoot: ws, indexer }),
      maxIterations: 4,
    });

    const result = await agent.runTurn({
      message: 'كيف نضيف تصدير تقارير فحص JSON داخل «تطوير ذاتي»؟',
      onEvent: (ev) => events.push(ev),
    });

    assert.equal(result.ok, true);
    assert.match(provider.capturedPrompts[0] ?? '', /engine\/selfdev\//);
    assert.match(provider.capturedPrompts[0] ?? '', /Scope Drift/);

    const searchEv = events.find((e) => e.type === 'tool_result' && e.tool === 'search_project_code');
    assert.ok(searchEv && searchEv.type === 'tool_result');
    const searchData = searchEv.dataPreview as { hits: Array<{ path: string; inPreferredScope?: boolean }> };
    assert.equal(searchData.hits[0]?.path, 'engine/selfdev/selfDevInspector.ts');
    assert.equal(searchData.hits[0]?.inPreferredScope, true);

    const readEv = events.find((e) => e.type === 'tool_result' && e.tool === 'read_workspace_file');
    assert.ok(readEv && readEv.type === 'tool_result');
    assert.match(readEv.summary, /Scope Drift|تحذير نطاق/);
    assert.ok((readEv.dataPreview as { scopeWarning?: string }).scopeWarning);
  });
});

describe('Pre-7C Audit Fix 2 — AgentModelAdapter stability, retry & error classification', () => {
  it('classifies transient, rate_limit, auth, permanent, and aborted errors accurately', () => {
    assert.equal(classifyProviderError(new Error('503 Service Unavailable')).kind, 'transient');
    assert.equal(classifyProviderError(new Error('ECONNRESET socket hang up')).kind, 'transient');
    assert.equal(classifyProviderError(new Error('429 Resource exhausted quota')).kind, 'rate_limit');
    assert.equal(classifyProviderError(new Error('401 Invalid API key')).kind, 'auth');
    assert.equal(classifyProviderError(new Error('403 Forbidden permission denied')).kind, 'auth');
    assert.equal(classifyProviderError(new Error('404 model not found')).kind, 'permanent');
    assert.equal(
      classifyProviderError(
        new DroeEngineError({
          code: 'RATE_LIMITED',
          messageAr: 'حد الطلبات',
          messageEn: 'Too many requests',
          retryable: true,
        })
      ).kind,
      'rate_limit'
    );
    assert.equal(
      classifyProviderError(
        new DroeEngineError({
          code: 'PROVIDER_UNAVAILABLE',
          messageAr: 'مفتاح غير صالح',
          messageEn: '401 API_KEY_INVALID',
          retryable: true,
        })
      ).kind,
      'auth'
    );
    const ac = new AbortController();
    ac.abort();
    assert.equal(classifyProviderError(new Error('anything'), ac.signal).kind, 'aborted');
  });

  it('recovers from transient failures via bounded exponential retry without triggering cooldown', async () => {
    const delays: number[] = [];
    const flaky = new ControlledProvider({
      id: 'gemini',
      modelId: 'gemini-test',
      responder: (_input, idx) => {
        if (idx === 0) return new Error('503 Service Unavailable');
        if (idx === 1) return new Error('ECONNRESET');
        return '{"type":"final","answer":"نجح بعد إعادة المحاولة"}';
      },
    });

    const adapter = new AgentModelAdapter({
      providers: [flaky],
      config: { providerId: 'gemini' },
      env: {},
      maxRetriesPerProvider: 2,
      baseRetryDelayMs: 100,
      maxRetryDelayMs: 1000,
      sleepFn: async (ms) => {
        delays.push(ms);
      },
    });

    const res = await adapter.runActionTurn({
      messages: [{ role: 'user', content: 'اختبر التعافي' }],
      tools: [],
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(flaky.callCount, 3);
    assert.equal(res.retriesAttempted, 2);
    assert.equal(res.recoveredFromTransientError, true);
    assert.equal(delays.length, 2);
    assert.ok(delays[1]! >= delays[0]! - 120); // exponential growth (modulo small jitter)

    const status = adapter.getStatus();
    assert.equal(status.activeProviderHealth?.state, 'healthy');
    assert.equal(status.activeProviderHealth?.consecutiveFailures, 0);
    assert.equal(status.activeProviderHealth?.totalSuccesses, 1);
  });

  it('handles provider outage -> cooldown -> recovery after cooldown expires', async () => {
    let isDown = true;
    const provider = new ControlledProvider({
      id: 'gemini',
      modelId: 'gemini-test',
      responder: () =>
        isDown ? new Error('502 Bad Gateway') : '{"type":"final","answer":"عاد المزود للعمل"}',
    });

    const adapter = new AgentModelAdapter({
      providers: [provider],
      config: { providerId: 'gemini' },
      env: {},
      maxRetriesPerProvider: 1,
      baseRetryDelayMs: 10,
      cooldownMs: 500, // minimum clamped value
      sleepFn: async () => {},
    });

    // Turn 1: provider down -> exhausts 2 attempts (1 + 1 retry) and enters transient cooldown
    const turn1 = await adapter.runActionTurn({
      messages: [{ role: 'user', content: 'محاولة أثناء الانقطاع' }],
      tools: [],
    });
    assert.equal(turn1.ok, false);
    if (turn1.ok) return;
    assert.equal(turn1.retriesAttempted, 1);
    assert.equal(turn1.retryable, true);
    assert.equal(turn1.providerErrors[0]?.kind, 'transient');
    assert.equal(turn1.providerErrors[0]?.attempts, 2);
    assert.equal(provider.callCount, 2);
    assert.equal(adapter.getStatus().activeProviderHealth?.state, 'cooldown');

    // Turn 2 (immediate, still in cooldown): skipped cleanly without hammering provider
    const turn2 = await adapter.runActionTurn({
      messages: [{ role: 'user', content: 'محاولة داخل cooldown' }],
      tools: [],
    });
    assert.equal(turn2.ok, false);
    assert.equal(provider.callCount, 2);

    // Wait for cooldown to expire & restore provider -> recovers cleanly
    isDown = false;
    await new Promise((r) => setTimeout(r, 560));

    const turn3 = await adapter.runActionTurn({
      messages: [{ role: 'user', content: 'محاولة بعد العودة' }],
      tools: [],
    });
    assert.equal(turn3.ok, true);
    if (!turn3.ok) return;
    assert.equal(provider.callCount, 3);
    assert.equal(adapter.getStatus().activeProviderHealth?.state, 'healthy');
    assert.equal(adapter.getStatus().activeProviderHealth?.consecutiveFailures, 0);
  });

  it('fails fast with zero retries on permanent/auth errors and distinguishes them transparently', async () => {
    const authFail = new ControlledProvider({
      id: 'gemini',
      modelId: 'gemini-bad',
      responder: () => new Error('401 Invalid API key sk-1234567890abcdefghijklmnop'),
    });

    const adapter = new AgentModelAdapter({
      providers: [authFail],
      config: { providerId: 'gemini' },
      env: {},
      maxRetriesPerProvider: 3,
      sleepFn: async () => {
        throw new Error('sleep must NOT be called for permanent/auth errors');
      },
    });

    const res = await adapter.runActionTurn({
      messages: [{ role: 'user', content: 'اختبر الخطأ الدائم' }],
      tools: [],
    });

    assert.equal(res.ok, false);
    if (res.ok) return;
    assert.equal(authFail.callCount, 1); // zero retries wasted
    assert.equal(res.retriesAttempted, 0);
    assert.equal(res.retryable, false);
    assert.equal(res.providerErrors[0]?.kind, 'auth');
    assert.equal(res.errors.join(' ').includes('sk-1234567890abcdefghijklmnop'), false);
    assert.equal(adapter.getStatus().activeProviderHealth?.state, 'permanent_error');
  });
});

describe('Pre-7C Audit Fix 3 — ProjectIndexer import type vs runtime & transitive cycles', () => {
  it('separates runtime vs import type edges, handles mixed/commented imports, tracks multi-level transitive impact, and stops on cycles', () => {
    const ws = makeTempDir('droe-tx-ws-');
    fs.mkdirSync(path.join(ws, 'engine/types'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'engine/core'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'engine/selfdev'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'engine/__tests__'), { recursive: true });

    // Base types/runtime hub
    fs.writeFileSync(
      path.join(ws, 'engine/types/base.ts'),
      `export interface BaseCfg { id: string; }\nexport const BASE_VERSION = 1;\n`,
      'utf8'
    );
    // Runtime consumer of base (imports both type and value -> must classify as runtime!)
    fs.writeFileSync(
      path.join(ws, 'engine/core/runtimeMid.ts'),
      `// import { FakeCommented } from './nonexistent.ts';\nimport type { BaseCfg } from '../types/base.ts';\nimport { BASE_VERSION } from '../types/base.ts';\nexport const run = (c: BaseCfg) => c.id + BASE_VERSION;\n`,
      'utf8'
    );
    // Pure type-only consumer (both `import type` and inline `{ type Foo }`)
    fs.writeFileSync(
      path.join(ws, 'engine/selfdev/typeOnlyConsumer.ts'),
      `import { type BaseCfg } from '../types/base.ts';\nimport type { CycleB } from './cycleB.ts';\nexport type Combined = { a: BaseCfg; b?: CycleB };\n`,
      'utf8'
    );
    // Mutual type-only cycle: typeOnlyConsumer <-> cycleB
    fs.writeFileSync(
      path.join(ws, 'engine/selfdev/cycleB.ts'),
      `import type { Combined } from './typeOnlyConsumer.ts';\nexport interface CycleB { ref?: Combined }\n`,
      'utf8'
    );
    // Indirect runtime consumer (depth 2 from base.ts through runtimeMid.ts)
    fs.writeFileSync(
      path.join(ws, 'engine/core/topEntry.ts'),
      `import { run } from './runtimeMid.ts';\nexport const main = () => run({ id: 'x' });\n`,
      'utf8'
    );
    // Runtime cycle: topEntry <-> runtimeLoop
    fs.writeFileSync(
      path.join(ws, 'engine/core/runtimeLoop.ts'),
      `import { main } from './topEntry.ts';\nexport const ping = () => Boolean(main);\n`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(ws, 'engine/__tests__/topEntry.test.ts'),
      `import { main } from '../core/topEntry.ts';\nvoid main;\n`,
      'utf8'
    );

    const indexer = new ProjectIndexer(ws);

    const baseDeps = indexer.getFileDependencies('engine/types/base.ts', { maxDepth: 5 });
    assert.deepEqual(baseDeps.importedByRuntime, ['engine/core/runtimeMid.ts']);
    assert.deepEqual(baseDeps.importedByTypeOnly, ['engine/selfdev/typeOnlyConsumer.ts']);

    // Depth 2+ transitive impact separates runtime chains from type-only chains
    assert.ok(baseDeps.transitive.runtimeImportedBy.includes('engine/core/topEntry.ts'));
    assert.ok(baseDeps.transitive.runtimeImportedBy.includes('engine/core/runtimeLoop.ts'));
    assert.ok(baseDeps.transitive.runtimeImportedBy.includes('engine/__tests__/topEntry.test.ts'));
    assert.ok(baseDeps.transitive.typeOnlyOnlyImportedBy.includes('engine/selfdev/cycleB.ts'));
    assert.equal(baseDeps.transitive.impactSummary.directRuntimeDependentsCount, 1);
    assert.equal(baseDeps.transitive.impactSummary.directTypeOnlyDependentsCount, 1);
    assert.equal(baseDeps.transitive.impactSummary.indirectRuntimeDependentsCount, 3);
    assert.equal(baseDeps.transitive.impactSummary.indirectTypeOnlyOnlyDependentsCount, 1);
    assert.deepEqual(baseDeps.transitive.impactSummary.affectedTestFiles, [
      'engine/__tests__/topEntry.test.ts',
    ]);

    // Verify commented-out import is ignored
    const midDeps = indexer.getFileDependencies('engine/core/runtimeMid.ts');
    assert.equal(midDeps.rawImports.includes('./nonexistent.ts'), false);
    assert.deepEqual(midDeps.runtimeImports, ['engine/types/base.ts']);
    assert.deepEqual(midDeps.typeOnlyImports, []);

    // Verify mutual type-only cycle detected without infinite loop
    const consumerDeps = indexer.getFileDependencies('engine/selfdev/typeOnlyConsumer.ts', {
      maxDepth: 5,
    });
    assert.deepEqual(consumerDeps.typeOnlyImports, [
      'engine/selfdev/cycleB.ts',
      'engine/types/base.ts',
    ]);
    assert.deepEqual(consumerDeps.runtimeImports, []);
    assert.equal(consumerDeps.directCycles.length, 1);
    assert.equal(consumerDeps.directCycles[0]?.path, 'engine/selfdev/cycleB.ts');
    assert.equal(consumerDeps.directCycles[0]?.outgoingKind, 'type_only');
    assert.equal(consumerDeps.directCycles[0]?.incomingKind, 'type_only');
    assert.ok(consumerDeps.transitive.cyclesDetected.length >= 1);
  });
});

describe('Pre-7C Final Fix — JSON Action Protocol & ACTION_VALIDATION_FAILED', () => {
  const sampleTools = [
    {
      name: 'read_workspace_file',
      descriptionAr: 'قراءة ملف',
      descriptionEn: 'Read file',
      riskTier: 'read' as const,
      inputSchema: {
        type: 'object' as const,
        required: ['path'],
        properties: {
          path: { type: 'string' as const, minLength: 1 },
          startLine: { type: 'number' as const, minimum: 1 },
          endLine: { type: 'number' as const, minimum: 1 },
        },
        additionalProperties: false,
      },
    },
  ];

  it('parses long multi-paragraph Arabic final answers with nested code fences, braces, and raw newlines', () => {
    const rawNested =
      '```json\n' +
      '{\n' +
      '  "type": "final",\n' +
      '  "thought": "تحليل معماري طويل",\n' +
      '  "answer": "الفقرة الأولى: شرح بنية DROE مع مثال كائن { ok: true }.\n\n' +
      'الفقرة الثانية:\n```ts\nexport function demo() { return { status: \'ok\' }; }\n```\n\n' +
      'الفقرة الثالثة: توصيات الأمان وعدم كشف الأسرار واختبارات التحقق."\n' +
      '}\n' +
      '```';

    const parsed = parseAndValidateAgentAction(rawNested, sampleTools);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.action.type, 'final');
    if (parsed.action.type === 'final') {
      assert.match(parsed.action.answer, /الفقرة الأولى/);
      assert.match(parsed.action.answer, /export function demo/);
      assert.match(parsed.action.answer, /الفقرة الثالثة/);
    }

    // Also accepts valid JSON with UTF-8 BOM
    const withBom = '\uFEFF{"type":"final","answer":"رد صالح مع BOM"}';
    const bomParsed = parseAndValidateAgentAction(withBom, sampleTools);
    assert.equal(bomParsed.ok, true);
  });

  it('extracts valid JSON from surrounding prose even when prose contains small {example} braces', () => {
    const withProse =
      'إليك التحليل بصيغة {json} كما طلبت:\n' +
      '{"type":"final","thought":"ملخص","answer":"النتيجة المستخرجة بدقة من داخل النص المحيط."}\n' +
      'أتمنى أن يكون واضحاً.';
    const parsed = parseAndValidateAgentAction(withProse, sampleTools);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.action.type, 'final');
    if (parsed.action.type === 'final') {
      assert.equal(parsed.action.answer, 'النتيجة المستخرجة بدقة من داخل النص المحيط.');
    }
  });

  it('strictly rejects incomplete/truncated JSON and never treats it as prose fallback', async () => {
    const truncated =
      '```json\n{"type":"final","thought":"مبتور","answer":"هذه إجابة عربية طويلة انقطعت قبل إغلاق';

    const extracted = extractJsonPayload(truncated);
    assert.equal(extracted.ok, false);
    if (!extracted.ok) {
      assert.equal(extracted.incomplete, true);
    }

    // Include unconfigured sibling providers to prove they NEVER mask ACTION_VALIDATION_FAILED
    const unconfiguredOpenWeight: ModelProvider = {
      id: 'open-weight',
      providerType: 'open-weight',
      displayName: 'Unconfigured OW',
      isAvailable: () => false,
      listModels: () => [],
      async *generateStream() {
        throw new Error('Should not be called');
      },
    };
    const badGemini = new ControlledProvider({
      id: 'gemini',
      modelId: 'gemini-test',
      responder: () => truncated,
    });

    const adapter = new AgentModelAdapter({
      providers: [unconfiguredOpenWeight, badGemini],
      config: { providerId: 'gemini', fallbackProviderIds: ['open-weight'] },
      env: {},
    });

    const res = await adapter.runActionTurn({
      messages: [{ role: 'user', content: 'اشرح البنية' }],
      tools: sampleTools,
    });
    assert.equal(res.ok, false);
    if (res.ok) return;
    assert.equal(res.code, 'ACTION_VALIDATION_FAILED');
    assert.ok(res.validationErrors && res.validationErrors.length > 0);
    assert.match(res.messageAr, /JSON Action Protocol/);
    assert.equal(adapter.getStatus().activeProviderHealth?.state, 'healthy');
  });

  it('accepts flat-args tool_call ONLY for declared schema keys and rejects unauthorized tools or unknown args while redacting secrets', async () => {
    // Valid flat-args envelope matching Gemini's observed format
    const validFlat = parseAndValidateAgentAction(
      '{"type":"tool_call","thought":"قراءة","tool":"read_workspace_file","path":"engine/selfdev/selfDevRouter.ts","startLine":1,"endLine":40}',
      sampleTools
    );
    assert.equal(validFlat.ok, true);
    if (validFlat.ok && validFlat.action.type === 'tool_call') {
      assert.deepEqual(validFlat.action.args, {
        path: 'engine/selfdev/selfDevRouter.ts',
        startLine: 1,
        endLine: 40,
      });
    }

    // Reject flat-args with unexpected extra property
    const extraFlat = parseAndValidateAgentAction(
      '{"type":"tool_call","tool":"read_workspace_file","path":"package.json","writeFile":true}',
      sampleTools
    );
    assert.equal(extraFlat.ok, false);

    // Reject unauthorized tool and verify secret redaction inside validationErrors
    const unauthProvider = new ControlledProvider({
      id: 'gemini',
      modelId: 'gemini-test',
      responder: () =>
        '{"type":"tool_call","tool":"exec_sk-1234567890abcdefghijklmnop","args":{}}',
    });
    const adapter = new AgentModelAdapter({
      providers: [unauthProvider],
      config: { providerId: 'gemini' },
      env: {},
    });
    const res = await adapter.runActionTurn({
      messages: [{ role: 'user', content: 'نفّذ أمراً' }],
      tools: sampleTools,
    });
    assert.equal(res.ok, false);
    if (res.ok) return;
    assert.equal(res.code, 'ACTION_VALIDATION_FAILED');
    assert.equal(JSON.stringify(res).includes('sk-1234567890abcdefghijklmnop'), false);
  });

  it('recovers from one formatting error, runs tool_call -> final, and enforces maxIterations cleanly', async () => {
    const ws = makeTempDir('droe-proto-ws-');
    fs.writeFileSync(path.join(ws, 'sample.ts'), 'export const value = 42;\n', 'utf8');
    const dataDir = makeTempDir('droe-proto-data-');
    const indexer = new ProjectIndexer(ws);

    // 1. Recover after one malformed JSON attempt, execute tool_call, then return final
    let calls = 0;
    const recoveringProvider = new ControlledProvider({
      id: 'gemini',
      modelId: 'gemini-test',
      responder: () => {
        calls += 1;
        if (calls === 1) return '{"type":"tool_call","tool":"read_workspace_file"'; // malformed first try
        if (calls === 2) {
          return '{"type":"tool_call","thought":"قراءة sample.ts","tool":"read_workspace_file","path":"sample.ts","startLine":1,"endLine":10}';
        }
        return '{"type":"final","thought":"تم","answer":"القيمة الموجودة في sample.ts هي 42."}';
      },
    });
    const agent = new AgentCore({
      adapter: new AgentModelAdapter({
        providers: [recoveringProvider],
        config: { providerId: 'gemini' },
        env: {},
      }),
      memory: new DevMemoryStore(dataDir),
      tools: createBatch7BReadOnlyTools({ projectRoot: ws, indexer }),
      maxIterations: 4,
    });

    const okRun = await agent.runTurn({ message: 'اقرأ sample.ts' });
    assert.equal(okRun.ok, true);
    assert.equal(okRun.finishReason, 'completed');
    assert.equal(okRun.toolCallsExecuted, 1);
    assert.match(okRun.answer, /42/);

    // 2. Respect maxIterations cleanly when model keeps requesting distinct tools
    let loopIdx = 0;
    const loopingProvider = new ControlledProvider({
      id: 'gemini',
      modelId: 'gemini-test',
      responder: () => {
        loopIdx += 1;
        return JSON.stringify({
          type: 'tool_call',
          thought: `خطوة ${loopIdx}`,
          tool: 'read_workspace_file',
          args: { path: 'sample.ts', startLine: 1, endLine: loopIdx },
        });
      },
    });
    const cappedAgent = new AgentCore({
      adapter: new AgentModelAdapter({
        providers: [loopingProvider],
        config: { providerId: 'gemini' },
        env: {},
      }),
      memory: new DevMemoryStore(makeTempDir('droe-proto-cap-')),
      tools: createBatch7BReadOnlyTools({ projectRoot: ws, indexer }),
      maxIterations: 2,
    });

    const capRun = await cappedAgent.runTurn({ message: 'استمر بالقراءة' });
    assert.equal(capRun.ok, true);
    assert.equal(capRun.finishReason, 'max_iterations');
    assert.equal(capRun.iterations, 2);
    assert.equal(capRun.toolCallsExecuted, 2);
  });
});

