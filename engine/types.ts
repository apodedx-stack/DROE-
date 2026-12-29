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
  | 'coding'
  | 'vision'
  | 'tools'
  | 'citations'
  | 'structured_output'
  | 'long_context'
  | 'audio'
  | 'video';

export type TaskIntent =
  | 'chat'
  | 'reasoning'
  | 'coding'
  | 'research'
  | 'multimodal'
  | 'studio'
  | 'agent';

export type PrivacyTier = 'local' | 'self_hosted' | 'external_api';

export type CostTier = 'free' | 'low' | 'medium' | 'high';

export type LatencyTier = 'fast' | 'balanced' | 'deep';

export type RoutingPreference =
  | 'local-first'
  | 'free-first'
  | 'quality-first'
  | 'latency-first';

export type ModelHealthStatus =
  | 'healthy'
  | 'degraded'
  | 'cooldown'
  | 'unconfigured';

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
  costTier?: CostTier;
  latencyTier?: LatencyTier;
  privacyTier?: PrivacyTier;
}

export interface ModelSpec {
  id: string;
  name: string;
  providerId: string;
  providerType: ModelProviderType;
  family: string;
  contextWindow: number;
  capabilities: ModelCapability[];
  costTier: CostTier;
  latencyTier: LatencyTier;
  privacyTier: PrivacyTier;
  healthStatus: ModelHealthStatus;
  cooldownUntil?: number;
}

export interface TaskClassificationResult {
  intent: TaskIntent;
  requiredCapabilities: ModelCapability[];
  reason: string;
  explicitOverride: boolean;
}

export interface GatewayRouteCandidate {
  providerId: string;
  modelId: string;
  privacyTier: PrivacyTier;
  costTier: CostTier;
  latencyTier: LatencyTier;
  score: number;
  missingCapabilities: ModelCapability[];
}

export interface GatewayRouteDecision {
  intent: TaskIntent;
  classificationReason: string;
  routingPreference: RoutingPreference;
  privacyBoundary: PrivacyTier;
  selectedProviderId: string;
  selectedModelId: string;
  usedFallback: boolean;
  fallbackAttempts: number;
  candidates: GatewayRouteCandidate[];
}

export interface GatewayTelemetrySnapshot {
  totalRoutedRequests: number;
  totalFallbacks: number;
  countsByIntent: Partial<Record<TaskIntent, number>>;
  countsByProvider: Record<string, number>;
  cooldownProviders: Record<string, number>;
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

export type EngineChatMode = 'default' | 'developer';

export interface EngineChatRequest {
  conversationId: string;
  userId?: string;
  message: string;
  history?: EngineChatHistoryItem[];
  mode?: EngineChatMode;
  projectContext?: EngineProjectContext;
  memoryContext?: EngineMemoryContextItem[];
  attachmentContexts?: EngineAttachmentContextItem[];
  webSources?: EngineWebSourceItem[];
  providerId?: string;
  modelId?: string;
  taskIntent?: TaskIntent;
  routingPreference?: RoutingPreference;
  privacyBoundary?: PrivacyTier;
  assetIds?: string[];
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
}

export interface StreamCallbacks {
  onRouteMeta?: (meta: GatewayRouteDecision) => void;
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

export type AssetKind = 'file' | 'image' | 'audio' | 'video' | 'draft' | 'report';

export interface AssetScope {
  userId: string;
  mode: EngineChatMode;
  projectId?: string;
}

export interface AssetMetadata {
  id: string;
  hash: string;
  filename: string;
  fileType: string;
  mimeType: string;
  sizeBytes: number;
  kind: AssetKind;
  userId: string;
  mode: EngineChatMode;
  projectId?: string;
  extractedSummary: string;
  chunksCount: number;
  warnings?: string[];
  createdAt: number;
  updatedAt: number;
}

export interface DocumentChunk {
  id: string;
  assetId: string;
  index: number;
  text: string;
  tokenEstimate: number;
  charStart: number;
  charEnd: number;
}

export interface ChunkSearchResult {
  assetId: string;
  filename: string;
  fileType: string;
  chunkId: string;
  chunkIndex: number;
  text: string;
  score: number;
}

export interface SessionDigestState {
  sessionKey: string;
  summary: string;
  compressedMessageCount: number;
  lastCompressedAt: number;
  updatedAt: number;
}

export interface ContextBudgetReport {
  intent: TaskIntent;
  totalBudgetChars: number;
  usedChars: number;
  priority1Chars: number;
  priority2Chars: number;
  priority3Chars: number;
  priority4Chars: number;
  priority5Chars: number;
  includedMemories: number;
  includedAttachments: number;
  includedSources: number;
  includedHistoryMessages: number;
  compressedHistoryMessages: number;
  hasSessionDigest: boolean;
}
