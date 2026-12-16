import type {
  AIEnginePort,
  EngineGenerateRequest,
  EngineGenerateResponse,
} from './AIEnginePort';

/**
 * Future HTTP/SSE client adapter for connecting the DROE UI/APK
 * to the decoupled backend DROE AI ENGINE (/api/engine/chat/stream).
 * Not activated in the UI yet until an LLM provider is configured.
 */
export class HttpEngineAdapter implements AIEnginePort {
  public readonly id = 'droe-http-engine';
  public readonly isConnected = true;
  private readonly baseUrl: string;

  constructor(baseUrl = '') {
    this.baseUrl = baseUrl;
  }

  public async generateReply(
    request: EngineGenerateRequest
  ): Promise<EngineGenerateResponse> {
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
      }),
    });

    if (!response.ok || !response.body) {
      throw new Error(`Engine HTTP error: ${response.status}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let providerId: string = this.id;

    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() ?? '';

      for (const block of blocks) {
        const lines = block.split('\n');
        let eventName = 'message';
        let dataLine = '';

        for (const line of lines) {
          if (line.startsWith('event:')) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLine = line.slice(5).trim();
          }
        }

        if (!dataLine) {
          continue;
        }

        const parsed = JSON.parse(dataLine) as Record<string, unknown>;
        if (eventName === 'delta' && typeof parsed.delta === 'string') {
          fullText += parsed.delta;
        } else if (eventName === 'done') {
          if (typeof parsed.providerId === 'string') {
            providerId = parsed.providerId;
          }
          if (typeof parsed.fullText === 'string') {
            fullText = parsed.fullText;
          }
        } else if (eventName === 'error') {
          const msg =
            typeof parsed.messageAr === 'string'
              ? parsed.messageAr
              : 'Engine error';
          throw new Error(msg);
        }
      }
    }

    return {
      content: fullText,
      providerId,
    };
  }
}
