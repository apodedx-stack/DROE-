export interface EngineMessageInput {
  role: 'user' | 'assistant';
  content: string;
}

export interface EngineProjectContextInput {
  projectId: string;
  name: string;
  mainGoal?: string;
  lastDocumentedStage?: string;
  nextStep?: string;
  decisions?: Array<{ title: string; rationale: string }>;
  openIssues?: Array<{ title: string; severity: string }>;
}

export interface EngineMemoryContextInput {
  id: string;
  category: string;
  content: string;
}

export interface EngineAttachmentContextInput {
  filename: string;
  fileType: string;
  extractedText: string;
}

export interface EngineWebSourceInput {
  title: string;
  url: string;
  snippet: string;
  date?: string;
}

export interface ExtractedAttachmentPayload {
  filename: string;
  fileType: 'pdf' | 'docx' | 'xlsx' | 'csv' | 'text' | 'image';
  mimeType: string;
  byteLength: number;
  extractedText: string;
  truncated: boolean;
  warnings: string[];
  untrustedNotice: string;
}

export interface VerifiedWebSearchSource extends EngineWebSourceInput {
  sourceName: string;
  verified: true;
}

export interface WebSearchResultPayload {
  query: string;
  language: 'ar' | 'en';
  sources: VerifiedWebSearchSource[];
  retrievedAt: string;
}

export type AgentRiskLevelPayload =
  | 'safe'
  | 'requires_approval'
  | 'sensitive'
  | 'prohibited';

export type AgentStepStatusPayload =
  | 'pending'
  | 'awaiting_approval'
  | 'approved'
  | 'rejected'
  | 'executed'
  | 'cancelled'
  | 'blocked'
  | 'failed';

export type AgentAuditDecisionPayload =
  | 'auto_executed'
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'blocked'
  | 'expired'
  | 'prohibited'
  | 'not_implemented'
  | 'token_reissued';

export interface AgentPlanStepPayload {
  stepId: string;
  stepNumber: number;
  title: string;
  actionType: string;
  riskLevel: AgentRiskLevelPayload;
  description: string;
  expectedOutcome: string;
  status: AgentStepStatusPayload;
  requiresApproval: boolean;
  requiresExtraConfirmation: boolean;
  isDeviceActionStub: boolean;
  approvalToken?: string;
  tokenExpiresAt?: number;
  tokenUsed: boolean;
}

export type AgentScopeModePayload = 'default' | 'developer';

export interface AgentScopePayload {
  mode: AgentScopeModePayload;
  conversationId: string;
}

export interface AgentPlanPayload {
  planId: string;
  conversationId: string;
  mode: AgentScopeModePayload;
  goal: string;
  projectId?: string;
  requiresApproval: true;
  createdAt: number;
  expiresAt: number;
  status: 'awaiting_approval' | 'in_progress' | 'executed' | 'cancelled' | 'failed';
  steps: AgentPlanStepPayload[];
}

export type AgentAppliedActionPayload =
  | {
      kind: 'continuity_task';
      projectId: string;
      title: string;
      notes: string;
      priority: 'low' | 'medium' | 'high';
    }
  | {
      kind: 'continuity_reference';
      projectId: string;
      label: string;
      url: string;
      note: string;
    }
  | {
      kind: 'studio_draft';
      projectId?: string;
      title: string;
      format: 'article' | 'post' | 'script';
      body: string;
    };

export interface AgentExecutionLogPayload {
  id: string;
  planId: string;
  conversationId: string;
  mode: AgentScopeModePayload;
  stepId?: string;
  actionType?: string;
  riskLevel: AgentRiskLevelPayload;
  userDecision: AgentAuditDecisionPayload;
  goal: string;
  expectedOutcome?: string;
  status: 'blocked' | 'executed' | 'failed' | 'reissued';
  message: string;
  timestamp: number;
  outputs: string[];
  appliedActions?: AgentAppliedActionPayload[];
}

export interface StudioGenerateOutputPayload {
  title: string;
  body: string;
  format: 'article' | 'post' | 'script';
  autoPublishEnabled: false;
}

export type MediaAssetKindPayload = 'image' | 'audio' | 'video';

export interface MediaCapabilityStatusPayload {
  kind: MediaAssetKindPayload;
  configured: boolean;
  providerLabel: string;
  modelId: string | null;
  noteAr: string;
}

export interface MediaGenerationOutputPayload {
  kind: MediaAssetKindPayload;
  mimeType: string;
  url?: string;
  dataUrl?: string;
  providerLabel: string;
}

export interface CloudSyncStatusPayload {
  mode: 'local-only' | 'cloud-ready' | 'cloud-synced';
  provider: string;
  authConfigured: boolean;
  syncActive: boolean;
  noteAr: string;
}

export interface EngineHealthModel {
  id: string;
  name: string;
  providerId: string;
  providerType: string;
  isConfigured: boolean;
}

export interface EngineHealthProvider {
  id: string;
  providerType: string;
  displayName: string;
  available: boolean;
}

export interface EngineHealthPayload {
  engineName: string;
  phase: string;
  connected: boolean;
  activeProvider: string;
  activeModel: string | null;
  runtimeOverrides?: {
    providerId: string | null;
    modelId: string | null;
  };
  providers: EngineHealthProvider[];
  models: EngineHealthModel[];
}

export type EngineChatModeInput = 'default' | 'developer';

export interface EngineGenerateRequest {
  conversationId: string;
  userId?: string;
  prompt: string;
  history: EngineMessageInput[];
  mode?: EngineChatModeInput;
  providerId?: string;
  modelId?: string;
  projectContext?: EngineProjectContextInput;
  memoryContext?: EngineMemoryContextInput[];
  attachmentContexts?: EngineAttachmentContextInput[];
  webSources?: EngineWebSourceInput[];
  signal: AbortSignal;
  onStart?: (meta: { requestId?: string; providerId?: string; modelId?: string }) => void;
  onDelta?: (delta: string) => void;
}

export interface EngineGenerateResponse {
  content: string;
  providerId: string;
  requestId?: string;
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

export type LibraryAssetKindPayload =
  | 'file'
  | 'image'
  | 'audio'
  | 'video'
  | 'draft'
  | 'report';

export interface LibraryAssetScopePayload {
  userId?: string;
  mode: EngineChatModeInput;
  projectId?: string;
}

export interface LibraryAssetMetadataPayload {
  id: string;
  hash: string;
  filename: string;
  fileType: string;
  mimeType: string;
  sizeBytes: number;
  kind: LibraryAssetKindPayload;
  userId: string;
  mode: EngineChatModeInput;
  projectId?: string;
  extractedSummary: string;
  chunksCount: number;
  warnings?: string[];
  createdAt: number;
  updatedAt: number;
}

export interface LibraryChunkSearchResultPayload {
  assetId: string;
  filename: string;
  fileType: string;
  chunkId: string;
  chunkIndex: number;
  text: string;
  score: number;
}

export interface SessionDigestPayload {
  sessionKey: string;
  summary: string;
  compressedMessageCount: number;
  lastCompressedAt: number;
  updatedAt: number;
}
