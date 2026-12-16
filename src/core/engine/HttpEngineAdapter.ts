import type {
  AIEnginePort,
  EngineGenerateRequest,
  EngineGenerateResponse,
} from './AIEnginePort';

export class EngineClientError extends Error {
  public readonly code: string;
  public readonly messageAr: string;
  public readonly messageEn: string;
  public readonly retryable: boolean;

  constructor(params: {
    code: string;
    messageAr: string;
    messageEn: string;
    retryable?: boolean;
  }) {
    super(params.messageEn || params.messageAr);
    this.name = 'EngineClientError';
    this.code = params.code;
    this.messageAr = params.messageAr;
    this.messageEn = params.messageEn;
    this.retryable = Boolean(params.retryable);
  }
}

function resolveDefaultBaseUrl(): string {
  try {
    const envUrl = (import.meta as { env?: Record<string, unknown> }).env
      ?.VITE_DROE_ENGINE_URL;
    if (typeof envUrl === 'string' && envUrl.trim()) {
      return envUrl.trim().replace(/\/+$/, '');
    }
  } catch {
    // Ignore when imported outside Vite environment
  }
  return '';
}

function parseSseBlock(block: string): { eventName: string; data: string } | null {
  const lines = block.split('\n');
  let eventName = 'message';
  const dataLines: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line || line.startsWith(':')) {
      continue;
    }
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (dataLines.length === 0) {
    return null;
  }

  return {
    eventName,
    data: dataLines.join('\n'),
  };
}

/**
 * HTTP/SSE client adapter connecting the DROE UI/APK
 * to the decoupled backend DROE AI ENGINE (/api/engine/chat/stream).
 */
export class HttpEngineAdapter implements AIEnginePort {
  public readonly id = 'droe-http-engine';
  public readonly isConnected = true;
  private readonly baseUrl: string;

  constructor(baseUrl: string = resolveDefaultBaseUrl()) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  private async requestServerStop(requestId: string): Promise<void> {
    if (!requestId) {
      return;
    }
    try {
      await fetch(`${this.baseUrl}/api/engine/chat/stop`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ requestId }),
      });
    } catch {
      // Best-effort server stop; client AbortController already terminated stream
    }
  }

  public async generateReply(
    request: EngineGenerateRequest
  ): Promise<EngineGenerateResponse> {
    if (request.signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    let activeRequestId = '';
    let stopRequested = false;

    const onAbort = () => {
      if (activeRequestId && !stopRequested) {
        stopRequested = true;
        void this.requestServerStop(activeRequestId);
      }
    };

    request.signal.addEventListener('abort', onAbort, { once: true });

    try {
      const response = await fetch(`${this.baseUrl}/api/engine/chat/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        signal: request.signal,
        body: JSON.stringify({
          conversationId: request.conversationId,
          message: request.prompt,
          history: request.history,
        }),
      });

      if (!response.ok) {
        let errorPayload: Record<string, unknown> | null = null;
        try {
          const parsed = (await response.json()) as Record<string, unknown>;
          if (parsed && typeof parsed.error === 'object' && parsed.error !== null) {
            errorPayload = parsed.error as Record<string, unknown>;
          } else {
            errorPayload = parsed;
          }
        } catch {
          // Ignore non-JSON error body
        }

        if (errorPayload && typeof errorPayload.messageAr === 'string') {
          throw new EngineClientError({
            code:
              typeof errorPayload.code === 'string'
                ? errorPayload.code
                : `HTTP_${response.status}`,
            messageAr: errorPayload.messageAr,
            messageEn:
              typeof errorPayload.messageEn === 'string'
                ? errorPayload.messageEn
                : `Engine HTTP error: ${response.status}`,
            retryable: Boolean(errorPayload.retryable),
          });
        }

        throw new EngineClientError({
          code: `HTTP_${response.status}`,
          messageAr: `تعذر إتمام الطلب من محرك DROE (رمز الحالة ${response.status}).`,
          messageEn: `Engine HTTP error: ${response.status}`,
          retryable: response.status >= 500,
        });
      }

      if (!response.body) {
        throw new EngineClientError({
          code: 'EMPTY_RESPONSE_BODY',
          messageAr: 'استلمت الواجهة استجابة فارغة من محرك DROE.',
          messageEn: 'Engine returned an empty stream body.',
          retryable: true,
        });
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullText = '';
      let providerId: string = this.id;

      const handleBlock = (rawBlock: string) => {
        const frame = parseSseBlock(rawBlock);
        if (!frame) {
          return;
        }

        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(frame.data) as Record<string, unknown>;
        } catch {
          return;
        }

        if (frame.eventName === 'start') {
          if (typeof parsed.requestId === 'string') {
            activeRequestId = parsed.requestId;
            if (request.signal.aborted && !stopRequested) {
              stopRequested = true;
              void this.requestServerStop(activeRequestId);
            }
          }
          if (typeof parsed.providerId === 'string') {
            providerId = parsed.providerId;
          }
          if (!request.signal.aborted) {
            request.onStart?.({
              requestId:
                typeof parsed.requestId === 'string' ? parsed.requestId : undefined,
              providerId:
                typeof parsed.providerId === 'string' ? parsed.providerId : undefined,
              modelId:
                typeof parsed.modelId === 'string' ? parsed.modelId : undefined,
            });
          }
        } else if (
          frame.eventName === 'delta' &&
          typeof parsed.delta === 'string'
        ) {
          if (request.signal.aborted) {
            return;
          }
          fullText += parsed.delta;
          request.onDelta?.(parsed.delta);
        } else if (frame.eventName === 'done') {
          if (typeof parsed.requestId === 'string') {
            activeRequestId = parsed.requestId;
          }
          if (typeof parsed.providerId === 'string') {
            providerId = parsed.providerId;
          }
          if (typeof parsed.fullText === 'string' && !request.signal.aborted) {
            fullText = parsed.fullText;
          }
        } else if (frame.eventName === 'error') {
          const code =
            typeof parsed.code === 'string' ? parsed.code : 'ENGINE_ERROR';
          if (code === 'ABORTED') {
            throw new DOMException('Aborted', 'AbortError');
          }
          throw new EngineClientError({
            code,
            messageAr:
              typeof parsed.messageAr === 'string'
                ? parsed.messageAr
                : 'تعذر الحصول على رد من محرك DROE.',
            messageEn:
              typeof parsed.messageEn === 'string'
                ? parsed.messageEn
                : 'Engine error',
            retryable: Boolean(parsed.retryable),
          });
        }
      };

      while (true) {
        if (request.signal.aborted) {
          await reader.cancel().catch(() => {});
          throw new DOMException('Aborted', 'AbortError');
        }

        const { value, done } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        buffer = buffer.replace(/\r\n/g, '\n');

        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() ?? '';

        for (const block of blocks) {
          handleBlock(block);
        }
      }

      if (buffer.trim()) {
        handleBlock(buffer);
      }

      if (request.signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      return {
        content: fullText,
        providerId,
        requestId: activeRequestId || undefined,
      };
    } catch (error) {
      if (
        request.signal.aborted ||
        (error instanceof DOMException && error.name === 'AbortError') ||
        (error instanceof Error && error.name === 'AbortError')
      ) {
        if (activeRequestId && !stopRequested) {
          stopRequested = true;
          void this.requestServerStop(activeRequestId);
        }
        throw new DOMException('Aborted', 'AbortError');
      }
      throw error;
    } finally {
      request.signal.removeEventListener('abort', onAbort);
    }
  }
}
