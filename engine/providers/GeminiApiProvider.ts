import { GoogleGenAI, type Interactions } from '@google/genai';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import type {
  EngineRole,
  EngineStreamChunk,
  ModelDescriptor,
  ModelProvider,
  ProviderGenerateInput,
} from '../types.ts';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const OPTIONAL_GEMINI_MODELS = [
  {
    id: 'gemini-3.5-flash-lite',
    name: 'Gemini 3.5 Flash Lite (مؤقت — افتراضي)',
    contextWindow: 1_048_576,
  },
  {
    id: 'gemini-helium',
    name: 'Gemini Helium (مؤقت — محادثات متقدمة)',
    contextWindow: 1_048_576,
  },
] as const;

export type GeminiInteractionsStream = AsyncIterable<Interactions.InteractionSSEEvent>;

export interface GeminiInteractionsClientLike {
  interactions: {
    create(
      params: Interactions.InteractionCreateParams & { stream: true },
      options?: {
        signal?: AbortSignal;
        timeout_ms?: number;
        maxRetries?: number;
      }
    ): Promise<GeminiInteractionsStream>;
  };
}

export interface GeminiApiProviderConfig {
  id?: string;
  displayName?: string;
  apiKey?: string;
  defaultModelId?: string;
  timeoutMs?: number;
  client?: GeminiInteractionsClientLike;
}

export type GeminiConversationStep =
  | {
      type: 'user_input';
      content: Array<{ type: 'text'; text: string }>;
    }
  | {
      type: 'model_output';
      content: Array<{ type: 'text'; text: string }>;
    };

/**
 * Converts DROE's provider-agnostic messages into stateless Gemini Interactions API
 * `system_instruction` + `input` turns (merging consecutive same-role entries and
 * stripping leading assistant turns so requests remain valid after aborted/errored turns).
 */
export function convertMessagesToGeminiInput(
  messages: Array<{ role: EngineRole; content: string }>
): {
  systemInstruction?: string;
  input: string | GeminiConversationStep[];
} {
  const systemParts: string[] = [];
  const rawTurns: Array<{ role: 'user' | 'assistant'; text: string }> = [];

  for (const msg of messages) {
    const text = typeof msg.content === 'string' ? msg.content.trim() : '';
    if (!text) continue;
    if (msg.role === 'system') {
      systemParts.push(text);
    } else if (msg.role === 'user' || msg.role === 'assistant') {
      rawTurns.push({ role: msg.role, text });
    }
  }

  // Drop leading assistant entries so conversation replay begins cleanly with user_input
  let startIndex = 0;
  while (startIndex < rawTurns.length && rawTurns[startIndex].role === 'assistant') {
    startIndex += 1;
  }

  const merged: Array<{ role: 'user' | 'assistant'; text: string }> = [];
  for (let i = startIndex; i < rawTurns.length; i += 1) {
    const turn = rawTurns[i];
    const prev = merged[merged.length - 1];
    if (prev && prev.role === turn.role) {
      prev.text = `${prev.text}\n\n${turn.text}`;
    } else {
      merged.push({ role: turn.role, text: turn.text });
    }
  }

  const systemInstruction = systemParts.length > 0 ? systemParts.join('\n\n') : undefined;

  if (merged.length === 0) {
    return { systemInstruction, input: '' };
  }

  if (merged.length === 1 && merged[0].role === 'user') {
    return { systemInstruction, input: merged[0].text };
  }

  const input: GeminiConversationStep[] = merged.map((turn) =>
    turn.role === 'user'
      ? {
          type: 'user_input',
          content: [{ type: 'text', text: turn.text }],
        }
      : {
          type: 'model_output',
          content: [{ type: 'text', text: turn.text }],
        }
  );

  return { systemInstruction, input };
}

function getHttpStatusFromError(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const candidate = error as { status?: unknown; statusCode?: unknown; code?: unknown };
  if (typeof candidate.status === 'number') return candidate.status;
  if (typeof candidate.statusCode === 'number') return candidate.statusCode;
  if (typeof candidate.code === 'number') return candidate.code;
  return undefined;
}

function mapGeminiError(
  error: unknown,
  inputSignal: AbortSignal,
  timeoutSignal: AbortSignal
): DroeEngineError {
  if (error instanceof DroeEngineError) {
    return error;
  }
  if (timeoutSignal.aborted) {
    return new DroeEngineError({
      code: 'TIMEOUT',
      messageAr: 'انتهت مهلة الاتصال بمزود Gemini API.',
      messageEn: 'Timed out waiting for Gemini API.',
      retryable: true,
    });
  }
  if (
    inputSignal.aborted ||
    ((error instanceof DOMException || error instanceof Error) &&
      error.name === 'AbortError')
  ) {
    return new DroeEngineError({
      code: 'ABORTED',
      messageAr: 'تم إيقاف التوليد بناءً على طلب المستخدم.',
      messageEn: 'Generation was stopped by the user.',
      retryable: false,
    });
  }

  const status = getHttpStatusFromError(error);
  const rawMessage = error instanceof Error ? error.message : String(error ?? '');
  const stringCode =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const upperMsg = `${stringCode} ${rawMessage}`.toUpperCase();

  if (
    upperMsg.includes('API_KEY_INVALID') ||
    upperMsg.includes('API KEY NOT VALID') ||
    upperMsg.includes('INVALID_API_KEY') ||
    (status === 401 && !upperMsg.includes('PERMISSION_DENIED'))
  ) {
    return new DroeEngineError({
      code: 'MODEL_NOT_CONFIGURED',
      messageAr:
        'رفض Gemini API المفتاح المستخدم (مفتاح غير صالح أو غير مفعّل). تحقق من GEMINI_API_KEY أو DROE_GEMINI_API_KEY في أسرار الخادم.',
      messageEn:
        'Gemini API rejected the API key (invalid or inactive). Check GEMINI_API_KEY or DROE_GEMINI_API_KEY in server secrets.',
      retryable: false,
    });
  }

  if (
    status === 403 ||
    upperMsg.includes('PERMISSION_DENIED') ||
    upperMsg.includes('API_NOT_ENABLED') ||
    upperMsg.includes('SERVICE_DISABLED')
  ) {
    return new DroeEngineError({
      code: 'MODEL_NOT_CONFIGURED',
      messageAr:
        'رفض Gemini API الصلاحية (403). تأكد من تفعيل Generative Language API ومن صلاحيات المشروع المرتبط بالمفتاح.',
      messageEn:
        'Gemini API denied permissions (403). Ensure Generative Language API is enabled and the project allows access.',
      retryable: false,
    });
  }

  if (
    status === 429 ||
    upperMsg.includes('RESOURCE_EXHAUSTED') ||
    upperMsg.includes('QUOTA_EXCEEDED')
  ) {
    const isQuotaOrBillingExhausted =
      upperMsg.includes('QUOTA') ||
      upperMsg.includes('BILLING') ||
      upperMsg.includes('LIMIT: 0');
    return new DroeEngineError({
      code: 'RATE_LIMITED',
      messageAr: isQuotaOrBillingExhausted
        ? 'تم استنفاد حصة Gemini API أو أن الطلب يتطلب تفعيل الفوترة على المشروع (429). راجع حدود الحصة أو استخدم مفتاحاً مفعّل الفوترة.'
        : 'تم تجاوز حد الطلبات المؤقت في Gemini API (429). انتظر قليلاً ثم أعد المحاولة.',
      messageEn: isQuotaOrBillingExhausted
        ? 'Gemini API quota exhausted or billing required (429).'
        : 'Gemini API rate limit temporarily exceeded (429).',
      retryable: !(upperMsg.includes('BILLING') || upperMsg.includes('LIMIT: 0')),
    });
  }

  if (status === 404 || upperMsg.includes('NOT_FOUND')) {
    return new DroeEngineError({
      code: 'MODEL_NOT_CONFIGURED',
      messageAr:
        'النموذج المحدد في Gemini API غير متاح. تحقق من قيمة DROE_GEMINI_MODEL.',
      messageEn: 'Requested Gemini model was not found (404).',
      retryable: false,
    });
  }

  if (status === 400 || upperMsg.includes('INVALID_ARGUMENT')) {
    return new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: 'رفض Gemini API تنسيق الطلب المرسل.',
      messageEn: 'Gemini API rejected the request payload (400).',
      retryable: false,
    });
  }

  return new DroeEngineError(
    {
      code: 'PROVIDER_UNAVAILABLE',
      messageAr: status
        ? `أعاد مزود Gemini API حالة خطأ (${status}).`
        : 'تعذر الوصول إلى خدمة Gemini API حالياً.',
      messageEn: status
        ? `Gemini API returned HTTP status ${status}.`
        : 'Unable to reach Gemini API.',
      retryable: status === undefined || status >= 500,
    },
    error
  );
}

/**
 * Temporary server-side Gemini API adapter implementing DROE's provider-agnostic
 * `ModelProvider` contract via the official `@google/genai` Interactions API.
 * Strictly reads `GEMINI_API_KEY` (primary, Google AI Studio native) or
 * `DROE_GEMINI_API_KEY` (server-only fallback when the primary name is reserved)
 * from server environment variables (never client-side).
 */
export class GeminiApiProvider implements ModelProvider {
  public readonly id: string;
  public readonly providerType = 'external' as const;
  public readonly displayName: string;
  private readonly pinnedApiKey?: string;
  private readonly pinnedDefaultModelId?: string;
  private readonly timeoutMs: number;
  private readonly injectedClient?: GeminiInteractionsClientLike;
  private cachedClient?: GeminiInteractionsClientLike;
  private cachedApiKey?: string;

  constructor(config: GeminiApiProviderConfig = {}) {
    this.id = config.id ?? 'gemini';
    this.displayName = config.displayName ?? 'Gemini API (Temporary Provider)';
    this.pinnedApiKey = config.apiKey;
    this.pinnedDefaultModelId = config.defaultModelId;
    this.timeoutMs = Math.max(500, config.timeoutMs ?? 45_000);
    this.injectedClient = config.client;
  }

  protected getApiKey(): string {
    if (this.pinnedApiKey !== undefined) {
      return this.pinnedApiKey.trim();
    }
    return (
      process.env.GEMINI_API_KEY?.trim() ||
      process.env.DROE_GEMINI_API_KEY?.trim() ||
      ''
    );
  }

  public getDefaultModelId(): string {
    const envModel =
      this.pinnedDefaultModelId?.trim() ||
      process.env.DROE_GEMINI_MODEL?.trim() ||
      DEFAULT_GEMINI_MODEL;
    return envModel;
  }

  public isAvailable(): boolean {
    if (this.injectedClient) {
      return true;
    }
    return Boolean(this.getApiKey());
  }

  public listModels(): ModelDescriptor[] {
    const configured = this.isAvailable();
    const defaultModel = this.getDefaultModelId();
    const seen = new Set<string>();
    const descriptors: ModelDescriptor[] = [];

    const pushModel = (id: string, name: string, contextWindow: number) => {
      if (!id || seen.has(id)) return;
      seen.add(id);
      descriptors.push({
        id,
        name,
        providerId: this.id,
        providerType: this.providerType,
        family: 'gemini',
        contextWindow,
        minRamGb: 0,
        capabilities: ['streaming', 'arabic', 'english', 'reasoning'],
        isConfigured: configured,
      });
    };

    const defaultPreset = OPTIONAL_GEMINI_MODELS.find((m) => m.id === defaultModel);
    if (defaultPreset) {
      pushModel(defaultPreset.id, defaultPreset.name, defaultPreset.contextWindow);
    } else {
      pushModel(defaultModel, `${defaultModel} (DROE_GEMINI_MODEL)`, 1_048_576);
    }

    for (const preset of OPTIONAL_GEMINI_MODELS) {
      pushModel(preset.id, preset.name, preset.contextWindow);
    }

    return descriptors;
  }

  private getClient(): GeminiInteractionsClientLike {
    if (this.injectedClient) {
      return this.injectedClient;
    }
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new DroeEngineError({
        code: 'MODEL_NOT_CONFIGURED',
        messageAr:
          'مفتاح Gemini API غير مضبوط في أسرار الخادم بعد. فعّل GEMINI_API_KEY أو أضف DROE_GEMINI_API_KEY في Settings > Secrets.',
        messageEn:
          'Neither GEMINI_API_KEY nor DROE_GEMINI_API_KEY is configured in server environment variables.',
        retryable: false,
      });
    }
    if (!this.cachedClient || this.cachedApiKey !== apiKey) {
      this.cachedApiKey = apiKey;
      this.cachedClient = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: { 'User-Agent': 'aistudio-build' },
        },
      }) as unknown as GeminiInteractionsClientLike;
    }
    return this.cachedClient;
  }

  private resolveGenerationConfig(
    modelId: string
  ): Interactions.GenerationConfig | undefined {
    // Do NOT pass deprecated temperature/top_p or tight max_output_tokens (includes thinking tokens)
    if (modelId === 'gemini-3.5-flash-lite') {
      return { thinking_level: 'minimal' };
    }
    if (modelId === 'gemini-helium') {
      return { thinking_level: 'low' };
    }
    return undefined;
  }

  public async *generateStream(
    input: ProviderGenerateInput
  ): AsyncIterable<EngineStreamChunk> {
    if (!this.isAvailable()) {
      throw new DroeEngineError({
        code: 'MODEL_NOT_CONFIGURED',
        messageAr:
          'مفتاح Gemini API غير مضبوط في أسرار الخادم بعد. فعّل GEMINI_API_KEY أو أضف DROE_GEMINI_API_KEY في Settings > Secrets.',
        messageEn:
          'Neither GEMINI_API_KEY nor DROE_GEMINI_API_KEY is configured in server environment variables.',
        retryable: false,
      });
    }

    const { systemInstruction, input: formattedInput } = convertMessagesToGeminiInput(
      input.messages
    );
    if (
      (typeof formattedInput === 'string' && !formattedInput.trim()) ||
      (Array.isArray(formattedInput) && formattedInput.length === 0)
    ) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'لا يوجد محتوى رسالة صالح لإرساله إلى Gemini API.',
        messageEn: 'No valid message content to send to Gemini API.',
        retryable: false,
      });
    }

    const modelId = input.modelId?.trim() || this.getDefaultModelId();
    const generationConfig = this.resolveGenerationConfig(modelId);
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const combinedSignal = AbortSignal.any([input.signal, timeoutSignal]);

    const params: Interactions.InteractionCreateParams & { stream: true } = {
      model: modelId,
      input: formattedInput,
      stream: true,
      store: false,
      ...(systemInstruction ? { system_instruction: systemInstruction } : {}),
      ...(generationConfig ? { generation_config: generationConfig } : {}),
    };

    let stream: GeminiInteractionsStream;
    try {
      const client = this.getClient();
      stream = await client.interactions.create(params, {
        signal: combinedSignal,
        timeout_ms: this.timeoutMs,
        maxRetries: 0,
      });
    } catch (error) {
      throw mapGeminiError(error, input.signal, timeoutSignal);
    }

    if (combinedSignal.aborted) {
      throw mapGeminiError(combinedSignal.reason, input.signal, timeoutSignal);
    }

    yield {
      type: 'start',
      requestId: input.requestId,
      providerId: this.id,
      modelId,
    };

    const iterator = stream[Symbol.asyncIterator]();
    let abortedOrClosed = false;

    try {
      while (true) {
        if (combinedSignal.aborted) {
          throw mapGeminiError(combinedSignal.reason, input.signal, timeoutSignal);
        }

        const nextPromise = iterator.next();
        const step = await new Promise<IteratorResult<Interactions.InteractionSSEEvent>>(
          (resolve, reject) => {
            const onAbort = () => {
              reject(mapGeminiError(combinedSignal.reason, input.signal, timeoutSignal));
            };
            combinedSignal.addEventListener('abort', onAbort, { once: true });
            nextPromise.then(
              (res) => {
                combinedSignal.removeEventListener('abort', onAbort);
                resolve(res);
              },
              (err) => {
                combinedSignal.removeEventListener('abort', onAbort);
                reject(err);
              }
            );
          }
        );

        if (step.done) {
          break;
        }

        const event = step.value;
        if (event.event_type === 'error') {
          const errorObj = (event as { error?: { code?: unknown; message?: unknown } }).error;
          const synthetic = new Error(
            typeof errorObj?.message === 'string'
              ? errorObj.message
              : 'Gemini stream error'
          ) as Error & { code?: unknown };
          synthetic.code = errorObj?.code;
          throw mapGeminiError(synthetic, input.signal, timeoutSignal);
        }

        if (
          event.event_type === 'step.delta' &&
          event.delta?.type === 'text' &&
          typeof event.delta.text === 'string' &&
          event.delta.text.length > 0
        ) {
          yield {
            type: 'delta',
            requestId: input.requestId,
            providerId: this.id,
            modelId,
            delta: event.delta.text,
          };
        }
      }
    } catch (error) {
      abortedOrClosed = true;
      await iterator.return?.().catch(() => {});
      throw mapGeminiError(error, input.signal, timeoutSignal);
    } finally {
      if (!abortedOrClosed) {
        await iterator.return?.().catch(() => {});
      }
    }

    yield {
      type: 'done',
      requestId: input.requestId,
      providerId: this.id,
      modelId,
      finishReason: 'stop',
    };
  }
}
