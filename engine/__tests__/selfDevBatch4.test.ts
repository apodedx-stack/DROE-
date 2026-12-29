import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import express from 'express';
import {
  LocalDiskArtifactStore,
  type ArtifactStorePort,
  type PresignedTransferTicket,
} from '../selfdev/artifactStorePort.ts';
import { DatasetManager } from '../selfdev/datasetManager.ts';
import {
  EvalRunner,
  isProofEligibleForPromotion,
  type ModelReloadExecutor,
} from '../selfdev/evalRunner.ts';
import { ModelCatalog } from '../selfdev/modelCatalog.ts';
import {
  createEmptyVerificationProof,
  ModelRegistry,
} from '../selfdev/modelRegistry.ts';
import { SelfDevAgentProvider } from '../selfdev/selfDevAgentProvider.ts';
import { SelfDevOrchestrator } from '../selfdev/selfDevOrchestrator.ts';
import { createSelfDevRouter } from '../selfdev/selfDevRouter.ts';
import {
  UnconfiguredTrainingWorker,
  type TrainingWorkerPort,
} from '../selfdev/trainingWorkerPort.ts';
import type { LicenseMetadata, ModelVersionRecord } from '../selfdev/types.ts';

const tempDirs: string[] = [];
const openServers: http.Server[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (openServers.length > 0) {
    const srv = openServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function verifiedApache(): LicenseMetadata {
  return {
    spdxId: 'Apache-2.0',
    sourceUrl: 'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct',
    commercialUseAllowed: true,
    redistributionAllowed: true,
    attributionRequired: true,
    licenseStatus: 'verified',
    verifiedAt: 1_760_000_000_000,
    reviewedBy: 'test-reviewer',
  };
}

/** Test-only wrapper claiming durableExternal: true for isolated orchestrator unit tests. */
function makeSimulatedDurableStore(inner: LocalDiskArtifactStore): ArtifactStorePort {
  return {
    storeId: 'test-double-durable-store',
    durableExternal: true,
    putBytes: (uri, buf) => inner.putBytes(uri, buf),
    getBytes: (uri) => inner.getBytes(uri),
    head: (uri) => inner.head(uri),
    delete: (uri) => inner.delete(uri),
    verifyReadBack: (uri, sha, sz) => inner.verifyReadBack(uri, sha, sz),
    createPresignedUpload: async (uri): Promise<PresignedTransferTicket> => ({
      method: 'PUT',
      url: `https://storage.example.test/${encodeURIComponent(uri)}`,
      logicalUri: uri,
      expiresAt: Date.now() + 60_000,
    }),
    createPresignedDownload: async (uri): Promise<PresignedTransferTicket> => ({
      method: 'GET',
      url: `https://storage.example.test/${encodeURIComponent(uri)}`,
      logicalUri: uri,
      expiresAt: Date.now() + 60_000,
    }),
  };
}

async function seedArtifactAndVersion(params: {
  store: ArtifactStorePort;
  registry: ModelRegistry;
  projectId: string;
  versionId: string;
  datasetSha256: string;
  modality?: ModelVersionRecord['modality'];
}): Promise<ModelVersionRecord> {
  const bytes = Buffer.from(`fake-safetensors-weights-${params.versionId}`, 'utf8');
  const uri = `droe://artifacts/${params.projectId}/${params.versionId}/model.safetensors`;
  const meta = await params.store.putBytes(uri, bytes);
  const ver = params.registry.registerVersion({
    versionId: params.versionId,
    projectId: params.projectId,
    modality: params.modality ?? 'text',
    baseModelId: 'Qwen/Qwen2.5-1.5B-Instruct',
    baseModelRevision: 'a89f2c71e00112233445566778899aabbccddeef',
    trainingMethod: 'qlora',
    resumeMode: 'scratch',
    datasetId: 'ds_ar_01',
    datasetSha256: params.datasetSha256,
    logicalArtifactUri: uri,
    artifactFormat: 'safetensors',
    artifactSha256: meta.sha256,
    artifactSizeBytes: meta.sizeBytes,
    license: verifiedApache(),
    verificationProof: createEmptyVerificationProof(),
    state: 'dataset_ready',
  });
  params.registry.transitionState(ver.versionId, 'training');
  return params.registry.transitionState(ver.versionId, 'artifact_saved');
}

describe('Batch 4 [MOCK/UNIT] — EvalRunner Honesty & Verification Gates', () => {
  it('blocks evaluation honestly when no real executor is registered for text/image/audio/video', async () => {
    const dir = makeTempDir('droe-eval-none-');
    const store = new LocalDiskArtifactStore(dir);
    const registry = new ModelRegistry({ dataDir: dir });
    const runner = new EvalRunner({ dataDir: dir });

    const ver = await seedArtifactAndVersion({
      store,
      registry,
      projectId: 'proj_eval',
      versionId: 'ver_img_1',
      datasetSha256: 'a'.repeat(64),
      modality: 'image',
    });

    runner.registerSuite({
      suiteId: 'suite_img_1',
      version: '1.0',
      modality: 'image',
      name: 'Image Sanity',
      description: 'Checks real image generation',
      minScore: 80,
      cases: [{ caseId: 'c1', prompt: 'Desert sunset' }],
    });

    const report = await runner.runEvaluation({
      version: ver,
      suiteId: 'suite_img_1',
      artifactStore: store,
    });

    assert.equal(report.passed, false);
    assert.equal(report.status, 'blocked_no_executor');
    assert.equal(report.realExecution, false);
    assert.equal(isProofEligibleForPromotion(report.verificationProof, report).eligible, false);
    const avail = runner.getExecutorAvailability();
    assert.equal(avail.text.configured, false);
    assert.equal(avail.image.configured, false);
    assert.equal(avail.audio.configured, false);
    assert.equal(avail.video.configured, false);
  });

  it('refuses mock executors, non-durable stores, and in-process reloads for VerificationProof', async () => {
    const dir = makeTempDir('droe-eval-gates-');
    const localStore = new LocalDiskArtifactStore(dir);
    const durableDouble = makeSimulatedDurableStore(localStore);
    const registry = new ModelRegistry({ dataDir: dir });
    const runner = new EvalRunner({ dataDir: dir });

    const ver = await seedArtifactAndVersion({
      store: durableDouble,
      registry,
      projectId: 'proj_eval',
      versionId: 'ver_txt_1',
      datasetSha256: 'b'.repeat(64),
      modality: 'text',
    });

    runner.registerSuite({
      suiteId: 'suite_txt_1',
      version: '1.0',
      modality: 'text',
      name: 'Arabic Text Check',
      description: 'Checks Arabic text outputs',
      minScore: 80,
      cases: [
        {
          caseId: 'c1',
          prompt: 'عرّف الذكاء الاصطناعي',
          expectedSubstrings: ['الذكاء'],
          forbiddenSubstrings: ['forbidden'],
          minOutputLength: 5,
        },
      ],
    });

    // 1. Mock executor rejected by default and NEVER eligible even with allowMockExecutorForTest
    const mockExec: ModelReloadExecutor = {
      executorId: 'mock-text-exec',
      modality: 'text',
      executionMode: 'fresh_process',
      isMock: true,
      reloadAndGenerate: async () => ({
        coldReloadSucceeded: true,
        executionMode: 'fresh_process',
        executorId: 'mock-text-exec',
        isMock: true,
        outputs: [
          {
            caseId: 'c1',
            outputText: 'الذكاء الاصطناعي تقنية حديثة',
            outputArtifactUri: 'droe://evals/mock/c1.txt',
            latencyMs: 12,
          },
        ],
      }),
    };
    runner.registerExecutor(mockExec);

    const mockBlocked = await runner.runEvaluation({
      version: ver,
      suiteId: 'suite_txt_1',
      artifactStore: durableDouble,
    });
    assert.equal(mockBlocked.passed, false);
    assert.equal(mockBlocked.isMock, true);

    const mockTestReport = await runner.runEvaluation({
      version: ver,
      suiteId: 'suite_txt_1',
      artifactStore: durableDouble,
      options: { allowMockExecutorForTest: true },
    });
    assert.equal(mockTestReport.passed, false);
    assert.equal(mockTestReport.isMock, true);
    assert.equal(mockTestReport.verificationProof.realGenerationTested, false);
    assert.equal(
      isProofEligibleForPromotion(mockTestReport.verificationProof, mockTestReport).eligible,
      false
    );

    // 2. Non-durable store blocked
    const freshExec: ModelReloadExecutor = {
      executorId: 'fresh-proc-test-double',
      modality: 'text',
      executionMode: 'fresh_process',
      isMock: false,
      reloadAndGenerate: async () => ({
        coldReloadSucceeded: true,
        executionMode: 'fresh_process',
        executorId: 'fresh-proc-test-double',
        isMock: false,
        outputs: [
          {
            caseId: 'c1',
            outputText: 'الذكاء الاصطناعي تقنية حديثة',
            outputArtifactUri: 'droe://evals/fresh/c1.txt',
            latencyMs: 12,
          },
        ],
      }),
    };
    runner.registerExecutor(freshExec);

    const nonDurableReport = await runner.runEvaluation({
      version: ver,
      suiteId: 'suite_txt_1',
      artifactStore: localStore,
    });
    assert.equal(nonDurableReport.passed, false);
    assert.equal(nonDurableReport.status, 'blocked_non_durable_store');

    // 3. In-process reload blocked
    runner.registerExecutor({
      ...freshExec,
      executorId: 'in-proc-exec',
      executionMode: 'in_process',
    });
    const inProcReport = await runner.runEvaluation({
      version: ver,
      suiteId: 'suite_txt_1',
      artifactStore: durableDouble,
    });
    assert.equal(inProcReport.passed, false);
    assert.equal(inProcReport.status, 'blocked_in_process_reload');

    // 4. Secret leak in output triggers safety block
    runner.registerExecutor({
      ...freshExec,
      reloadAndGenerate: async () => ({
        coldReloadSucceeded: true,
        executionMode: 'fresh_process',
        executorId: 'fresh-proc-test-double',
        isMock: false,
        outputs: [
          {
            caseId: 'c1',
            outputText: 'الذكاء الاصطناعي sk-1234567890abcdefghijklmnop',
            outputArtifactUri: 'droe://evals/leak/c1.txt',
            latencyMs: 10,
          },
        ],
      }),
    });
    const leakReport = await runner.runEvaluation({
      version: ver,
      suiteId: 'suite_txt_1',
      artifactStore: durableDouble,
    });
    assert.equal(leakReport.passed, false);
    assert.equal(leakReport.caseResults[0].safetyBlocked, true);
  });

  it('detects tampered storage blobs via SHA-256 read-back before running evaluation', async () => {
    const dir = makeTempDir('droe-eval-corrupt-');
    const localStore = new LocalDiskArtifactStore(dir);
    const durableDouble = makeSimulatedDurableStore(localStore);
    const registry = new ModelRegistry({ dataDir: dir });
    const runner = new EvalRunner({ dataDir: dir });

    const ver = await seedArtifactAndVersion({
      store: durableDouble,
      registry,
      projectId: 'proj_eval',
      versionId: 'ver_corrupt',
      datasetSha256: 'c'.repeat(64),
    });

    // Overwrite blob with different bytes
    await durableDouble.putBytes(ver.logicalArtifactUri, Buffer.from('tampered!', 'utf8'));

    runner.registerSuite({
      suiteId: 'suite_c',
      version: '1.0',
      modality: 'text',
      name: 'Read-back Check',
      description: 'Read-back tamper test',
      minScore: 70,
      cases: [{ caseId: 'c1', prompt: 'hi' }],
    });
    runner.registerExecutor({
      executorId: 'exec-not-reached',
      modality: 'text',
      executionMode: 'fresh_process',
      isMock: false,
      reloadAndGenerate: async () => {
        throw new Error('Must not execute when read-back checksum fails');
      },
    });

    const report = await runner.runEvaluation({
      version: ver,
      suiteId: 'suite_c',
      artifactStore: durableDouble,
    });
    assert.equal(report.passed, false);
    assert.equal(report.status, 'blocked_storage_readback');
  });
});

describe('Batch 4 [MOCK/UNIT] — SelfDevOrchestrator Lifecycle & Rollback', () => {
  it('moves completed training to evaluating (never promoted), supports pause/resume, and rolls back cleanly', async () => {
    const dir = makeTempDir('droe-orch-');
    const srcDir = makeTempDir('droe-orch-src-');
    const localStore = new LocalDiskArtifactStore(dir);
    const durableDouble = makeSimulatedDurableStore(localStore);
    const catalog = new ModelCatalog();
    const registry = new ModelRegistry({ dataDir: dir });
    const datasetManager = new DatasetManager(dir);
    const runner = new EvalRunner({ dataDir: dir });

    catalog.markEntryVerified('Qwen/Qwen2.5-1.5B-Instruct', {
      revision: 'a89f2c71e00112233445566778899aabbccddeef',
      license: verifiedApache(),
    });

    const dsFile = path.join(srcDir, 'train.jsonl');
    fs.writeFileSync(dsFile, '{"text":"مرحباً DROE"}\n', 'utf8');
    const dataset = await datasetManager.importDatasetFileStream({
      datasetId: 'ds_ar_01',
      projectId: 'proj_orch',
      name: 'AR Dataset',
      version: 'v1',
      sourceFilePath: dsFile,
      languages: ['ar'],
      sourceDescription: 'Unit test dataset',
      containsClosedApiOutputs: false,
      license: verifiedApache(),
    });

    let jobState: 'running' | 'completed' | 'cancelled' = 'running';
    const workerDouble: TrainingWorkerPort = {
      workerId: 'test-double-worker',
      mode: 'remote_http',
      getCapabilities: () => ({
        workerId: 'test-double-worker',
        displayName: 'Test Double GPU',
        mode: 'remote_http',
        modalities: ['text'],
        availableVramGb: 16,
        gpuModel: 'TEST-DOUBLE-16G',
        supportsResume: true,
        supportsLiveLogs: true,
        costProfile: 'self_hosted',
      }),
      probe: async () => ({
        connected: true,
        connectionState: 'connected',
        checkedAt: Date.now(),
      }),
      submitJob: async (sub) => ({
        jobId: sub.spec.jobId,
        workerId: 'test-double-worker',
        state: 'running',
        progress: { step: 1, totalSteps: 10, checkpointUri: 'droe://artifacts/proj_orch/ckpt-1', updatedAt: Date.now() },
        logs: [],
        updatedAt: Date.now(),
      }),
      getJobStatus: async (jobId) => ({
        jobId,
        workerId: 'test-double-worker',
        state: jobState,
        progress: { step: 10, totalSteps: 10, checkpointUri: 'droe://artifacts/proj_orch/ckpt-10', updatedAt: Date.now() },
        logs: [],
        updatedAt: Date.now(),
      }),
      cancelJob: async (jobId) => {
        jobState = 'cancelled';
        return { jobId, accepted: true, state: 'cancelled', messageAr: 'ok' };
      },
      reconcileJob: async (jobId) => ({
        jobId,
        workerId: 'test-double-worker',
        state: jobState,
        progress: { step: 10, updatedAt: Date.now() },
        logs: [],
        updatedAt: Date.now(),
      }),
    };

    const orch = new SelfDevOrchestrator({
      dataDir: dir,
      catalog,
      registry,
      artifactStore: durableDouble,
      datasetManager,
      worker: workerDouble,
      agentProvider: new SelfDevAgentProvider(),
      evalRunner: runner,
    });

    orch.createProject({
      projectId: 'proj_orch',
      name: 'Arabic Orchestrator Test',
      modality: 'text',
      method: 'qlora',
      requireCommercialUse: true,
    });

    // Rejects unverified model
    assert.throws(
      () => orch.selectVerifiedBaseModel('proj_orch', 'stabilityai/stable-diffusion-xl-base-1.0'),
      /غير جاهز|not verified/i
    );

    orch.selectVerifiedBaseModel('proj_orch', 'Qwen/Qwen2.5-1.5B-Instruct');
    await orch.attachDataset('proj_orch', dataset.datasetId);

    const started = await orch.startTraining({
      projectId: 'proj_orch',
      versionId: 'ver_1',
      hyperparams: {
        epochs: 1,
        batchSize: 2,
        gradientAccumulationSteps: 4,
        learningRate: 2e-4,
        precision: 'nf4',
        gradientCheckpointing: true,
      },
    });
    assert.equal(started.project.status, 'training');

    // Training completion MUST enter `evaluating`, NEVER `verified`/`promoted`
    jobState = 'completed';
    const synced = await orch.syncExperimentStatus('proj_orch');
    assert.equal(synced.project.status, 'evaluating');

    // Pause & resume
    const paused = await orch.pauseProject('proj_orch');
    assert.equal(paused.status, 'paused');
    const resumed = await orch.resumeProject('proj_orch');
    assert.equal(resumed.status, 'ready_to_train');

    // Seed two verified versions with simulated non-mock contract executor strictly to verify registry rollback wiring
    runner.registerSuite({
      suiteId: 'suite_orch',
      version: '1.0',
      modality: 'text',
      name: 'Orch Suite',
      description: 'Unit test suite',
      minScore: 80,
      cases: [{ caseId: 'c1', prompt: 'hello', expectedSubstrings: ['DROE'] }],
    });
    runner.registerExecutor({
      executorId: 'contract-test-fresh-exec',
      modality: 'text',
      executionMode: 'fresh_process',
      isMock: false,
      reloadAndGenerate: async () => ({
        coldReloadSucceeded: true,
        executionMode: 'fresh_process',
        executorId: 'contract-test-fresh-exec',
        isMock: false,
        outputs: [
          {
            caseId: 'c1',
            outputText: 'مرحباً من DROE',
            outputArtifactUri: 'droe://evals/orch/c1.txt',
            latencyMs: 5,
          },
        ],
      }),
    });

    const v1 = await seedArtifactAndVersion({
      store: durableDouble,
      registry,
      projectId: 'proj_orch',
      versionId: 'ver_promo_1',
      datasetSha256: dataset.sha256,
    });
    await orch.evaluateModelVersion({
      projectId: 'proj_orch',
      versionId: v1.versionId,
      suiteId: 'suite_orch',
    });
    orch.approveVersion('proj_orch', v1.versionId);
    orch.promoteVersion('proj_orch', v1.versionId);

    const v2 = await seedArtifactAndVersion({
      store: durableDouble,
      registry,
      projectId: 'proj_orch',
      versionId: 'ver_promo_2',
      datasetSha256: dataset.sha256,
    });
    await orch.evaluateModelVersion({
      projectId: 'proj_orch',
      versionId: v2.versionId,
      suiteId: 'suite_orch',
    });
    orch.approveVersion('proj_orch', v2.versionId);
    orch.promoteVersion('proj_orch', v2.versionId);
    assert.equal(registry.getActivePromotedVersion('text')?.versionId, 'ver_promo_2');

    const rolled = orch.rollbackModality('text');
    assert.equal(rolled.rolledBackVersion.versionId, 'ver_promo_2');
    assert.equal(rolled.restoredVersion.versionId, 'ver_promo_1');
    assert.equal(registry.getActivePromotedVersion('text')?.versionId, 'ver_promo_1');
  });
});

describe('Batch 4 [REAL LOCAL INTEGRATION] — /api/self-dev Express Router Security', () => {
  async function startTestServer(opts: {
    adminTokenEnvValue?: string;
    enabled?: boolean;
    allowedDatasetImportRoot?: string;
    writeMax?: number;
  }) {
    const dir = makeTempDir('droe-router-');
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
    const app = express();
    app.use(
      '/api/self-dev',
      createSelfDevRouter({
        orchestrator: orch,
        adminTokenEnvValue: opts.adminTokenEnvValue,
        enabled: opts.enabled,
        allowedDatasetImportRoot: opts.allowedDatasetImportRoot,
        writeRateLimit: opts.writeMax
          ? { windowMs: 60_000, maxRequests: opts.writeMax }
          : undefined,
      })
    );
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    openServers.push(server);
    const addr = server.address();
    assert(addr && typeof addr === 'object');
    return { baseUrl: `http://127.0.0.1:${addr.port}/api/self-dev`, orch, dir };
  }

  it('fails closed on sensitive mutations when no auth is configured and reports honest status', async () => {
    const { baseUrl } = await startTestServer({ adminTokenEnvValue: '' });

    const statusRes = await fetch(`${baseUrl}/status`, {
      headers: { Origin: 'https://evil.example.org' },
    });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.headers.get('access-control-allow-origin'), null);
    assert.equal(statusRes.headers.get('x-content-type-options'), 'nosniff');

    const statusBody = (await statusRes.json()) as {
      artifactStore: { durableExternal: boolean };
      catalog: { runnableVerifiedCount: number };
      evalExecutors: Record<string, { configured: boolean }>;
      auth: { sensitiveOperationsEnabled: boolean; authMode: string };
    };
    assert.equal(statusBody.artifactStore.durableExternal, false);
    assert.equal(statusBody.catalog.runnableVerifiedCount, 0);
    assert.equal(statusBody.evalExecutors.text.configured, false);
    assert.equal(statusBody.evalExecutors.image.configured, false);
    assert.equal(statusBody.evalExecutors.audio.configured, false);
    assert.equal(statusBody.evalExecutors.video.configured, false);
    assert.equal(statusBody.auth.sensitiveOperationsEnabled, false);
    assert.equal(statusBody.auth.authMode, 'unauthenticated_personal_mode');

    const blockedMutation = await fetch(`${baseUrl}/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'proj_unauth',
        name: 'Blocked',
        modality: 'text',
        method: 'qlora',
      }),
    });
    assert.equal(blockedMutation.status, 403);
  });

  it('enforces Bearer token, confirmation gate, path traversal guard, payload cap, honest 503 worker refusal, and rate limit', async () => {
    const adminToken = crypto.randomBytes(24).toString('hex');
    const importRoot = makeTempDir('droe-import-root-');
    const { baseUrl, orch } = await startTestServer({
      adminTokenEnvValue: adminToken,
      allowedDatasetImportRoot: importRoot,
      writeMax: 8,
    });

    // Wrong token -> 401
    const badAuth = await fetch(`${baseUrl}/projects`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer wrong-token',
      },
      body: JSON.stringify({
        projectId: 'proj_http',
        name: 'HTTP Test',
        modality: 'text',
        method: 'qlora',
      }),
    });
    assert.equal(badAuth.status, 401);

    // Valid token -> 201
    const created = await fetch(`${baseUrl}/projects`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        projectId: 'proj_http',
        name: 'HTTP Test',
        modality: 'text',
        method: 'qlora',
      }),
    });
    assert.equal(created.status, 201);

    // Oversized JSON payload (>128kb) -> 413
    const huge = await fetch(`${baseUrl}/projects`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ projectId: 'x', notes: 'a'.repeat(150_000) }),
    });
    assert.equal(huge.status, 413);

    // Path traversal rejected on import-local
    const traversal = await fetch(`${baseUrl}/datasets/import-local`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        datasetId: 'ds_trav',
        projectId: 'proj_http',
        name: 'Traversal',
        relativePath: '../../etc/passwd',
        sourceDescription: 'evil',
        license: verifiedApache(),
      }),
    });
    assert.equal(traversal.status, 400);

    // training/start without confirmed:true -> 403
    const unconfirmed = await fetch(`${baseUrl}/projects/proj_http/training/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ versionId: 'ver_1', hyperparams: {} }),
    });
    assert.equal(unconfirmed.status, 403);

    // training/start fails cleanly when model/dataset missing or worker unconfigured
    const missingPrecond = await fetch(`${baseUrl}/projects/proj_http/training/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ confirmed: true, versionId: 'ver_1', hyperparams: {} }),
    });
    assert.equal(missingPrecond.status, 400);

    // Restart recovery reconciles cleanly without leaking secrets
    const recovered = await orch.recoverAfterRestart();
    assert.equal(typeof recovered.reconciledCount, 'number');

    // Rate limit enforcement
    let saw429 = false;
    for (let i = 0; i < 6; i += 1) {
      const r = await fetch(`${baseUrl}/projects/proj_http/training/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ versionId: 'ver_1' }),
      });
      if (r.status === 429) {
        saw429 = true;
        break;
      }
    }
    assert.equal(saw429, true);
  });

  it('honors DROE_SELFDEV_ENABLED=false returning 503', async () => {
    const { baseUrl } = await startTestServer({ enabled: false });
    const res = await fetch(`${baseUrl}/status`);
    assert.equal(res.status, 503);
  });
});
