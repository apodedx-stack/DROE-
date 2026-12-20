export type EngineRole = 'system' | 'user' | 'assistant';

export type EngineLanguage = 'ar' | 'en';

export type ModelProviderType =
  | 'unconfigured'
  | 'open-weight'
  | 'droe-custom'
  | 'external';

export type ModelCapability =
  | 'streaming'
  | 'arabic'
  | 'english'
  | 'reasoning'
  | 'tools';

export type EngineErrorCode =
  | 'ABORTED'
  | 'APPROVAL_REQUIRED'
  | 'INVALID_INPUT'
  | 'MODEL_NOT_CONFIGURED'
  | 'PROVIDER_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'INTERNAL_ERROR';

export interface EngineMessage {
  id: string;
  role: EngineRole;
  content: string;
  language: EngineLanguage;
  createdAt: number;
}

export interface ConversationSession {
  id: string;
  messages: EngineMessage[];
  createdAt: number;
  updatedAt: number;
}

export interface ModelDescriptor {
  id: string;
  name: string;
  providerId: string;
  providerType: ModelProviderType;
  family: string;
  contextWindow: number;
  quantization?: string;
  minRamGb: number;
  capabilities: ModelCapability[];
  isConfigured: boolean;
}

export interface ProviderGenerateInput {
  requestId: string;
  modelId: string;
  messages: Array<{ role: EngineRole; content: string }>;
  temperature?: number;
  maxTokens?: number;
  signal: AbortSignal;
}

export interface EngineStreamChunk {
  type: 'start' | 'delta' | 'done';
  requestId: string;
  providerId: string;
  modelId: string;
  delta?: string;
  finishReason?: 'stop' | 'length' | 'aborted';
}

export interface EngineErrorPayload {
  code: EngineErrorCode;
  messageAr: string;
  messageEn: string;
  retryable: boolean;
}

export interface ModelProvider {
  readonly id: string;
  readonly providerType: ModelProviderType;
  readonly displayName: string;
  isAvailable(): boolean;
  listModels(): ModelDescriptor[];
  generateStream(input: ProviderGenerateInput): AsyncIterable<EngineStreamChunk>;
}

export interface EngineChatHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

export interface EngineProjectContext {
  projectId: string;
  name: string;
  mainGoal?: string;
  lastDocumentedStage?: string;
  nextStep?: string;
  decisions?: Array<{ title: string; rationale: string }>;
  openIssues?: Array<{ title: string; severity: string }>;
}

export interface EngineMemoryContextItem {
  id: string;
  category: string;
  content: string;
}

export interface EngineAttachmentContextItem {
  filename: string;
  fileType: string;
  extractedText: string;
}

export interface EngineWebSourceItem {
  title: string;
  url: string;
  snippet: string;
  date?: string;
}

export interface EngineChatRequest {
  conversationId: string;
  userId?: string;
  message: string;
  history?: EngineChatHistoryItem[];
  projectContext?: EngineProjectContext;
  memoryContext?: EngineMemoryContextItem[];
  attachmentContexts?: EngineAttachmentContextItem[];
  webSources?: EngineWebSourceItem[];
  providerId?: string;
  modelId?: string;
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
}

export interface StreamCallbacks {
  onStart?: (meta: { requestId: string; providerId: string; modelId: string }) => void;
  onDelta?: (delta: string) => void;
  onDone?: (result: {
    requestId: string;
    fullText: string;
    providerId: string;
    modelId: string;
    finishReason: 'stop' | 'length' | 'aborted';
  }) => void;
  onError?: (error: EngineErrorPayload) => void;
}

export interface HardwareProfile {
  cpuCores: number;
  totalRamGb: number;
  freeRamGb: number;
  hasGpu: boolean;
  nodeVersion: string;
  recommendedLocalTier: 'cpu-tiny-quantized' | 'external-open-weight-api';
  freeModelOptions: Array<{
    name: string;
    parameters: string;
    format: string;
    approxRamGb: number;
    deploymentMode: 'local-cpu' | 'free-cloud-api';
  }>;
}
