import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import express from 'express';
import {
  AgentCore,
  createBatch7CSandboxTools,
  type AgentSseEvent,
} from '../selfdev/agent/agentCore.ts';
import { AgentModelAdapter } from '../selfdev/agent/agentModelAdapter.ts';
import { DevMemoryStore } from '../selfdev/agent/devMemoryStore.ts';
import { ProjectIndexer } from '../selfdev/agent/projectIndexer.ts';
import {
  SandboxWorkspaceManager,
  computeUnifiedDiff,
  resolveConfinedSandboxPath,
} from '../selfdev/agent/sandboxWorkspace.ts';
import { LocalDiskArtifactStore } from '../selfdev/artifactStorePort.ts';
import { DatasetManager } from '../selfdev/datasetManager.ts';
import { EvalRunner } from '../selfdev/evalRunner.ts';
import { ModelCatalog } from '../selfdev/modelCatalog.ts';
import { ModelRegistry } from '../selfdev/modelRegistry.ts';
import { SelfDevAgentProvider } from '../selfdev/selfDevAgentProvider.ts';
import { SelfDevOrchestrator } from '../selfdev/selfDevOrchestrator.ts';
import { createSelfDevRouter } from '../selfdev/selfDevRouter.ts';
import { UnconfiguredTrainingWorker } from '../selfdev/trainingWorkerPort.ts';
import type {
  EngineStreamChunk,
  ModelDescriptor,
  ModelProvider,
  ProviderGenerateInput,
} from '../types.ts';

function sha256Tree(rootDir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = path.join(dir, item.name);
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory()) {
        if (item.name === 'node_modules') continue;
        walk(abs);
      } else if (item.isFile()) {
        const rel = path.relative(rootDir, abs).replace(/\\/g, '/');
        out[rel] = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
      }
    }
  };
  walk(rootDir);
  return out;
}

function makeFixture() {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'droe-7c-test-'));
  const projectRoot = path.join(baseDir, 'project');
  const dataDir = path.join(baseDir, 'data');
  const outsideDir = path.join(baseDir, 'outside');
  fs.mkdirSync(path.join(projectRoot, 'src'), { recursive: true });
  fs.mkdirSync(path.join(projectRoot, 'engine'), { recursive: true });
  fs.mkdirSync(path.join(projectRoot, '.droe-data'), { recursive: true });
  fs.mkdirSync(path.join(projectRoot, '.restore-points'), { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  // Normal source files
  fs.writeFileSync(
    path.join(projectRoot, 'src', 'hello.ts'),
    'export function greet(name: string): string {\n  return `Hello, ${name}`;\n}\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(projectRoot, 'engine', 'math.ts'),
    'export const add = (a: number, b: number) => a + b;\nexport const mul = (a: number, b: number) => a * b;\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(projectRoot, 'src', 'removeMe.ts'),
    'export const obsolete = true;\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(projectRoot, 'src', 'dup.ts'),
    'const x = 1;\nconst y = 1;\n',
    'utf8'
  );

  // Sensitive / excluded files that must NEVER be copied or accessible
  fs.writeFileSync(path.join(projectRoot, '.env'), 'SECRET_KEY=top_secret_env_value_12345\n', 'utf8');
  fs.writeFileSync(path.join(projectRoot, '.env.local'), 'API_TOKEN=sk-1234567890abcdef\n', 'utf8');
  fs.writeFileSync(path.join(projectRoot, 'server.key'), '-----BEGIN PRIVATE KEY-----\nABC\n', 'utf8');
  fs.writeFileSync(path.join(projectRoot, 'cert.pem'), '-----BEGIN CERTIFICATE-----\nXYZ\n', 'utf8');
  fs.writeFileSync(path.join(projectRoot, 'credentials.json'), '{"client_secret":"s3cr3t"}\n', 'utf8');
  fs.writeFileSync(path.join(projectRoot, '.droe-data', 'internal.json'), '{"ok":true}\n', 'utf8');
  fs.writeFileSync(path.join(projectRoot, '.restore-points', 'backup.tar'), 'backup', 'utf8');

  // External secret file targeted by symlink tests
  const outsideSecret = path.join(outsideDir, 'escape.txt');
  fs.writeFileSync(outsideSecret, 'OUTSIDE_SECRET_DO_NOT_READ', 'utf8');
  fs.symlinkSync(outsideSecret, path.join(projectRoot, 'src', 'escape_link.ts'));

  return {
    baseDir,
    projectRoot,
    dataDir,
    outsideDir,
    outsideSecret,
    cleanup: () => fs.rmSync(baseDir, { recursive: true, force: true }),
  };
}

class ScriptedProvider implements ModelProvider {
  public readonly id = 'scripted_7c';
  public readonly providerType: ModelProvider['providerType'] = 'open-weight';
  public readonly displayName = 'Scripted 7C Provider';
  private step = 0;
  private readonly responses: string[];

  constructor(responses: string[]) {
    this.responses = responses;
  }

  public isAvailable(): boolean {
    return true;
  }

  public listModels(): ModelDescriptor[] {
    return [
      {
        id: 'scripted-model',
        name: 'scripted-model',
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
    const text = this.responses[Math.min(this.step, this.responses.length - 1)]!;
    this.step += 1;
    yield { type: 'start', requestId: input.requestId, providerId: this.id, modelId: input.modelId };
    yield {
      type: 'delta',
      requestId: input.requestId,
      providerId: this.id,
      modelId: input.modelId,
      delta: text,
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

async function startTestServer(app: express.Express) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function makeOrchestrator(dataDir: string) {
  return new SelfDevOrchestrator({
    dataDir,
    catalog: new ModelCatalog(),
    registry: new ModelRegistry({ dataDir }),
    artifactStore: new LocalDiskArtifactStore(dataDir),
    datasetManager: new DatasetManager(dataDir),
    worker: new UnconfiguredTrainingWorker(),
    agentProvider: new SelfDevAgentProvider(),
    evalRunner: new EvalRunner({ dataDir }),
  });
}

test('computeUnifiedDiff generates accurate hunks for added, modified, and deleted files', () => {
  const added = computeUnifiedDiff('a.ts', null, 'line1\nline2\n');
  assert.equal(added.additions, 2);
  assert.equal(added.deletions, 0);
  assert.match(added.unifiedDiff, /\+\+\+ b\/a\.ts/);
  assert.match(added.unifiedDiff, /\+line1/);

  const deleted = computeUnifiedDiff('b.ts', 'old1\nold2\n', null);
  assert.equal(deleted.additions, 0);
  assert.equal(deleted.deletions, 2);
  assert.match(deleted.unifiedDiff, /--- a\/b\.ts/);
  assert.match(deleted.unifiedDiff, /-old2/);

  const modified = computeUnifiedDiff(
    'c.ts',
    'const a = 1;\nconst b = 2;\nconst c = 3;\n',
    'const a = 1;\nconst b = 20;\nconst c = 3;\n'
  );
  assert.equal(modified.additions, 1);
  assert.equal(modified.deletions, 1);
  assert.match(modified.unifiedDiff, /-const b = 2;/);
  assert.match(modified.unifiedDiff, /\+const b = 20;/);
});

test('SandboxWorkspaceManager enforces isolation, excludes secrets & symlinks, and never modifies originals', () => {
  const fx = makeFixture();
  try {
    const beforeOriginalHashes = sha256Tree(fx.projectRoot);
    const manager = new SandboxWorkspaceManager({
      projectRoot: fx.projectRoot,
      dataDir: fx.dataDir,
    });

    const summary = manager.createSandbox({ title: 'اختبار العزل', actorRole: 'agent' });
    assert.equal(summary.baselineFileCount, 4);
    assert.equal(summary.originalRootNeverModified, true);
    assert.equal(summary.mergeEnabled, false);
    assert.equal(summary.terminalEnabled, false);
    assert.equal(summary.snapshotCount, 1);

    const listing = manager.listFiles(summary.sandboxId);
    const paths = listing.entries.map((e) => e.path);
    assert.ok(paths.includes('src/hello.ts'));
    assert.ok(paths.includes('engine/math.ts'));
    assert.ok(!paths.some((p) => p.includes('.env')));
    assert.ok(!paths.some((p) => p.includes('server.key')));
    assert.ok(!paths.some((p) => p.includes('cert.pem')));
    assert.ok(!paths.some((p) => p.includes('credentials.json')));
    assert.ok(!paths.some((p) => p.includes('.droe-data')));
    assert.ok(!paths.some((p) => p.includes('.restore-points')));
    assert.ok(!paths.some((p) => p.includes('escape_link')));

    // Create, edit, ambiguous edit guard, delete inside sandbox
    const created = manager.writeFile(summary.sandboxId, 'src/newFeature.ts', 'export const feature = "7C";\n');
    assert.equal(created.created, true);

    const edited = manager.editFile(
      summary.sandboxId,
      'src/hello.ts',
      'return `Hello, ${name}`;',
      'return `مرحباً، ${name}`;'
    );
    assert.equal(edited.replacements, 1);

    assert.throws(
      () => manager.editFile(summary.sandboxId, 'src/dup.ts', '1', '2'),
      /matched 2 times/i
    );

    const deleted = manager.deleteFile(summary.sandboxId, 'src/removeMe.ts');
    assert.equal(deleted.deleted, true);

    // Inline secret scrubbing check in Diff & Read
    manager.writeFile(
      summary.sandboxId,
      'src/sampleConfig.ts',
      'export const sampleKey = "AIzaSyFAKEKEY1234567890123456789012345";\n'
    );
    const readRes = manager.readFile(summary.sandboxId, 'src/sampleConfig.ts');
    assert.ok(!readRes.content.includes('AIzaSyFAKEKEY1234567890123456789012345'));

    // Verify Diff report
    const diff = manager.getDiff(summary.sandboxId);
    assert.equal(diff.addedCount, 2);
    assert.equal(diff.modifiedCount, 1);
    assert.equal(diff.deletedCount, 1);
    assert.equal(diff.totalChangedFiles, 4);
    assert.equal(diff.originalDriftedFiles.length, 0);
    assert.ok(!diff.unifiedDiff.includes('AIzaSyFAKEKEY1234567890123456789012345'));
    assert.match(diff.unifiedDiff, /src\/hello\.ts/);
    assert.match(diff.unifiedDiff, /src\/newFeature\.ts/);
    assert.match(diff.unifiedDiff, /src\/removeMe\.ts/);

    // Snapshots & reliable SHA-256-verified Rollback
    const snapsBeforeRollback = manager.listSnapshots(summary.sandboxId);
    assert.ok(snapsBeforeRollback.some((s) => s.reason === 'baseline'));
    assert.ok(snapsBeforeRollback.some((s) => s.reason === 'pre_edit_batch'));

    const manualSnap = manager.createSnapshot(summary.sandboxId, {
      label: 'after edits',
      reason: 'manual',
    });

    const rollbackBaseline = manager.rollbackToSnapshot(summary.sandboxId, 'snap_baseline');
    assert.equal(rollbackBaseline.integrityVerified, true);
    const diffAfterRollback = manager.getDiff(summary.sandboxId);
    assert.equal(diffAfterRollback.totalChangedFiles, 0);
    assert.ok(manager.readFile(summary.sandboxId, 'src/removeMe.ts').fullText.includes('obsolete'));
    assert.throws(() => manager.readFile(summary.sandboxId, 'src/newFeature.ts'));

    // Forward rollback using manual snapshot proves rollback itself is reversible
    const rollbackForward = manager.rollbackToSnapshot(summary.sandboxId, manualSnap.snapshotId);
    assert.equal(rollbackForward.integrityVerified, true);
    assert.equal(manager.getDiff(summary.sandboxId).totalChangedFiles, 4);

    // Confirm safety snapshot was created on rollback
    assert.ok(manager.listSnapshots(summary.sandboxId).some((s) => s.reason === 'pre_rollback'));

    // Confirm ALL original workspace files remain byte-for-byte identical
    const afterOriginalHashes = sha256Tree(fx.projectRoot);
    assert.deepEqual(afterOriginalHashes, beforeOriginalHashes);

    // Audit log records every major action
    const audit = manager.getAuditLog(summary.sandboxId, 200);
    const actions = new Set(audit.map((a) => a.action));
    assert.ok(actions.has('sandbox_create'));
    assert.ok(actions.has('file_create'));
    assert.ok(actions.has('file_modify'));
    assert.ok(actions.has('file_delete'));
    assert.ok(actions.has('diff_compute'));
    assert.ok(actions.has('snapshot_create'));
    assert.ok(actions.has('snapshot_rollback'));
  } finally {
    fx.cleanup();
  }
});

test('Sandbox blocks path traversal, secret paths, direct & ancestor symlinks, and logs access_blocked', () => {
  const fx = makeFixture();
  try {
    const manager = new SandboxWorkspaceManager({
      projectRoot: fx.projectRoot,
      dataDir: fx.dataDir,
    });
    const summary = manager.createSandbox({ title: 'اختبار الحماية' });
    const wsDir = path.join(manager.getSandboxesRoot(), summary.sandboxId, 'workspace');

    // Inject malicious symlinks directly inside sandbox workspace to test runtime defense
    fs.symlinkSync(fx.outsideSecret, path.join(wsDir, 'src', 'bad_file_link.ts'));
    fs.symlinkSync(fx.outsideDir, path.join(wsDir, 'src', 'bad_dir_link'));

    const blockedPaths = [
      '../meta.json',
      '../../etc/passwd',
      '/etc/passwd',
      'src\\hello.ts',
      'src/hello.ts\0.png',
      '.env',
      '.env.local',
      'server.key',
      'credentials.json',
      '.droe-data/internal.json',
      'src/bad_file_link.ts',
      'src/bad_dir_link/escape.txt',
      'src/bad_dir_link/new_escape.ts',
    ];

    for (const p of blockedPaths) {
      assert.throws(() => manager.readFile(summary.sandboxId, p), `readFile must block: ${p}`);
      assert.throws(
        () => manager.writeFile(summary.sandboxId, p, 'hacked'),
        `writeFile must block: ${p}`
      );
      assert.throws(() => manager.deleteFile(summary.sandboxId, p), `deleteFile must block: ${p}`);
      assert.throws(
        () => resolveConfinedSandboxPath(fs.realpathSync(wsDir), p),
        `resolveConfinedSandboxPath must block: ${p}`
      );
    }

    // Outside file must be untouched
    assert.equal(fs.readFileSync(fx.outsideSecret, 'utf8'), 'OUTSIDE_SECRET_DO_NOT_READ');

    const blockedEntries = manager
      .getAuditLog(summary.sandboxId, 200)
      .filter((e) => e.action === 'access_blocked');
    assert.ok(blockedEntries.length >= blockedPaths.length);
  } finally {
    fx.cleanup();
  }
});

test('Approval binding, role separation, stale-diff invalidation, and fail-closed HTTP routes work end-to-end', async () => {
  const fx = makeFixture();
  const originalHashes = sha256Tree(fx.projectRoot);
  try {
    const manager = new SandboxWorkspaceManager({
      projectRoot: fx.projectRoot,
      dataDir: fx.dataDir,
    });
    const orch = makeOrchestrator(fx.dataDir);
    const adminToken = 'dev-secret-admin-token-1234567890';

    // 1. Unauthenticated router must fail closed (403) on ALL mutating routes
    const unauthApp = express();
    unauthApp.use(
      '/api/self-dev',
      createSelfDevRouter({
        orchestrator: orch,
        sandboxManager: manager,
        adminTokenEnvValue: '',
        writeRateLimit: { windowMs: 60_000, maxRequests: 200 },
      })
    );
    const unauthSrv = await startTestServer(unauthApp);
    try {
      const postChecks = [
        ['POST', '/api/self-dev/agent/sandboxes', { title: 'nope' }],
        ['POST', '/api/self-dev/agent/sandboxes/sbx_test1234/write', { path: 'a.ts', content: 'x' }],
        ['POST', '/api/self-dev/agent/sandboxes/sbx_test1234/edit', { path: 'a.ts', targetContent: 'x', replacementContent: 'y' }],
        ['POST', '/api/self-dev/agent/sandboxes/sbx_test1234/delete', { path: 'a.ts' }],
        ['POST', '/api/self-dev/agent/sandboxes/sbx_test1234/snapshots', { label: 'x' }],
        ['POST', '/api/self-dev/agent/sandboxes/sbx_test1234/rollback', { snapshotId: 'snap_baseline' }],
        ['POST', '/api/self-dev/agent/sandboxes/sbx_test1234/approvals/request', {}],
        ['POST', '/api/self-dev/agent/sandboxes/sbx_test1234/approvals/apr_12345678/approve', {}],
        ['POST', '/api/self-dev/agent/sandboxes/sbx_test1234/approvals/apr_12345678/reject', {}],
        ['POST', '/api/self-dev/agent/sandboxes/sbx_test1234/merge', {}],
        ['DELETE', '/api/self-dev/agent/sandboxes/sbx_test1234', undefined],
      ] as const;

      for (const [method, url, body] of postChecks) {
        const res = await fetch(`${unauthSrv.baseUrl}${url}`, {
          method,
          headers: body ? { 'Content-Type': 'application/json' } : undefined,
          body: body ? JSON.stringify(body) : undefined,
        });
        assert.equal(res.status, 403, `${method} ${url} must fail closed with 403`);
      }
    } finally {
      await unauthSrv.close();
    }

    // 2. Authenticated developer router tests full lifecycle + 409 stale + permanent 403 merge block
    const authApp = express();
    authApp.use(
      '/api/self-dev',
      createSelfDevRouter({
        orchestrator: orch,
        sandboxManager: manager,
        adminTokenEnvValue: adminToken,
        writeRateLimit: { windowMs: 60_000, maxRequests: 200 },
      })
    );
    const authSrv = await startTestServer(authApp);
    try {
      const headers = {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      };

      // Bad token returns 401
      const badTok = await fetch(`${authSrv.baseUrl}/api/self-dev/agent/sandboxes`, {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong-token-value', 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'bad' }),
      });
      assert.equal(badTok.status, 401);

      const createRes = await fetch(`${authSrv.baseUrl}/api/self-dev/agent/sandboxes`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'HTTP Lifecycle' }),
      });
      assert.equal(createRes.status, 201);
      const { sandbox } = (await createRes.json()) as { sandbox: { sandboxId: string } };
      const sid = sandbox.sandboxId;

      // Path traversal must return 400 (never 500)
      const travRes = await fetch(
        `${authSrv.baseUrl}/api/self-dev/agent/sandboxes/${sid}/file?path=../../etc/passwd`
      );
      assert.equal(travRes.status, 400);

      // Write inside sandbox
      const wRes = await fetch(`${authSrv.baseUrl}/api/self-dev/agent/sandboxes/${sid}/write`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ path: 'src/httpNew.ts', content: 'export const v = 1;\n' }),
      });
      assert.equal(wRes.status, 200);

      // Request approval #1
      const reqApr1 = await fetch(
        `${authSrv.baseUrl}/api/self-dev/agent/sandboxes/${sid}/approvals/request`,
        { method: 'POST', headers, body: JSON.stringify({ summaryAr: 'دفعة اختبار أولى' }) }
      );
      assert.equal(reqApr1.status, 201);
      const apr1 = ((await reqApr1.json()) as { approval: { approvalId: string; changeSetHash: string; mergedIntoOriginal: boolean; permanentDelegation: boolean } }).approval;
      assert.equal(apr1.mergedIntoOriginal, false);
      assert.equal(apr1.permanentDelegation, false);

      // Non-developer role blocked directly at manager layer
      assert.throws(() =>
        manager.decideMergeApproval(sid, apr1.approvalId, 'approve', {
          actorRole: 'agent' as 'developer',
        })
      );
      assert.throws(() =>
        manager.deleteSandbox(sid, { actorRole: 'agent' as 'developer' })
      );

      // Developer approves approval #1 — status becomes approved_awaiting_merge without touching originals
      const approve1 = await fetch(
        `${authSrv.baseUrl}/api/self-dev/agent/sandboxes/${sid}/approvals/${apr1.approvalId}/approve`,
        { method: 'POST', headers, body: JSON.stringify({ note: 'reviewed diff' }) }
      );
      assert.equal(approve1.status, 200);
      const apr1Done = ((await approve1.json()) as { approval: { status: string; mergedIntoOriginal: boolean } }).approval;
      assert.equal(apr1Done.status, 'approved_awaiting_merge');
      assert.equal(apr1Done.mergedIntoOriginal, false);

      // Modify sandbox AFTER approval #1 → turns stale automatically
      await fetch(`${authSrv.baseUrl}/api/self-dev/agent/sandboxes/${sid}/write`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ path: 'src/httpNew.ts', content: 'export const v = 2;\n' }),
      });
      const staleCheck = manager.listApprovals(sid).find((a) => a.approvalId === apr1.approvalId);
      assert.equal(staleCheck?.status, 'stale');

      // Request approval #2, mutate sandbox via fs directly to simulate drift bypassing hook, confirm 409
      const reqApr2 = await fetch(
        `${authSrv.baseUrl}/api/self-dev/agent/sandboxes/${sid}/approvals/request`,
        { method: 'POST', headers, body: JSON.stringify({ summaryAr: 'دفعة اختبار ثانية' }) }
      );
      const apr2 = ((await reqApr2.json()) as { approval: { approvalId: string } }).approval;
      fs.writeFileSync(
        path.join(manager.getSandboxesRoot(), sid, 'workspace', 'src', 'httpNew.ts'),
        'export const v = 999;\n',
        'utf8'
      );
      const staleRes = await fetch(
        `${authSrv.baseUrl}/api/self-dev/agent/sandboxes/${sid}/approvals/${apr2.approvalId}/approve`,
        { method: 'POST', headers, body: JSON.stringify({}) }
      );
      assert.equal(staleRes.status, 409);

      // Even WITH valid admin token, POST /merge MUST return 403 and log merge_blocked
      const mergeRes = await fetch(`${authSrv.baseUrl}/api/self-dev/agent/sandboxes/${sid}/merge`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ confirmed: true }),
      });
      assert.equal(mergeRes.status, 403);
      assert.ok(manager.getAuditLog(sid, 200).some((e) => e.action === 'merge_blocked'));

      // Delete sandbox cleanly as developer
      const delRes = await fetch(`${authSrv.baseUrl}/api/self-dev/agent/sandboxes/${sid}`, {
        method: 'DELETE',
        headers,
      });
      assert.equal(delRes.status, 200);
    } finally {
      await authSrv.close();
    }

    assert.deepEqual(sha256Tree(fx.projectRoot), originalHashes);
  } finally {
    fx.cleanup();
  }
});

test('AgentCore executes Batch 7C sandbox ReAct loop, emits approval_required with Diff, and blocks non-allowlisted writes', async () => {
  const fx = makeFixture();
  const originalHashes = sha256Tree(fx.projectRoot);
  try {
    const manager = new SandboxWorkspaceManager({
      projectRoot: fx.projectRoot,
      dataDir: fx.dataDir,
    });
    const memory = new DevMemoryStore(fx.dataDir);
    const indexer = new ProjectIndexer(fx.projectRoot);
    const scripted = new ScriptedProvider([
      JSON.stringify({
        type: 'tool_call',
        thought: 'سأنشئ نسخة Sandbox معزولة أولاً.',
        tool: 'sandbox_create',
        args: { sandboxId: 'sbx_agent7c', title: 'اختبار وكيل 7C' },
      }),
      JSON.stringify({
        type: 'tool_call',
        thought: 'سأضيف ملفاً جديداً داخل Sandbox.',
        tool: 'sandbox_write_file',
        args: {
          sandboxId: 'sbx_agent7c',
          path: 'src/agentCreated.ts',
          content: 'export const madeInSandbox = true;\n',
        },
      }),
      JSON.stringify({
        type: 'tool_call',
        thought: 'سأعدل src/hello.ts داخل Sandbox.',
        tool: 'sandbox_edit_file',
        args: {
          sandboxId: 'sbx_agent7c',
          path: 'src/hello.ts',
          targetContent: 'Hello',
          replacementContent: 'Welcome',
        },
      }),
      JSON.stringify({
        type: 'tool_call',
        thought: 'سأحسب Unified Diff قبل طلب الموافقة.',
        tool: 'sandbox_get_diff',
        args: { sandboxId: 'sbx_agent7c' },
      }),
      JSON.stringify({
        type: 'tool_call',
        thought: 'أطلب موافقة المطور مع عرض Diff.',
        tool: 'sandbox_request_merge_approval',
        args: { sandboxId: 'sbx_agent7c', summaryAr: 'تعديلات جاهزة للمراجعة داخل Sandbox فقط.' },
      }),
    ]);

    const adapter = new AgentModelAdapter({
      providers: [scripted],
      config: { providerId: scripted.id, fallbackProviderIds: [] },
    });

    const tools = createBatch7CSandboxTools({
      projectRoot: fx.projectRoot,
      indexer,
      sandboxManager: manager,
    });
    assert.equal(tools.length, 15); // 5 base 7B read tools + 10 sandbox tools (19 total with research/planner/inspect)

    let rogueWriteExecuted = false;
    let prohibitedExecuted = false;
    tools.push({
      name: 'rogue_host_write',
      descriptionAr: 'أداة كتابة غير مدرجة في قائمة Sandbox.',
      descriptionEn: 'Non-allowlisted write tool.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      riskTier: 'sandbox_write',
      execute: () => {
        rogueWriteExecuted = true;
        return { ok: true, summary: 'SHOULD NOT RUN' };
      },
    });
    tools.push({
      name: 'forbidden_shell_exec',
      descriptionAr: 'أداة تنفيذ أوامر محظورة.',
      descriptionEn: 'Prohibited shell tool.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      riskTier: 'prohibited',
      execute: () => {
        prohibitedExecuted = true;
        return { ok: true, summary: 'SHOULD NOT RUN' };
      },
    });

    const core = new AgentCore({
      adapter,
      memory,
      tools,
      maxIterations: 8,
      allowSandboxWrites: true,
    });

    const status = core.getStatus();
    assert.equal(status.phase, '7C');
    assert.equal(status.capabilities.sandboxCopyFileWrites, true);
    assert.equal(status.capabilities.sandboxDiffAndSnapshots, true);
    assert.equal(status.capabilities.sandboxMergeApprovalGate, true);
    assert.equal(status.capabilities.sandboxMergeExecution, false);
    assert.equal(status.capabilities.sandboxTerminal, false);
    assert.equal(status.capabilities.automatedTestDebugLoop, false);

    const events: AgentSseEvent[] = [];
    const result = await core.runTurn({
      message: 'أنشئ تعديلاً تجريبياً داخل Sandbox واعرض Diff ثم اطلب موافقتي.',
      onEvent: (ev) => events.push(ev),
    });

    assert.equal(result.ok, true);
    assert.equal(result.finishReason, 'approval_paused');
    assert.equal(result.toolCallsExecuted, 5);

    const approvalEvent = events.find((e) => e.type === 'approval_required');
    assert(approvalEvent && approvalEvent.type === 'approval_required');
    assert.equal(approvalEvent.tool, 'sandbox_request_merge_approval');
    assert.ok(approvalEvent.approvalId?.startsWith('apr_'));
    assert.ok(approvalEvent.changeSetHash && approvalEvent.changeSetHash.length === 64);
    assert.match(approvalEvent.diffPreview ?? '', /src\/agentCreated\.ts/);
    assert.match(approvalEvent.diffPreview ?? '', /-  return `Hello/);
    assert.match(approvalEvent.diffPreview ?? '', /\+  return `Welcome/);

    // Non-allowlisted sandbox_write and prohibited tools must pause/block immediately
    const rogueAdapter = new AgentModelAdapter({
      providers: [
        new ScriptedProvider([
          JSON.stringify({ type: 'tool_call', thought: 'try rogue', tool: 'rogue_host_write', args: {} }),
        ]),
      ],
      config: { providerId: 'scripted_7c', fallbackProviderIds: [] },
    });
    const rogueCore = new AgentCore({
      adapter: rogueAdapter,
      memory,
      tools,
      allowSandboxWrites: true,
    });
    const rogueRes = await rogueCore.runTurn({ message: 'test rogue' });
    assert.equal(rogueRes.finishReason, 'approval_paused');
    assert.equal(rogueWriteExecuted, false);

    const prohibAdapter = new AgentModelAdapter({
      providers: [
        new ScriptedProvider([
          JSON.stringify({ type: 'tool_call', thought: 'try shell', tool: 'forbidden_shell_exec', args: {} }),
        ]),
      ],
      config: { providerId: 'scripted_7c', fallbackProviderIds: [] },
    });
    const prohibCore = new AgentCore({
      adapter: prohibAdapter,
      memory,
      tools,
      allowSandboxWrites: true,
    });
    const prohibRes = await prohibCore.runTurn({ message: 'test shell' });
    assert.equal(prohibRes.finishReason, 'approval_paused');
    assert.equal(prohibitedExecuted, false);

    // Original workspace files must be 100% untouched
    assert.deepEqual(sha256Tree(fx.projectRoot), originalHashes);
  } finally {
    fx.cleanup();
  }
});
