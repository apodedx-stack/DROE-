import crypto from 'node:crypto';
import { DroeEngineError, sanitizePublicMessage } from '../core/ErrorHandler.ts';
import type { EngineRole, ModelProvider } from '../types.ts';
import type { SelfDevAgentConfig } from './types.ts';

export type SimpleSchemaType = 'object' | 'array' | 'string' | 'number' | 'boolean';

export interface SimpleJsonSchema {
  type: SimpleSchemaType;
  required?: string[];
  properties?: Record<string, SimpleJsonSchema>;
  items?: SimpleJsonSchema;
  enum?: Array<string | number | boolean>;
  minLength?: number;
  minimum?: number;
  maximum?: number;
  additionalProperties?: boolean;
}

export interface SchemaValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * Dependency-free JSON Schema validator for structured Self-Dev agent outputs
 * (plans, tool requests, dataset configs, evaluation specs).
 */
export function validateSimpleJsonSchema(
  value: unknown,
  schema: SimpleJsonSchema,
  pathPrefix = '$'
): SchemaValidationResult {
  const errors: string[] = [];

  if (schema.enum && !schema.enum.includes(value as string | number | boolean)) {
    errors.push(`${pathPrefix}: value must be one of [${schema.enum.join(', ')}]`);
    return { valid: false, errors };
  }

  switch (schema.type) {
    case 'string':
      if (typeof value !== 'string') {
        errors.push(`${pathPrefix}: expected string`);
      } else if (schema.minLength !== undefined && value.trim().length < schema.minLength) {
        errors.push(`${pathPrefix}: string length must be >= ${schema.minLength}`);
      }
      break;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        errors.push(`${pathPrefix}: expected finite number`);
      } else {
        if (schema.minimum !== undefined && value < schema.minimum) {
          errors.push(`${pathPrefix}: number must be >= ${schema.minimum}`);
        }
        if (schema.maximum !== undefined && value > schema.maximum) {
          errors.push(`${pathPrefix}: number must be <= ${schema.maximum}`);
        }
      }
      break;
    case 'boolean':
      if (typeof value !== 'boolean') {
        errors.push(`${pathPrefix}: expected boolean`);
      }
      break;
    case 'array':
      if (!Array.isArray(value)) {
        errors.push(`${pathPrefix}: expected array`);
      } else if (schema.items) {
        for (let i = 0; i < value.length; i += 1) {
          const child = validateSimpleJsonSchema(value[i], schema.items, `${pathPrefix}[${i}]`);
          errors.push(...child.errors);
        }
      }
      break;
    case 'object':
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        errors.push(`${pathPrefix}: expected object`);
      } else {
        const record = value as Record<string, unknown>;
        for (const reqKey of schema.required ?? []) {
          if (!(reqKey in record) || record[reqKey] === undefined) {
            errors.push(`${pathPrefix}.${reqKey}: required field missing`);
          }
        }
        if (schema.properties) {
          for (const [key, propSchema] of Object.entries(schema.properties)) {
            if (key in record && record[key] !== undefined) {
              const child = validateSimpleJsonSchema(record[key], propSchema, `${pathPrefix}.${key}`);
              errors.push(...child.errors);
            }
          }
          if (schema.additionalProperties === false) {
            for (const key of Object.keys(record)) {
              if (!(key in schema.properties)) {
                errors.push(`${pathPrefix}.${key}: unexpected property`);
              }
            }
          }
        }
      }
      break;
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Escapes raw unescaped control characters (literal newlines, CR, tabs) strictly
 * inside quoted JSON string literals, preserving every character's meaning while
 * letting JSON.parse accept multi-paragraph LLM outputs. Never alters text outside
 * strings and never attempts to close/invent truncated JSON.
 */
function escapeLiteralControlCharsInJsonStrings(input: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = false;
      out += ch;
      continue;
    }
    if (ch === '\n') {
      out += '\\n';
    } else if (ch === '\r') {
      out += '\\r';
    } else if (ch === '\t') {
      out += '\\t';
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Finds complete, balanced top-level JSON objects/arrays in text while properly
 * skipping braces/brackets inside string literals and respecting backslash escapes.
 * Incomplete or unclosed structures are intentionally NOT returned.
 */
function findBalancedJsonSegments(text: string): string[] {
  const segments: string[] = [];
  let i = 0;
  const len = text.length;

  while (i < len) {
    const startChar = text[i];
    if (startChar !== '{' && startChar !== '[') {
      i += 1;
      continue;
    }
    const openStack: string[] = [startChar];
    let inString = false;
    let escaped = false;
    let j = i + 1;

    while (j < len && openStack.length > 0) {
      const ch = text[j]!;
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        j += 1;
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === '{' || ch === '[') {
        openStack.push(ch);
      } else if (ch === '}' || ch === ']') {
        const expected = ch === '}' ? '{' : '[';
        if (openStack[openStack.length - 1] === expected) {
          openStack.pop();
        } else {
          // Mismatched delimiter; abandon this start position
          break;
        }
      }
      j += 1;
    }

    if (openStack.length === 0 && !inString) {
      segments.push(text.slice(i, j));
      i = j;
    } else {
      // Unclosed/incomplete JSON starting here; advance to avoid infinite loop
      i += 1;
    }
  }

  return segments;
}

function tryParseJsonCandidate(candidate: string): { ok: true; data: unknown } | { ok: false } {
  try {
    return { ok: true, data: JSON.parse(candidate) };
  } catch {
    // Only retry after strictly escaping raw control chars inside quoted string values
    const escaped = escapeLiteralControlCharsInJsonStrings(candidate);
    if (escaped !== candidate) {
      try {
        return { ok: true, data: JSON.parse(escaped) };
      } catch {
        return { ok: false };
      }
    }
    return { ok: false };
  }
}

/**
 * Strips an OUTER markdown code fence (```json ... ```) without truncating when the
 * JSON payload itself contains nested markdown code blocks inside string values.
 */
function unwrapOuterCodeFence(trimmed: string): string | null {
  const openMatch = /^```(?:json|JSON)?\s*\r?\n/.exec(trimmed);
  if (!openMatch) return null;
  const afterOpen = trimmed.slice(openMatch[0].length);
  const closeIdx = afterOpen.lastIndexOf('```');
  if (closeIdx === -1) {
    // Fence opened without closing tag; return inner so balanced scanner can check if JSON itself is complete
    return afterOpen.trim();
  }
  const trailing = afterOpen.slice(closeIdx + 3).trim();
  if (trailing.length === 0) {
    return afterOpen.slice(0, closeIdx).trim();
  }
  return afterOpen.slice(0, closeIdx).trim();
}

/**
 * Extracts a valid JSON payload from raw text, supporting:
 * - pure JSON (with optional UTF-8 BOM),
 * - outer ```json ... ``` fences (even when string fields contain inner ``` code blocks),
 * - surrounding prose around a balanced JSON object/array,
 * - raw literal newlines/tabs inside quoted JSON string values produced by long answers.
 *
 * Strictly rejects incomplete/truncated JSON instead of inventing or closing missing content.
 */
export function extractJsonPayload(
  rawText: string
): { ok: true; data: unknown } | { ok: false; error: string; incomplete?: boolean } {
  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Empty model output.' };
  }

  const candidates: string[] = [];

  // 1. Direct JSON or outer markdown fence unwrapped safely
  const unwrapped = unwrapOuterCodeFence(trimmed);
  if (unwrapped) {
    candidates.push(unwrapped);
  }
  candidates.push(trimmed);

  // 2. Balanced top-level JSON segments (handles surrounding prose safely,
  //    unlike naive indexOf/lastIndexOf or lazy ```[\s\S]*?``` regexes)
  const searchSpace = unwrapped ?? trimmed;
  const balancedFromUnwrapped = findBalancedJsonSegments(searchSpace);
  const balancedFromRaw = unwrapped ? findBalancedJsonSegments(trimmed) : [];
  // Prefer longest balanced objects first so an inner tiny `{id}` example doesn't mask the envelope
  const sortedBalanced = [...balancedFromUnwrapped, ...balancedFromRaw].sort(
    (a, b) => b.length - a.length
  );
  candidates.push(...sortedBalanced);

  // Try direct JSON.parse across candidates first, then control-char-escaped parse
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    try {
      return { ok: true, data: JSON.parse(candidate) };
    } catch {
      // Fall through to control-char-safe parse attempt
    }
  }

  for (const candidate of seen) {
    const parsed = tryParseJsonCandidate(candidate);
    if (parsed.ok) {
      return { ok: true, data: parsed.data };
    }
  }

  // Explicitly detect incomplete/truncated JSON so callers never silently treat it as prose
  const looksLikeJsonStart =
    trimmed.startsWith('{') ||
    trimmed.startsWith('[') ||
    /^```(?:json)?\s*[\r\n]+\s*[\[{]/i.test(trimmed);
  if (looksLikeJsonStart) {
    return {
      ok: false,
      error: 'Incomplete or malformed JSON payload from model response.',
      incomplete: true,
    };
  }

  return { ok: false, error: 'Unable to parse valid JSON from model response.' };
}

/**
 * Reads isolated Self-Dev agent config from environment variables without
 * reading or touching DROE_ACTIVE_PROVIDER / DROE_ACTIVE_MODEL.
 */
export function loadSelfDevAgentConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): SelfDevAgentConfig {
  const providerId = env.DROE_SELFDEV_AGENT_PROVIDER?.trim() || 'open-weight';
  const modelId = env.DROE_SELFDEV_AGENT_MODEL?.trim() || undefined;
  const fallbacksRaw = env.DROE_SELFDEV_AGENT_FALLBACKS?.trim() || '';
  const fallbackProviderIds = fallbacksRaw
    ? fallbacksRaw
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id && id !== providerId)
    : [];

  return {
    providerId,
    ...(modelId ? { modelId } : {}),
    routingPreference: 'free-first',
    privacyBoundary: 'self_hosted',
    fallbackProviderIds,
    isolatedFromMainChat: true,
  };
}

export interface SelfDevStructuredRequest<T = unknown> {
  messages: Array<{ role: EngineRole; content: string }>;
  schema: SimpleJsonSchema;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Optional snapshot of the active project plan preserved intact on provider failure. */
  preservedPlanSnapshot?: T;
}

export interface SelfDevStructuredSuccess<TData> {
  ok: true;
  data: TData;
  providerId: string;
  modelId: string;
  usedFallback: boolean;
  usedRepairAttempt: boolean;
  attemptedProviders: string[];
}

export interface SelfDevStructuredFailure<TPlan> {
  ok: false;
  code: 'PROVIDER_UNAVAILABLE' | 'MODEL_NOT_CONFIGURED';
  messageAr: string;
  attemptedProviders: string[];
  errors: string[];
  /** Unmodified snapshot so callers never lose plans when providers go down. */
  preservedPlanSnapshot?: TPlan;
}

export type SelfDevStructuredResult<TData, TPlan = unknown> =
  | SelfDevStructuredSuccess<TData>
  | SelfDevStructuredFailure<TPlan>;

/**
 * Fully isolated LLM provider orchestrator for the DROE Self-Development agent.
 *
 * Guarantees:
 * - Never reads or mutates `ModelManager.pinnedProviderId` or `setRuntimeModelOverride`.
 * - Supports runtime hot-swap of provider & model without rebuilding the app.
 * - Validates outputs against JSON Schema with an automatic repair attempt.
 * - Falls back cleanly across configured providers and preserves project plans on outage.
 */
export class SelfDevAgentProvider {
  private readonly providers = new Map<string, ModelProvider>();
  private readonly failureCooldownUntil = new Map<string, number>();
  private readonly cooldownMs: number;
  private config: SelfDevAgentConfig;

  constructor(options: {
    config?: Partial<SelfDevAgentConfig>;
    providers?: ModelProvider[];
    cooldownMs?: number;
  } = {}) {
    const base = loadSelfDevAgentConfigFromEnv();
    this.config = {
      ...base,
      ...options.config,
      fallbackProviderIds: options.config?.fallbackProviderIds
        ? [...options.config.fallbackProviderIds]
        : [...base.fallbackProviderIds],
      isolatedFromMainChat: true,
    };
    this.cooldownMs = Math.max(1_000, options.cooldownMs ?? 30_000);

    for (const provider of options.providers ?? []) {
      this.registerProvider(provider);
    }
  }

  public registerProvider(provider: ModelProvider): void {
    this.providers.set(provider.id, provider);
  }

  public getConfig(): SelfDevAgentConfig {
    return {
      ...this.config,
      fallbackProviderIds: [...this.config.fallbackProviderIds],
      isolatedFromMainChat: true,
    };
  }

  /**
   * Hot-swaps the active Self-Dev agent provider/model at runtime without
   * rebuilding the app or affecting the main DROE user chat engine.
   */
  public updateConfig(patch: Partial<Omit<SelfDevAgentConfig, 'isolatedFromMainChat'>>): SelfDevAgentConfig {
    const nextProviderId = patch.providerId?.trim() || this.config.providerId;
    const nextFallbacks = patch.fallbackProviderIds
      ? patch.fallbackProviderIds
          .map((id) => id.trim())
          .filter((id) => id && id !== nextProviderId)
      : this.config.fallbackProviderIds.filter((id) => id !== nextProviderId);

    this.config = {
      ...this.config,
      ...patch,
      providerId: nextProviderId,
      modelId:
        patch.modelId !== undefined
          ? patch.modelId.trim() || undefined
          : this.config.modelId,
      fallbackProviderIds: Array.from(new Set(nextFallbacks)),
      isolatedFromMainChat: true,
    };
    return this.getConfig();
  }

  public listRegisteredProviders(): Array<{
    id: string;
    providerType: string;
    available: boolean;
    inCooldown: boolean;
  }> {
    const now = Date.now();
    return Array.from(this.providers.values()).map((p) => ({
      id: p.id,
      providerType: p.providerType,
      available: p.isAvailable(),
      inCooldown: (this.failureCooldownUntil.get(p.id) ?? 0) > now,
    }));
  }

  private resolveModelIdForProvider(provider: ModelProvider): string | null {
    if (provider.id === this.config.providerId && this.config.modelId) {
      return this.config.modelId;
    }
    const configured = provider.listModels().find((m) => m.isConfigured);
    return configured?.id ?? provider.listModels()[0]?.id ?? null;
  }

  private async runStreamOnce(params: {
    provider: ModelProvider;
    modelId: string;
    messages: Array<{ role: EngineRole; content: string }>;
    temperature?: number;
    maxTokens?: number;
    timeoutMs: number;
    externalSignal?: AbortSignal;
  }): Promise<string> {
    const timeoutSignal = AbortSignal.timeout(params.timeoutMs);
    const signal = params.externalSignal
      ? AbortSignal.any([params.externalSignal, timeoutSignal])
      : timeoutSignal;

    let fullText = '';
    for await (const chunk of params.provider.generateStream({
      requestId: `selfdev_${crypto.randomBytes(6).toString('hex')}`,
      modelId: params.modelId,
      messages: params.messages,
      temperature: params.temperature ?? 0.2,
      maxTokens: params.maxTokens ?? 1024,
      signal,
    })) {
      if (chunk.type === 'delta' && chunk.delta) {
        fullText += chunk.delta;
      }
    }
    return fullText;
  }

  public async generateStructured<TData, TPlan = unknown>(
    request: SelfDevStructuredRequest<TPlan>
  ): Promise<SelfDevStructuredResult<TData, TPlan>> {
    const orderedIds = Array.from(
      new Set([this.config.providerId, ...this.config.fallbackProviderIds])
    );
    const now = Date.now();
    const timeoutMs = Math.max(1_000, request.timeoutMs ?? 45_000);
    const attemptedProviders: string[] = [];
    const errors: string[] = [];

    for (let idx = 0; idx < orderedIds.length; idx += 1) {
      const providerId = orderedIds[idx]!;
      const provider = this.providers.get(providerId);
      if (!provider || !provider.isAvailable()) {
        errors.push(`${providerId}: unavailable or not configured`);
        continue;
      }
      if ((this.failureCooldownUntil.get(providerId) ?? 0) > now) {
        errors.push(`${providerId}: temporarily in cooldown`);
        continue;
      }

      const modelId = this.resolveModelIdForProvider(provider);
      if (!modelId) {
        errors.push(`${providerId}: no model identifier available`);
        continue;
      }

      attemptedProviders.push(providerId);
      try {
        const rawFirst = await this.runStreamOnce({
          provider,
          modelId,
          messages: request.messages,
          temperature: request.temperature,
          maxTokens: request.maxTokens,
          timeoutMs,
          externalSignal: request.signal,
        });

        const parsedFirst = extractJsonPayload(rawFirst);
        if (parsedFirst.ok) {
          const checkFirst = validateSimpleJsonSchema(parsedFirst.data, request.schema);
          if (checkFirst.valid) {
            this.failureCooldownUntil.delete(providerId);
            return {
              ok: true,
              data: parsedFirst.data as TData,
              providerId,
              modelId,
              usedFallback: idx > 0,
              usedRepairAttempt: false,
              attemptedProviders,
            };
          }
          // One deterministic repair attempt with schema error feedback
          const repairMessages: Array<{ role: EngineRole; content: string }> = [
            ...request.messages,
            { role: 'assistant', content: rawFirst },
            {
              role: 'user',
              content:
                `Your previous JSON did not match the required schema. Errors:\n` +
                checkFirst.errors.join('\n') +
                `\nReturn ONLY a corrected valid JSON value matching the schema.`,
            },
          ];
          const rawRepair = await this.runStreamOnce({
            provider,
            modelId,
            messages: repairMessages,
            temperature: 0,
            maxTokens: request.maxTokens,
            timeoutMs,
            externalSignal: request.signal,
          });
          const parsedRepair = extractJsonPayload(rawRepair);
          if (parsedRepair.ok) {
            const checkRepair = validateSimpleJsonSchema(parsedRepair.data, request.schema);
            if (checkRepair.valid) {
              this.failureCooldownUntil.delete(providerId);
              return {
                ok: true,
                data: parsedRepair.data as TData,
                providerId,
                modelId,
                usedFallback: idx > 0,
                usedRepairAttempt: true,
                attemptedProviders,
              };
            }
            errors.push(`${providerId}: schema repair failed (${checkRepair.errors.join('; ')})`);
          } else {
            errors.push(`${providerId}: repair JSON parse failed (${parsedRepair.error})`);
          }
        } else {
          // One deterministic repair attempt for malformed/non-JSON output
          const repairMessages: Array<{ role: EngineRole; content: string }> = [
            ...request.messages,
            { role: 'assistant', content: rawFirst },
            {
              role: 'user',
              content: `Return ONLY valid JSON without markdown explanation. Error: ${parsedFirst.error}`,
            },
          ];
          const rawRepair = await this.runStreamOnce({
            provider,
            modelId,
            messages: repairMessages,
            temperature: 0,
            maxTokens: request.maxTokens,
            timeoutMs,
            externalSignal: request.signal,
          });
          const parsedRepair = extractJsonPayload(rawRepair);
          if (parsedRepair.ok) {
            const checkRepair = validateSimpleJsonSchema(parsedRepair.data, request.schema);
            if (checkRepair.valid) {
              this.failureCooldownUntil.delete(providerId);
              return {
                ok: true,
                data: parsedRepair.data as TData,
                providerId,
                modelId,
                usedFallback: idx > 0,
                usedRepairAttempt: true,
                attemptedProviders,
              };
            }
            errors.push(`${providerId}: schema validation failed after repair (${checkRepair.errors.join('; ')})`);
          } else {
            errors.push(`${providerId}: invalid JSON even after repair (${parsedRepair.error})`);
          }
        }
      } catch (err) {
        const msg =
          err instanceof DroeEngineError
            ? err.toPayload().messageEn
            : err instanceof Error
              ? err.message
              : 'Provider error';
        this.failureCooldownUntil.set(providerId, Date.now() + this.cooldownMs);
        errors.push(`${providerId}: ${sanitizePublicMessage(msg, '[REDACTED]')}`);
      }
    }

    const noAttemptable = attemptedProviders.length === 0;
    return {
      ok: false,
      code: noAttemptable ? 'MODEL_NOT_CONFIGURED' : 'PROVIDER_UNAVAILABLE',
      messageAr: noAttemptable
        ? 'لا يوجد مزود مهيأ ومتاح حالياً لوكيل تطوير الذات. تم الحفاظ على خطط المشروع دون أي فقدان.'
        : 'تعذر الحصول على استجابة صالحة من مزودي وكيل تطوير الذات (الأساسي والاحتياطيين). تم الحفاظ على خطط المشروع دون تغيير.',
      attemptedProviders,
      errors,
      ...(request.preservedPlanSnapshot !== undefined
        ? { preservedPlanSnapshot: request.preservedPlanSnapshot }
        : {}),
    };
  }
}
