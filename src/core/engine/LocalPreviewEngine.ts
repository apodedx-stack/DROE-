import type {
  AIEnginePort,
  EngineGenerateRequest,
  EngineGenerateResponse,
} from './AIEnginePort';

/**
 * Unconnected V1 engine stub.
 * Does NOT fabricate AI responses or confirmation messages.
 */
export class LocalPreviewEngine implements AIEnginePort {
  public readonly id = 'unconnected-v1';
  public readonly isConnected = false;

  public generateReply(_request: EngineGenerateRequest): Promise<EngineGenerateResponse> {
    return Promise.resolve({
      content: '',
      providerId: this.id,
    });
  }
}
