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
}

function validateSafeServerEndpoint(rawUrl: string): URL | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }

    const host = parsed.hostname.toLowerCase();
    // Block cloud metadata & unspecified hosts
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

    // Require HTTPS in production unless connecting to local loopback runtime
    const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
    if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:' && !isLoopback) {
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}

/**
 * OpenAI-compatible SSE streaming adapter for open-weight models
 * (Ollama, llama.cpp server, vLLM, HuggingFace Inference, Groq, OpenRouter).
 * Endpoint and API key come strictly from server-side environment variables.
 */
export class OpenWeightHttpProvider implements ModelProvider {
  public readonly id: string;
  public readonly providerType: ModelProviderType;
  public readonly displayName: string;
  private readonly endpointUrl: string;
  private readonly apiKey: string;
  private readonly defaultModelId: string;
  private readonly catalogModels: ModelDescriptor[];

  constructor(config?: Partial<HttpOpenWeightConfig>) {
    this.id = config?.id ?? 'open-weight';
    this.providerType = config?.providerType ?? 'open-weight';
    this.displayName = config?.displayName ?? 'Open-Weight Model Provider';
    this.endpointUrl =
      config?.endpointUrl ?? process.env.DROE_OPEN_WEIGHT_ENDPOINT?.trim() ?? '';
    this.apiKey =
      config?.apiKey ?? process.env.DROE_OPEN_WEIGHT_API_KEY?.trim() ?? '';
    this.defaultModelId =
      config?.defaultModelId ?? process.env.DROE_OPEN_WEIGHT_MODEL?.trim() ?? '';
    this.catalogModels = config?.catalogModels ?? [];
  }

  public isAvailable(): boolean {
    return validateSafeServerEndpoint(this.endpointUrl) !== null && Boolean(this.defaultModelId);
  }

  public listModels(): ModelDescriptor[] {
    const configured = this.isAvailable();
    if (this.catalogModels.length > 0) {
      return this.catalogModels.map((m) => ({ ...m, isConfigured: configured }));
    }

    return [
      {
        id: this.defaultModelId || 'open-weight/qwen2.5-1.5b-instruct',
        name: this.defaultModelId || 'Qwen2.5-1.5B-Instruct (Open-Weight Slot)',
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

  public async *generateStream(
    input: ProviderGenerateInput
  ): AsyncIterable<EngineStreamChunk> {
    const endpoint = validateSafeServerEndpoint(this.endpointUrl);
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
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const timeoutSignal = AbortSignal.timeout(45_000);
    const combinedSignal = AbortSignal.any([input.signal, timeoutSignal]);

    let response: Response;
    try {
      response = await fetch(endpoint.toString(), {
        method: 'POST',
        headers,
        signal: combinedSignal,
        body: JSON.stringify({
          model: input.modelId,
          messages: input.messages,
          stream: true,
          temperature: input.temperature ?? 0.4,
          max_tokens: input.maxTokens ?? 1024,
        }),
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
      if (input.signal.aborted) {
        throw new DroeEngineError({
          code: 'ABORTED',
          messageAr: 'تم إيقاف التوليد بناءً على طلب المستخدم.',
          messageEn: 'Generation was stopped by the user.',
          retryable: false,
        });
      }
      if (error instanceof DOMException && error.name === 'TimeoutError') {
        throw error;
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

    if (response.status === 429) {
      throw new DroeEngineError({
        code: 'RATE_LIMITED',
        messageAr: 'تم تجاوز حد الطلبات المسموح لدى مزود النموذج.',
        messageEn: 'Model provider rate limit exceeded.',
        retryable: true,
      });
    }

    if (!response.ok || !response.body) {
      throw new DroeEngineError({
        code: 'PROVIDER_UNAVAILABLE',
        messageAr: `أعاد مزود النموذج حالة خطأ (${response.status}).`,
        messageEn: `Model provider returned HTTP status ${response.status}.`,
        retryable: response.status >= 500,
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

        buffer += decoder.decode(rawChunk, { stream: true });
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

          try {
            const parsed = JSON.parse(payload) as {
              choices?: Array<{
                delta?: { content?: string };
                finish_reason?: string | null;
              }>;
            };
            const deltaText = parsed.choices?.[0]?.delta?.content;
            if (typeof deltaText === 'string' && deltaText.length > 0) {
              yield {
                type: 'delta',
                requestId: input.requestId,
                providerId: this.id,
                modelId: input.modelId,
                delta: deltaText,
              };
            }
          } catch {
            // Ignore malformed SSE comment/keepalive frames
          }
        }
      }
    } catch (error) {
      await response.body.cancel().catch(() => {});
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
      throw error;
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
