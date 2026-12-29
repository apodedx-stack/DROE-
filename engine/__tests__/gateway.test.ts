import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import { EngineManager } from '../core/EngineManager.ts';
import { CapabilityRouter } from '../gateway/CapabilityRouter.ts';
import { classifyTaskIntent } from '../gateway/TaskClassifier.ts';
import { createEngineApiRouter } from '../server/apiRouter.ts';
import type {
  CostTier,
  EngineStreamChunk,
  GatewayRouteDecision,
  LatencyTier,
  ModelCapability,
  ModelDescriptor,
  ModelProvider,
  ModelProviderType,
  PrivacyTier,
  ProviderGenerateInput,
} from '../types.ts';

class MockGatewayProvider implements ModelProvider {
  public readonly id: string;
  public readonly providerType: ModelProviderType;
  public readonly displayName: string;
  private readonly model: ModelDescriptor;
  private readonly behavior: 'ok' | 'fail-before-delta' | 'fail-after-delta';
  private readonly chunks: string[];
  public callCount = 0;

  constructor(options: {
    id: string;
    providerType?: ModelProviderType;
    modelId: string;
    contextWindow?: number;
    minRamGb?: number;
    capabilities?: ModelCapability[];
    costTier?: CostTier;
    latencyTier?: LatencyTier;
    privacyTier?: PrivacyTier;
    behavior?: 'ok' | 'fail-before-delta' | 'fail-after-delta';
    chunks?: string[];
  }) {
    this.id = options.id;
    this.providerType = options.providerType ?? 'external';
    this.displayName = options.id;
    this.behavior = options.behavior ?? 'ok';
    this.chunks = options.chunks ?? [`رد من ${options.id}`];
    this.model = {
      id: options.modelId,
      name: options.modelId,
      providerId: options.id,
      providerType: this.providerType,
      family: 'mock',
      contextWindow: options.contextWindow ?? 32_768,
      minRamGb: options.minRamGb ?? 0,
      capabilities: options.capabilities ?? ['streaming', 'arabic', 'english'],
      isConfigured: true,
      costTier: options.costTier,
      latencyTier: options.latencyTier,
      privacyTier: options.privacyTier,
    };
  }

  public isAvailable(): boolean {
    return true;
  }

  public listModels(): ModelDescriptor[] {
    return [this.model];
  }

  public async *generateStream(
    input: ProviderGenerateInput
  ): AsyncIterable<EngineStreamChunk> {
    this.callCount += 1;

    if (this.behavior === 'fail-before-delta') {
      throw new DroeEngineError({
        code: 'RATE_LIMITED',
        messageAr: 'تجاوز حد الطلبات مؤقتاً',
        messageEn: 'Rate limited temporarily',
        retryable: true,
      });
    }

    yield {
      type: 'start',
      requestId: input.requestId,
      providerId: this.id,
      modelId: input.modelId,
    };

    if (this.behavior === 'fail-after-delta') {
      yield {
        type: 'delta',
        requestId: input.requestId,
        providerId: this.id,
        modelId: input.modelId,
        delta: 'جزء أول ',
      };
      throw new DroeEngineError({
        code: 'PROVIDER_UNAVAILABLE',
        messageAr: 'انقطع الاتصال بعد بدء البث',
        messageEn: 'Provider failed mid-stream',
        retryable: true,
      });
    }

    for (const delta of this.chunks) {
      yield {
        type: 'delta',
        requestId: input.requestId,
        providerId: this.id,
        modelId: input.modelId,
        delta,
      };
    }

    yield {
      type: 'done',
      requestId: input.requestId,
      providerId: this.id,
      modelId: input.modelId,
      finishReason: 'stop',
    };
  }
}

test('TaskClassifier detects intents deterministically across Arabic, English, modes, attachments, and explicit overrides', () => {
  assert.equal(classifyTaskIntent({ message: 'مرحباً، كيف حالك اليوم؟' }).intent, 'chat');
  assert.equal(
    classifyTaskIntent({ message: 'أصلح هذا الخطأ البرمجي في TypeScript' }).intent,
    'coding'
  );
  assert.equal(
    classifyTaskIntent({ message: 'ما خطتنا التالية؟', mode: 'developer' }).intent,
    'coding'
  );
  assert.equal(
    classifyTaskIntent({ message: 'قارن أحدث الأبحاث مع مصادر موثقة' }).intent,
    'research'
  );
  assert.equal(
    classifyTaskIntent({
      message: 'لخّص ما ورد هنا',
      webSources: [{ title: 'Source', url: 'https://example.com', snippet: 'text' }],
    }).intent,
    'research'
  );
  assert.equal(
    classifyTaskIntent({
      message: 'صف هذه الصورة',
      attachmentContexts: [{ filename: 'ui.png', fileType: 'image', extractedText: 'img' }],
    }).intent,
    'multimodal'
  );
  assert.equal(
    classifyTaskIntent({ message: 'اكتب مقال قصير ومسودة محتوى' }).intent,
    'studio'
  );
  assert.equal(
    classifyTaskIntent({ message: 'نفذ خطة مهام متعددة خطوات متسلسلة' }).intent,
    'agent'
  );
  assert.equal(
    classifyTaskIntent({ message: 'حلل البدائل والمخاطر خطوة بخطوة' }).intent,
    'reasoning'
  );
  assert.equal(classifyTaskIntent({ message: 'أ'.repeat(430) }).intent, 'reasoning');

  const override = classifyTaskIntent({
    message: 'اكتب كود TypeScript',
    requestedIntent: 'studio',
  });
  assert.equal(override.intent, 'studio');
  assert.equal(override.explicitOverride, true);
});

test('CapabilityRouter ranks candidates accurately by routingPreference and enforces strict privacyBoundary', () => {
  const localFast = new MockGatewayProvider({
    id: 'local-cpu',
    providerType: 'open-weight',
    modelId: 'qwen-1.5b-local',
    minRamGb: 2,
    contextWindow: 16_384,
    costTier: 'free',
    latencyTier: 'fast',
    privacyTier: 'local',
    capabilities: ['streaming', 'arabic', 'english'],
  });
  const selfHostedFree = new MockGatewayProvider({
    id: 'self-hosted',
    providerType: 'droe-custom',
    modelId: 'droe-custom-7b',
    contextWindow: 65_536,
    costTier: 'free',
    latencyTier: 'balanced',
    privacyTier: 'self_hosted',
    capabilities: ['streaming', 'arabic', 'english', 'coding'],
  });
  const externalDeep = new MockGatewayProvider({
    id: 'external-pro',
    providerType: 'external',
    modelId: 'pro-deep-128k',
    contextWindow: 128_000,
    costTier: 'high',
    latencyTier: 'deep',
    privacyTier: 'external_api',
    capabilities: ['streaming', 'arabic', 'english', 'coding', 'reasoning'],
  });

  const router = new CapabilityRouter();
  const providers = [localFast, selfHostedFree, externalDeep];

  const localFirst = router.planRoute({
    providers,
    message: 'مرحباً',
    routingPreference: 'local-first',
  });
  assert.equal(localFirst.decision.selectedProviderId, 'local-cpu');

  const freeFirst = router.planRoute({
    providers,
    message: 'مرحباً',
    routingPreference: 'free-first',
  });
  assert.equal(freeFirst.decision.selectedProviderId, 'local-cpu');

  const latencyFirst = router.planRoute({
    providers,
    message: 'مرحباً',
    routingPreference: 'latency-first',
  });
  assert.equal(latencyFirst.decision.selectedProviderId, 'local-cpu');

  const qualityFirst = router.planRoute({
    providers,
    message: 'حلل المخاطر وبدائل المعمارية خطوة بخطوة',
    routingPreference: 'quality-first',
  });
  assert.equal(qualityFirst.decision.selectedProviderId, 'external-pro');

  // Strict privacyBoundary: 'local' excludes self_hosted and external_api
  const localOnly = router.planRoute({
    providers: [selfHostedFree, externalDeep],
    message: 'بيانات خاصة جداً',
    privacyBoundary: 'local',
  });
  assert.equal(localOnly.orderedTargets.length, 0);
  assert.equal(localOnly.decision.candidates.length, 0);
});

test('CapabilityRouter circuit breaker cools down after 2 retryable failures and recovers on success without leaking prompts', () => {
  const router = new CapabilityRouter({ cooldownMs: 10_000 });
  const providerA = new MockGatewayProvider({
    id: 'prov-a',
    modelId: 'model-a',
    privacyTier: 'self_hosted',
    costTier: 'free',
  });
  const providerB = new MockGatewayProvider({
    id: 'prov-b',
    modelId: 'model-b',
    privacyTier: 'self_hosted',
    costTier: 'free',
  });

  const now = 1_000_000;
  router.recordRetryableFailure('prov-a', now);
  assert.equal(router.getProviderHealthStatus('prov-a', true, now).status, 'degraded');

  router.recordRetryableFailure('prov-a', now + 100);
  assert.equal(router.getProviderHealthStatus('prov-a', true, now + 200).status, 'cooldown');

  const planDuringCooldown = router.planRoute(
    { providers: [providerA, providerB], message: 'كلمة سر حساسة للغاية' },
    now + 200
  );
  assert.equal(planDuringCooldown.decision.selectedProviderId, 'prov-b');
  router.recordRouteOutcome(planDuringCooldown.decision);

  const snapshot = router.getTelemetrySnapshot(now + 200);
  assert.equal(snapshot.totalRoutedRequests, 1);
  assert.ok(snapshot.cooldownProviders['prov-a']);
  assert.equal(JSON.stringify(snapshot).includes('كلمة سر حساسة'), false);

  // Recovers after cooldown window expires and success recorded
  router.recordSuccess('prov-a');
  assert.equal(router.getProviderHealthStatus('prov-a', true, now + 500).status, 'healthy');
});

test('ConversationOrchestrator falls back safely before first delta, refuses fallback after delta, and enforces privacyBoundary', async () => {
  const failingPrimary = new MockGatewayProvider({
    id: 'primary-fail',
    modelId: 'm1',
    privacyTier: 'self_hosted',
    costTier: 'free',
    latencyTier: 'fast',
    behavior: 'fail-before-delta',
  });
  const healthyBackup = new MockGatewayProvider({
    id: 'backup-ok',
    modelId: 'm2',
    privacyTier: 'self_hosted',
    costTier: 'free',
    latencyTier: 'balanced',
    behavior: 'ok',
    chunks: ['نجح ', 'البديل'],
  });

  const engineFallback = new EngineManager({
    defaultProviderId: 'primary-fail',
    providers: [failingPrimary, healthyBackup],
  });

  const seenMeta: GatewayRouteDecision[] = [];
  const res = await engineFallback.streamChat(
    { conversationId: 'gw-fallback-1', message: 'اختبار التحويل الآمن' },
    { onRouteMeta: (meta) => seenMeta.push(meta) }
  );

  assert.equal(res.fullText, 'نجح البديل');
  assert.equal(failingPrimary.callCount, 1);
  assert.equal(healthyBackup.callCount, 1);
  assert.equal(seenMeta.length, 2);
  assert.equal(seenMeta[0].usedFallback, false);
  assert.equal(seenMeta[1].selectedProviderId, 'backup-ok');
  assert.equal(seenMeta[1].usedFallback, true);
  assert.equal(seenMeta[1].fallbackAttempts, 1);

  // Post-delta failure must NOT fall back to second provider
  const midStreamFail = new MockGatewayProvider({
    id: 'mid-fail',
    modelId: 'm3',
    privacyTier: 'self_hosted',
    costTier: 'free',
    latencyTier: 'fast',
    behavior: 'fail-after-delta',
  });
  const untouchedBackup = new MockGatewayProvider({
    id: 'untouched-backup',
    modelId: 'm4',
    privacyTier: 'self_hosted',
    costTier: 'free',
    latencyTier: 'balanced',
    behavior: 'ok',
  });

  const engineNoMidFallback = new EngineManager({
    defaultProviderId: 'mid-fail',
    providers: [midStreamFail, untouchedBackup],
  });

  await assert.rejects(
    () =>
      engineNoMidFallback.streamChat({
        conversationId: 'gw-nofallback-1',
        message: 'اختبار عدم التكرار',
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'PROVIDER_UNAVAILABLE'
  );
  assert.equal(midStreamFail.callCount, 1);
  assert.equal(untouchedBackup.callCount, 0);

  // Strict privacyBoundary never leaks to external_api provider
  const externalOnly = new MockGatewayProvider({
    id: 'ext-only',
    modelId: 'm-ext',
    privacyTier: 'external_api',
  });
  const enginePrivacy = new EngineManager({
    providers: [externalOnly],
  });
  await assert.rejects(
    () =>
      enginePrivacy.streamChat({
        conversationId: 'gw-privacy-1',
        message: 'محادثة محلية فقط',
        privacyBoundary: 'local',
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'MODEL_NOT_CONFIGURED'
  );
  assert.equal(externalOnly.callCount, 0);
});

test('HTTP routes expose /gateway/capabilities, dry-run /gateway/route-preview, and SSE route_meta event', async () => {
  const provider = new MockGatewayProvider({
    id: 'http-gw-prov',
    modelId: 'gw-model-1',
    privacyTier: 'self_hosted',
    costTier: 'free',
    capabilities: ['streaming', 'arabic', 'english', 'coding'],
    chunks: ['أهلاً'],
  });
  const engine = new EngineManager({
    defaultProviderId: 'http-gw-prov',
    providers: [provider],
  });

  const app = express();
  app.use('/api/engine', createEngineApiRouter(engine));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. Capabilities endpoint
    const capRes = await fetch(`${baseUrl}/api/engine/gateway/capabilities`);
    assert.equal(capRes.status, 200);
    const capJson = (await capRes.json()) as {
      gatewayVersion: string;
      supportedIntents: string[];
      routingPreferences: string[];
      privacyTiers: string[];
      modelSpecs: Array<{ providerId: string }>;
      telemetry: { totalRoutedRequests: number };
    };
    assert.equal(capJson.gatewayVersion, 'v1');
    assert.ok(capJson.supportedIntents.includes('coding'));
    assert.ok(capJson.routingPreferences.includes('local-first'));
    assert.ok(capJson.privacyTiers.includes('local'));
    assert.equal(capJson.modelSpecs[0]?.providerId, 'http-gw-prov');
    assert.equal(capJson.telemetry.totalRoutedRequests, 0);

    // 2. Route preview (dry-run — must NOT call generateStream)
    const previewRes = await fetch(`${baseUrl}/api/engine/gateway/route-preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'اكتب دالة TypeScript للتحقق من البيانات',
        routingPreference: 'free-first',
        privacyBoundary: 'self_hosted',
      }),
    });
    assert.equal(previewRes.status, 200);
    const previewJson = (await previewRes.json()) as { decision: GatewayRouteDecision };
    assert.equal(previewJson.decision.intent, 'coding');
    assert.equal(previewJson.decision.selectedProviderId, 'http-gw-prov');
    assert.equal(provider.callCount, 0);

    // 3. Invalid enum rejected cleanly
    const badRes = await fetch(`${baseUrl}/api/engine/gateway/route-preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'مرحباً',
        privacyBoundary: 'invalid-tier',
      }),
    });
    assert.equal(badRes.status, 400);

    // 4. SSE stream emits additive route_meta event
    const streamRes = await fetch(`${baseUrl}/api/engine/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'gw-sse-1',
        message: 'اختبار event route_meta',
      }),
    });
    assert.equal(streamRes.status, 200);
    const sseText = await streamRes.text();
    assert.ok(sseText.includes('event: route_meta'));
    assert.ok(sseText.includes('event: start'));
    assert.ok(sseText.includes('event: delta'));
    assert.ok(sseText.includes('event: done'));
    assert.equal(provider.callCount, 1);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
});
