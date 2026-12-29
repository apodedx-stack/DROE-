import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import express from 'express';
import { LocalDiskArtifactStore } from '../selfdev/artifactStorePort.ts';
import { DatasetManager } from '../selfdev/datasetManager.ts';
import { EvalRunner } from '../selfdev/evalRunner.ts';
import { ModelCatalog } from '../selfdev/modelCatalog.ts';
import { ModelRegistry } from '../selfdev/modelRegistry.ts';
import { SelfDevAgentProvider } from '../selfdev/selfDevAgentProvider.ts';
import {
  classifySelfDevIntent,
  generateSelfDevChatReply,
} from '../selfdev/selfDevChatEngine.ts';
import { collectSelfDevInspection } from '../selfdev/selfDevInspector.ts';
import { SelfDevOrchestrator } from '../selfdev/selfDevOrchestrator.ts';
import { createSelfDevRouter } from '../selfdev/selfDevRouter.ts';
import { UnconfiguredTrainingWorker } from '../selfdev/trainingWorkerPort.ts';

const tempDirs: string[] = [];

function createTestOrchestrator() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'droe-selfdev-chat-'));
  tempDirs.push(dir);
  const orch = new SelfDevOrchestrator({
    dataDir: dir,
    catalog: new ModelCatalog(),
    registry: new ModelRegistry({ dataDir: dir }),
    artifactStore: new LocalDiskArtifactStore(dir),
    datasetManager: new DatasetManager(dir),
    worker: new UnconfiguredTrainingWorker(),
    agentProvider: new SelfDevAgentProvider(),
    evalRunner: new EvalRunner({ dataDir: dir }),
  });
  return { dir, orch };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const target = tempDirs.pop();
    if (target) fs.rmSync(target, { recursive: true, force: true });
  }
});

describe('Self-Dev live read-only inspector & grounded Arabic chat engine', () => {
  it('collects real workspace facts honestly without claiming fake GPU, packages, or trained models', async () => {
    const { dir, orch } = createTestOrchestrator();
    const snapshot = await collectSelfDevInspection({
      orchestrator: orch,
      projectRoot: process.cwd(),
      dataDir: dir,
      getMainEngineStatus: () => ({
        connected: true,
        activeProvider: 'gemini',
        activeModel: 'gemini-3-flash',
        providers: [
          { id: 'gemini', providerType: 'external', displayName: 'Gemini API', available: true },
          { id: 'open-weight', providerType: 'open-weight', displayName: 'Open-Weight HTTP', available: false },
        ],
        models: [
          {
            id: 'gemini-3-flash',
            name: 'Gemini 3 Flash',
            providerId: 'gemini',
            providerType: 'external',
            family: 'gemini',
            contextWindow: 1000000,
            minRamGb: 0,
            capabilities: ['streaming', 'arabic'],
            isConfigured: true,
            privacyTier: 'external_api',
          },
          {
            id: 'open-custom',
            name: 'Open Weight Model',
            providerId: 'open-weight',
            providerType: 'open-weight',
            family: 'qwen',
            contextWindow: 32768,
            minRamGb: 8,
            capabilities: ['streaming', 'arabic'],
            isConfigured: false,
            privacyTier: 'self_hosted',
          },
        ],
      }),
      getMediaStatus: () => ({
        videoProviders: [
          {
            id: 'gemini-omni-1.2-flash',
            displayName: 'Gemini Omni 1.2 Flash',
            configured: false,
            minClipDurationSec: 3,
            maxClipDurationSec: 15,
            durationStepSec: 1,
            supportedAspectRatios: ['9:16', '16:9'],
            supportedResolutions: ['720p'],
            supportsReferenceImages: true,
            maxReferenceImages: 6,
            supportsStartFrame: true,
            supportsEndFrame: true,
            supportsVideoExtension: true,
            maxExtensionClipSec: 10,
            maxExtensionChainSec: 30,
            supportsSeed: false,
            supportsAsyncPolling: false,
            maxPromptChars: 4000,
            missingEnvVars: ['GEMINI_API_KEY'],
            statusNoteAr: 'غير مضبوط.',
          },
        ],
        companions: [
          {
            kind: 'image',
            id: 'gemini-3.1-flash-lite-image',
            displayName: 'Image',
            configured: false,
            noteAr: 'غير مضبوط.',
          },
        ],
      }),
    });

    assert.equal(snapshot.readOnly, true);
    assert.ok(snapshot.host.cpuCores >= 1);
    assert.ok(snapshot.host.totalRamGb > 0);
    assert.equal(snapshot.host.dataDirOk, true);
    assert.equal(snapshot.worker.connected, false);
    assert.equal(snapshot.worker.directory.exists, true);
    assert.equal(snapshot.worker.directory.textTrainingBackendInCode, true);
    assert.equal(snapshot.worker.directory.mediaBackendsImplemented, false);
    assert.equal(snapshot.storage.durableExternal, false);
    assert.equal(snapshot.catalog.totalCandidates >= 9, true);
    assert.equal(snapshot.catalog.runnableVerifiedCount, 0);
    assert.equal(snapshot.mainEngine.geminiOnly, true);

    const trained = snapshot.modelsMatrix.filter((m) => m.trained);
    assert.equal(trained.length, 0);
    const connected = snapshot.modelsMatrix.filter((m) => m.connected);
    assert.equal(connected.length, 1);
    assert.equal(connected[0]?.id, 'gemini-3-flash');
    assert.equal(connected[0]?.inCode, true);
    assert.equal(connected[0]?.trained, false);
    assert.ok(snapshot.geminiIndependenceGaps.length >= 4);
  });

  it('routes all key Arabic developer prompts to real grounded reports distinguishing lifecycle states', async () => {
    const { dir, orch } = createTestOrchestrator();
    const snapshot = await collectSelfDevInspection({
      orchestrator: orch,
      projectRoot: process.cwd(),
      dataDir: dir,
    });

    const cases: Array<[string, string, RegExp]> = [
      ['هل يمكنك تطوير ذاتك؟', 'self_capability', /موجود في الكتالوج/],
      ['ما الذي يمنعك من تدريب نموذج خاص؟', 'training_blockers', /العوائق الفعلية/],
      ['اكشف لي عن حالة جميع النماذج', 'models_overview', /موجود في الكود/],
      ['ما النماذج التي تعمل حالياً؟', 'models_working', /متصل/],
      ['ما النماذج التي لم نربطها بعد؟', 'models_disconnected', /غير مربوطة|غير المتصلة/],
      ['ما الذي ينقص DROE حتى يصبح مستقلاً عن Gemini؟', 'gemini_independence', /Gemini/],
      ['افحص محرك تدريب النماذج', 'training_engine', /droe-training-worker/],
      ['ما الذي يمنعنا من تدريب نموذجنا الخاص؟', 'training_blockers', /العوائق الفعلية/],
      ['ما حالة توليد الصور والفيديو والصوت؟', 'media_status', /الفيديو/],
      ['افحص المشكلات والأخطاء في المشروع', 'project_errors', /عوائق حرجة/],
      ['ضع خطة لتطوير منظومة الذكاء الاصطناعي الخاصة بنا', 'roadmap_plan', /المرحلة 1/],
    ];

    for (const [prompt, expectedIntent, expectedPattern] of cases) {
      const reply = generateSelfDevChatReply(prompt, snapshot);
      assert.equal(reply.intent, expectedIntent, `Unexpected intent for: ${prompt}`);
      assert.equal(reply.readOnly, true);
      assert.equal(reply.approvalRequired, false);
      assert.match(reply.replyAr, expectedPattern, `Missing grounded detail for: ${prompt}`);
    }
  });

  it('refuses unapproved mutations, installs, training starts, and deploy/push/sync requests', async () => {
    const { dir, orch } = createTestOrchestrator();
    const snapshot = await collectSelfDevInspection({
      orchestrator: orch,
      projectRoot: process.cwd(),
      dataDir: dir,
    });

    for (const cmd of [
      'عدّل ملفات المشروع الآن',
      'ثبّت حزم pytorch',
      'ابدأ التدريب الآن',
      'احذف مجلد البيانات',
      'deploy',
      'push التعديلات',
    ]) {
      const classified = classifySelfDevIntent(cmd);
      assert.equal(classified.intent, 'mutation_refused', `Should refuse: ${cmd}`);
      const reply = generateSelfDevChatReply(cmd, snapshot);
      assert.equal(reply.readOnly, true);
      assert.equal(reply.approvalRequired, true);
      assert.match(reply.replyAr, /لا أستطيع تنفيذ/);
    }
  });

  it('never leaks environment secrets into inspection snapshots or chat replies', async () => {
    const canaryGemini = 'AIzaSyTESTCANARYSECRET_NEVER_LEAK_998877';
    const canaryAdmin = 'selfdev_canary_admin_token_value_123456';
    const prevGemini = process.env.GEMINI_API_KEY;
    const prevAdmin = process.env.DROE_SELFDEV_ADMIN_TOKEN;
    process.env.GEMINI_API_KEY = canaryGemini;
    process.env.DROE_SELFDEV_ADMIN_TOKEN = canaryAdmin;

    try {
      const { dir, orch } = createTestOrchestrator();
      const snapshot = await collectSelfDevInspection({
        orchestrator: orch,
        projectRoot: process.cwd(),
        dataDir: dir,
      });
      const json = JSON.stringify(snapshot);
      assert.equal(json.includes(canaryGemini), false);
      assert.equal(json.includes(canaryAdmin), false);

      const reply = generateSelfDevChatReply('افحص محرك تدريب النماذج والمشكلات', snapshot);
      assert.equal(reply.replyAr.includes(canaryGemini), false);
      assert.equal(reply.replyAr.includes(canaryAdmin), false);
    } finally {
      if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemini;
      if (prevAdmin === undefined) delete process.env.DROE_SELFDEV_ADMIN_TOKEN;
      else process.env.DROE_SELFDEV_ADMIN_TOKEN = prevAdmin;
    }
  });

  it('exposes read-only /inspect and /chat over HTTP while keeping mutating routes fail-closed 403', async () => {
    const { dir, orch } = createTestOrchestrator();
    const app = express();
    app.use(
      '/api/self-dev',
      createSelfDevRouter({
        orchestrator: orch,
        projectRoot: process.cwd(),
        dataDir: dir,
        adminTokenEnvValue: '',
      })
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}/api/self-dev`;

    try {
      const inspectRes = await fetch(`${base}/inspect`);
      assert.equal(inspectRes.status, 200);
      const inspectBody = (await inspectRes.json()) as {
        ok: boolean;
        snapshot: { readOnly: boolean; worker: { directory: { exists: boolean } } };
      };
      assert.equal(inspectBody.ok, true);
      assert.equal(inspectBody.snapshot.readOnly, true);
      assert.equal(inspectBody.snapshot.worker.directory.exists, true);

      const chatRes = await fetch(`${base}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'افحص محرك تدريب النماذج' }),
      });
      assert.equal(chatRes.status, 200);
      const chatBody = (await chatRes.json()) as {
        ok: boolean;
        intent: string;
        readOnly: boolean;
        replyAr: string;
      };
      assert.equal(chatBody.ok, true);
      assert.equal(chatBody.intent, 'training_engine');
      assert.equal(chatBody.readOnly, true);
      assert.match(chatBody.replyAr, /droe-training-worker/);

      const emptyChatRes = await fetch(`${base}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: '   ' }),
      });
      assert.equal(emptyChatRes.status, 400);

      const mutationRes = await fetch(`${base}/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: 'proj-blocked',
          name: 'Blocked',
          modality: 'text',
          method: 'qlora',
        }),
      });
      assert.equal(mutationRes.status, 403);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
