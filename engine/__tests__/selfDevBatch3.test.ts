import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  DatasetManager,
  inspectZipCentralDirectory,
  validateArchiveSafetyEntries,
} from '../selfdev/datasetManager.ts';
import {
  exportTrainingPlanToNotebook,
  writeExportedNotebookToDir,
} from '../selfdev/notebookExportAdapter.ts';
import {
  buildWorkerHmacHeaders,
  loadRemoteWorkerConfigFromEnv,
  RemoteHttpWorkerAdapter,
  validateSafeWorkerEndpoint,
} from '../selfdev/remoteHttpWorkerAdapter.ts';
import {
  reconcileExperimentsAfterRestart,
  sanitizeWorkerLogText,
  UnconfiguredTrainingWorker,
} from '../selfdev/trainingWorkerPort.ts';
import type {
  DatasetRecord,
  ExperimentRecord,
  LicenseMetadata,
  TrainingJobSpec,
} from '../selfdev/types.ts';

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

function verifiedApacheLicense(): LicenseMetadata {
  return {
    spdxId: 'Apache-2.0',
    sourceUrl: 'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct',
    commercialUseAllowed: true,
    redistributionAllowed: true,
    attributionRequired: true,
    licenseStatus: 'verified',
    verifiedAt: 1_760_000_000_000,
    reviewedBy: 'dev-test',
  };
}

function makeSampleJobSpec(datasetSha256: string, overrides?: Partial<TrainingJobSpec>): TrainingJobSpec {
  return {
    jobId: 'job_batch3_001',
    projectId: 'proj_arabic_llm',
    baseModelId: 'Qwen/Qwen2.5-1.5B-Instruct',
    baseModelRevision: 'a89f2c71e00112233445566778899aabbccddeef',
    modality: 'text',
    method: 'qlora',
    resumeMode: 'scratch',
    datasetUri: 'droe://datasets/proj_arabic_llm/ds_arabic_v1/v1',
    datasetSha256,
    outputArtifactPrefix: 'droe://artifacts/proj_arabic_llm/ver_001',
    hyperparams: {
      epochs: 2,
      batchSize: 2,
      gradientAccumulationSteps: 8,
      learningRate: 2e-4,
      loraRank: 16,
      loraAlpha: 32,
      maxSeqLen: 1024,
      precision: 'nf4',
      gradientCheckpointing: true,
    },
    requireSafetensorsOnly: true,
    approvalTokenHash: 'hash_never_exported_to_notebook',
    license: {
      spdxId: 'Apache-2.0',
      sourceUrl: 'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct',
      commercialUseAllowed: true,
      redistributionAllowed: true,
      attributionRequired: true,
      licenseStatus: 'verified',
      verifiedAt: 1730000000000,
    },
    ...overrides,
  };
}

function makeSampleExperiment(overrides?: Partial<ExperimentRecord>): ExperimentRecord {
  return {
    experimentId: 'exp_001',
    projectId: 'proj_arabic_llm',
    versionId: 'ver_001',
    jobId: 'job_batch3_001',
    workerId: 'test-worker',
    status: 'running',
    resumeMode: 'scratch',
    latestStep: 42,
    latestLoss: 1.24,
    startedAt: 1_760_000_000_000,
    updatedAt: 1_760_000_010_000,
    ...overrides,
  };
}

/**
 * Crafts a minimal valid ZIP file containing only Central Directory metadata
 * (no compression/inflation needed) to test Zip Bomb, symlink, and traversal rejection.
 */
function buildSyntheticZip(
  filePath: string,
  entries: Array<{
    name: string;
    compressedSize: number;
    uncompressedSize: number;
    isSymlink?: boolean;
  }>
): void {
  const cdParts: Buffer[] = [];
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const header = Buffer.alloc(46 + nameBuf.byteLength);
    header.writeUInt32LE(0x02014b50, 0); // Central directory signature
    header.writeUInt16LE((3 << 8) | 20, 4); // version made by: Unix
    header.writeUInt16LE(20, 6); // version needed
    header.writeUInt32LE(e.compressedSize, 20);
    header.writeUInt32LE(e.uncompressedSize, 24);
    header.writeUInt16LE(nameBuf.byteLength, 28);
    header.writeUInt16LE(0, 30); // extra length
    header.writeUInt16LE(0, 32); // comment length
    const unixMode = e.isSymlink ? 0o120777 : 0o100644;
    header.writeUInt32LE((unixMode << 16) >>> 0, 38);
    nameBuf.copy(header, 46);
    cdParts.push(header);
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.byteLength, 12);
  eocd.writeUInt32LE(0, 16); // central directory offset = 0
  fs.writeFileSync(filePath, Buffer.concat([cdBuf, eocd]));
}

describe('Batch 3 — TrainingWorkerPort & UnconfiguredTrainingWorker', () => {
  it('honestly reports unconfigured state with null GPU VRAM and safe restart reconciliation', async () => {
    const worker = new UnconfiguredTrainingWorker();
    const probe = await worker.probe();
    assert.equal(probe.connected, false);
    assert.equal(probe.connectionState, 'unconfigured');
    assert.equal(worker.getCapabilities().availableVramGb, null);
    assert.equal(worker.getCapabilities().gpuModel, null);

    await assert.rejects(() => worker.getJobStatus('job_123'), /configured/i);

    const results = await reconcileExperimentsAfterRestart(worker, [
      makeSampleExperiment({
        experimentId: 'exp_ckpt',
        jobId: 'job_ckpt',
        checkpointUri: 'droe://artifacts/proj/ver/ckpt-42',
      }),
      makeSampleExperiment({
        experimentId: 'exp_no_ckpt',
        jobId: 'job_no_ckpt',
        checkpointUri: undefined,
      }),
    ]);

    assert.equal(results.length, 2);
    assert.equal(results[0].nextStatus, 'paused_checkpoint');
    assert.equal(results[0].recoveredFromWorker, false);
    assert.equal(results[1].nextStatus, 'interrupted');
    assert.equal(results[1].recoveredFromWorker, false);
  });

  it('sanitizes secrets, HMAC signatures, and presigned query tokens from worker logs', () => {
    const clean = sanitizeWorkerLogText(
      'Authorization: Bearer mySecretToken123 sk-1234567890abcdef1234 hf_abcdefghij1234567890 https://s3.example.com/a?X-Amz-Signature=deadbeef1234&ok=1 X-DROE-Signature: sha256=0123456789abcdef012345'
    );
    assert.equal(clean.includes('mySecretToken123'), false);
    assert.equal(clean.includes('sk-1234567890abcdef1234'), false);
    assert.equal(clean.includes('hf_abcdefghij1234567890'), false);
    assert.equal(clean.includes('deadbeef1234'), false);
    assert.equal(clean.includes('0123456789abcdef012345'), false);
    assert.equal(clean.includes('[REDACTED]'), true);
  });
});

describe('Batch 3 — RemoteHttpWorkerAdapter Security & Resilience', () => {
  it('blocks SSRF targets, metadata IPs, private LAN, obfuscated IPs, credentials, and enforces allowlist', () => {
    const blockedUrls = [
      'http://169.254.169.254/latest/meta-data',
      'http://metadata.google.internal',
      'http://127.0.0.1:8000',
      'http://127.0.0.2:8000',
      'http://localhost:8000',
      'http://10.0.0.5:8080',
      'http://172.16.0.10:8080',
      'http://192.168.1.50:8080',
      'http://[::1]:8000',
      'http://[::ffff:127.0.0.1]:8000',
      'http://0x7f000001:8000',
      'http://2130706433:8000',
      'http://worker.internal:8000',
      'file:///etc/passwd',
      'https://user:pass@gpu.example.com',
      'https://gpu.example.com?evil=1',
    ];

    for (const url of blockedUrls) {
      assert.equal(
        validateSafeWorkerEndpoint(url, { requireHttps: false }),
        null,
        `Expected URL to be blocked: ${url}`
      );
    }

    assert.equal(
      validateSafeWorkerEndpoint('http://gpu.example.com', { requireHttps: true }),
      null
    );
    assert.notEqual(
      validateSafeWorkerEndpoint('https://gpu.example.com', { requireHttps: true }),
      null
    );
    assert.equal(
      validateSafeWorkerEndpoint('https://evil.example.com', {
        allowedHosts: ['gpu.example.com'],
      }),
      null
    );
    assert.notEqual(
      validateSafeWorkerEndpoint('https://gpu.example.com', {
        allowedHosts: ['gpu.example.com'],
      }),
      null
    );
  });

  it('loads worker config strictly from DROE_SELFDEV_WORKER_* env vars', () => {
    assert.equal(
      loadRemoteWorkerConfigFromEnv({
        DROE_ACTIVE_PROVIDER: 'gemini',
        DROE_OPEN_WEIGHT_ENDPOINT: 'https://chat.example.com',
      }),
      null
    );

    const cfg = loadRemoteWorkerConfigFromEnv({
      DROE_SELFDEV_WORKER_URL: 'https://worker.example.com',
      DROE_SELFDEV_WORKER_ID: 'my-gpu-1',
      DROE_SELFDEV_WORKER_ALLOWLIST_HOSTS: 'worker.example.com,backup.example.com',
    });
    assert.equal(cfg?.workerId, 'my-gpu-1');
    assert.deepEqual(cfg?.allowedHosts, ['worker.example.com', 'backup.example.com']);
    assert.equal(cfg?.allowLoopback, false);
  });

  it('rejects HTTP redirects and blocks unsafe presigned transfer URLs', async () => {
    const adapter = new RemoteHttpWorkerAdapter({
      workerId: 'redirect-test',
      endpointUrl: 'https://worker.example.com',
      requireHttps: true,
      fetchImpl: async (_input, init) => {
        assert.equal(init?.redirect, 'manual');
        return new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data/' },
        });
      },
    });

    const probe = await adapter.probe();
    assert.equal(probe.connected, false);
    assert.equal(adapter.hasVerifiedConnection(), false);
    assert.match(probe.reasonAr ?? '', /إعادة التوجيه|SSRF/);

    await assert.rejects(
      () =>
        adapter.submitJob({
          idempotencyKey: 'idem_unsafe_url',
          spec: makeSampleJobSpec('a'.repeat(64)),
          transfers: {
            datasetDownload: {
              method: 'GET',
              url: 'http://169.254.169.254/latest/meta-data/iam',
              logicalUri: 'droe://datasets/p/d/v1',
              expiresAt: Date.now() + 60_000,
            },
          },
        }),
      /internal host|داخلي/i
    );
  });

  it('authenticates with HMAC-SHA256, tracks connection honesty, sanitizes logs, and reconciles jobs over local loopback test server', async () => {
    const testSecret = 'unit-test-hmac-secret-not-real';
    const capturedHeaders: Array<http.IncomingHttpHeaders> = [];
    const server = http.createServer((req, res) => {
      capturedHeaders.push(req.headers);
      let rawBody = '';
      req.on('data', (chunk) => {
        rawBody += String(chunk);
      });
      req.on('end', () => {
        const expected = buildWorkerHmacHeaders({
          secret: testSecret,
          method: req.method ?? 'GET',
          pathname: req.url ?? '/',
          bodyText: rawBody,
          timestampMs: Number(req.headers['x-droe-timestamp']),
        });
        if (req.headers['x-droe-signature'] !== expected['X-DROE-Signature']) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'bad signature' }));
          return;
        }

        if (req.method === 'GET' && req.url === '/v1/capabilities') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              displayName: 'Loopback Test Double',
              modalities: ['text'],
              availableVramGb: 16,
              gpuModel: 'SIMULATED-TEST-GPU',
              supportsResume: true,
              supportsLiveLogs: true,
              costProfile: 'self_hosted',
            })
          );
          return;
        }

        if (req.method === 'POST' && req.url === '/v1/jobs') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jobId: 'job_batch3_001',
              state: 'running',
              progress: { step: 5, totalSteps: 100, updatedAt: Date.now() },
              logs: [
                {
                  timestamp: Date.now(),
                  level: 'info',
                  message: 'Training started with Bearer leaked_token_xyz',
                },
              ],
              updatedAt: Date.now(),
            })
          );
          return;
        }

        if (req.method === 'GET' && req.url === '/v1/jobs/job_batch3_001') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jobId: 'job_batch3_001',
              state: 'paused_checkpoint',
              progress: {
                step: 55,
                loss: 0.91,
                checkpointUri: 'droe://artifacts/proj_arabic_llm/ver_001/ckpt-55',
                updatedAt: Date.now(),
              },
              logs: [],
              updatedAt: Date.now(),
            })
          );
          return;
        }

        if (req.method === 'POST' && req.url === '/v1/jobs/job_batch3_001/cancel') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ accepted: true, state: 'cancelled' }));
          return;
        }

        res.writeHead(404);
        res.end();
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    openServers.push(server);
    const addr = server.address();
    assert(addr && typeof addr === 'object');

    const adapter = new RemoteHttpWorkerAdapter({
      workerId: 'loopback-test',
      endpointUrl: `http://127.0.0.1:${addr.port}`,
      hmacSecret: testSecret,
      allowLoopback: true,
      requireHttps: false,
      retryBaseDelayMs: 10,
    });

    assert.equal(adapter.hasVerifiedConnection(), false);
    assert.equal(adapter.getCapabilities().availableVramGb, null);

    const probe = await adapter.probe();
    assert.equal(probe.connected, true);
    assert.equal(adapter.hasVerifiedConnection(), true);
    assert.equal(adapter.getCapabilities().availableVramGb, 16);

    const submitted = await adapter.submitJob({
      idempotencyKey: 'idem_001',
      spec: makeSampleJobSpec('a'.repeat(64)),
    });
    assert.equal(submitted.state, 'running');
    assert.equal(submitted.logs[0].message.includes('leaked_token_xyz'), false);
    assert.equal(submitted.logs[0].message.includes('[REDACTED]'), true);

    const reconciled = await reconcileExperimentsAfterRestart(adapter, [
      makeSampleExperiment({ jobId: 'job_batch3_001', status: 'running' }),
    ]);
    assert.equal(reconciled[0].nextStatus, 'paused_checkpoint');
    assert.equal(reconciled[0].latestStep, 55);
    assert.equal(reconciled[0].recoveredFromWorker, true);

    const cancel = await adapter.cancelJob('job_batch3_001');
    assert.equal(cancel.accepted, true);
    assert.equal(cancel.state, 'cancelled');
    assert.ok(capturedHeaders.length >= 4);
  });

  it('retries transient 503 errors, opens circuit breaker after repeated failures, and handles timeouts', async () => {
    let transientCalls = 0;
    const retryAdapter = new RemoteHttpWorkerAdapter({
      workerId: 'retry-test',
      endpointUrl: 'https://worker.example.com',
      maxRetries: 2,
      retryBaseDelayMs: 10,
      fetchImpl: async () => {
        transientCalls += 1;
        if (transientCalls === 1) {
          return new Response('unavailable', { status: 503 });
        }
        return new Response(
          JSON.stringify({ displayName: 'Back', modalities: ['text'], availableVramGb: 8 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    });

    const probeOk = await retryAdapter.probe();
    assert.equal(probeOk.connected, true);
    assert.equal(transientCalls, 2);

    let failCalls = 0;
    const cbAdapter = new RemoteHttpWorkerAdapter({
      workerId: 'cb-test',
      endpointUrl: 'https://worker.example.com',
      maxRetries: 0,
      circuitFailureThreshold: 2,
      circuitCooldownMs: 5000,
      fetchImpl: async () => {
        failCalls += 1;
        throw new Error('network down');
      },
    });

    assert.equal((await cbAdapter.probe()).connected, false);
    assert.equal((await cbAdapter.probe()).connected, false);
    assert.equal(cbAdapter.getConnectionState(), 'circuit_open');
    const fastFail = await cbAdapter.probe();
    assert.equal(fastFail.connected, false);
    assert.equal(fastFail.connectionState, 'circuit_open');
    assert.equal(failCalls, 2, 'circuit breaker must short-circuit third call');

    const timeoutAdapter = new RemoteHttpWorkerAdapter({
      workerId: 'timeout-test',
      endpointUrl: 'https://worker.example.com',
      timeoutMs: 100,
      maxRetries: 0,
      fetchImpl: async (_url, init) => {
        await new Promise<void>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason ?? new DOMException('Timeout', 'TimeoutError'));
          });
        });
        throw new Error('unreachable');
      },
    });

    const timedOut = await timeoutAdapter.probe();
    assert.equal(timedOut.connected, false);
    assert.match(timedOut.reasonEn ?? '', /Timed out/i);
  });
});

describe('Batch 3 — NotebookExportAdapter', () => {
  it('exports a portable, non-executed .ipynb with license notices and pinned libraries', () => {
    const outDir = makeTempDir('droe-nb-');
    const dataset: DatasetRecord = {
      datasetId: 'ds_arabic_v1',
      projectId: 'proj_arabic_llm',
      name: 'Arabic Clean Corpus',
      logicalUri: 'droe://datasets/proj_arabic_llm/ds_arabic_v1/v1',
      sha256: 'b'.repeat(64),
      sizeBytes: 2048,
      recordCount: 20,
      languages: ['ar'],
      sourceDescription: 'Curated public-domain Arabic instructions',
      containsClosedApiOutputs: false,
      license: verifiedApacheLicense(),
      createdAt: Date.now(),
    };

    const result = exportTrainingPlanToNotebook({
      spec: makeSampleJobSpec(dataset.sha256),
      baseModelLicense: verifiedApacheLicense(),
      dataset,
      targetPlatform: 'kaggle',
    });

    assert.equal(result.executed, false);
    assert.equal(result.metadata.executed, false);
    assert.equal(result.metadata.executionStatus, 'exported_only');
    assert.equal(result.notebookObject.nbformat, 4);
    assert.equal(result.notebookJson.includes('hash_never_exported_to_notebook'), false);
    assert.equal(result.notebookJson.includes('safetensors'), true);
    assert.equal(result.notebookJson.includes('Apache-2.0'), true);
    assert.equal(result.metadata.libraryPins.some((p) => p.packageName === 'peft'), true);

    const written = writeExportedNotebookToDir(result, outDir);
    assert.equal(fs.existsSync(written.notebookPath), true);
    assert.equal(fs.existsSync(written.metadataPath), true);
  });

  it('rejects secrets, sensitive local paths, unknown licenses, and closed-API distillation datasets', () => {
    const validDataset: DatasetRecord = {
      datasetId: 'ds_valid',
      projectId: 'proj_arabic_llm',
      name: 'Valid DS',
      logicalUri: 'droe://datasets/proj_arabic_llm/ds_valid/v1',
      sha256: 'c'.repeat(64),
      sizeBytes: 100,
      recordCount: 2,
      languages: ['ar'],
      sourceDescription: 'Open source dataset',
      containsClosedApiOutputs: false,
      license: verifiedApacheLicense(),
      createdAt: Date.now(),
    };

    assert.throws(
      () =>
        exportTrainingPlanToNotebook({
          spec: makeSampleJobSpec(validDataset.sha256),
          baseModelLicense: verifiedApacheLicense(),
          dataset: validDataset,
          experimentNotes: 'Do not leak sk-1234567890abcdefghijklmnop',
        }),
      /secret|سري/i
    );

    assert.throws(
      () =>
        exportTrainingPlanToNotebook({
          spec: makeSampleJobSpec(validDataset.sha256),
          baseModelLicense: verifiedApacheLicense(),
          dataset: validDataset,
          experimentNotes: 'Copy from /Users/alice/private/keys',
        }),
      /local filesystem path|مسار محلي حساس/i
    );

    assert.throws(
      () =>
        exportTrainingPlanToNotebook({
          spec: makeSampleJobSpec(validDataset.sha256),
          baseModelLicense: verifiedApacheLicense(),
          dataset: {
            ...validDataset,
            containsClosedApiOutputs: true,
          },
        }),
      /closed-API|مخرجات APIs مغلقة/i
    );

    assert.throws(
      () =>
        exportTrainingPlanToNotebook({
          spec: makeSampleJobSpec(validDataset.sha256),
          baseModelLicense: { ...verifiedApacheLicense(), spdxId: 'UNKNOWN' },
          dataset: validDataset,
        }),
      /UNKNOWN/i
    );
  });
});

describe('Batch 3 — DatasetManager Streaming, Versioning & Security', () => {
  it('streams multi-chunk datasets, enforces immutable versions, verifies SHA-256, and exports cleanly', async () => {
    const dataDir = makeTempDir('droe-ds-store-');
    const srcDir = makeTempDir('droe-ds-src-');
    const exportDir = makeTempDir('droe-ds-export-');

    const lines: string[] = [];
    for (let i = 0; i < 4000; i += 1) {
      lines.push(JSON.stringify({ id: i, text: 'مرحباً بك في نظام DROE لتطوير النماذج العربية.' }));
    }
    const content = lines.join('\n') + '\n';
    const fileV1 = path.join(srcDir, 'arabic_v1.jsonl');
    fs.writeFileSync(fileV1, content, 'utf8');
    const expectedSha = crypto.createHash('sha256').update(content, 'utf8').digest('hex');

    const manager = new DatasetManager(dataDir);
    const v1 = await manager.importDatasetFileStream({
      datasetId: 'ds_ar_v1',
      projectId: 'proj_arabic_llm',
      name: 'Arabic Corpus',
      version: 'v1',
      sourceFilePath: fileV1,
      languages: ['ar'],
      sourceDescription: 'Synthetic unit test corpus',
      containsClosedApiOutputs: false,
      license: verifiedApacheLicense(),
    });

    assert.equal(v1.sha256, expectedSha);
    assert.equal(v1.recordCount, 4000);
    assert.ok(v1.sizeBytes > 256 * 1024);

    // Immutable version check
    await assert.rejects(
      () =>
        manager.importDatasetFileStream({
          datasetId: 'ds_ar_v1',
          projectId: 'proj_arabic_llm',
          name: 'Arabic Corpus',
          version: 'v1',
          sourceFilePath: fileV1,
          languages: ['ar'],
          sourceDescription: 'Duplicate',
          containsClosedApiOutputs: false,
          license: verifiedApacheLicense(),
        }),
      /already exists|مسجلة مسبقاً/i
    );

    const v2 = await manager.importDatasetFileStream({
      datasetId: 'ds_ar_v2',
      projectId: 'proj_arabic_llm',
      name: 'Arabic Corpus',
      version: 'v2',
      parentDatasetId: 'ds_ar_v1',
      sourceFilePath: fileV1,
      languages: ['ar'],
      sourceDescription: 'V2 continuation test',
      containsClosedApiOutputs: false,
      license: verifiedApacheLicense(),
    });
    assert.equal(v2.parentDatasetId, 'ds_ar_v1');

    const integrityOk = await manager.verifyDatasetIntegrity('ds_ar_v1');
    assert.equal(integrityOk.ok, true);

    const exported = await manager.exportDatasetStream('ds_ar_v1', exportDir);
    assert.equal(fs.existsSync(exported.dataFilePath), true);
    assert.equal(fs.existsSync(exported.manifestPath), true);
    assert.equal(fs.existsSync(exported.noticePath), true);

    // Tamper stored blob and confirm integrity check catches it
    const storedBlob = path.join(dataDir, 'selfdev', 'datasets', 'files', `${v1.sha256}.data`);
    fs.writeFileSync(storedBlob, Buffer.from('corrupted', 'utf8'));
    const integrityBad = await manager.verifyDatasetIntegrity('ds_ar_v1');
    assert.equal(integrityBad.ok, false);
    await assert.rejects(
      () => manager.assertDatasetUsableForTraining('ds_ar_v1'),
      /حجم|SHA-256|failed/i
    );
  });

  it('blocks symlinks, dangerous extensions, disguised executables, and invalid licenses', async () => {
    const dataDir = makeTempDir('droe-ds-sec-store-');
    const srcDir = makeTempDir('droe-ds-sec-src-');
    const manager = new DatasetManager(dataDir);

    const safeFile = path.join(srcDir, 'safe.jsonl');
    fs.writeFileSync(safeFile, '{"text":"hello"}\n', 'utf8');

    // Symlink rejected
    const symlinkPath = path.join(srcDir, 'link.jsonl');
    fs.symlinkSync(safeFile, symlinkPath);
    await assert.rejects(
      () =>
        manager.importDatasetFileStream({
          datasetId: 'ds_symlink',
          projectId: 'proj_sec',
          name: 'Symlink',
          version: 'v1',
          sourceFilePath: symlinkPath,
          languages: ['en'],
          sourceDescription: 'test',
          containsClosedApiOutputs: false,
          license: verifiedApacheLicense(),
        }),
      /symlink|رابط رمزي/i
    );

    // Dangerous extension rejected
    const exePath = path.join(srcDir, 'payload.sh');
    fs.writeFileSync(exePath, 'echo hi\n', 'utf8');
    await assert.rejects(
      () =>
        manager.importDatasetFileStream({
          datasetId: 'ds_exe',
          projectId: 'proj_sec',
          name: 'Shell',
          version: 'v1',
          sourceFilePath: exePath,
          languages: ['en'],
          sourceDescription: 'test',
          containsClosedApiOutputs: false,
          license: verifiedApacheLicense(),
        }),
      /\.sh|تنفيذي/i
    );

    // Disguised ELF executable magic bytes renamed to .jsonl rejected
    const disguisedElf = path.join(srcDir, 'disguised.jsonl');
    fs.writeFileSync(disguisedElf, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]));
    await assert.rejects(
      () =>
        manager.importDatasetFileStream({
          datasetId: 'ds_elf',
          projectId: 'proj_sec',
          name: 'ELF',
          version: 'v1',
          sourceFilePath: disguisedElf,
          languages: ['en'],
          sourceDescription: 'test',
          containsClosedApiOutputs: false,
          license: verifiedApacheLicense(),
        }),
      /ELF|تنفيذي/i
    );

    // Non-commercial rejected when commercial use required
    await assert.rejects(
      () =>
        manager.importDatasetFileStream({
          datasetId: 'ds_nc',
          projectId: 'proj_sec',
          name: 'NC Dataset',
          version: 'v1',
          sourceFilePath: safeFile,
          languages: ['en'],
          sourceDescription: 'test',
          containsClosedApiOutputs: false,
          license: {
            ...verifiedApacheLicense(),
            spdxId: 'NON_COMMERCIAL',
            commercialUseAllowed: false,
          },
          licensePolicy: { requireCommercialUse: true },
        }),
      /commercial|التجاري/i
    );

    // UNKNOWN license rejected
    await assert.rejects(
      () =>
        manager.importDatasetFileStream({
          datasetId: 'ds_unknown',
          projectId: 'proj_sec',
          name: 'Unknown License',
          version: 'v1',
          sourceFilePath: safeFile,
          languages: ['en'],
          sourceDescription: 'test',
          containsClosedApiOutputs: false,
          license: { ...verifiedApacheLicense(), spdxId: 'UNKNOWN' },
        }),
      /UNKNOWN/i
    );
  });

  it('blocks Path Traversal, Zip Bombs, and symlinks inside ZIP central directory before extraction', () => {
    const dir = makeTempDir('droe-zip-');

    assert.throws(
      () =>
        validateArchiveSafetyEntries([
          { entryName: '../../etc/passwd', compressedSizeBytes: 10, uncompressedSizeBytes: 20 },
        ]),
      /traversal|اجتياز/i
    );

    assert.throws(
      () =>
        validateArchiveSafetyEntries([
          { entryName: 'data/ok.jsonl', compressedSizeBytes: 10, uncompressedSizeBytes: 20 },
          { entryName: 'data/evil.exe', compressedSizeBytes: 10, uncompressedSizeBytes: 20 },
        ]),
      /\.exe|تنفيذي/i
    );

    const bombZip = path.join(dir, 'bomb.zip');
    buildSyntheticZip(bombZip, [
      { name: 'data/huge.jsonl', compressedSize: 100, uncompressedSize: 50_000_000 },
    ]);
    assert.throws(() => inspectZipCentralDirectory(bombZip), /compression ratio|Zip Bomb/i);

    const symlinkZip = path.join(dir, 'symlink.zip');
    buildSyntheticZip(symlinkZip, [
      { name: 'data/link.jsonl', compressedSize: 20, uncompressedSize: 20, isSymlink: true },
    ]);
    assert.throws(() => inspectZipCentralDirectory(symlinkZip), /symlink|رابط رمزي/i);

    const traversalZip = path.join(dir, 'traversal.zip');
    buildSyntheticZip(traversalZip, [
      { name: '../escape.jsonl', compressedSize: 20, uncompressedSize: 20 },
    ]);
    assert.throws(() => inspectZipCentralDirectory(traversalZip), /traversal|اجتياز/i);

    const safeZip = path.join(dir, 'safe.zip');
    buildSyntheticZip(safeZip, [
      { name: 'data/train.jsonl', compressedSize: 1024, uncompressedSize: 4096 },
    ]);
    const checked = inspectZipCentralDirectory(safeZip);
    assert.equal(checked.ok, true);
    assert.equal(checked.totalUncompressedBytes, 4096);
  });
});
