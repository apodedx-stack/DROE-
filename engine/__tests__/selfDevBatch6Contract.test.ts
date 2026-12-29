import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildWorkerHmacHeaders,
  RemoteHttpWorkerAdapter,
} from '../selfdev/remoteHttpWorkerAdapter.ts';

/**
 * [REAL LOCAL CONTRACT TEST]
 * Spawns the real Python `droe-training-worker` HTTP server on an ephemeral
 * loopback port and verifies exact wire-protocol & HMAC-SHA256 compatibility
 * with DROE's `RemoteHttpWorkerAdapter`.
 *
 * NOTE: No real GPU exists in this container — the spawned worker runs with
 * honest `no_gpu_present` hardware detection and zero mock GPU claims.
 */

const RUNNER_SCRIPT = `
import json, sys, tempfile
from pathlib import Path
sys.path.insert(0, str(Path("droe-training-worker").resolve()))
from worker.config import WorkerConfig
from worker.service import WorkerService
from worker.http_server import build_http_server

data_dir = Path(sys.argv[1])
secret = sys.argv[2]
cfg = WorkerConfig(
    worker_id="py-contract-worker",
    display_name="Python Contract Worker",
    data_dir=data_dir,
    hmac_secret=secret,
    require_auth=True,
    allow_loopback=True,
    require_https_transfers=False,
)
svc = WorkerService(cfg)
srv = build_http_server("127.0.0.1", 0, svc)
port = srv.server_address[1]
print(json.dumps({"port": port}), flush=True)
try:
    srv.serve_forever()
except KeyboardInterrupt:
    pass
finally:
    srv.server_close()
`;

async function waitForPortLine(child: ReturnType<typeof spawn>): Promise<number> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error('Python worker startup timed out')), 5000);
    child.stdout?.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const nl = buffer.indexOf('\n');
      if (nl !== -1) {
        clearTimeout(timer);
        try {
          const parsed = JSON.parse(buffer.slice(0, nl)) as { port: number };
          resolve(parsed.port);
        } catch (err) {
          reject(err);
        }
      }
    });
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Python worker exited early with code ${code}`));
    });
  });
}

describe('Batch 6 [REAL LOCAL CONTRACT] — RemoteHttpWorkerAdapter <-> droe-training-worker', () => {
  it('authenticates via HMAC-SHA256, reads honest no-GPU capabilities, blocks replay, and refuses unready training jobs', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'droe-py-worker-'));
    const secret = crypto.randomBytes(24).toString('hex');
    const child = spawn('python3', ['-c', RUNNER_SCRIPT, tmpDir, secret], {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    try {
      const port = await waitForPortLine(child);
      const endpointUrl = `http://127.0.0.1:${port}`;

      const adapter = new RemoteHttpWorkerAdapter({
        workerId: 'py-contract-worker',
        endpointUrl,
        hmacSecret: secret,
        allowLoopback: true,
        requireHttps: false,
        maxRetries: 0,
        timeoutMs: 3000,
      });

      // 1. Live probe() succeeds with HMAC-SHA256 and reports honest null VRAM
      const probe = await adapter.probe();
      assert.equal(probe.connected, true);
      assert.equal(probe.connectionState, 'connected');
      assert.equal(probe.capabilities?.workerId, 'py-contract-worker');
      assert.equal(probe.capabilities?.supportsResume, true);
      assert.equal(probe.capabilities?.availableVramGb, null);
      assert.deepEqual(probe.capabilities?.modalities, []);

      // 2. Unauthenticated call is rejected with 401
      const unauthRes = await fetch(`${endpointUrl}/v1/capabilities`);
      assert.equal(unauthRes.status, 401);

      // 3. Replay attack with exact same signed headers is rejected with 401
      const fixedTs = Date.now();
      const signedHeaders = buildWorkerHmacHeaders({
        secret,
        method: 'GET',
        pathname: '/v1/capabilities',
        bodyText: '',
        timestampMs: fixedTs,
      });
      const first = await fetch(`${endpointUrl}/v1/capabilities`, { headers: signedHeaders });
      assert.equal(first.status, 200);
      const replay = await fetch(`${endpointUrl}/v1/capabilities`, { headers: signedHeaders });
      assert.equal(replay.status, 401);
      const replayBody = (await replay.json()) as { error?: { code?: string } };
      assert.equal(replayBody.error?.code, 'REPLAY_DETECTED');

      // 4a. Missing license is rejected locally by RemoteHttpWorkerAdapter (never reaches worker)
      await assert.rejects(
        () =>
          adapter.submitJob({
            idempotencyKey: 'contract-nolic-1',
            spec: {
              jobId: 'contract-nolic-job-1',
              projectId: 'contract-proj',
              baseModelId: 'org/img-model',
              baseModelRevision: 'deadbeef1234',
              modality: 'text',
              method: 'qlora',
              resumeMode: 'scratch',
              datasetUri: 'droe://datasets/contract-proj/ds-1',
              datasetSha256: 'a'.repeat(64),
              outputArtifactPrefix: 'droe://artifacts/contract-proj/v1',
              hyperparams: {
                epochs: 1,
                batchSize: 1,
                gradientAccumulationSteps: 1,
                learningRate: 0.0001,
                precision: 'nf4',
                gradientCheckpointing: true,
              },
              requireSafetensorsOnly: true,
              approvalTokenHash: 'b'.repeat(64),
            },
          }),
        /license/i
      );

      // 4b. Commercial project with non-commercial dataset license is rejected
      await assert.rejects(
        () =>
          adapter.submitJob({
            idempotencyKey: 'contract-nc-1',
            spec: {
              jobId: 'contract-nc-job-1',
              projectId: 'contract-proj',
              baseModelId: 'org/text-model',
              baseModelRevision: 'deadbeef1234',
              modality: 'text',
              method: 'qlora',
              resumeMode: 'scratch',
              datasetUri: 'droe://datasets/contract-proj/ds-1',
              datasetSha256: 'a'.repeat(64),
              outputArtifactPrefix: 'droe://artifacts/contract-proj/v1',
              hyperparams: {
                epochs: 1,
                batchSize: 1,
                gradientAccumulationSteps: 1,
                learningRate: 0.0001,
                precision: 'nf4',
                gradientCheckpointing: true,
              },
              requireSafetensorsOnly: true,
              approvalTokenHash: 'b'.repeat(64),
              requireCommercialUse: true,
              license: {
                spdxId: 'Apache-2.0',
                sourceUrl: 'https://example.com/model',
                commercialUseAllowed: true,
                redistributionAllowed: true,
                attributionRequired: true,
                licenseStatus: 'verified',
                verifiedAt: 1730000000000,
              },
              datasetLicense: {
                spdxId: 'NON_COMMERCIAL',
                sourceUrl: 'https://example.com/ds',
                commercialUseAllowed: false,
                redistributionAllowed: false,
                attributionRequired: true,
                licenseStatus: 'verified',
                verifiedAt: 1730000000000,
              },
            },
          }),
        /commercial/i
      );

      // 4c. Real RemoteHttpWorkerAdapter submitJob with verified license reaches worker; unready image backend returns 503
      await assert.rejects(
        () =>
          adapter.submitJob({
            idempotencyKey: 'contract-img-1',
            spec: {
              jobId: 'contract-img-job-1',
              projectId: 'contract-proj',
              baseModelId: 'org/img-model',
              baseModelRevision: 'deadbeef1234',
              modality: 'image',
              method: 'lora',
              resumeMode: 'scratch',
              datasetUri: 'droe://datasets/contract-proj/ds-1',
              datasetSha256: 'a'.repeat(64),
              outputArtifactPrefix: 'droe://artifacts/contract-proj/v1',
              hyperparams: {
                epochs: 1,
                batchSize: 1,
                gradientAccumulationSteps: 1,
                learningRate: 0.0001,
                precision: 'bf16',
                gradientCheckpointing: true,
              },
              requireSafetensorsOnly: true,
              approvalTokenHash: 'b'.repeat(64),
              license: {
                spdxId: 'Apache-2.0',
                sourceUrl: 'https://example.com/img-model',
                commercialUseAllowed: true,
                redistributionAllowed: true,
                attributionRequired: true,
                licenseStatus: 'verified',
                verifiedAt: 1730000000000,
              },
            },
          }),
        /503/
      );

      // 5. Public /v1/health exposes zero secrets
      const healthRes = await fetch(`${endpointUrl}/v1/health`);
      assert.equal(healthRes.status, 200);
      const healthText = await healthRes.text();
      assert.ok(!healthText.includes(secret));
      const healthJson = JSON.parse(healthText) as { ok: boolean; authConfigured: boolean };
      assert.equal(healthJson.ok, true);
      assert.equal(healthJson.authConfigured, true);

      // 6. Restart reconciliation with unknown job fails gracefully (never claims running)
      const reconciled = await adapter.reconcileJob('missing-job-id', {
        experimentId: 'exp-1',
        projectId: 'contract-proj',
        versionId: 'v1',
        jobId: 'missing-job-id',
        workerId: 'py-contract-worker',
        status: 'running',
        resumeMode: 'scratch',
        checkpointUri: 'local://missing/ckpt',
        startedAt: Date.now() - 1000,
        updatedAt: Date.now() - 1000,
      });
      assert.equal(reconciled.state, 'paused_checkpoint');
      assert.equal(reconciled.recoveredFromWorker, false);
    } finally {
      child.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
        setTimeout(resolve, 1000);
      });
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
