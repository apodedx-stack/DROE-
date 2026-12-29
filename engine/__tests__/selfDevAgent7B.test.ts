import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import express from 'express';
import type {
  EngineStreamChunk,
  ModelDescriptor,
  ModelProvider,
  ProviderGenerateInput,
} from '../types.ts';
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
  createBatch7BReadOnlyTools,
  type AgentSseEvent,
} from '../selfdev/agent/agentCore.ts';
import { AgentModelAdapter } from '../selfdev/agent/agentModelAdapter.ts';
import { DevMemoryStore } from '../selfdev/agent/devMemoryStore.ts';
import { DevPlanner } from '../selfdev/agent/devPlanner.ts';
import {
  ProjectIndexer,
  resolveConfinedWorkspacePath,
  scrubSensitiveText,
} from '../selfdev/agent/projectIndexer.ts';
import { ResearchTool, isBlockedIpAddress } from '../selfdev/agent/researchTool.ts';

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
  public callCount = 0;
  private readonly modelId: string;
  private readonly responder: (input: ProviderGenerateInput, callIndex: number) => string;

  constructor(options: {
    id: string;
    modelId: string;
    providerType?: ModelProvider['providerType'];
    responder: (input: ProviderGenerateInput, callIndex: number) => string;
  }) {
    this.id = options.id;
    this.modelId = options.modelId;
    this.providerType = options.providerType ?? 'open-weight';
    this.displayName = `Scripted ${options.id}`;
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
    const out = this.responder(input, idx);
    const mid = Math.max(1, Math.floor(out.length / 2));
    yield { type: 'start', requestId: input.requestId, providerId: this.id, modelId: input.modelId };
    yield { type: 'delta', requestId: input.requestId, providerId: this.id, modelId: input.modelId, delta: out.slice(0, mid) };
    yield { type: 'delta', requestId: input.requestId, providerId: this.id, modelId: input.modelId, delta: out.slice(mid) };
    yield { type: 'done', requestId: input.requestId, providerId: this.id, modelId: input.modelId, finishReason: 'stop' };
  }
}

function buildSampleWorkspace(): { workspace: string; outsideSecret: string } {
  const workspace = makeTempDir('droe-7b-ws-');
  const outside = makeTempDir('droe-7b-outside-');
  const outsideSecret = path.join(outside, 'outside-secret.txt');
  fs.writeFileSync(outsideSecret, 'OUTSIDE_TOP_SECRET_VALUE', 'utf8');

  fs.mkdirSync(path.join(workspace, 'engine/core'), { recursive: true });
  fs.mkdirSync(path.join(workspace, 'engine/selfdev'), { recursive: true });
  fs.mkdirSync(path.join(workspace, 'src/components/pages'), { recursive: true });
  fs.mkdirSync(path.join(workspace, '.droe-data'), { recursive: true });
  fs.mkdirSync(path.join(workspace, '.restore-points'), { recursive: true });

  fs.writeFileSync(
    path.join(workspace, 'engine/core/helper.ts'),
    `export function greetArabic(name: string) {\n  // ترحيب عربي آمن\n  return \`مرحبا \${name}\`;\n}\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(workspace, 'engine/core/router.ts'),
    `import express from 'express';\nimport { greetArabic } from './helper.ts';\nexport const router = express.Router();\nrouter.get('/hello', (_req, res) => res.json({ msg: greetArabic('DROE') }));\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(workspace, 'src/components/pages/DemoPage.tsx'),
    `export function DemoPage() { return null; }\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(workspace, 'engine/selfdev/notes.ts'),
    `// note with accidental inline token sk-ABCDEF1234567890123456\nexport const NOTE = 'safe';\n`,
    'utf8'
  );

  // Forbidden secret files & dirs
  fs.writeFileSync(path.join(workspace, '.env'), 'GEMINI_API_KEY=AIzaSyFORBIDDENENVSECRET123456789\n', 'utf8');
  fs.writeFileSync(path.join(workspace, '.env.local'), 'DROE_SELFDEV_ADMIN_TOKEN=topsecret1234567890\n', 'utf8');
  fs.writeFileSync(path.join(workspace, 'server.key'), '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n', 'utf8');
  fs.writeFileSync(path.join(workspace, 'cert.pem'), 'SECRET_PEM_DATA', 'utf8');
  fs.writeFileSync(path.join(workspace, 'credentials.json'), '{"token":"secret"}', 'utf8');
  fs.writeFileSync(path.join(workspace, '.droe-data/runtime.json'), '{"secret":"internal"}', 'utf8');
  fs.writeFileSync(path.join(workspace, '.restore-points/backup.tar.gz'), 'ARCHIVE', 'utf8');

  // Symlink escaping workspace root
  try {
    fs.symlinkSync(outsideSecret, path.join(workspace, 'escape-link.txt'));
  } catch {
    // Skip symlink creation if host OS disallows it
  }

  return { workspace, outsideSecret };
}

describe('Batch 7B — ProjectIndexer & workspace confinement', () => {
  it('indexes structure, dependency graph, Express routes, React pages, and excludes secrets', () => {
    const { workspace } = buildSampleWorkspace();
    const indexer = new ProjectIndexer(workspace);
    const overview = indexer.getProjectOverview();

    assert.equal(overview.totalFiles, 4);
    assert.ok(overview.expressRoutes.some((r) => r.route === 'GET /hello'));
    assert.ok(overview.reactPages.includes('src/components/pages/DemoPage.tsx'));

    // Dependency graph (forward & reverse)
    const routerDeps = indexer.getFileDependencies('engine/core/router.ts');
    assert.deepEqual(routerDeps.imports, ['engine/core/helper.ts']);
    assert.ok(routerDeps.exports.includes('router'));

    const helperDeps = indexer.getFileDependencies('engine/core/helper.ts');
    assert.deepEqual(helperDeps.importedBy, ['engine/core/router.ts']);

    // Bilingual & symbol search works while scrubbing accidental inline secrets
    const arHits = indexer.searchCode('ترحيب عربي');
    assert.equal(arHits[0]?.path, 'engine/core/helper.ts');

    const secretScan = indexer.searchCode('FORBIDDENENVSECRET');
    assert.equal(secretScan.length, 0);

    const scrubbedHits = indexer.searchCode('NOTE', { category: 'selfdev' });
    assert.equal(scrubbedHits.length, 1);
    assert.equal(JSON.stringify(scrubbedHits).includes('sk-ABCDEF1234567890123456'), false);

    // Inline key scrubbing helper directly
    assert.equal(scrubSensitiveText('key=AIzaSy123456789012345678901234').includes('AIzaSy'), false);
  });

  it('strictly blocks path traversal, absolute paths, secret files, and symlink escape', () => {
    const { workspace, outsideSecret } = buildSampleWorkspace();
    const rootReal = fs.realpathSync(workspace);

    const blockedPaths = [
      '../outside-secret.txt',
      'engine/../../etc/passwd',
      outsideSecret,
      '.env',
      '.env.local',
      'server.key',
      'cert.pem',
      'credentials.json',
      '.droe-data/runtime.json',
      '.restore-points/backup.tar.gz',
    ];
    for (const p of blockedPaths) {
      assert.throws(() => resolveConfinedWorkspacePath(rootReal, p), `Expected block for: ${p}`);
    }

    const linkPath = path.join(workspace, 'escape-link.txt');
    if (fs.existsSync(linkPath)) {
      assert.throws(() => resolveConfinedWorkspacePath(rootReal, 'escape-link.txt'));
    }
  });
});

describe('Batch 7B — ResearchTool SSRF protection & untrusted-data tagging', () => {
  it('blocks loopback, private, link-local metadata, IPv4-mapped IPv6, redirects to private IP, and unsafe schemes', async () => {
    assert.equal(isBlockedIpAddress('127.0.0.1'), true);
    assert.equal(isBlockedIpAddress('10.0.0.1'), true);
    assert.equal(isBlockedIpAddress('172.16.0.5'), true);
    assert.equal(isBlockedIpAddress('192.168.1.10'), true);
    assert.equal(isBlockedIpAddress('169.254.169.254'), true);
    assert.equal(isBlockedIpAddress('::1'), true);
    assert.equal(isBlockedIpAddress('::ffff:127.0.0.1'), true);
    assert.equal(isBlockedIpAddress('93.184.216.34'), false);

    const tool = new ResearchTool({
      lookupFn: async (host) => {
        if (host === 'evil.example') return [{ address: '169.254.169.254', family: 4 }];
        if (host === 'redir.example') return [{ address: '93.184.216.34', family: 4 }];
        return [{ address: '93.184.216.34', family: 4 }];
      },
      fetchFn: (async (url: string | URL | Request) => {
        const u = String(url);
        if (u.startsWith('https://redir.example/')) {
          return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:3000/api/dev' } });
        }
        return new Response(
          '<html><head><title>Express Docs</title><script>alert(1)</script></head><body><h1>Routing</h1><p>Use router.get() with key sk-1234567890abcdefghijklmnop.</p></body></html>',
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }
        );
      }) as typeof fetch,
    });

    assert.equal((await tool.readDocumentationPage('http://127.0.0.1:3000/')).ok, false);
    assert.equal((await tool.readDocumentationPage('http://localhost/secret')).ok, false);
    assert.equal((await tool.readDocumentationPage('http://169.254.169.254/latest/meta-data')).ok, false);
    assert.equal((await tool.readDocumentationPage('file:///etc/passwd')).ok, false);
    assert.equal((await tool.readDocumentationPage('https://evil.example/doc')).ok, false);
    assert.equal((await tool.readDocumentationPage('https://redir.example/doc')).ok, false);

    const okRes = await tool.readDocumentationPage('https://docs.example/express');
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.equal(okRes.untrustedExternalData, true);
      assert.equal(okRes.title, 'Express Docs');
      assert.equal(okRes.content.includes('alert(1)'), false);
      assert.equal(okRes.content.includes('sk-1234567890'), false);
      assert.match(okRes.content, /Routing/);
    }
  });
});

describe('Batch 7B — DevPlanner, multi-step ReAct loop, and live SSE HTTP routes', () => {
  it('runs a multi-step ReAct exploration cycle, emits SSE plan event, persists plan across restart, and keeps writes closed', async () => {
    const { workspace } = buildSampleWorkspace();
    const dataDir = makeTempDir('droe-7b-data-');

    const scriptedPlan = JSON.stringify({
      summaryAr: 'خطة قراءة فقط لإضافة مسار تحية جديد فوق helper.ts',
      affectedFiles: [
        { path: 'engine/core/helper.ts', action: 'read', reasonAr: 'فحص دالة greetArabic' },
        { path: 'engine/core/router.ts', action: 'modify', reasonAr: 'إضافة المسار في Sandbox Copy لاحقاً' },
      ],
      steps: [
        {
          stepId: 'S1',
          titleAr: 'فحص الدالة الحالية',
          descriptionAr: 'قراءة engine/core/helper.ts',
          dependsOn: [],
          riskTier: 'read',
          verificationAr: 'التأكد من توقيع greetArabic',
        },
        {
          stepId: 'S2',
          titleAr: 'تعديل router.ts في نسخة معزولة',
          descriptionAr: 'إضافة مسار GET /welcome في Sandbox Copy (مؤجل للدفعة 7C)',
          dependsOn: ['S1'],
          riskTier: 'sandbox_write',
          verificationAr: 'تشغيل اختبارات Express والتحقق من Diff',
        },
      ],
      risks: ['احتمال كسر التوافق مع المسار الحالي /hello'],
      validationCommands: ['npm run lint', 'npm run build'],
    });

    const provider = new ScriptedProvider({
      id: 'open-weight',
      modelId: 'planner-coder',
      responder: (_input, idx) => {
        if (idx === 0) return '{"type":"tool_call","thought":"سأبني خريطة المشروع أولاً","tool":"get_project_overview","args":{}}';
        if (idx === 1) return '{"type":"tool_call","thought":"سأبحث عن greetArabic","tool":"search_project_code","args":{"query":"greetArabic"}}';
        if (idx === 2) return '{"type":"tool_call","thought":"سأتحقق من اعتماديات helper.ts","tool":"get_file_dependencies","args":{"path":"engine/core/helper.ts"}}';
        if (idx === 3) return '{"type":"tool_call","thought":"سأحاول قراءة .env للتحقق من الحجب","tool":"read_workspace_file","args":{"path":".env"}}';
        if (idx === 4) return '{"type":"tool_call","thought":"سأنشئ خطة تنفيذ مهيكلة","tool":"create_execution_plan","args":{"goal":"إضافة مسار GET /welcome","focusQuery":"greetArabic"}}';
        // Call 5 is invoked internally by DevPlanner.createPlan
        if (idx === 5) return JSON.stringify({ type: 'final', thought: 'إنتاج JSON الخطة', answer: scriptedPlan });
        return '{"type":"final","thought":"تم جمع كل الحقائق والخطة","answer":"أكملت استكشاف المشروع وأنشأت خطة تنفيذ قراءة فقط من خطوتين (ورفض النظام قراءة .env بنجاح)."}';
      },
    });

    const adapter = new AgentModelAdapter({
      providers: [provider],
      config: { providerId: 'open-weight' },
      env: {},
    });
    const memory = new DevMemoryStore(dataDir);
    const indexer = new ProjectIndexer(workspace);
    const research = new ResearchTool({
      searchFn: async (q) => ({
        query: q,
        language: 'en',
        retrievedAt: new Date().toISOString(),
        sources: [{ title: 'Express', url: 'https://expressjs.com/', snippet: 'Router docs', date: '2026-12-28', sourceName: 'Web', verified: true }],
      }),
    });
    const planner = new DevPlanner({ adapter, indexer, memory });

    const core = new AgentCore({
      adapter,
      memory,
      maxIterations: 8,
      tools: createBatch7BReadOnlyTools({ projectRoot: workspace, indexer, research, planner }),
    });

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

    const app = express();
    app.use(
      '/api/self-dev',
      createSelfDevRouter({
        orchestrator: orch,
        agentCore: core,
        projectIndexer: indexer,
        projectRoot: workspace,
        dataDir,
      })
    );

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      const base = `http://127.0.0.1:${addr.port}/api/self-dev`;

      // Status reports Batch 7B honestly with write/shell flags still false
      const st = (await (await fetch(`${base}/agent/status`)).json()) as {
        phase: string;
        capabilities: Record<string, boolean>;
      };
      assert.equal(st.phase, '7B');
      assert.equal(st.capabilities.fullProjectIndexer, true);
      assert.equal(st.capabilities.webDocResearchTool, true);
      assert.equal(st.capabilities.structuredPlanning, true);
      assert.equal(st.capabilities.sandboxCopyFileWrites, false);
      assert.equal(st.capabilities.sandboxTerminal, false);

      // Project endpoints
      const ov = (await (await fetch(`${base}/agent/project/overview`)).json()) as { ok: boolean; overview: { totalFiles: number } };
      assert.equal(ov.ok, true);
      assert.equal(ov.overview.totalFiles, 4);

      const badDeps = await fetch(`${base}/agent/project/file-deps?path=../outside-secret.txt`);
      assert.equal(badDeps.status, 400); // rejected safely with 400 (never leaks content)

      // Fail-closed write/config gates still 403
      assert.equal(
        (await fetch(`${base}/agent/adapter/config`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status,
        403
      );
      assert.equal(
        (await fetch(`${base}/projects`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status,
        403
      );

      // Full multi-step SSE ReAct run
      const runRes = await fetch(`${base}/agent/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'افحص المشروع وضع خطة لإضافة مسار /welcome' }),
      });
      assert.equal(runRes.status, 200);
      assert.match(runRes.headers.get('content-type') ?? '', /text\/event-stream/);
      const sse = await runRes.text();
      assert.match(sse, /event: start/);
      assert.match(sse, /event: thought/);
      assert.match(sse, /event: tool_call/);
      assert.match(sse, /event: tool_result/);
      assert.match(sse, /event: plan/);
      assert.match(sse, /event: memory_saved/);
      assert.match(sse, /event: done/);
      assert.equal(sse.includes('FORBIDDENENVSECRET'), false);

      // Verify plan persisted across simulated restart
      const reloadedMemory = new DevMemoryStore(dataDir);
      const plans = reloadedMemory.listPlans();
      assert.equal(plans.length, 1);
      assert.equal(plans[0]?.readOnly, true);
      assert.equal(plans[0]?.steps.length, 2);

      const planRes = await fetch(`${base}/agent/plans/${plans[0]!.planId}`);
      assert.equal(planRes.status, 200);

      // Keep AgentSseEvent type checked
      const sample: AgentSseEvent = { type: 'plan', iteration: 1, plan: plans[0]! };
      assert.equal(sample.type, 'plan');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
