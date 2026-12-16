export interface EngineMessageInput {
  role: 'user' | 'assistant';
  content: string;
}

export interface EngineGenerateRequest {
  conversationId: string;
  prompt: string;
  history: EngineMessageInput[];
  signal: AbortSignal;
}

export interface EngineGenerateResponse {
  content: string;
  providerId: string;
  aborted?: boolean;
}

/**
 * Decoupled AI Engine Port.
 * UI interacts strictly through this interface so any future DROE engine
 * or multi-provider adapter can be plugged in without modifying UI components.
 */
export interface AIEnginePort {
  readonly id: string;
  readonly isConnected: boolean;
  generateReply(request: EngineGenerateRequest): Promise<EngineGenerateResponse>;
}
