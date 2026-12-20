import { DroeEngineError } from '../core/ErrorHandler.ts';
import type {
  EngineStreamChunk,
  ModelDescriptor,
  ModelProvider,
  ModelProviderType,
  ProviderGenerateInput,
} from '../types.ts';

export interface HttpOpenWeightConfig {
  id: string;
  providerType: ModelProviderType;
  displayName: string;
  endpointUrl: string;
  apiKey?: string;
  defaultModelId: string;
  catalogModels?: ModelDescriptor[];
  allowPrivateEndpoints?: boolean;
}

function isPrivateIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d+$/.test(p))) {
    return false;
  }
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => n < 0 || n > 255)) {
    return false;
  }
  if (nums[0] === 10) return true;
  if (nums[0] === 172 && nums[1] >= 16 && nums[1] <= 31) return true;
  if (nums[0] === 192 && nums[1] === 168) return true;
  return false;
}

export function normalizeOpenAiChatCompletionsUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim());
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (!cleanPath || cleanPath === '') {
    parsed.pathname = '/v1/chat/completions';
  } else if (cleanPath.endsWith('/v1')) {
    parsed.pathname = `${cleanPath}/chat/completions`;
  } else if (cleanPath.endsWith('/chat/completions')) {
    parsed.pathname = cleanPath;
  } else {
    parsed.pathname = cleanPath;
  }
  return parsed.toString();
}

export function validateSafeServerEndpoint(
  rawUrl: string,
  options: { allowPrivateEndpoints?: boolean } = {}
): URL | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }

  try {
    const normalized = normalizeOpenAiChatCompletionsUrl(trimmed);
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }

    const host = parsed.hostname.toLowerCase();
    // Always block cloud metadata & unspecified bind addresses
    if (
      host === '169.254.169.254' ||
      host.startsWith('169.254.') ||
      host === 'metadata.google.internal' ||
      host === 'metadata' ||
      host === '0.0.0.0' ||
      host === '[::]' ||
      host.startsWith('[fe80:')
    ) {
      return null;
    }

    const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
    const allowPrivate =
      options.allowPrivateEndpoints ??
      process.env.DROE_ALLOW_PRIVATE_ENDPOINTS === 'true';

    if (isPrivateIpv4(host) && !allowPrivate) {
      return null;
    }

    if (process.env.NODE_ENV === 'production') {
      if (parsed.protocol !== 'https:' && !isLoopback && !allowPrivate) {
        return null;
      }
    }

    return parsed;
  } catch {
    return null;
  }
}

async function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * OpenAI-compatible SSE streaming adapter for open-weight & external hosted models.
 * Endpoint and API key come strictly from server-side environment variables.
 */
export class OpenWeightHttpProvider implements ModelProvider {
  public readonly id: string;
  public readonly providerType: ModelProviderType;
  public readonly displayName: string;
  private readonly pinnedEndpointUrl?: string;
  private readonly pinnedApiKey?: string;
  private readonly pinnedDefaultModelId?: string;
  private readonly catalogModels: ModelDescriptor[];
  private readonly allowPrivateEndpoints?: boolean;

  constructor(config?: Partial<HttpOpenWeightConfig>) {
    this.id = config?.id ?? 'open-weight';
    this.providerType = config?.providerType ?? 'open-weight';
    this.displayName = config?.displayName ?? 'Open-Weight Model Provider';
    this.pinnedEndpointUrl = config?.endpointUrl;
    this.pinnedApiKey = config?.apiKey;
    this.pinnedDefaultModelId = config?.defaultModelId;
    this.catalogModels = config?.catalogModels ?? [];
    this.allowPrivateEndpoints = config?.allowPrivateEndpoints;
  }

  protected getEndpointUrl(): string {
    return (
      this.pinnedEndpointUrl ??
      process.env.DROE_OPEN_WEIGHT_ENDPOINT?.trim() ??
      ''
    );
  }

  protected getApiKey(): string {
    return (
      this.pinnedApiKey ??
      process.env.DROE_OPEN_WEIGHT_API_KEY?.trim() ??
      ''
    );
  }

  protected getDefaultModelId(): string {
    return (
      this.pinnedDefaultModelId ??
      process.env.DROE_OPEN_WEIGHT_MODEL?.trim() ??
      ''
    );
  }

  public isAvailable(): boolean {
    return (
      validateSafeServerEndpoint(this.getEndpointUrl(), {
        allowPrivateEndpoints: this.allowPrivateEndpoints,
      }) !== null && Boolean(this.getDefaultModelId())
    );
  }

  public listModels(): ModelDescriptor[] {
    const configured = this.isAvailable();
    const activeModel = this.getDefaultModelId();
    if (this.catalogModels.length > 0) {
      return this.catalogModels.map((m) => ({
        ...m,
        id: activeModel || m.id,
        name: activeModel || m.name,
        isConfigured: configured,
      }));
    }

    const extraModelsRaw = process.env.DROE_OPEN_WEIGHT_MODELS?.trim() ?? '';
    const extraIds = extraModelsRaw
      ? extraModelsRaw
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      : [];
    const modelIds = Array.from(
      new Set([activeModel, ...extraIds].filter(Boolean))
    );

    if (modelIds.length === 0) {
      return [
        {
          id: 'open-weight/qwen2.5-1.5b-instruct',
          name: 'Qwen2.5-1.5B-Instruct (Open-Weight Slot)',
          providerId: this.id,
          providerType: this.providerType,
          family: 'open-weight',
          contextWindow: 32768,
          quantization: 'Q4_K_M',
          minRamGb: 1.5,
          capabilities: ['streaming', 'arabic', 'english', 'reasoning'],
          isConfigured: configured,
        },
      ];
    }

    return modelIds.map((modelId) => ({
      id: modelId,
      name: modelId,
      providerId: this.id,
      providerType: this.providerType,
      family: 'open-weight',
      contextWindow: 32768,
      minRamGb: 0,
      capabilities: ['streaming', 'arabic', 'english', 'reasoning'],
      isConfigured: configured,
    }));
  }

  private async fetchWithSafeRetry(
    endpoint: URL,
    headers: Record<string, string>,
    bodyJson: string,
    inputSignal: AbortSignal,
    timeoutSignal: AbortSignal
  ): Promise<Response> {
    const combinedSignal = AbortSignal.any([inputSignal, timeoutSignal]);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      let response: Response;
      try {
        response = await fetch(endpoint.toString(), {
          method: 'POST',
          headers,
          signal: combinedSignal,
          body: bodyJson,
        });
      } catch (error) {
        if (timeoutSignal.aborted) {
          throw new DroeEngineError({
            code: 'TIMEOUT',
            messageAr: 'انتهت مهلة الاتصال بمزود النموذج اللغوي.',
            messageEn: 'Timed out waiting for the language model provider.',
            retryable: true,
          });
        }
        if (inputSignal.aborted) {
          throw new DroeEngineError({
            code: 'ABORTED',
            messageAr: 'تم إيقاف التوليد بناءً على طلب المستخدم.',
            messageEn: 'Generation was stopped by the user.',
            retryable: false,
          });
        }
        if (attempt === 0) {
          await waitAbortable(250, combinedSignal).catch(() => {});
          if (!combinedSignal.aborted) {
            continue;
          }
        }
        throw new DroeEngineError(
          {
            code: 'PROVIDER_UNAVAILABLE',
            messageAr: 'تعذر الوصول إلى خادم النموذج اللغوي.',
            messageEn: 'Unable to reach the language model endpoint.',
            retryable: true,
          },
          error
        );
      }

      if (response.status >= 502 && response.status <= 504 && attempt === 0) {
        await response.body?.cancel().catch(() => {});
        await waitAbortable(250, combinedSignal).catch(() => {});
        if (!combinedSignal.aborted) {
          continue;
        }
      }

      return response;
    }

    throw new DroeEngineError({
      code: 'PROVIDER_UNAVAILABLE',
      messageAr: 'تعذر الوصول إلى خادم النموذج اللغوي.',
      messageEn: 'Unable to reach the language model endpoint.',
      retryable: true,
    });
  }

  public async *generateStream(
    input: ProviderGenerateInput
  ): AsyncIterable<EngineStreamChunk> {
    const endpoint = validateSafeServerEndpoint(this.getEndpointUrl(), {
      allowPrivateEndpoints: this.allowPrivateEndpoints,
    });
    if (!endpoint) {
      throw new DroeEngineError({
        code: 'MODEL_NOT_CONFIGURED',
        messageAr: 'عنوان خادم النموذج مفتوح الأوزان غير مضبوط أو غير صالح.',
        messageEn: 'Open-weight model endpoint URL is not configured or invalid.',
        retryable: false,
      });
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    };
    const apiKey = this.getApiKey();
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
    if (endpoint.hostname.endsWith('openrouter.ai')) {
      headers['X-Title'] = 'DROE Assistant';
    }

    const timeoutSignal = AbortSignal.timeout(45_000);
    const bodyJson = JSON.stringify({
      model: input.modelId,
      messages: input.messages,
      stream: true,
      temperature: input.temperature ?? 0.4,
      max_tokens: input.maxTokens ?? 1024,
    });

    const response = await this.fetchWithSafeRetry(
      endpoint,
      headers,
      bodyJson,
      input.signal,
      timeoutSignal
    );

    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => {});
      throw new DroeEngineError({
        code: 'MODEL_NOT_CONFIGURED',
        messageAr:
          'رفض مزود النموذج الاتصال (401/403). تأكد من صلاحية مفتاح الخادم وإعدادات المزود.',
        messageEn: `Model provider rejected authentication (${response.status}).`,
        retryable: false,
      });
    }

    if (response.status === 402) {
      await response.body?.cancel().catch(() => {});
      throw new DroeEngineError({
        code: 'RATE_LIMITED',
        messageAr: 'تجاوز المزود الحد المجاني المتاح حالياً أو يتطلب رصيداً/مفتاحاً فعالاً.',
        messageEn: 'Model provider quota or payment limit reached (402).',
        retryable: false,
      });
    }

    if (response.status === 429) {
      await response.body?.cancel().catch(() => {});
      throw new DroeEngineError({
        code: 'RATE_LIMITED',
        messageAr: 'تم تجاوز حد الطلبات المسموح لدى مزود النموذج.',
        messageEn: 'Model provider rate limit exceeded.',
        retryable: true,
      });
    }

    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      throw new DroeEngineError({
        code: 'PROVIDER_UNAVAILABLE',
        messageAr: `أعاد مزود النموذج حالة خطأ (${response.status}).`,
        messageEn: `Model provider returned HTTP status ${response.status}.`,
        retryable: response.status >= 500,
      });
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('application/json')) {
      const jsonPayload = (await response.json().catch(() => null)) as {
        error?: { message?: string; code?: string };
        choices?: Array<{ message?: { content?: string } }>;
      } | null;

      if (jsonPayload?.error) {
        throw new DroeEngineError({
          code: 'PROVIDER_UNAVAILABLE',
          messageAr: 'أعاد مزود النموذج استجابة خطأ أثناء التوليد.',
          messageEn: jsonPayload.error.message || 'Model provider returned an error.',
          retryable: false,
        });
      }

      const fullContent = jsonPayload?.choices?.[0]?.message?.content;
      if (typeof fullContent === 'string' && fullContent.length > 0) {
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
          delta: fullContent,
        };
        yield {
          type: 'done',
          requestId: input.requestId,
          providerId: this.id,
          modelId: input.modelId,
          finishReason: 'stop',
        };
        return;
      }

      throw new DroeEngineError({
        code: 'PROVIDER_UNAVAILABLE',
        messageAr: 'لم يرجع مزود النموذج محتوى نصياً صالحاً.',
        messageEn: 'Model provider returned an empty JSON response.',
        retryable: true,
      });
    }

    yield {
      type: 'start',
      requestId: input.requestId,
      providerId: this.id,
      modelId: input.modelId,
    };

    const decoder = new TextDecoder();
    let buffer = '';

    try {
      for await (const rawChunk of response.body as AsyncIterable<Uint8Array>) {
        if (timeoutSignal.aborted) {
          throw new DroeEngineError({
            code: 'TIMEOUT',
            messageAr: 'انتهت مهلة الاتصال بمزود النموذج اللغوي.',
            messageEn: 'Timed out waiting for the language model provider.',
            retryable: true,
          });
        }
        if (input.signal.aborted) {
          throw new DroeEngineError({
            code: 'ABORTED',
            messageAr: 'تم إيقاف التوليد بناءً على طلب المستخدم.',
            messageEn: 'Generation was stopped by the user.',
            retryable: false,
          });
        }

        buffer += decoder.decode(rawChunk, { stream: true }).replace(/\r\n/g, '\n');
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line || !line.startsWith('data:')) {
            continue;
          }

          const payload = line.slice(5).trim();
          if (payload === '[DONE]') {
            yield {
              type: 'done',
              requestId: input.requestId,
              providerId: this.id,
              modelId: input.modelId,
              finishReason: 'stop',
            };
            return;
          }

          let parsed: {
            error?: { message?: string; code?: string };
            choices?: Array<{
              delta?: { content?: string };
              message?: { content?: string };
              finish_reason?: string | null;
            }>;
          };
          try {
            parsed = JSON.parse(payload) as typeof parsed;
          } catch {
            continue;
          }

          if (parsed.error) {
            throw new DroeEngineError({
              code: 'PROVIDER_UNAVAILABLE',
              messageAr: 'أبلغ مزود النموذج عن خطأ أثناء البث.',
              messageEn:
                parsed.error.message || 'Model provider reported an inline stream error.',
              retryable: true,
            });
          }

          const deltaText =
            parsed.choices?.[0]?.delta?.content ??
            parsed.choices?.[0]?.message?.content;
          if (typeof deltaText === 'string' && deltaText.length > 0) {
            yield {
              type: 'delta',
              requestId: input.requestId,
              providerId: this.id,
              modelId: input.modelId,
              delta: deltaText,
            };
          }
        }
      }
    } catch (error) {
      await response.body.cancel().catch(() => {});
      if (error instanceof DroeEngineError) {
        throw error;
      }
      if (timeoutSignal.aborted) {
        throw new DroeEngineError({
          code: 'TIMEOUT',
          messageAr: 'انتهت مهلة الاتصال بمزود النموذج اللغوي.',
          messageEn: 'Timed out waiting for the language model provider.',
          retryable: true,
        });
      }
      if (input.signal.aborted) {
        throw new DroeEngineError({
          code: 'ABORTED',
          messageAr: 'تم إيقاف التوليد بناءً على طلب المستخدم.',
          messageEn: 'Generation was stopped by the user.',
          retryable: false,
        });
      }
      throw new DroeEngineError(
        {
          code: 'PROVIDER_UNAVAILABLE',
          messageAr: 'انقطع الاتصال بمزود النموذج أثناء البث.',
          messageEn: 'Connection to model provider dropped mid-stream.',
          retryable: true,
        },
        error
      );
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
