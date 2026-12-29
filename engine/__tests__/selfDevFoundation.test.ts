import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  checkDatasetLicense,
  checkModelLicense,
  checkTrainingCompatibility,
} from '../selfdev/licensePolicy.ts';
import {
  ModelRegistry,
  createEmptyVerificationProof,
  isVerificationProofComplete,
} from '../selfdev/modelRegistry.ts';
import {
  VRAM_SAFETY_RATIO,
  nextOomRetryHyperparams,
  planResourceAllocation,
} from '../selfdev/resourceScheduler.ts';
import type {
  DatasetRecord,
  LicenseMetadata,
  SelfDevAgentConfig,
  TrainingJobSpec,
  VerificationProof,
  WorkerCapabilities,
} from '../selfdev/types.ts';

const VALID_SHA = 'a'.repeat(64);
const VALID_DATASET_SHA = 'b'.repeat(64);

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

function makeCompleteProof(overrides: Partial<VerificationProof> = {}): VerificationProof {
  return {
    checksumVerified: true,
    durableReadBackVerified: true,
    coldReloadVerified: true,
    realGenerationTested: true,
    sampleOutputUris: ['droe://artifacts/proj-1/v1/eval-sample.txt'],
    verifierId: 'eval-runner-v1',
    verifiedAt: Date.now(),
    generationSummary: 'Coherent Arabic output verified in cold process.',
    ...overrides,
  };
}

function makeSampleJobSpec(overrides: Partial<TrainingJobSpec> = {}): TrainingJobSpec {
  return {
    jobId: 'job_001',
    projectId: 'proj_ar_01',
    baseModelId: 'Qwen/Qwen2.5-1.5B-Instruct',
    baseModelRevision: 'rev-main-001',
    modality: 'text',
    method: 'qlora',
    resumeMode: 'scratch',
    datasetUri: 'droe://datasets/proj_ar_01/ds_001.jsonl',
    datasetSha256: VALID_DATASET_SHA,
    outputArtifactPrefix: 'droe://artifacts/proj_ar_01/v1',
    hyperparams: {
      epochs: 2,
      batchSize: 8,
      gradientAccumulationSteps: 2,
      learningRate: 2e-4,
      loraRank: 16,
      loraAlpha: 32,
      maxSeqLen: 2048,
      precision: 'fp16',
      gradientCheckpointing: false,
    },
    requireSafetensorsOnly: true,
    approvalTokenHash: VALID_SHA,
    ...overrides,
  };
}

function advanceToEvaluating(registry: ModelRegistry, versionId: string): void {
  registry.transitionState(versionId, 'dataset_ready');
  registry.transitionState(versionId, 'training');
  registry.transitionState(versionId, 'artifact_saved');
  registry.transitionState(versionId, 'evaluating');
}

describe('DROE Self-Development Batch 1 — License Policy Gate', () => {
  it('allows verified Apache-2.0 model and CC-BY-4.0 dataset with attribution notice', () => {
    const modelLic = makeVerifiedLicense();
    const dataset: Pick<DatasetRecord, 'name' | 'license' | 'containsClosedApiOutputs'> = {
      name: 'ar-curated-v1',
      containsClosedApiOutputs: false,
      license: makeVerifiedLicense({
        spdxId: 'CC-BY-4.0',
        sourceUrl: 'https://example.org/datasets/ar-curated-v1',
      }),
    };

    const res = checkTrainingCompatibility({
      modelLicense: modelLic,
      dataset,
      requireCommercialUse: true,
      requireRedistribution: true,
    });
    assert.equal(res.allowed, true);
    assert.equal(res.status, 'verified');
    assert.equal(res.attributionNotices.length, 2);
  });

  it('blocks UNKNOWN and explicitly blocked licenses', () => {
    const unknownRes = checkModelLicense(
      makeVerifiedLicense({ spdxId: 'UNKNOWN', licenseStatus: 'verified' })
    );
    assert.equal(unknownRes.allowed, false);
    assert.equal(unknownRes.status, 'blocked');

    const blockedRes = checkModelLicense(
      makeVerifiedLicense({ licenseStatus: 'blocked' })
    );
    assert.equal(blockedRes.allowed, false);
    assert.equal(blockedRes.status, 'blocked');
  });

  it('blocks review_required and missing verifiedAt licenses', () => {
    const reviewRes = checkModelLicense(
      makeVerifiedLicense({ licenseStatus: 'review_required' })
    );
    assert.equal(reviewRes.allowed, false);
    assert.equal(reviewRes.status, 'review_required');

    const missingTsRes = checkModelLicense(
      makeVerifiedLicense({ verifiedAt: undefined })
    );
    assert.equal(missingTsRes.allowed, false);
  });

  it('blocks non-commercial dataset mixed with commercial project target', () => {
    const res = checkTrainingCompatibility({
      modelLicense: makeVerifiedLicense(),
      dataset: {
        name: 'nc-corpus',
        containsClosedApiOutputs: false,
        license: makeVerifiedLicense({
          spdxId: 'NON_COMMERCIAL',
          commercialUseAllowed: false,
        }),
      },
      requireCommercialUse: true,
    });
    assert.equal(res.allowed, false);
    assert.ok(res.blockingReasonsAr.length >= 1);
  });

  it('blocks closed-API output distillation by default', () => {
    const res = checkDatasetLicense({
      name: 'closed-api-dumps',
      containsClosedApiOutputs: true,
      license: makeVerifiedLicense(),
    });
    assert.equal(res.allowed, false);
    assert.equal(res.status, 'blocked');
  });
});

describe('DROE Self-Development Batch 1 — Resource Scheduler', () => {
  const freeT4: WorkerCapabilities = {
    workerId: 'kaggle-t4',
    displayName: 'Kaggle T4 Free',
    mode: 'remote_http',
    modalities: ['text', 'image', 'audio'],
    availableVramGb: 16,
    gpuModel: 'Tesla T4',
    supportsResume: true,
    supportsLiveLogs: true,
    costProfile: 'free',
  };

  const meteredA100: WorkerCapabilities = {
    workerId: 'runpod-a100',
    displayName: 'RunPod A100 80GB',
    mode: 'cloud_jobs',
    modalities: ['text', 'image', 'audio', 'video'],
    availableVramGb: 80,
    gpuModel: 'A100-80GB',
    supportsResume: true,
    supportsLiveLogs: true,
    costProfile: 'metered',
    autoShutdownIdleMinutes: 10,
  };

  it('never fakes GPU availability when no real worker exists', () => {
    const plan = planResourceAllocation({
      spec: makeSampleJobSpec(),
      baseModelParamsB: 1.5,
      workers: [],
    });
    assert.equal(plan.selectedWorkerId, null);
    assert.equal(plan.fitsHardware, false);
    assert.ok(plan.warningsAr.length >= 1);
  });

  it('prefers free worker and auto-tunes hyperparameters within 90% VRAM safety cap', () => {
    const plan = planResourceAllocation({
      spec: makeSampleJobSpec(),
      baseModelParamsB: 1.5,
      workers: [meteredA100, freeT4],
      allowMeteredWorkers: false,
    });
    assert.equal(plan.selectedWorkerId, 'kaggle-t4');
    assert.equal(plan.costApprovalRequired, false);
    assert.equal(plan.fitsHardware, true);
    assert.equal(plan.safetyCapVramGb, Number((16 * VRAM_SAFETY_RATIO).toFixed(2)));
    assert.ok(plan.estimatedVramGb <= (plan.safetyCapVramGb ?? 0));
    assert.ok(plan.appliedAdjustmentsAr.length >= 1);
    assert.ok(plan.oomRecoveryPlanAr.length >= 4);
  });

  it('requires explicit cost approval for metered video GPU and configures idle teardown', () => {
    const videoSpec = makeSampleJobSpec({ modality: 'video', method: 'lora' });

    const blockedPlan = planResourceAllocation({
      spec: videoSpec,
      baseModelParamsB: 5,
      workers: [freeT4, meteredA100],
      allowMeteredWorkers: false,
    });
    assert.equal(blockedPlan.selectedWorkerId, 'runpod-a100');
    assert.equal(blockedPlan.costApprovalRequired, true);
    assert.equal(blockedPlan.idleTeardownMinutes, 10);
    assert.ok(blockedPlan.warningsAr.some((w) => w.includes('موافقة صريحة')));

    const approvedPlan = planResourceAllocation({
      spec: videoSpec,
      baseModelParamsB: 5,
      workers: [freeT4, meteredA100],
      allowMeteredWorkers: true,
    });
    assert.equal(approvedPlan.selectedWorkerId, 'runpod-a100');
    assert.equal(approvedPlan.fitsHardware, true);
    assert.equal(approvedPlan.idleTeardownMinutes, 10);
  });

  it('computes progressive OOM retry degradations down to floor then stops', () => {
    let hp = makeSampleJobSpec().hyperparams;
    const steps: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const next = nextOomRetryHyperparams('text', hp);
      if (!next) break;
      steps.push(`${next.gradientCheckpointing}:${next.batchSize}:${next.maxSeqLen}`);
      hp = next;
    }
    assert.ok(steps.length >= 4);
    assert.equal(hp.gradientCheckpointing, true);
    assert.equal(hp.batchSize, 1);
    assert.equal(hp.maxSeqLen, 512);
    assert.equal(nextOomRetryHyperparams('text', hp), null);
  });
});

describe('DROE Self-Development Batch 1 — Model Registry, VerificationProof & Rollback', () => {
  it('blocks unsafe formats, vendor-locked URIs, and traversal IDs', () => {
    const registry = new ModelRegistry();

    assert.throws(() =>
      registry.registerVersion({
        versionId: '../bad',
        projectId: 'proj_1',
        modality: 'text',
        baseModelId: 'Qwen/Qwen2.5-1.5B-Instruct',
        baseModelRevision: 'rev1',
        trainingMethod: 'qlora',
        resumeMode: 'scratch',
        datasetId: 'ds_1',
        datasetSha256: VALID_DATASET_SHA,
        logicalArtifactUri: 'droe://artifacts/proj_1/v1/model.safetensors',
        artifactFormat: 'safetensors',
        artifactSha256: VALID_SHA,
        artifactSizeBytes: 1024,
        license: makeVerifiedLicense(),
        verificationProof: createEmptyVerificationProof(),
      })
    );

    assert.throws(() =>
      registry.registerVersion({
        versionId: 'v1_bad_uri',
        projectId: 'proj_1',
        modality: 'text',
        baseModelId: 'Qwen/Qwen2.5-1.5B-Instruct',
        baseModelRevision: 'rev1',
        trainingMethod: 'qlora',
        resumeMode: 'scratch',
        datasetId: 'ds_1',
        datasetSha256: VALID_DATASET_SHA,
        logicalArtifactUri: 'https://vendor-lock.example/model.safetensors',
        artifactFormat: 'safetensors',
        artifactSha256: VALID_SHA,
        artifactSizeBytes: 1024,
        license: makeVerifiedLicense(),
        verificationProof: createEmptyVerificationProof(),
      })
    );

    assert.throws(() =>
      registry.registerVersion({
        versionId: 'v1_bad_pickle',
        projectId: 'proj_1',
        modality: 'text',
        baseModelId: 'Qwen/Qwen2.5-1.5B-Instruct',
        baseModelRevision: 'rev1',
        trainingMethod: 'qlora',
        resumeMode: 'scratch',
        datasetId: 'ds_1',
        datasetSha256: VALID_DATASET_SHA,
        logicalArtifactUri: 'droe://artifacts/proj_1/v1/model.pkl',
        artifactFormat: 'safetensors',
        artifactSha256: VALID_SHA,
        artifactSizeBytes: 1024,
        license: makeVerifiedLicense(),
        verificationProof: createEmptyVerificationProof(),
      })
    );
  });

  it('refuses evaluated_pass/approved/promoted unless VerificationProof is fully complete', () => {
    const registry = new ModelRegistry();
    registry.registerVersion({
      versionId: 'droe-ar-v1',
      projectId: 'proj_ar',
      modality: 'text',
      baseModelId: 'Qwen/Qwen2.5-1.5B-Instruct',
      baseModelRevision: 'rev-1',
      trainingMethod: 'qlora',
      resumeMode: 'scratch',
      datasetId: 'ds_ar_1',
      datasetSha256: VALID_DATASET_SHA,
      logicalArtifactUri: 'droe://artifacts/proj_ar/droe-ar-v1/adapter.safetensors',
      artifactFormat: 'safetensors',
      artifactSha256: VALID_SHA,
      artifactSizeBytes: 256_000_000,
      license: makeVerifiedLicense(),
      verificationProof: createEmptyVerificationProof(),
    });

    advanceToEvaluating(registry, 'droe-ar-v1');

    // Missing all proofs -> blocked
    assert.throws(() => registry.transitionState('droe-ar-v1', 'evaluated_pass'));

    // Partial proof (missing cold reload) -> still blocked
    registry.updateVerificationProof(
      'droe-ar-v1',
      makeCompleteProof({ coldReloadVerified: false })
    );
    assert.equal(
      isVerificationProofComplete(registry.getVersion('droe-ar-v1')!.verificationProof),
      false
    );
    assert.throws(() => registry.transitionState('droe-ar-v1', 'evaluated_pass'));

    // Complete proof -> passes and promotes
    registry.updateVerificationProof('droe-ar-v1', makeCompleteProof());
    registry.transitionState('droe-ar-v1', 'evaluated_pass', { evalReportId: 'eval_1' });
    registry.transitionState('droe-ar-v1', 'approved');
    const promoted = registry.promoteVersion('droe-ar-v1');
    assert.equal(promoted.state, 'promoted');
    assert.equal(registry.getActivePromotedVersion('text')?.versionId, 'droe-ar-v1');
  });

  it('enforces cumulative lineage compatibility and supports instant rollback', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'droe-selfdev-test-'));
    try {
      const registry = new ModelRegistry({ dataDir: tmpDir });
      registry.registerVersion({
        versionId: 'droe-ar-v1',
        projectId: 'proj_ar',
        modality: 'text',
        baseModelId: 'Qwen/Qwen2.5-1.5B-Instruct',
        baseModelRevision: 'rev-1',
        trainingMethod: 'qlora',
        resumeMode: 'scratch',
        datasetId: 'ds_ar_1',
        datasetSha256: VALID_DATASET_SHA,
        logicalArtifactUri: 'droe://artifacts/proj_ar/droe-ar-v1/adapter.safetensors',
        artifactFormat: 'safetensors',
        artifactSha256: VALID_SHA,
        artifactSizeBytes: 120_000_000,
        license: makeVerifiedLicense(),
        verificationProof: makeCompleteProof(),
      });
      advanceToEvaluating(registry, 'droe-ar-v1');
      registry.transitionState('droe-ar-v1', 'evaluated_pass');
      registry.transitionState('droe-ar-v1', 'approved');
      registry.promoteVersion('droe-ar-v1');

      // Mismatched baseModelRevision for continue_adapter -> blocked
      assert.throws(() =>
        registry.registerVersion({
          versionId: 'droe-ar-v2-bad',
          projectId: 'proj_ar',
          modality: 'text',
          baseModelId: 'Qwen/Qwen2.5-1.5B-Instruct',
          baseModelRevision: 'rev-DIFFERENT',
          trainingMethod: 'qlora',
          resumeMode: 'continue_adapter',
          parentVersionId: 'droe-ar-v1',
          datasetId: 'ds_ar_2',
          datasetSha256: VALID_DATASET_SHA,
          logicalArtifactUri: 'droe://artifacts/proj_ar/droe-ar-v2/adapter.safetensors',
          artifactFormat: 'safetensors',
          artifactSha256: VALID_SHA,
          artifactSizeBytes: 125_000_000,
          license: makeVerifiedLicense(),
          verificationProof: makeCompleteProof(),
        })
      );

      // Valid cumulative v2
      registry.registerVersion({
        versionId: 'droe-ar-v2',
        projectId: 'proj_ar',
        modality: 'text',
        baseModelId: 'Qwen/Qwen2.5-1.5B-Instruct',
        baseModelRevision: 'rev-1',
        trainingMethod: 'qlora',
        resumeMode: 'continue_adapter',
        parentVersionId: 'droe-ar-v1',
        datasetId: 'ds_ar_2',
        datasetSha256: VALID_DATASET_SHA,
        datasetDeltaRef: 'delta-v1-to-v2',
        replayDatasetMixRatio: 0.25,
        logicalArtifactUri: 'droe://artifacts/proj_ar/droe-ar-v2/adapter.safetensors',
        artifactFormat: 'safetensors',
        artifactSha256: VALID_SHA,
        artifactSizeBytes: 125_000_000,
        license: makeVerifiedLicense(),
        verificationProof: makeCompleteProof(),
      });
      advanceToEvaluating(registry, 'droe-ar-v2');
      registry.transitionState('droe-ar-v2', 'evaluated_pass');
      registry.transitionState('droe-ar-v2', 'approved');
      const v2Promoted = registry.promoteVersion('droe-ar-v2');
      assert.equal(v2Promoted.promotedPreviousVersionId, 'droe-ar-v1');
      assert.equal(registry.getActivePromotedVersion('text')?.versionId, 'droe-ar-v2');
      assert.deepEqual(
        registry.getLineageChain('droe-ar-v2').map((v) => v.versionId),
        ['droe-ar-v2', 'droe-ar-v1']
      );

      // Record an in-flight experiment and verify restart recovery
      registry.recordExperiment({
        experimentId: 'exp_running_01',
        projectId: 'proj_ar',
        versionId: 'droe-ar-v2',
        jobId: 'job_002',
        workerId: 'kaggle-t4',
        status: 'running',
        resumeMode: 'exact_checkpoint',
        parentVersionId: 'droe-ar-v1',
        checkpointUri: 'droe://artifacts/proj_ar/ckpt-50',
        optimizerStateUri: 'droe://artifacts/proj_ar/ckpt-50/optimizer.safetensors',
        startedAt: Date.now(),
      });

      // Reload fresh registry instance from disk
      const reloaded = new ModelRegistry({ dataDir: tmpDir });
      assert.equal(reloaded.getActivePromotedVersion('text')?.versionId, 'droe-ar-v2');
      const exp = reloaded.listExperiments('proj_ar')[0];
      assert.equal(exp?.status, 'paused_checkpoint');

      // Instant rollback restores v1 without deleting v2
      const rb = reloaded.rollbackModality('text');
      assert.equal(rb.rolledBackVersion.versionId, 'droe-ar-v2');
      assert.equal(rb.rolledBackVersion.state, 'rolled_back');
      assert.equal(rb.restoredVersion.versionId, 'droe-ar-v1');
      assert.equal(reloaded.getActivePromotedVersion('text')?.versionId, 'droe-ar-v1');
      assert.equal(reloaded.listVersions({ modality: 'text' }).length, 2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps SelfDevAgentConfig isolated from main chat provider contract', () => {
    const cfg: SelfDevAgentConfig = {
      providerId: 'open-weight',
      modelId: 'qwen2.5-3b-instruct',
      routingPreference: 'free-first',
      privacyBoundary: 'self_hosted',
      fallbackProviderIds: ['droe-custom'],
      isolatedFromMainChat: true,
    };
    assert.equal(cfg.isolatedFromMainChat, true);
    assert.notEqual(cfg.providerId, 'gemini');
  });
});
