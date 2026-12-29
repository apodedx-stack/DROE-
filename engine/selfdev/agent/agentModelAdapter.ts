import crypto from 'node:crypto';
import { DroeEngineError, sanitizePublicMessage } from '../../core/ErrorHandler.ts';
import type { EngineRole, ModelProvider } from '../../types.ts';
import {
  extractJsonPayload,
  validateSimpleJsonSchema,
  type SimpleJsonSchema,
} from '../selfDevAgentProvider.ts';
import { sanitizeWorkerLogText } from '../trainingWorkerPort.ts';

export type AgentToolRiskTier =
  | 'read'
  | 'sandbox_write'
  | 'approval_required'
  | 'prohibited';

export interface AgentToolDescriptor {
  name: string;
  descriptionAr: string;
  descriptionEn: string;
  inputSchema: SimpleJsonSchema;
  riskTier: AgentToolRiskTier;
}

export interface AgentToolCallAction {
  type: 'tool_call';
  thought?: string;
  tool: string;
  args: Record<string, unknown>;
}

export interface AgentFinalAction {
  type: 'final';
  thought?: string;
  answer: string;
}

export type AgentParsedAction = AgentToolCallAction | AgentFinalAction;

export interface AgentModelAdapterConfig {
  providerId: string;
  modelId?: string;
  fallbackProviderIds: string[];
  /** Explicit flag so callers always know when a temporary external provider (e.g. Gemini) is active. */
  isTemporaryProvider: boolean;
  /** True when the adapter was isolated from main chat ModelManager. */
  isolatedFromMainChat: true;
  /** Optional explicit override source. */
  configSource: 'env' | 'runtime_override' | 'auto_fallback';
}

export interface AgentModelTurnRequest {
  messages: Array<{ role: EngineRole; content: string }>;
  tools: AgentToolDescriptor[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Receives live model text deltas as they stream from the active provider. */
  onTextDelta?: (delta: string) => void;
}

export type ProviderErrorKind =
  | 'aborted'
  | 'rate_limit'
  | 'transient'
  | 'auth'
  | 'permanent';

export interface ClassifiedProviderError {
  kind: ProviderErrorKind;
  retryable: boolean;
  message: string;
  retryAfterMs?: number;
}

export interface ProviderHealthSnapshot {
  state: 'healthy' | 'degraded' | 'cooldown' | 'permanent_error' | 'unavailable';
  consecutiveFailures: number;
  totalSuccesses: number;
  totalFailures: number;
  lastErrorKind: ProviderErrorKind | null;
  lastErrorMessage: string | null;
  lastFailureAt: string | null;
  lastSuccessAt: string | null;
  cooldownUntil: string | null;
  cooldownRemainingMs: number;
  lastRetryCount: number;
}

export interface ProviderAttemptError {
  providerId: string;
  kind: ProviderErrorKind | 'validation' | 'unavailable';
  retryable: boolean;
  attempts: number;
  message: string;
}

export interface AgentModelTurnSuccess {
  ok: true;
  action: AgentParsedAction;
  rawText: string;
  providerId: string;
  modelId: string;
  isTemporaryProvider: boolean;
  usedFallback: boolean;
  usedRepairAttempt: boolean;
  retriesAttempted: number;
  recoveredFromTransientError: boolean;
  protocolMode: 'json_action' | 'prose_fallback';
  attemptedProviders: string[];
}

export interface AgentModelTurnFailure {
  ok: false;
  code:
    | 'MODEL_NOT_CONFIGURED'
    | 'PROVIDER_UNAVAILABLE'
    | 'ACTION_VALIDATION_FAILED'
    | 'ABORTED';
  messageAr: string;
  messageEn: string;
  retryable: boolean;
  attemptedProviders: string[];
  retriesAttempted: number;
  errors: string[];
  validationErrors?: string[];
  providerErrors: ProviderAttemptError[];
}

export type AgentModelTurnResult = AgentModelTurnSuccess | AgentModelTurnFailure;

const ACTION_ENVELOPE_SCHEMA: SimpleJsonSchema = {
  type: 'object',
  required: ['type'],
  properties: {
    type: { type: 'string', enum: ['tool_call', 'final'] },
    thought: { type: 'string' },
    tool: { type: 'string', minLength: 1 },
    args: { type: 'object' },
    answer: { type: 'string' },
  },
};

const DEFAULT_FALLBACK_ORDER = ['open-weight', 'droe-custom', 'gemini'] as const;

function sanitizeErrorText(text: string): string {
  return sanitizeWorkerLogText(sanitizePublicMessage(text, '[REDACTED]')).slice(0, 400);
}

/**
 * Classifies provider failures into transient/rate-limit (eligible for bounded retry
 * and escalating short cooldown) vs auth/permanent (fail fast, zero wasted retries,
 * longer cooldown) vs aborted (never retry, never cooldown).
 */
export function classifyProviderError(
  err: unknown,
  externalSignal?: AbortSignal
): ClassifiedProviderError {
  if (externalSignal?.aborted || (err instanceof DroeEngineError && err.code === 'ABORTED')) {
    return {
      kind: 'aborted',
      retryable: false,
      message: 'aborted',
    };
  }

  const rawMessage =
    err instanceof DroeEngineError
      ? err.toPayload().messageEn
      : err instanceof Error
        ? err.message
        : String(err ?? 'Provider error');
  const message = sanitizeErrorText(rawMessage);
  const lower = rawMessage.toLowerCase();

  const statusMatch = /\b(400|401|403|404|408|429|500|502|503|504)\b/.exec(rawMessage);
  const statusCode = statusMatch ? Number(statusMatch[1]) : undefined;

  // Detect auth/permanent failures even if wrapped inside a generic DroeEngineError
  if (
    statusCode === 401 ||
    statusCode === 403 ||
    /invalid[\s_-]*api[\s_-]*key|api_key_invalid|unauthorized|forbidden|permission denied/.test(
      lower
    )
  ) {
    return { kind: 'auth', retryable: false, message };
  }

  if (
    statusCode === 400 ||
    statusCode === 404 ||
    /model[\s_-]*not[\s_-]*found|invalid[\s_-]*model|unsupported|bad request/.test(lower)
  ) {
    return { kind: 'permanent', retryable: false, message };
  }

  // Check DroeEngineError explicit codes next
  if (err instanceof DroeEngineError) {
    const code = err.code;
    if (code === 'RATE_LIMITED') {
      return { kind: 'rate_limit', retryable: true, message };
    }
    if (code === 'MODEL_NOT_CONFIGURED' || code === 'INVALID_INPUT' || code === 'APPROVAL_REQUIRED') {
      return { kind: 'permanent', retryable: false, message };
    }
    if (code === 'TIMEOUT' || code === 'PROVIDER_UNAVAILABLE') {
      return err.retryable
        ? { kind: 'transient', retryable: true, message }
        : { kind: 'permanent', retryable: false, message };
    }
    if (!err.retryable) {
      return { kind: 'permanent', retryable: false, message };
    }
  }

  if (
    statusCode === 429 ||
    /rate[\s_-]*limit|too many requests|quota|resource[\s_-]*exhausted/.test(lower)
  ) {
    return { kind: 'rate_limit', retryable: true, message };
  }

  if (
    statusCode === 408 ||
    statusCode === 500 ||
    statusCode === 502 ||
    statusCode === 503 ||
    statusCode === 504 ||
    /timeout|timed out|etimedout|econnreset|eai_again|enotfound|socket hang up|fetch failed|overloaded|temporarily unavailable|unavailable|service unavailable|bad gateway|gateway timeout|aborted/.test(
      lower
    )
  ) {
    return { kind: 'transient', retryable: true, message };
  }

  // Ambiguous upstream error: allow bounded retries instead of failing permanently on first blip
  return { kind: 'transient', retryable: true, message };
}

function defaultAbortAwareSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(
        new DroeEngineError({
          code: 'ABORTED',
          messageAr: 'تم إيقاف انتظار إعادة المحاولة.',
          messageEn: 'Retry wait aborted.',
          retryable: false,
        })
      );
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        new DroeEngineError({
          code: 'ABORTED',
          messageAr: 'تم إيقاف انتظار إعادة المحاولة.',
          messageEn: 'Retry wait aborted.',
          retryable: false,
        })
      );
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Resolves initial AgentModelAdapter config from environment variables.
 *
 * Priority when DROE_SELFDEV_AGENT_PROVIDER is NOT explicitly set:
 *   1. `open-weight` (when configured/available)
 *   2. `droe-custom` (when configured/available)
 *   3. `gemini` (temporary fallback per Phase 7A decision)
 *
 * Completely isolated from main chat's `DROE_ACTIVE_PROVIDER` / `ModelManager`.
 */
export function resolveInitialAdapterConfig(
  providers: Map<string, ModelProvider>,
  env: NodeJS.ProcessEnv = process.env
): AgentModelAdapterConfig {
  const envProvider = env.DROE_SELFDEV_AGENT_PROVIDER?.trim();
  const envModel = env.DROE_SELFDEV_AGENT_MODEL?.trim() || undefined;
  const envFallbacksRaw = env.DROE_SELFDEV_AGENT_FALLBACKS?.trim() || '';
  const explicitFallbacks = envFallbacksRaw
    ? envFallbacksRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  if (envProvider) {
    const fallbackProviderIds = Array.from(
      new Set([
        ...explicitFallbacks,
        ...DEFAULT_FALLBACK_ORDER.filter((id) => id !== envProvider && providers.has(id)),
      ])
    ).filter((id) => id !== envProvider);

    return {
      providerId: envProvider,
      ...(envModel ? { modelId: envModel } : {}),
      fallbackProviderIds,
      isTemporaryProvider: envProvider === 'gemini',
      isolatedFromMainChat: true,
      configSource: 'env',
    };
  }

  let selected = 'open-weight';
  for (const candidateId of DEFAULT_FALLBACK_ORDER) {
    const p = providers.get(candidateId);
    if (p && p.isAvailable()) {
      selected = candidateId;
      break;
    }
  }

  const fallbackProviderIds = Array.from(
    new Set([
      ...DEFAULT_FALLBACK_ORDER.filter((id) => id !== selected && providers.has(id)),
      ...Array.from(providers.keys()).filter((id) => id !== selected && id !== 'unconfigured'),
    ])
  );

  return {
    providerId: selected,
    ...(envModel ? { modelId: envModel } : {}),
    fallbackProviderIds,
    isTemporaryProvider: selected === 'gemini',
    isolatedFromMainChat: true,
    configSource: 'auto_fallback',
  };
}

/**
 * Builds the provider-agnostic JSON Action Protocol system block so any LLM
 * (Gemini, OpenAI-compatible, Ollama/open-weight, or DROE Custom) can drive
 * the AgentCore ReAct loop without vendor-specific function-calling lock-in.
 */
export function buildJsonActionProtocolPrompt(tools: AgentToolDescriptor[]): string {
  const toolSpecs = tools.map((t) => ({
    name: t.name,
    riskTier: t.riskTier,
    description: t.descriptionEn,
    inputSchema: t.inputSchema,
  }));

  return [
    'You are using the DROE Self-Development JSON Action Protocol.',
    'Respond with ONE valid JSON object only (no markdown fences needed, no extra text outside JSON):',
    '1) To call a tool:',
    '   {"type":"tool_call","thought":"short reasoning in Arabic","tool":"<tool_name>","args":{...}}',
    '2) To finish and answer the developer in clear Arabic:',
    '   {"type":"final","thought":"short summary","answer":"<complete grounded Arabic response>"}',
    'Rules:',
    '- Only use tools listed below. Never invent tool names, files, test outputs, or model capabilities.',
    '- Never claim to have edited files, installed packages, trained models, deployed, pushed, or synced unless a real tool result confirmed it.',
    '- Never print API keys, tokens, or secret environment variable values.',
    tools.length > 0
      ? `Available tools:\n${JSON.stringify(toolSpecs, null, 2)}`
      : 'Available tools: [] (respond using {"type":"final",...}).',
  ].join('\n');
}

const ENVELOPE_RESERVED_KEYS = new Set(['type', 'thought', 'tool', 'args', 'answer']);

/**
 * Strictly validates a parsed JSON object against the Agent JSON Action Protocol
 * and (for tool calls) against the target tool's inputSchema.
 *
 * Accepts the common flat-argument envelope variant (`{"type":"tool_call","tool":"...","path":"..."}`)
 * ONLY when `args` is omitted AND every extra top-level key is explicitly declared in
 * `toolDef.inputSchema.properties`, preserving full type/range/required/permission validation.
 */
export function parseAndValidateAgentAction(
  rawText: string,
  tools: AgentToolDescriptor[]
):
  | { ok: true; action: AgentParsedAction; protocolMode: 'json_action' }
  | { ok: false; errors: string[]; parseFailed: boolean; incomplete?: boolean } {
  const extracted = extractJsonPayload(rawText);
  if (!extracted.ok) {
    return {
      ok: false,
      errors: [sanitizeErrorText(extracted.error)],
      parseFailed: true,
      ...(extracted.incomplete ? { incomplete: true } : {}),
    };
  }

  const envelopeCheck = validateSimpleJsonSchema(extracted.data, ACTION_ENVELOPE_SCHEMA);
  if (!envelopeCheck.valid) {
    return {
      ok: false,
      errors: envelopeCheck.errors.map((e) => sanitizeErrorText(e)),
      parseFailed: false,
    };
  }

  const obj = extracted.data as Record<string, unknown>;
  const thought = typeof obj.thought === 'string' ? obj.thought.trim() : undefined;

  if (obj.type === 'final') {
    const answer = typeof obj.answer === 'string' ? obj.answer.trim() : '';
    if (!answer) {
      return {
        ok: false,
        errors: ['$.answer: non-empty string is required when type is "final"'],
        parseFailed: false,
      };
    }
    return {
      ok: true,
      protocolMode: 'json_action',
      action: { type: 'final', ...(thought ? { thought } : {}), answer },
    };
  }

  // type === 'tool_call'
  const toolName = typeof obj.tool === 'string' ? obj.tool.trim() : '';
  const toolDef = tools.find((t) => t.name === toolName);
  if (!toolDef) {
    return {
      ok: false,
      errors: [
        `$.tool: unknown tool "${sanitizeErrorText(toolName)}". Allowed: [${tools.map((t) => t.name).join(', ')}]`,
      ],
      parseFailed: false,
    };
  }

  let rawArgs: unknown = obj.args;
  if (rawArgs === undefined) {
    // Check if the model flattened tool args onto the envelope root
    const extraKeys = Object.keys(obj).filter((k) => !ENVELOPE_RESERVED_KEYS.has(k));
    if (extraKeys.length > 0) {
      const allowedProps = toolDef.inputSchema.properties ?? {};
      const allDeclared = extraKeys.every((k) => Object.prototype.hasOwnProperty.call(allowedProps, k));
      if (!allDeclared) {
        const unexpected = extraKeys.filter((k) => !Object.prototype.hasOwnProperty.call(allowedProps, k));
        return {
          ok: false,
          errors: unexpected.map((k) => `$.args.${sanitizeErrorText(k)}: unexpected property`),
          parseFailed: false,
        };
      }
      const collected: Record<string, unknown> = {};
      for (const k of extraKeys) {
        collected[k] = obj[k];
      }
      rawArgs = collected;
    } else {
      rawArgs = {};
    }
  }

  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return {
      ok: false,
      errors: ['$.args: expected JSON object'],
      parseFailed: false,
    };
  }

  const argsCheck = validateSimpleJsonSchema(rawArgs, toolDef.inputSchema, '$.args');
  if (!argsCheck.valid) {
    return {
      ok: false,
      errors: argsCheck.errors.map((e) => sanitizeErrorText(e)),
      parseFailed: false,
    };
  }

  return {
    ok: true,
    protocolMode: 'json_action',
    action: {
      type: 'tool_call',
      ...(thought ? { thought } : {}),
      tool: toolName,
      args: rawArgs as Record<string, unknown>,
    },
  };
}

interface InternalProviderHealth {
  consecutiveFailures: number;
  totalSuccesses: number;
  totalFailures: number;
  lastErrorKind: ProviderErrorKind | null;
  lastErrorMessage: string | null;
  lastFailureAtMs: number | null;
  lastSuccessAtMs: number | null;
  cooldownUntilMs: number;
  lastRetryCount: number;
}

/**
 * Provider-agnostic model adapter for the DROE Self-Development Agent.
 *
 * Guarantees:
 * - Zero direct SDK imports (`@google/genai` stays isolated inside GeminiApiProvider.ts).
 * - Hot-swappable between Gemini (temporary), OpenAI-compatible open-weight, and DROE Custom.
 * - Streaming text delta forwarding + structured JSON Action Protocol with 1 repair attempt.
 * - Error classification (transient/rate_limit vs auth/permanent), bounded calculated retries
 *   with exponential backoff, escalating cooldown only after retries are exhausted, and
 *   transparent per-provider health snapshots.
 */
export class AgentModelAdapter {
  private readonly providers = new Map<string, ModelProvider>();
  private readonly healthByProvider = new Map<string, InternalProviderHealth>();
  private readonly cooldownMs: number;
  private readonly maxCooldownMs: number;
  private readonly permanentCooldownMs: number;
  private readonly maxRetriesPerProvider: number;
  private readonly baseRetryDelayMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;
  private config: AgentModelAdapterConfig;

  constructor(options: {
    providers?: ModelProvider[];
    config?: Partial<Omit<AgentModelAdapterConfig, 'isolatedFromMainChat'>>;
    env?: NodeJS.ProcessEnv;
    cooldownMs?: number;
    maxCooldownMs?: number;
    permanentCooldownMs?: number;
    maxRetriesPerProvider?: number;
    baseRetryDelayMs?: number;
    maxRetryDelayMs?: number;
    sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  } = {}) {
    this.cooldownMs = Math.max(500, options.cooldownMs ?? 15_000);
    this.maxCooldownMs = Math.max(this.cooldownMs, options.maxCooldownMs ?? 120_000);
    this.permanentCooldownMs = Math.max(
      this.cooldownMs,
      options.permanentCooldownMs ?? 120_000
    );
    this.maxRetriesPerProvider = Math.max(
      0,
      Math.min(Math.round(options.maxRetriesPerProvider ?? 2), 3)
    );
    this.baseRetryDelayMs = Math.max(0, Math.min(options.baseRetryDelayMs ?? 250, 5_000));
    this.maxRetryDelayMs = Math.max(
      this.baseRetryDelayMs,
      Math.min(options.maxRetryDelayMs ?? 4_000, 10_000)
    );
    this.sleepFn = options.sleepFn ?? defaultAbortAwareSleep;

    for (const provider of options.providers ?? []) {
      this.providers.set(provider.id, provider);
    }

    const base = resolveInitialAdapterConfig(this.providers, options.env);
    const nextProviderId = options.config?.providerId?.trim() || base.providerId;
    this.config = {
      ...base,
      ...options.config,
      providerId: nextProviderId,
      modelId:
        options.config?.modelId !== undefined
          ? options.config.modelId.trim() || undefined
          : base.modelId,
      fallbackProviderIds: options.config?.fallbackProviderIds
        ? Array.from(
            new Set(
              options.config.fallbackProviderIds
                .map((id) => id.trim())
                .filter((id) => id && id !== nextProviderId)
            )
          )
        : base.fallbackProviderIds.filter((id) => id !== nextProviderId),
      isTemporaryProvider: nextProviderId === 'gemini',
      isolatedFromMainChat: true,
    };
  }

  private getOrCreateHealth(providerId: string): InternalProviderHealth {
    let entry = this.healthByProvider.get(providerId);
    if (!entry) {
      entry = {
        consecutiveFailures: 0,
        totalSuccesses: 0,
        totalFailures: 0,
        lastErrorKind: null,
        lastErrorMessage: null,
        lastFailureAtMs: null,
        lastSuccessAtMs: null,
        cooldownUntilMs: 0,
        lastRetryCount: 0,
      };
      this.healthByProvider.set(providerId, entry);
    }
    return entry;
  }

  private recordProviderSuccess(providerId: string, retryCount: number): void {
    const h = this.getOrCreateHealth(providerId);
    h.consecutiveFailures = 0;
    h.totalSuccesses += 1;
    h.lastErrorKind = null;
    h.lastErrorMessage = null;
    h.lastSuccessAtMs = Date.now();
    h.cooldownUntilMs = 0;
    h.lastRetryCount = retryCount;
  }

  private recordProviderFailure(
    providerId: string,
    classified: ClassifiedProviderError,
    retryCount: number
  ): number {
    const h = this.getOrCreateHealth(providerId);
    h.consecutiveFailures += 1;
    h.totalFailures += 1;
    h.lastErrorKind = classified.kind;
    h.lastErrorMessage = classified.message;
    h.lastFailureAtMs = Date.now();
    h.lastRetryCount = retryCount;

    const durationMs =
      classified.kind === 'auth' || classified.kind === 'permanent'
        ? this.permanentCooldownMs
        : Math.min(
            this.maxCooldownMs,
            this.cooldownMs * Math.pow(2, Math.max(0, h.consecutiveFailures - 1))
          );
    h.cooldownUntilMs = Date.now() + durationMs;
    return durationMs;
  }

  private computeRetryDelayMs(attemptNumber: number, kind: ProviderErrorKind): number {
    if (this.baseRetryDelayMs <= 0) return 0;
    const multiplier = kind === 'rate_limit' ? 1.5 : 1;
    const exp = this.baseRetryDelayMs * Math.pow(2, Math.max(0, attemptNumber - 1)) * multiplier;
    const jitter = Math.floor(Math.random() * Math.min(120, Math.max(10, this.baseRetryDelayMs / 2)));
    return Math.min(this.maxRetryDelayMs, Math.round(exp + jitter));
  }

  private toHealthSnapshot(provider: ModelProvider, now: number): ProviderHealthSnapshot {
    const h = this.healthByProvider.get(provider.id);
    const available = provider.isAvailable();
    if (!available) {
      return {
        state: 'unavailable',
        consecutiveFailures: h?.consecutiveFailures ?? 0,
        totalSuccesses: h?.totalSuccesses ?? 0,
        totalFailures: h?.totalFailures ?? 0,
        lastErrorKind: h?.lastErrorKind ?? null,
        lastErrorMessage: h?.lastErrorMessage ?? null,
        lastFailureAt: h?.lastFailureAtMs ? new Date(h.lastFailureAtMs).toISOString() : null,
        lastSuccessAt: h?.lastSuccessAtMs ? new Date(h.lastSuccessAtMs).toISOString() : null,
        cooldownUntil: h && h.cooldownUntilMs > now ? new Date(h.cooldownUntilMs).toISOString() : null,
        cooldownRemainingMs: h && h.cooldownUntilMs > now ? h.cooldownUntilMs - now : 0,
        lastRetryCount: h?.lastRetryCount ?? 0,
      };
    }

    const inCooldown = Boolean(h && h.cooldownUntilMs > now);
    const isPermanent = inCooldown && (h?.lastErrorKind === 'auth' || h?.lastErrorKind === 'permanent');
    const state: ProviderHealthSnapshot['state'] = isPermanent
      ? 'permanent_error'
      : inCooldown
        ? 'cooldown'
        : h && h.consecutiveFailures > 0
          ? 'degraded'
          : 'healthy';

    return {
      state,
      consecutiveFailures: h?.consecutiveFailures ?? 0,
      totalSuccesses: h?.totalSuccesses ?? 0,
      totalFailures: h?.totalFailures ?? 0,
      lastErrorKind: h?.lastErrorKind ?? null,
      lastErrorMessage: h?.lastErrorMessage ?? null,
      lastFailureAt: h?.lastFailureAtMs ? new Date(h.lastFailureAtMs).toISOString() : null,
      lastSuccessAt: h?.lastSuccessAtMs ? new Date(h.lastSuccessAtMs).toISOString() : null,
      cooldownUntil: inCooldown && h ? new Date(h.cooldownUntilMs).toISOString() : null,
      cooldownRemainingMs: inCooldown && h ? h.cooldownUntilMs - now : 0,
      lastRetryCount: h?.lastRetryCount ?? 0,
    };
  }

  public registerProvider(provider: ModelProvider): void {
    this.providers.set(provider.id, provider);
  }

  public getConfig(): AgentModelAdapterConfig {
    return {
      ...this.config,
      fallbackProviderIds: [...this.config.fallbackProviderIds],
      isolatedFromMainChat: true,
    };
  }

  /**
   * Hot-swaps the active provider/model at runtime without rebuilding or touching main chat.
   */
  public updateConfig(patch: {
    providerId?: string;
    modelId?: string;
    fallbackProviderIds?: string[];
  }): AgentModelAdapterConfig {
    const nextProviderId = patch.providerId?.trim() || this.config.providerId;
    const nextFallbacks = patch.fallbackProviderIds
      ? patch.fallbackProviderIds
          .map((id) => id.trim())
          .filter((id) => id && id !== nextProviderId)
      : this.config.fallbackProviderIds.filter((id) => id !== nextProviderId);

    this.config = {
      providerId: nextProviderId,
      ...(patch.modelId !== undefined
        ? patch.modelId.trim()
          ? { modelId: patch.modelId.trim() }
          : {}
        : this.config.modelId
          ? { modelId: this.config.modelId }
          : {}),
      fallbackProviderIds: Array.from(new Set(nextFallbacks)),
      isTemporaryProvider: nextProviderId === 'gemini',
      isolatedFromMainChat: true,
      configSource: 'runtime_override',
    };
    return this.getConfig();
  }

  public listProviders(): Array<{
    id: string;
    providerType: string;
    displayName: string;
    available: boolean;
    inCooldown: boolean;
    isTemporary: boolean;
    health: ProviderHealthSnapshot;
    models: Array<{ id: string; name: string; isConfigured: boolean }>;
  }> {
    const now = Date.now();
    return Array.from(this.providers.values())
      .filter((p) => p.id !== 'unconfigured')
      .map((p) => {
        const health = this.toHealthSnapshot(p, now);
        return {
          id: p.id,
          providerType: p.providerType,
          displayName: p.displayName,
          available: p.isAvailable(),
          inCooldown: health.cooldownRemainingMs > 0,
          isTemporary: p.id === 'gemini',
          health,
          models: p.listModels().map((m) => ({
            id: m.id,
            name: m.name,
            isConfigured: m.isConfigured,
          })),
        };
      });
  }

  public getStatus() {
    const providers = this.listProviders();
    const active = providers.find((p) => p.id === this.config.providerId);
    const activeModelId = this.config.providerId
      ? this.resolveModelId(this.providers.get(this.config.providerId))
      : null;
    const anyAvailable = providers.some((p) => p.available);

    return {
      activeProviderId: this.config.providerId,
      activeModelId,
      activeProviderAvailable: Boolean(active?.available),
      activeProviderHealth: active?.health ?? null,
      anyProviderAvailable: anyAvailable,
      isTemporaryProvider: this.config.isTemporaryProvider,
      configSource: this.config.configSource,
      isolatedFromMainChat: true as const,
      retryPolicy: {
        maxRetriesPerProvider: this.maxRetriesPerProvider,
        baseRetryDelayMs: this.baseRetryDelayMs,
        maxRetryDelayMs: this.maxRetryDelayMs,
        transientCooldownMs: this.cooldownMs,
        maxCooldownMs: this.maxCooldownMs,
        permanentCooldownMs: this.permanentCooldownMs,
      },
      fallbackProviderIds: [...this.config.fallbackProviderIds],
      providers,
    };
  }

  private resolveModelId(provider: ModelProvider | undefined): string | null {
    if (!provider) return null;
    if (provider.id === this.config.providerId && this.config.modelId) {
      return this.config.modelId;
    }
    const configured = provider.listModels().find((m) => m.isConfigured);
    return configured?.id ?? provider.listModels()[0]?.id ?? null;
  }

  private async streamProviderOnce(params: {
    provider: ModelProvider;
    modelId: string;
    messages: Array<{ role: EngineRole; content: string }>;
    temperature?: number;
    maxTokens?: number;
    timeoutMs: number;
    externalSignal?: AbortSignal;
    onTextDelta?: (delta: string) => void;
  }): Promise<string> {
    const timeoutSignal = AbortSignal.timeout(params.timeoutMs);
    const signal = params.externalSignal
      ? AbortSignal.any([params.externalSignal, timeoutSignal])
      : timeoutSignal;

    let fullText = '';
    for await (const chunk of params.provider.generateStream({
      requestId: `sdagent_${crypto.randomBytes(6).toString('hex')}`,
      modelId: params.modelId,
      messages: params.messages,
      temperature: params.temperature ?? 0.2,
      maxTokens: params.maxTokens ?? 4096,
      signal,
    })) {
      if (params.externalSignal?.aborted) {
        throw new DroeEngineError({
          code: 'ABORTED',
          messageAr: 'تم إيقاف تنفيذ الوكيل بناءً على طلب المستخدم.',
          messageEn: 'Agent turn aborted by caller.',
          retryable: false,
        });
      }
      if (chunk.type === 'delta' && chunk.delta) {
        fullText += chunk.delta;
        params.onTextDelta?.(chunk.delta);
      }
    }
    return fullText;
  }

  public async runActionTurn(request: AgentModelTurnRequest): Promise<AgentModelTurnResult> {
    if (request.signal?.aborted) {
      return {
        ok: false,
        code: 'ABORTED',
        messageAr: 'تم إيقاف تنفيذ الوكيل قبل بدء الاتصال بالمزود.',
        messageEn: 'Agent turn aborted before contacting provider.',
        retryable: false,
        attemptedProviders: [],
        retriesAttempted: 0,
        errors: ['aborted'],
        providerErrors: [],
      };
    }

    const orderedIds = Array.from(
      new Set([this.config.providerId, ...this.config.fallbackProviderIds])
    ).filter((id) => id && id !== 'unconfigured');

    const now = Date.now();
    const timeoutMs = Math.max(2_000, Math.min(request.timeoutMs ?? 60_000, 120_000));
    const protocolPrompt = buildJsonActionProtocolPrompt(request.tools);
    const baseMessages: Array<{ role: EngineRole; content: string }> = [
      { role: 'system', content: protocolPrompt },
      ...request.messages,
    ];

    const attemptedProviders: string[] = [];
    const errors: string[] = [];
    const providerErrors: ProviderAttemptError[] = [];
    let totalRetriesAttempted = 0;

    for (let idx = 0; idx < orderedIds.length; idx += 1) {
      const providerId = orderedIds[idx]!;
      const provider = this.providers.get(providerId);
      if (!provider || !provider.isAvailable()) {
        errors.push(`${providerId}: unavailable or not configured`);
        providerErrors.push({
          providerId,
          kind: 'unavailable',
          retryable: false,
          attempts: 0,
          message: 'unavailable or not configured',
        });
        continue;
      }

      const health = this.getOrCreateHealth(providerId);
      if (health.cooldownUntilMs > now) {
        const remainingSec = Math.max(1, Math.ceil((health.cooldownUntilMs - now) / 1000));
        const kind = health.lastErrorKind === 'auth' || health.lastErrorKind === 'permanent'
          ? health.lastErrorKind
          : 'transient';
        const reason = `in cooldown (${kind}, ${remainingSec}s remaining)`;
        errors.push(`${providerId}: ${reason}`);
        providerErrors.push({
          providerId,
          kind,
          retryable: kind === 'transient',
          attempts: 0,
          message: reason,
        });
        continue;
      }

      const modelId = this.resolveModelId(provider);
      if (!modelId) {
        errors.push(`${providerId}: no model identifier available`);
        providerErrors.push({
          providerId,
          kind: 'permanent',
          retryable: false,
          attempts: 0,
          message: 'no model identifier available',
        });
        continue;
      }

      attemptedProviders.push(providerId);

      // Bounded calculated retry loop for transient / rate-limit failures
      let providerRetries = 0;
      let rawFirst: string | null = null;
      let lastFailure: ClassifiedProviderError | null = null;
      const maxAttempts = 1 + this.maxRetriesPerProvider;

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
          rawFirst = await this.streamProviderOnce({
            provider,
            modelId,
            messages: baseMessages,
            temperature: request.temperature,
            maxTokens: request.maxTokens,
            timeoutMs,
            externalSignal: request.signal,
            onTextDelta: request.onTextDelta,
          });
          lastFailure = null;
          break;
        } catch (err) {
          const classified = classifyProviderError(err, request.signal);
          if (classified.kind === 'aborted') {
            return {
              ok: false,
              code: 'ABORTED',
              messageAr: 'تم إيقاف تنفيذ الوكيل.',
              messageEn: 'Agent turn aborted.',
              retryable: false,
              attemptedProviders,
              retriesAttempted: totalRetriesAttempted,
              errors: ['aborted'],
              providerErrors,
            };
          }

          lastFailure = classified;
          const canRetry = classified.retryable && attempt < maxAttempts;
          if (!canRetry) {
            break;
          }

          providerRetries += 1;
          totalRetriesAttempted += 1;
          const delayMs = this.computeRetryDelayMs(attempt, classified.kind);
          try {
            await this.sleepFn(delayMs, request.signal);
          } catch {
            return {
              ok: false,
              code: 'ABORTED',
              messageAr: 'تم إيقاف تنفيذ الوكيل أثناء إعادة المحاولة.',
              messageEn: 'Agent turn aborted during retry backoff.',
              retryable: false,
              attemptedProviders,
              retriesAttempted: totalRetriesAttempted,
              errors: ['aborted'],
              providerErrors,
            };
          }
        }
      }

      if (lastFailure !== null || rawFirst === null) {
        const failure = lastFailure ?? {
          kind: 'transient' as const,
          retryable: true,
          message: 'Empty failure state',
        };
        const appliedCooldownMs = this.recordProviderFailure(providerId, failure, providerRetries);
        const attemptsMade = 1 + providerRetries;
        const msg = `${failure.kind} after ${attemptsMade} attempt(s): ${failure.message} [cooldown=${Math.round(appliedCooldownMs / 1000)}s]`;
        errors.push(`${providerId}: ${msg}`);
        providerErrors.push({
          providerId,
          kind: failure.kind,
          retryable: failure.retryable,
          attempts: attemptsMade,
          message: msg,
        });
        continue;
      }

      const firstCheck = parseAndValidateAgentAction(rawFirst, request.tools);
      if (firstCheck.ok) {
        this.recordProviderSuccess(providerId, providerRetries);
        return {
          ok: true,
          action: firstCheck.action,
          rawText: rawFirst,
          providerId,
          modelId,
          isTemporaryProvider: providerId === 'gemini',
          usedFallback: idx > 0,
          usedRepairAttempt: false,
          retriesAttempted: totalRetriesAttempted,
          recoveredFromTransientError: providerRetries > 0 || idx > 0,
          protocolMode: firstCheck.protocolMode,
          attemptedProviders,
        };
      }

      // One deterministic repair attempt when a model violates the JSON action schema
      const repairMessages: Array<{ role: EngineRole; content: string }> = [
        ...baseMessages,
        { role: 'assistant', content: rawFirst },
        {
          role: 'user',
          content:
            `Your previous response did not follow the required JSON Action Protocol.\n` +
            `Errors:\n${firstCheck.errors.join('\n')}\n` +
            `Return ONLY one valid JSON object: either {"type":"tool_call","thought":"...","tool":"...","args":{...}} or {"type":"final","thought":"...","answer":"..."}.`,
        },
      ];

      try {
        const rawRepair = await this.streamProviderOnce({
          provider,
          modelId,
          messages: repairMessages,
          temperature: 0,
          maxTokens: request.maxTokens,
          timeoutMs,
          externalSignal: request.signal,
        });

        const repairCheck = parseAndValidateAgentAction(rawRepair, request.tools);
        if (repairCheck.ok) {
          this.recordProviderSuccess(providerId, providerRetries);
          return {
            ok: true,
            action: repairCheck.action,
            rawText: rawRepair,
            providerId,
            modelId,
            isTemporaryProvider: providerId === 'gemini',
            usedFallback: idx > 0,
            usedRepairAttempt: true,
            retriesAttempted: totalRetriesAttempted,
            recoveredFromTransientError: providerRetries > 0 || idx > 0,
            protocolMode: repairCheck.protocolMode,
            attemptedProviders,
          };
        }

        // Graceful prose fallback ONLY for genuine natural prose — never for truncated/incomplete JSON
        const trimmedProse = rawFirst.trim();
        if (
          firstCheck.parseFailed &&
          !firstCheck.incomplete &&
          trimmedProse.length > 0 &&
          !trimmedProse.startsWith('{') &&
          !trimmedProse.startsWith('```')
        ) {
          this.recordProviderSuccess(providerId, providerRetries);
          return {
            ok: true,
            action: { type: 'final', answer: sanitizeWorkerLogText(trimmedProse) },
            rawText: rawFirst,
            providerId,
            modelId,
            isTemporaryProvider: providerId === 'gemini',
            usedFallback: idx > 0,
            usedRepairAttempt: true,
            retriesAttempted: totalRetriesAttempted,
            recoveredFromTransientError: providerRetries > 0 || idx > 0,
            protocolMode: 'prose_fallback',
            attemptedProviders,
          };
        }

        const sanitizedErrors = repairCheck.errors.map((e) => sanitizeErrorText(e));
        const valMsg = `action validation failed (${sanitizedErrors.join('; ')})`;
        errors.push(`${providerId}: ${valMsg}`);
        providerErrors.push({
          providerId,
          kind: 'validation',
          retryable: true,
          attempts: 1 + providerRetries,
          message: valMsg,
        });
      } catch (err) {
        const classified = classifyProviderError(err, request.signal);
        if (classified.kind === 'aborted') {
          return {
            ok: false,
            code: 'ABORTED',
            messageAr: 'تم إيقاف تنفيذ الوكيل.',
            messageEn: 'Agent turn aborted.',
            retryable: false,
            attemptedProviders,
            retriesAttempted: totalRetriesAttempted,
            errors: ['aborted'],
            providerErrors,
          };
        }
        // Fallback to prose ONLY for genuine natural prose — never for incomplete JSON
        const trimmedProse = rawFirst.trim();
        if (
          firstCheck.parseFailed &&
          !firstCheck.incomplete &&
          trimmedProse.length > 0 &&
          !trimmedProse.startsWith('{') &&
          !trimmedProse.startsWith('```')
        ) {
          this.recordProviderSuccess(providerId, providerRetries);
          return {
            ok: true,
            action: { type: 'final', answer: sanitizeWorkerLogText(trimmedProse) },
            rawText: rawFirst,
            providerId,
            modelId,
            isTemporaryProvider: providerId === 'gemini',
            usedFallback: idx > 0,
            usedRepairAttempt: true,
            retriesAttempted: totalRetriesAttempted,
            recoveredFromTransientError: true,
            protocolMode: 'prose_fallback',
            attemptedProviders,
          };
        }
        this.recordProviderFailure(providerId, classified, providerRetries);
        const repairErrMsg = `repair failed (${classified.kind}): ${classified.message}`;
        errors.push(`${providerId}: ${repairErrMsg}`);
        providerErrors.push({
          providerId,
          kind: classified.kind,
          retryable: classified.retryable,
          attempts: 1 + providerRetries,
          message: repairErrMsg,
        });
      }
    }

    const noAttemptable = attemptedProviders.length === 0;
    // Exclude unconfigured (`unavailable`) sibling providers when classifying actual failure cause
    const attemptedErrors = providerErrors.filter((e) => e.kind !== 'unavailable');
    const anyRetryableFailure = attemptedErrors.some((e) => e.retryable);
    const hasOnlyPermanentErrors =
      !noAttemptable &&
      attemptedErrors.length > 0 &&
      attemptedErrors.every((e) => e.kind === 'auth' || e.kind === 'permanent');
    const hasOnlyValidationErrors =
      !noAttemptable &&
      attemptedErrors.length > 0 &&
      attemptedErrors.every((e) => e.kind === 'validation');

    const validationDetails = hasOnlyValidationErrors
      ? attemptedErrors.map((e) => sanitizeErrorText(e.message))
      : undefined;

    if (noAttemptable && !anyRetryableFailure) {
      return {
        ok: false,
        code: 'MODEL_NOT_CONFIGURED',
        messageAr:
          'لا يوجد مزود ذكاء اصطناعي مهيأ ومتاح حالياً لوكيل «تطوير ذاتي». اضبط DROE_SELFDEV_AGENT_PROVIDER أو مفتاح المزود المتاح مؤقتاً على الخادم.',
        messageEn: 'No configured AI provider is currently available for the Self-Dev agent.',
        retryable: false,
        attemptedProviders,
        retriesAttempted: totalRetriesAttempted,
        errors,
        providerErrors,
      };
    }

    if (hasOnlyValidationErrors) {
      const reasonSummary = (validationDetails?.[0] ?? 'JSON schema mismatch').slice(0, 220);
      return {
        ok: false,
        code: 'ACTION_VALIDATION_FAILED',
        messageAr: `استجاب المزود بنجاح لكن مخرجاته لم تجتز التحقق من JSON Action Protocol بعد محاولة الإصلاح (${reasonSummary}).`,
        messageEn: `Provider responded, but output failed JSON Action Protocol validation after repair attempt (${reasonSummary}).`,
        retryable: true,
        attemptedProviders,
        retriesAttempted: totalRetriesAttempted,
        errors,
        validationErrors: validationDetails,
        providerErrors,
      };
    }

    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      messageAr: hasOnlyPermanentErrors
        ? 'تعذر الاتصال بمزودي وكيل «تطوير ذاتي» بسبب خطأ دائم (مصادقة أو إعداد نموذج).'
        : 'تعذر الحصول على استجابة صالحة من مزودي وكيل «تطوير ذاتي» بعد إعادة المحاولة المحسوبة.',
      messageEn: hasOnlyPermanentErrors
        ? 'All configured Self-Dev agent providers failed with permanent/auth errors.'
        : 'All configured Self-Dev agent providers failed after bounded retries.',
      retryable: !hasOnlyPermanentErrors,
      attemptedProviders,
      retriesAttempted: totalRetriesAttempted,
      errors,
      providerErrors,
    };
  }
}
