import type {
  CostTier,
  GatewayRouteCandidate,
  GatewayRouteDecision,
  GatewayTelemetrySnapshot,
  LatencyTier,
  ModelCapability,
  ModelDescriptor,
  ModelHealthStatus,
  ModelProvider,
  ModelSpec,
  PrivacyTier,
  RoutingPreference,
  TaskIntent,
} from '../types.ts';
import { classifyTaskIntent, type ClassifyTaskInput } from './TaskClassifier.ts';

const PRIVACY_RANK: Record<PrivacyTier, number> = {
  local: 0,
  self_hosted: 1,
  external_api: 2,
};

const COST_SCORE: Record<CostTier, number> = {
  free: 40,
  low: 25,
  medium: 12,
  high: 0,
};

const LATENCY_SCORE: Record<LatencyTier, number> = {
  fast: 35,
  balanced: 22,
  deep: 8,
};

const QUALITY_SCORE_BY_LATENCY: Record<LatencyTier, number> = {
  deep: 26,
  balanced: 20,
  fast: 14,
};

const DEFAULT_COOLDOWN_MS = 30_000;
const DEGRADED_FAILURE_THRESHOLD = 1;
const COOLDOWN_FAILURE_THRESHOLD = 2;

interface ProviderHealthRecord {
  consecutiveFailures: number;
  cooldownUntil: number;
}

function inferPrivacyTier(descriptor: ModelDescriptor): PrivacyTier {
  if (descriptor.privacyTier) {
    return descriptor.privacyTier;
  }
  if (descriptor.providerType === 'droe-custom') {
    return 'self_hosted';
  }
  if (descriptor.providerType === 'open-weight') {
    return descriptor.minRamGb > 0 ? 'local' : 'self_hosted';
  }
  return 'external_api';
}

function inferCostTier(descriptor: ModelDescriptor, privacyTier: PrivacyTier): CostTier {
  if (descriptor.costTier) {
    return descriptor.costTier;
  }
  if (privacyTier === 'local' || privacyTier === 'self_hosted') {
    return 'free';
  }
  const lowerId = descriptor.id.toLowerCase();
  if (lowerId.includes('flash-lite') || lowerId.includes('mini') || lowerId.includes('small')) {
    return 'low';
  }
  return 'medium';
}

function inferLatencyTier(descriptor: ModelDescriptor): LatencyTier {
  if (descriptor.latencyTier) {
    return descriptor.latencyTier;
  }
  const lowerId = descriptor.id.toLowerCase();
  if (
    lowerId.includes('flash-lite') ||
    lowerId.includes('mini') ||
    lowerId.includes('1b') ||
    lowerId.includes('1.5b') ||
    lowerId.includes('1.7b')
  ) {
    return 'fast';
  }
  if (lowerId.includes('helium') || lowerId.includes('pro') || lowerId.includes('70b')) {
    return 'deep';
  }
  return 'balanced';
}

function scoreCandidate(params: {
  spec: ModelSpec;
  requiredCapabilities: ModelCapability[];
  preference: RoutingPreference;
  intent: TaskIntent;
  preferredProviderId?: string;
}): { score: number; missingCapabilities: ModelCapability[] } {
  const { spec, requiredCapabilities, preference, intent, preferredProviderId } = params;
  const capSet = new Set(spec.capabilities);
  const missingCapabilities = requiredCapabilities.filter((cap) => !capSet.has(cap));
  let score = 0;

  // Strongly reward models matching requested capabilities
  const matchedCount = requiredCapabilities.length - missingCapabilities.length;
  score += matchedCount * 35;
  score -= missingCapabilities.length * 25;

  // Bonus for Arabic support (primary language) and large context on coding/research
  if (capSet.has('arabic')) score += 8;
  if ((intent === 'coding' || intent === 'research') && spec.contextWindow >= 65_536) {
    score += 12;
  }

  // Apply routing preference weights
  switch (preference) {
    case 'local-first':
      score += spec.privacyTier === 'local' ? 50 : spec.privacyTier === 'self_hosted' ? 28 : 0;
      score += COST_SCORE[spec.costTier] * 0.4;
      break;
    case 'free-first':
      score += COST_SCORE[spec.costTier];
      score += spec.privacyTier === 'external_api' ? 0 : 12;
      break;
    case 'latency-first':
      score += LATENCY_SCORE[spec.latencyTier];
      score += COST_SCORE[spec.costTier] * 0.25;
      break;
    case 'quality-first':
      score += QUALITY_SCORE_BY_LATENCY[spec.latencyTier];
      score += spec.contextWindow >= 128_000 ? 18 : spec.contextWindow >= 32_768 ? 10 : 0;
      break;
  }

  // Respect explicit default provider priority lightly when scores are close
  if (preferredProviderId && spec.providerId === preferredProviderId) {
    score += 15;
  }

  // Penalize degraded providers without excluding them entirely as fallbacks
  if (spec.healthStatus === 'degraded') {
    score -= 20;
  }

  return { score: Math.round(score * 10) / 10, missingCapabilities };
}

export interface RouteSelectionInput extends ClassifyTaskInput {
  providers: ModelProvider[];
  defaultProviderId?: string;
  defaultModelId?: string;
  preferDefaultOrder?: boolean;
  requestedProviderId?: string;
  requestedModelId?: string;
  routingPreference?: RoutingPreference;
  privacyBoundary?: PrivacyTier;
}

/**
 * Provider-agnostic routing & circuit-breaker layer for DROE AI Gateway v1.
 * Strictly enforces privacy boundaries and never leaks prompt text in telemetry.
 */
export class CapabilityRouter {
  private readonly health = new Map<string, ProviderHealthRecord>();
  private readonly cooldownMs: number;
  private totalRoutedRequests = 0;
  private totalFallbacks = 0;
  private readonly countsByIntent = new Map<TaskIntent, number>();
  private readonly countsByProvider = new Map<string, number>();

  constructor(options: { cooldownMs?: number } = {}) {
    this.cooldownMs = Math.max(1_000, options.cooldownMs ?? DEFAULT_COOLDOWN_MS);
  }

  public getProviderHealthStatus(providerId: string, isAvailable: boolean, now = Date.now()): {
    status: ModelHealthStatus;
    cooldownUntil?: number;
  } {
    if (!isAvailable) {
      return { status: 'unconfigured' };
    }
    const record = this.health.get(providerId);
    if (!record) {
      return { status: 'healthy' };
    }
    if (record.cooldownUntil > now) {
      return { status: 'cooldown', cooldownUntil: record.cooldownUntil };
    }
    if (record.consecutiveFailures >= DEGRADED_FAILURE_THRESHOLD) {
      return { status: 'degraded' };
    }
    return { status: 'healthy' };
  }

  public recordSuccess(providerId: string): void {
    this.health.delete(providerId);
  }

  public recordRetryableFailure(providerId: string, now = Date.now()): void {
    const existing = this.health.get(providerId) ?? {
      consecutiveFailures: 0,
      cooldownUntil: 0,
    };
    const consecutiveFailures = existing.consecutiveFailures + 1;
    const cooldownUntil =
      consecutiveFailures >= COOLDOWN_FAILURE_THRESHOLD
        ? now + this.cooldownMs
        : existing.cooldownUntil;
    this.health.set(providerId, { consecutiveFailures, cooldownUntil });
  }

  public recordRouteOutcome(decision: GatewayRouteDecision): void {
    this.totalRoutedRequests += 1;
    if (decision.usedFallback) {
      this.totalFallbacks += 1;
    }
    this.countsByIntent.set(
      decision.intent,
      (this.countsByIntent.get(decision.intent) ?? 0) + 1
    );
    this.countsByProvider.set(
      decision.selectedProviderId,
      (this.countsByProvider.get(decision.selectedProviderId) ?? 0) + 1
    );
  }

  public getTelemetrySnapshot(now = Date.now()): GatewayTelemetrySnapshot {
    const countsByIntent: Partial<Record<TaskIntent, number>> = {};
    for (const [intent, count] of this.countsByIntent.entries()) {
      countsByIntent[intent] = count;
    }
    const countsByProvider: Record<string, number> = {};
    for (const [providerId, count] of this.countsByProvider.entries()) {
      countsByProvider[providerId] = count;
    }
    const cooldownProviders: Record<string, number> = {};
    for (const [providerId, record] of this.health.entries()) {
      if (record.cooldownUntil > now) {
        cooldownProviders[providerId] = record.cooldownUntil;
      }
    }
    return {
      totalRoutedRequests: this.totalRoutedRequests,
      totalFallbacks: this.totalFallbacks,
      countsByIntent,
      countsByProvider,
      cooldownProviders,
    };
  }

  public buildModelSpecs(providers: ModelProvider[], now = Date.now()): ModelSpec[] {
    const specs: ModelSpec[] = [];
    for (const provider of providers) {
      if (provider.id === 'unconfigured') continue;
      const available = provider.isAvailable();
      const { status, cooldownUntil } = this.getProviderHealthStatus(
        provider.id,
        available,
        now
      );
      for (const descriptor of provider.listModels()) {
        const privacyTier = inferPrivacyTier(descriptor);
        specs.push({
          id: descriptor.id,
          name: descriptor.name,
          providerId: provider.id,
          providerType: provider.providerType,
          family: descriptor.family,
          contextWindow: descriptor.contextWindow,
          capabilities: [...descriptor.capabilities],
          costTier: inferCostTier(descriptor, privacyTier),
          latencyTier: inferLatencyTier(descriptor),
          privacyTier,
          healthStatus: descriptor.isConfigured && available ? status : 'unconfigured',
          ...(cooldownUntil ? { cooldownUntil } : {}),
        });
      }
    }
    return specs;
  }

  public planRoute(
    input: RouteSelectionInput,
    now = Date.now()
  ): {
    decision: GatewayRouteDecision;
    orderedTargets: Array<{ provider: ModelProvider; modelId: string; spec: ModelSpec }>;
  } {
    const classification = classifyTaskIntent({
      message: input.message,
      mode: input.mode,
      requestedIntent: input.requestedIntent,
      attachmentContexts: input.attachmentContexts,
      webSources: input.webSources,
    });

    const routingPreference: RoutingPreference = input.routingPreference ?? 'free-first';
    const privacyBoundary: PrivacyTier = input.privacyBoundary ?? 'external_api';
    const maxPrivacyRank = PRIVACY_RANK[privacyBoundary];

    const providerMap = new Map<string, ModelProvider>();
    for (const provider of input.providers) {
      providerMap.set(provider.id, provider);
    }

    const specs = this.buildModelSpecs(input.providers, now);
    const eligible: Array<{
      provider: ModelProvider;
      spec: ModelSpec;
      score: number;
      missingCapabilities: ModelCapability[];
    }> = [];

    for (const spec of specs) {
      if (spec.healthStatus === 'unconfigured' || spec.healthStatus === 'cooldown') {
        continue;
      }
      if (PRIVACY_RANK[spec.privacyTier] > maxPrivacyRank) {
        continue;
      }
      const provider = providerMap.get(spec.providerId);
      if (!provider || !provider.isAvailable()) {
        continue;
      }

      // If caller pinned a specific provider/model, prioritize strictly first
      if (input.requestedProviderId && spec.providerId !== input.requestedProviderId) {
        continue;
      }
      if (input.requestedModelId && spec.id !== input.requestedModelId) {
        continue;
      }

      const { score, missingCapabilities } = scoreCandidate({
        spec,
        requiredCapabilities: classification.requiredCapabilities,
        preference: routingPreference,
        intent: classification.intent,
        preferredProviderId: input.defaultProviderId,
      });

      eligible.push({ provider, spec, score, missingCapabilities });
    }

    eligible.sort((a, b) => {
      if (input.preferDefaultOrder && input.defaultProviderId) {
        const aMatchesProvider = a.spec.providerId === input.defaultProviderId;
        const bMatchesProvider = b.spec.providerId === input.defaultProviderId;
        if (aMatchesProvider !== bMatchesProvider) {
          return aMatchesProvider ? -1 : 1;
        }
        if (aMatchesProvider && bMatchesProvider && input.defaultModelId) {
          const aMatchesModel = a.spec.id === input.defaultModelId;
          const bMatchesModel = b.spec.id === input.defaultModelId;
          if (aMatchesModel !== bMatchesModel) {
            return aMatchesModel ? -1 : 1;
          }
        }
      }
      return b.score - a.score;
    });

    // Deduplicate by providerId+modelId keeping highest score
    const seenKeys = new Set<string>();
    const orderedTargets: Array<{
      provider: ModelProvider;
      modelId: string;
      spec: ModelSpec;
    }> = [];
    const candidates: GatewayRouteCandidate[] = [];

    for (const item of eligible) {
      const key = `${item.spec.providerId}::${item.spec.id}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      orderedTargets.push({
        provider: item.provider,
        modelId: item.spec.id,
        spec: item.spec,
      });
      candidates.push({
        providerId: item.spec.providerId,
        modelId: item.spec.id,
        privacyTier: item.spec.privacyTier,
        costTier: item.spec.costTier,
        latencyTier: item.spec.latencyTier,
        score: item.score,
        missingCapabilities: item.missingCapabilities,
      });
    }

    const first = orderedTargets[0];
    const decision: GatewayRouteDecision = {
      intent: classification.intent,
      classificationReason: classification.reason,
      routingPreference,
      privacyBoundary,
      selectedProviderId: first?.provider.id ?? input.defaultProviderId ?? 'unconfigured',
      selectedModelId: first?.modelId ?? input.defaultModelId ?? '',
      usedFallback: false,
      fallbackAttempts: 0,
      candidates: candidates.slice(0, 5),
    };

    return { decision, orderedTargets };
  }
}
