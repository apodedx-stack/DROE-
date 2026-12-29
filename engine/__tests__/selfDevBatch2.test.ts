import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { computeAssetHash } from '../context/AssetStorePort.ts';
import type {
  EngineStreamChunk,
  ModelDescriptor,
  ModelProvider,
  ProviderGenerateInput,
} from '../types.ts';
import {
  InMemoryArtifactStore,
  LocalDiskArtifactStore,
  UnconfiguredExternalArtifactStore,
  buildPortableModelBundle,
  importPortableModelBundle,
  verifyPortableModelBundle,
} from '../selfdev/artifactStorePort.ts';
import { ModelCatalog } from '../selfdev/modelCatalog.ts';
import {
  SelfDevAgentProvider,
  loadSelfDevAgentConfigFromEnv,
  type SimpleJsonSchema,
} from '../selfdev/selfDevAgentProvider.ts';
import type { LicenseMetadata, VerificationProof } from '../selfdev/types.ts';

function makeVerifiedLicense(overrides: Partial<LicenseMetadata> = {}): LicenseMetadata {
  return {
    spdxId: 'Apache-2.0',
    sourceUrl: 'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct',
    commercialUseAllowed: true,
    redistributionAllowed: true,
    attributionRequired: true,
    licenseStatus: 'verified',
    verifiedAt: Date.now(),
    reviewedBy: 'developer',
    ...overrides,
  };
}

function makeCompleteProof(): VerificationProof {
  return {
    checksumVerified: true,
    durableReadBackVerified: true,
    coldReloadVerified: true,
    realGenerationTested: true,
    sampleOutputUris: ['droe://artifacts/proj_1/v1/sample.txt'],
    verifierId: 'eval-runner-v1',
    verifiedAt: Date.now(),
  };
}

function createFakeProvider(params: {
  id: string;
  modelId: string;
  responses?: string[];
  failError?: Error;
}): ModelProvider {
  let callIndex = 0;
  return {
    id: params.id,
    providerType: 'open-weight',
    displayName: `Test Provider ${params.id}`,
    isAvailable: () => true,
    listModels: (): ModelDescriptor[] => [
      {
        id: params.modelId,
        name: params.modelId,
        providerId: params.id,
        providerType: 'open-weight',
        family: 'open-weight',
        contextWindow: 32768,
        minRamGb: 2,
        capabilities: ['streaming', 'arabic', 'english', 'structured_output'],
        isConfigured: true,
      },
    ],
    async *generateStream(input: ProviderGenerateInput): AsyncIterable<EngineStreamChunk> {
      if (params.failError) {
        throw params.failError;
      }
      const text = params.responses?.[callIndex] ?? params.responses?.[params.responses.length - 1] ?? '{}';
      callIndex += 1;
      yield { type: 'start', requestId: input.requestId, providerId: params.id, modelId: input.modelId };
      yield { type: 'delta', requestId: input.requestId, providerId: params.id, modelId: input.modelId, delta: text };
      yield { type: 'done', requestId: input.requestId, providerId: params.id, modelId: input.modelId, finishReason: 'stop' };
    },
  };
}

describe('DROE Self-Development Batch 2 — ArtifactStorePort & droe-model-bundle', () => {
  it('stores and verifies read-back SHA-256 on LocalDiskArtifactStore and reports durableExternal=false', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'droe-artifact-test-'));
    try {
      const store = new LocalDiskArtifactStore(tmpDir);
      assert.equal(store.durableExternal, false);

      const payload = Buffer.from('mock-safetensors-header-bytes-for-test', 'utf8');
      const uri = 'droe://artifacts/proj_1/v1/adapter.safetensors';
      const meta = await store.putBytes(uri, payload);

      const okCheck = await store.verifyReadBack(uri, meta.sha256, payload.byteLength);
      assert.equal(okCheck.ok, true);

      const badCheck = await store.verifyReadBack(uri, '0'.repeat(64), payload.byteLength);
      assert.equal(badCheck.ok, false);

      // Local disk honestly refuses presigned URL issuance
      await assert.rejects(() => store.createPresignedUpload(uri));
      await assert.rejects(() => store.createPresignedDownload(uri));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps UnconfiguredExternalArtifactStore honestly unavailable', async () => {
    const ext = new UnconfiguredExternalArtifactStore();
    assert.equal(ext.durableExternal, false);
    await assert.rejects(() => ext.putBytes('droe://artifacts/p/v/a.safetensors', Buffer.from('x')));
    await assert.rejects(() => ext.createPresignedUpload('droe://artifacts/p/v/a.safetensors'));
    const check = await ext.verifyReadBack('droe://artifacts/p/v/a.safetensors', 'a'.repeat(64));
    assert.equal(check.ok, false);
  });

  it('exports, verifies, and imports a secret-free droe-model-bundle with NOTICE.txt', async () => {
    const weights = Buffer.from('safetensors-payload-v1', 'utf8');
    const config = Buffer.from(JSON.stringify({ lora_rank: 16 }), 'utf8');

    const { manifest, files } = buildPortableModelBundle({
      versionId: 'droe-ar-v1',
      projectId: 'proj_ar',
      modality: 'text',
      baseModelId: 'Qwen/Qwen2.5-1.5B-Instruct',
      baseModelRevision: 'abc1234',
      trainingMethod: 'qlora',
      artifactFormat: 'safetensors',
      license: makeVerifiedLicense(),
      verificationProof: makeCompleteProof(),
      files: [
        { relativePath: 'adapter.safetensors', role: 'weights', content: weights },
        { relativePath: 'adapter_config.json', role: 'config', content: config },
      ],
    });

    assert.equal(manifest.schemaVersion, 1);
    assert.ok(files.has('manifest.json'));
    assert.ok(files.has('NOTICE.txt'));
    assert.equal(verifyPortableModelBundle(manifest, files).ok, true);

    // Tampered file fails SHA-256 verification
    const tampered = new Map(files);
    tampered.set('adapter.safetensors', Buffer.from('corrupted', 'utf8'));
    assert.throws(() => verifyPortableModelBundle(manifest, tampered));

    // Clean import into another store instance under new logical project ID
    const targetStore = new InMemoryArtifactStore();
    const result = await importPortableModelBundle({
      store: targetStore,
      manifest,
      files,
      targetProjectId: 'proj_migrated',
      targetVersionId: 'droe-ar-v1-copy',
    });
    assert.ok(result.manifestUri.startsWith('droe://artifacts/proj_migrated/droe-ar-v1-copy/'));
    assert.equal(result.importedUris.length, manifest.files.length);
    const loaded = await targetStore.getBytes(
      'droe://artifacts/proj_migrated/droe-ar-v1-copy/adapter.safetensors'
    );
    assert.equal(loaded && computeAssetHash(loaded), computeAssetHash(weights));
  });

  it('rejects secret leakage, .env files, and pickle weights inside bundles', () => {
    const fakeKey = ['sk', '-', '1234567890abcdefghijklmnop'].join('');
    assert.throws(() =>
      buildPortableModelBundle({
        versionId: 'v_secret',
        projectId: 'proj_1',
        modality: 'text',
        baseModelId: 'Qwen/Qwen2.5-1.5B-Instruct',
        baseModelRevision: 'abc1234',
        trainingMethod: 'qlora',
        artifactFormat: 'safetensors',
        license: makeVerifiedLicense(),
        verificationProof: makeCompleteProof(),
        files: [
          { relativePath: 'adapter.safetensors', role: 'weights', content: Buffer.from('ok') },
          { relativePath: 'config.json', role: 'config', content: Buffer.from(`{"k":"${fakeKey}"}`) },
        ],
      })
    );

    assert.throws(() =>
      buildPortableModelBundle({
        versionId: 'v_env',
        projectId: 'proj_1',
        modality: 'text',
        baseModelId: 'Qwen/Qwen2.5-1.5B-Instruct',
        baseModelRevision: 'abc1234',
        trainingMethod: 'qlora',
        artifactFormat: 'safetensors',
        license: makeVerifiedLicense(),
        verificationProof: makeCompleteProof(),
        files: [
          { relativePath: 'adapter.safetensors', role: 'weights', content: Buffer.from('ok') },
          { relativePath: '.env', role: 'config', content: Buffer.from('X=1') },
        ],
      })
    );

    assert.throws(() =>
      buildPortableModelBundle({
        versionId: 'v_pkl',
        projectId: 'proj_1',
        modality: 'text',
        baseModelId: 'Qwen/Qwen2.5-1.5B-Instruct',
        baseModelRevision: 'abc1234',
        trainingMethod: 'qlora',
        artifactFormat: 'safetensors',
        license: makeVerifiedLicense(),
        verificationProof: makeCompleteProof(),
        files: [{ relativePath: 'model.pkl', role: 'weights', content: Buffer.from('bad') }],
      })
    );
  });
});

describe('DROE Self-Development Batch 2 — ModelCatalog Verification Gate', () => {
  it('starts with zero runnable models until revision and license are explicitly verified', () => {
    const catalog = new ModelCatalog();
    assert.ok(catalog.listAll().length >= 8);
    assert.equal(catalog.listRunnableModels().length, 0);

    // Reject unpinned revision
    assert.throws(() =>
      catalog.markEntryVerified('Qwen/Qwen2.5-1.5B-Instruct', {
        revision: 'latest',
        license: makeVerifiedLicense(),
      })
    );

    // Verify Qwen 1.5B with pinned revision & Apache-2.0
    catalog.markEntryVerified('Qwen/Qwen2.5-1.5B-Instruct', {
      revision: '989aa7980e4cf806f80c7fef2b1adb7bc71aa306',
      license: makeVerifiedLicense(),
    });

    const runnable16Gb = catalog.listRunnableModels({
      modality: 'text',
      method: 'qlora',
      maxVramGb: 16,
      requireCommercialUse: true,
    });
    assert.equal(runnable16Gb.length, 1);
    assert.equal(runnable16Gb[0]?.baseModelId, 'Qwen/Qwen2.5-1.5B-Instruct');

    // Too little VRAM (8GB * 0.9 = 7.2GB < 10GB) -> excluded
    assert.equal(
      catalog.listRunnableModels({ modality: 'text', maxVramGb: 8 }).length,
      0
    );

    // Non-commercial audio model excluded when requireCommercialUse=true
    catalog.markEntryVerified('coqui/XTTS-v2', {
      revision: 'commit-xtts-001',
      license: makeVerifiedLicense({
        spdxId: 'NON_COMMERCIAL',
        commercialUseAllowed: false,
        redistributionAllowed: false,
      }),
    });
    assert.equal(
      catalog.listRunnableModels({ modality: 'audio', requireCommercialUse: true }).length,
      0
    );
    assert.equal(
      catalog.listRunnableModels({ modality: 'audio', requireCommercialUse: false }).length,
      1
    );
  });
});

describe('DROE Self-Development Batch 2 — Isolated SelfDevAgentProvider', () => {
  const PLAN_SCHEMA: SimpleJsonSchema = {
    type: 'object',
    required: ['goal', 'modality'],
    additionalProperties: false,
    properties: {
      goal: { type: 'string', minLength: 3 },
      modality: { type: 'string', enum: ['text', 'image', 'audio', 'video'] },
    },
  };

  it('reads isolated env config without touching DROE_ACTIVE_PROVIDER', () => {
    const cfg = loadSelfDevAgentConfigFromEnv({
      DROE_ACTIVE_PROVIDER: 'gemini',
      DROE_SELFDEV_AGENT_PROVIDER: 'open-weight',
      DROE_SELFDEV_AGENT_MODEL: 'qwen2.5-3b-instruct',
      DROE_SELFDEV_AGENT_FALLBACKS: 'droe-custom,local-ollama',
    });
    assert.equal(cfg.providerId, 'open-weight');
    assert.equal(cfg.modelId, 'qwen2.5-3b-instruct');
    assert.deepEqual(cfg.fallbackProviderIds, ['droe-custom', 'local-ollama']);
    assert.equal(cfg.isolatedFromMainChat, true);
  });

  it('hot-swaps providers at runtime, repairs invalid JSON, and falls back preserving plans', async () => {
    const primary = createFakeProvider({
      id: 'open-weight',
      modelId: 'qwen2.5-3b',
      responses: [
        'Sure! Here is your plan: ```json\n{"goal":"Hi","modality":"invalid"}\n```',
        '{"goal":"Train Arabic LoRA","modality":"text"}',
      ],
    });
    const custom = createFakeProvider({
      id: 'droe-custom',
      modelId: 'droe-core-v1',
      responses: ['{"goal":"Custom Plan","modality":"image"}'],
    });
    const failing = createFakeProvider({
      id: 'failing-provider',
      modelId: 'bad-model',
      failError: new Error('503 upstream down'),
    });

    const agent = new SelfDevAgentProvider({
      config: {
        providerId: 'open-weight',
        modelId: 'qwen2.5-3b',
        fallbackProviderIds: ['droe-custom'],
      },
      providers: [primary, custom, failing],
    });

    // 1. Repairs malformed/invalid-schema output from primary
    const repaired = await agent.generateStructured<{ goal: string; modality: string }>({
      messages: [{ role: 'user', content: 'Plan Arabic LoRA' }],
      schema: PLAN_SCHEMA,
    });
    assert.equal(repaired.ok, true);
    if (repaired.ok) {
      assert.equal(repaired.providerId, 'open-weight');
      assert.equal(repaired.usedRepairAttempt, true);
      assert.equal(repaired.data.modality, 'text');
    }

    // 2. Runtime hot-swap to droe-custom (zero rebuild)
    agent.updateConfig({ providerId: 'droe-custom', modelId: 'droe-core-v1' });
    const swapped = await agent.generateStructured<{ goal: string; modality: string }>({
      messages: [{ role: 'user', content: 'Plan Image LoRA' }],
      schema: PLAN_SCHEMA,
    });
    assert.equal(swapped.ok, true);
    if (swapped.ok) {
      assert.equal(swapped.providerId, 'droe-custom');
      assert.equal(swapped.data.modality, 'image');
    }

    // 3. Fallback when primary fails
    agent.updateConfig({
      providerId: 'failing-provider',
      modelId: 'bad-model',
      fallbackProviderIds: ['droe-custom'],
    });
    const fellBack = await agent.generateStructured<{ goal: string; modality: string }>({
      messages: [{ role: 'user', content: 'Plan fallback' }],
      schema: PLAN_SCHEMA,
    });
    assert.equal(fellBack.ok, true);
    if (fellBack.ok) {
      assert.equal(fellBack.providerId, 'droe-custom');
      assert.equal(fellBack.usedFallback, true);
    }

    // 4. Total outage preserves project plan snapshot intact
    agent.updateConfig({
      providerId: 'failing-provider',
      modelId: 'bad-model',
      fallbackProviderIds: [],
    });
    const savedPlan = { id: 'plan_keep_me', steps: ['step1', 'step2'] };
    const failed = await agent.generateStructured({
      messages: [{ role: 'user', content: 'Plan outage' }],
      schema: PLAN_SCHEMA,
      preservedPlanSnapshot: savedPlan,
    });
    assert.equal(failed.ok, false);
    if (!failed.ok) {
      assert.deepEqual(failed.preservedPlanSnapshot, savedPlan);
    }
  });
});
