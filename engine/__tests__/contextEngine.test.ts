import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import {
  InMemoryAssetStore,
  LocalDiskAssetStore,
} from '../context/AssetStorePort.ts';
import { ChunkIndexer } from '../context/ChunkIndexer.ts';
import { ContextBudgeter } from '../context/ContextBudgeter.ts';
import { SessionDigestStore } from '../context/SessionDigest.ts';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import { EngineManager } from '../core/EngineManager.ts';
import { createEngineApiRouter } from '../server/apiRouter.ts';
import type {
  EngineMessage,
  EngineStreamChunk,
  ModelDescriptor,
  ModelProvider,
  ProviderGenerateInput,
} from '../types.ts';

class CaptureProvider implements ModelProvider {
  public readonly id = 'capture-context-provider';
  public readonly providerType = 'droe-custom' as const;
  public readonly displayName = 'Capture Context Provider';
  public readonly captured: ProviderGenerateInput[] = [];

  public isAvailable(): boolean {
    return true;
  }

  public listModels(): ModelDescriptor[] {
    return [
      {
        id: 'capture-model',
        name: 'Capture Model',
        providerId: this.id,
        providerType: this.providerType,
        family: 'test',
        contextWindow: 65_536,
        minRamGb: 0,
        capabilities: ['streaming', 'arabic', 'english', 'coding'],
        isConfigured: true,
        costTier: 'free',
        latencyTier: 'fast',
        privacyTier: 'self_hosted',
      },
    ];
  }

  public async *generateStream(
    input: ProviderGenerateInput
  ): AsyncIterable<EngineStreamChunk> {
    this.captured.push(input);
    yield {
      type: 'start',
      requestId: input.requestId,
      providerId: this.id,
      modelId: input.modelId,
    };
    yield {
      type: 'delta',
      requestId: input.requestId,
      providerId: this.id,
      modelId: input.modelId,
      delta: 'تم الاستلام',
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

function makeMessages(count: number, size = 120): EngineMessage[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `m-${idx}`,
    role: idx % 2 === 0 ? 'user' : 'assistant',
    content: `رسالة رقم ${idx}: ${'محتوى '.repeat(Math.ceil(size / 6))}`.slice(0, size),
    language: 'ar' as const,
    createdAt: 1_000 + idx,
  }));
}

test('ContextBudgeter enforces 5-tier priority ordering, ranks memories/sources by relevance, and tracks overflow history', () => {
  const budgeter = new ContextBudgeter();
  const packet = budgeter.buildPacket({
    intent: 'coding',
    userMessage: 'كيف نحسّن أداء ContextBudgeter في TypeScript؟',
    systemPromptChars: 900,
    totalBudgetChars: 3_600,
    projectContext: {
      projectId: 'droe',
      name: 'DROE',
      mainGoal: 'بناء منصة ذكاء اصطناعي موحدة ومستقلة',
      lastDocumentedStage: 'Gateway v1 مكتمل',
      nextStep: 'Context Engine',
      decisions: [
        { title: 'اعتماد Gateway مستقل', rationale: 'مرونة المزودين' },
        { title: 'قرار قديم إضافي', rationale: 'تفاصيل مطولة جدا '.repeat(25) },
      ],
      openIssues: [
        { title: 'تضخم السياق', severity: 'high' },
        { title: 'مشكلة شكلية', severity: 'low' },
      ],
    },
    memoryContext: [
      { id: '1', category: 'pref', content: 'أفضل لغة برمجة هي Rust للأنظمة' },
      { id: '2', category: 'arch', content: 'يجب تحسين أداء ContextBudgeter مع TypeScript' },
      { id: '3', category: 'note', content: 'موعد القهوة الساعة الرابعة' },
    ],
    attachmentContexts: [
      {
        filename: 'notes.txt',
        fileType: 'text',
        extractedText: 'ContextBudgeter يدير الميزانية على 5 مستويات أولوية بدقة عالية.',
      },
    ],
    history: makeMessages(18, 220),
    sessionDigestText: '[ملخص مضغوط سابق] تم الاتفاق على عزل محادثات المطور.',
  });

  // High-relevance memory ranked first
  assert.equal(packet.memoryContext[0]?.id, '2');
  // High-severity issue preserved over low-severity issue
  assert.equal(packet.projectContext?.openIssues?.[0]?.severity, 'high');
  // Total chars stay bounded & overflow messages detected for SessionDigest
  assert.ok(packet.overflowHistory.length > 0);
  assert.equal(packet.report.hasSessionDigest, true);
  assert.ok(packet.report.priority1Chars === 900);
  assert.ok(packet.report.priority2Chars > 0);
  assert.ok(packet.report.priority4Chars > 0);
  assert.ok(packet.report.compressedHistoryMessages === packet.overflowHistory.length);
  assert.ok(packet.report.usedChars <= packet.report.totalBudgetChars + 300);
});

test('SessionDigestStore compresses incrementally, deduplicates, caps length, persists to disk, and isolates scopes', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'droe-digest-test-'));
  try {
    const store1 = new SessionDigestStore({ dataDir: tmpDir, maxDigestChars: 420 });
    const msgs: EngineMessage[] = [
      { id: '1', role: 'user', content: 'هدفنا بناء مكتبة موحدة للملفات', language: 'ar', createdAt: 1 },
      { id: '2', role: 'assistant', content: 'سأستخدم AssetStorePort لعزل التخزين', language: 'ar', createdAt: 2 },
    ];

    store1.updateDigest('u1::global::c1', msgs);
    // Duplicate fold should not increment count
    const dedup = store1.updateDigest('u1::global::c1', msgs);
    assert.equal(dedup?.compressedMessageCount, 2);

    // Developer scope remains isolated
    assert.equal(store1.getDigest('u1::developer::global::c1'), null);

    // Cap enforcement with many extra messages
    store1.updateDigest('u1::global::c1', makeMessages(25, 140));
    const capped = store1.getDigest('u1::global::c1');
    assert.ok(capped && capped.summary.length <= 420);

    // Reload from disk confirms persistence
    const store2 = new SessionDigestStore({ dataDir: tmpDir, maxDigestChars: 420 });
    const reloaded = store2.getDigest('u1::global::c1');
    assert.ok(reloaded);
    assert.equal(reloaded.summary, capped?.summary);

    assert.equal(store2.deleteDigest('u1::global::c1'), true);
    assert.equal(store2.getDigest('u1::global::c1'), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AssetStorePort (InMemory & LocalDisk) enforces SHA-256 hash, path safety, disk persistence, and strict scope isolation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'droe-asset-test-'));
  try {
    for (const factory of [
      () => new InMemoryAssetStore(),
      () => new LocalDiskAssetStore(tmpDir),
    ]) {
      const store = factory();
      const userScope = { userId: 'alice', mode: 'default' as const, projectId: 'p1' };
      const devScope = { userId: 'alice', mode: 'developer' as const, projectId: 'p1' };
      const bobScope = { userId: 'bob', mode: 'default' as const, projectId: 'p1' };

      const saved = await store.saveAsset({
        id: 'doc-1',
        filename: 'architecture.md',
        fileType: 'text',
        mimeType: 'text/plain',
        sizeBytes: 120,
        scope: userScope,
        contentForHash: 'محتوى مرجعي سري للمشروع',
        extractedSummary: 'ملخص المعمارية',
      });

      assert.equal(saved.hash.length, 64);

      // Reject path traversal IDs
      await assert.rejects(
        () => store.getAsset('../etc/passwd', userScope),
        (err: unknown) => err instanceof DroeEngineError && err.code === 'INVALID_INPUT'
      );

      // Strict cross-scope isolation
      assert.equal(await store.getAsset('doc-1', devScope), null);
      assert.equal(await store.getAsset('doc-1', bobScope), null);
      assert.equal((await store.listAssets(devScope)).length, 0);
      assert.equal(await store.deleteAsset('doc-1', devScope), false);

      // Cross-scope overwrite rejected
      await assert.rejects(
        () =>
          store.saveAsset({
            id: 'doc-1',
            filename: 'hijack.md',
            fileType: 'text',
            mimeType: 'text/plain',
            sizeBytes: 10,
            scope: devScope,
            contentForHash: 'x',
            extractedSummary: 'x',
          }),
        (err: unknown) => err instanceof DroeEngineError && err.code === 'INVALID_INPUT'
      );

      // Save & retrieve chunks
      await store.saveChunks('doc-1', userScope, [
        {
          id: 'doc-1#c0',
          assetId: 'doc-1',
          index: 0,
          text: 'مقطع تجريبي',
          tokenEstimate: 5,
          charStart: 0,
          charEnd: 11,
        },
      ]);
      const chunks = await store.getChunks('doc-1', userScope);
      assert.equal(chunks.length, 1);
      assert.equal((await store.getChunks('doc-1', devScope)).length, 0);

      // Delete removes cleanly
      assert.equal(await store.deleteAsset('doc-1', userScope), true);
      assert.equal(await store.getAsset('doc-1', userScope), null);
    }

    // Verify LocalDiskAssetStore persists across fresh instances
    const writer = new LocalDiskAssetStore(tmpDir);
    const scope = { userId: 'alice', mode: 'default' as const };
    const persisted = await writer.saveAsset({
      id: 'persist-1',
      filename: 'guide.txt',
      fileType: 'text',
      mimeType: 'text/plain',
      sizeBytes: 50,
      scope,
      contentForHash: 'دليل التخزين الدائم',
      extractedSummary: 'دليل',
    });
    await writer.saveChunks(persisted.id, scope, [
      {
        id: 'persist-1#c0',
        assetId: persisted.id,
        index: 0,
        text: 'نص محفوظ على القرص',
        tokenEstimate: 6,
        charStart: 0,
        charEnd: 18,
      },
    ]);

    const reader = new LocalDiskAssetStore(tmpDir);
    const loaded = await reader.getAsset('persist-1', scope);
    assert.ok(loaded);
    assert.equal(loaded.metadata.filename, 'guide.txt');
    assert.equal(loaded.chunks.length, 1);
    assert.equal(loaded.chunks[0]?.text, 'نص محفوظ على القرص');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ChunkIndexer + EngineManager + HTTP routes index large docs (>14k), retrieve tail chunks via Arabic/English BM25, integrate with chat & SessionDigest, and enforce mode isolation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'droe-ctx-e2e-'));
  const provider = new CaptureProvider();
  const engine = new EngineManager({
    defaultProviderId: provider.id,
    providers: [provider],
    dataDir: tmpDir,
  });

  const app = express();
  app.use('/api/engine', createEngineApiRouter(engine));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Build a large document exceeding the legacy 14,000-char single-shot limit
    const filler = 'مقدمة تقنية عامة حول تصميم الأنظمة الموزعة والاعتمادية العالية.\n\n'.repeat(280);
    assert.ok(filler.length > 16_000);
    const tailFact =
      'القسم الختامي الخاص: رمز مرجع المحرك المعتمد هو DROE_OMEGA_CHUNK_742 ويعتمد على بوابة مستقلة وخالية من الأسرار.';
    const fullDoc = `${filler}\n\n${tailFact}`;

    // 1. Upload & chunk-index via /api/engine/library/assets
    const uploadRes = await fetch(`${baseUrl}/api/engine/library/assets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'master-notes.md',
        mimeType: 'text/markdown',
        base64Content: Buffer.from(fullDoc, 'utf8').toString('base64'),
        userId: 'dev-owner',
        mode: 'default',
        projectId: 'proj-alpha',
      }),
    });
    assert.equal(uploadRes.status, 201);
    const uploaded = (await uploadRes.json()) as {
      asset: { id: string; chunksCount: number; hash: string };
      truncated: boolean;
    };
    assert.equal(uploaded.truncated, false);
    assert.ok(uploaded.asset.chunksCount > 10);

    // 2. Search retrieves the exact tail chunk past 14,000 chars
    const searchRes = await fetch(`${baseUrl}/api/engine/library/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: 'ما هو رمز مرجع المحرك DROE_OMEGA_CHUNK_742؟',
        userId: 'dev-owner',
        mode: 'default',
        projectId: 'proj-alpha',
        limit: 3,
      }),
    });
    assert.equal(searchRes.status, 200);
    const searchJson = (await searchRes.json()) as {
      results: Array<{ assetId: string; text: string; score: number }>;
    };
    assert.ok(searchJson.results.length >= 1);
    assert.ok(searchJson.results[0].text.includes('DROE_OMEGA_CHUNK_742'));

    // 3. Developer mode CANNOT see default user's asset or chunks
    const devSearchRes = await fetch(`${baseUrl}/api/engine/library/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: 'DROE_OMEGA_CHUNK_742',
        userId: 'dev-owner',
        mode: 'developer',
        projectId: 'proj-alpha',
      }),
    });
    const devSearchJson = (await devSearchRes.json()) as { results: unknown[] };
    assert.equal(devSearchJson.results.length, 0);

    // 4. Chat stream injects retrieved chunk + Gateway route_meta + updates SessionDigest on overflow
    const longHistory = Array.from({ length: 28 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `تاريخ محادثة قديمة ${i} ` + 'تفاصيل مشروع طويلة '.repeat(35),
    }));

    const chatRes = await fetch(`${baseUrl}/api/engine/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'ctx-conv-1',
        userId: 'dev-owner',
        mode: 'default',
        projectContext: { projectId: 'proj-alpha', name: 'Alpha' },
        assetIds: [uploaded.asset.id],
        history: longHistory,
        message: 'اذكر لي رمز مرجع المحرك المعتمد DROE_OMEGA_CHUNK_742',
      }),
    });
    assert.equal(chatRes.status, 200);
    const sseText = await chatRes.text();
    assert.ok(sseText.includes('event: start'));
    assert.ok(sseText.includes('event: route_meta'));
    assert.ok(sseText.includes('event: done'));

    const sentSystem = provider.captured[0]?.messages[0]?.content ?? '';
    assert.ok(sentSystem.includes('DROE_OMEGA_CHUNK_742'));
    assert.ok(sentSystem.includes('ملخص مضغوط للرسائل الأقدم'));

    // 5. Digest endpoint returns summary for default scope, null for developer scope
    const digestRes = await fetch(
      `${baseUrl}/api/engine/context/digest?conversationId=ctx-conv-1&userId=dev-owner&projectId=proj-alpha&mode=default`
    );
    assert.equal(digestRes.status, 200);
    const digestJson = (await digestRes.json()) as { digest: { summary: string } | null };
    assert.ok(digestJson.digest && digestJson.digest.summary.length > 0);

    const devDigestRes = await fetch(
      `${baseUrl}/api/engine/context/digest?conversationId=ctx-conv-1&userId=dev-owner&projectId=proj-alpha&mode=developer`
    );
    const devDigestJson = (await devDigestRes.json()) as { digest: unknown };
    assert.equal(devDigestJson.digest, null);

    // 6. Delete asset cleanly removes metadata and indexed chunks
    const delRes = await fetch(
      `${baseUrl}/api/engine/library/assets/${uploaded.asset.id}?userId=dev-owner&mode=default&projectId=proj-alpha`,
      { method: 'DELETE' }
    );
    assert.equal(delRes.status, 200);
    const delJson = (await delRes.json()) as { deleted: boolean };
    assert.equal(delJson.deleted, true);

    const afterDelSearch = await engine.searchLibraryChunks('DROE_OMEGA_CHUNK_742', {
      scope: { userId: 'dev-owner', mode: 'default', projectId: 'proj-alpha' },
    });
    assert.equal(afterDelSearch.length, 0);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ChunkIndexer unit check handles Arabic diacritics, alef normalization, and light prefix stemming', async () => {
  const store = new InMemoryAssetStore();
  const indexer = new ChunkIndexer(store, { chunkSizeChars: 400, overlapChars: 60 });
  const scope = { userId: 'u-ar', mode: 'default' as const };

  await indexer.indexAsset({
    filename: 'ar-guide.txt',
    fileType: 'text',
    mimeType: 'text/plain',
    sizeBytes: 200,
    scope,
    fullText: 'تعتمد المِنَصَّة على إِدَارَة الميزانية والذاكرة والمحافظة على الخصوصية الكاملة للمستخدمين.',
  });

  const hits = await indexer.search('ادارة ميزانيه خصوصيه', { scope });
  assert.equal(hits.length, 1);
  assert.ok(hits[0].score > 0);
});
