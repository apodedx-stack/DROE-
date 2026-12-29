import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { ActionApprovalGate } from '../agent/actionApprovalGate.ts';
import { EngineManager } from '../core/EngineManager.ts';
import { createDevControlRouter } from '../dev/devControlRouter.ts';
import { DevTelemetryService } from '../dev/devTelemetryService.ts';
import { createEngineApiRouter } from '../server/apiRouter.ts';

function createTempDevHarness() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'droe-dev-test-'));
  const devTelemetry = new DevTelemetryService({ dataDir: tempDir });
  const actionGate = new ActionApprovalGate();
  const engineManager = new EngineManager();

  const app = express();
  app.use(
    '/api/engine',
    createEngineApiRouter(engineManager, {
      actionGate,
      devTelemetry,
    })
  );
  app.use(
    '/api/dev',
    createDevControlRouter({
      engineManager,
      actionGate,
      devTelemetry,
      dataDir: tempDir,
    })
  );

  return { tempDir, devTelemetry, actionGate, engineManager, app };
}

test('Developer API allows direct personal-mode access to all 10 sections and feature probes', async () => {
  const { tempDir, app } = createTempDevHarness();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    for (const endpoint of [
      '/api/dev/overview',
      '/api/dev/engine',
      '/api/dev/features',
      '/api/dev/agents',
      '/api/dev/media',
      '/api/dev/storage',
      '/api/dev/logs',
      '/api/dev/settings',
      '/api/dev/continuity',
    ]) {
      const okRes = await fetch(`${baseUrl}${endpoint}`);
      assert.equal(okRes.status, 200, `Expected 200 for personal mode on ${endpoint}`);
      assert.equal(okRes.headers.get('cache-control'), 'no-store');
      assert.equal(okRes.headers.get('x-content-type-options'), 'nosniff');
    }

    const featPayload = (await (await fetch(`${baseUrl}/api/dev/features`)).json()) as {
      features: Array<{ id: string; testable: boolean }>;
    };
    assert.ok(featPayload.features.length >= 10);
    for (const feat of featPayload.features.filter((f) => f.testable && f.id !== 'web-search')) {
      const probeRes = await fetch(`${baseUrl}/api/dev/features/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ featureId: feat.id }),
      });
      assert.equal(probeRes.status, 200, `Expected 200 for feature probe ${feat.id}`);
    }
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Developer API masks all secrets, redacts agent approval tokens, enforces confirmed=true on mutations, and supports maintenance lock', async () => {
  const prevOpenWeightKey = process.env.DROE_OPEN_WEIGHT_API_KEY;
  const prevCustomKey = process.env.DROE_CUSTOM_MODEL_API_KEY;
  const prevMediaImgKey = process.env.DROE_MEDIA_IMAGE_API_KEY;

  process.env.DROE_OPEN_WEIGHT_API_KEY = 'sk-super-secret-llm-key-value';
  process.env.DROE_CUSTOM_MODEL_API_KEY = 'sk-super-secret-custom-key-value';
  process.env.DROE_MEDIA_IMAGE_API_KEY = 'sk-super-secret-img-key-value';

  const { tempDir, actionGate, app } = createTempDevHarness();
  const createdPlan = actionGate.createPlan({
    goal: 'إنشاء خطة إطلاق تجريبية',
    projectId: 'proj-sec',
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const jsonHeaders = { 'Content-Type': 'application/json' };

    // 1. Settings readiness MUST mask secrets and never include raw secret values anywhere
    const settingsRes = await fetch(`${baseUrl}/api/dev/settings`);
    assert.equal(settingsRes.status, 200);
    const settingsText = await settingsRes.text();
    assert.equal(settingsText.includes('sk-super-secret-llm-key-value'), false);
    assert.equal(settingsText.includes('sk-super-secret-custom-key-value'), false);
    assert.equal(settingsText.includes('sk-super-secret-img-key-value'), false);
    const settingsJson = JSON.parse(settingsText) as {
      securityPosture: { personalDirectMode: boolean; secretsStrippedFromClient: boolean };
    };
    assert.equal(settingsJson.securityPosture.personalDirectMode, true);
    assert.equal(settingsJson.securityPosture.secretsStrippedFromClient, true);

    // 2. Agent monitor MUST NOT leak any per-step single-use approvalToken or tokenHash
    const agentsText = await (await fetch(`${baseUrl}/api/dev/agents`)).text();
    for (const step of createdPlan.steps) {
      if (step.approvalToken) {
        assert.equal(agentsText.includes(step.approvalToken), false);
      }
    }
    assert.equal(agentsText.includes('tokenHash'), false);

    // 3. Sensitive mutations MUST reject without confirmed: true
    for (const reqSpec of [
      { url: '/api/dev/engine/config', body: { action: 'reset' } },
      { url: '/api/dev/logs/clear', body: { scope: 'errors' } },
      { url: '/api/dev/settings/maintenance', body: { enabled: true } },
      { url: '/api/dev/continuity/restore', body: { checkpointId: 'non-existent' } },
    ]) {
      const blocked = await fetch(`${baseUrl}${reqSpec.url}`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify(reqSpec.body),
      });
      assert.equal(
        blocked.status,
        403,
        `Expected 403 APPROVAL_REQUIRED on unconfirmed ${reqSpec.url}`
      );
    }

    // 4. Continuity checkpoint create + confirmed restore work cleanly
    const cpRes = await fetch(`${baseUrl}/api/dev/continuity/checkpoints`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ label: 'نقطة فحص آمنة' }),
    });
    assert.equal(cpRes.status, 200);
    const cpJson = (await cpRes.json()) as { checkpoint: { id: string; label: string } };
    assert.equal(cpJson.checkpoint.label, 'نقطة فحص آمنة');

    const restoreRes = await fetch(`${baseUrl}/api/dev/continuity/restore`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ checkpointId: cpJson.checkpoint.id, confirmed: true }),
    });
    assert.equal(restoreRes.status, 200);

    // 5. Maintenance read-only toggle blocks mutations with 423 until disabled
    const maintOn = await fetch(`${baseUrl}/api/dev/settings/maintenance`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ enabled: true, confirmed: true }),
    });
    assert.equal(maintOn.status, 200);

    const blockedInMaint = await fetch(`${baseUrl}/api/dev/logs/clear`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ scope: 'errors', confirmed: true }),
    });
    assert.equal(blockedInMaint.status, 423);

    const maintOff = await fetch(`${baseUrl}/api/dev/settings/maintenance`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ enabled: false, confirmed: true }),
    });
    assert.equal(maintOff.status, 200);

    // 6. Diagnostics health executes cleanly
    const healthDiag = await fetch(`${baseUrl}/api/dev/diagnostics/run`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ suite: 'health' }),
    });
    assert.equal(healthDiag.status, 200);
    const healthDiagJson = (await healthDiag.json()) as { passed: boolean; suite: string };
    assert.equal(healthDiagJson.suite, 'health');
    assert.equal(healthDiagJson.passed, true);
  } finally {
    if (prevOpenWeightKey === undefined) delete process.env.DROE_OPEN_WEIGHT_API_KEY;
    else process.env.DROE_OPEN_WEIGHT_API_KEY = prevOpenWeightKey;
    if (prevCustomKey === undefined) delete process.env.DROE_CUSTOM_MODEL_API_KEY;
    else process.env.DROE_CUSTOM_MODEL_API_KEY = prevCustomKey;
    if (prevMediaImgKey === undefined) delete process.env.DROE_MEDIA_IMAGE_API_KEY;
    else process.env.DROE_MEDIA_IMAGE_API_KEY = prevMediaImgKey;

    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
