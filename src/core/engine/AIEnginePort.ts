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

export interface AgentPlanStepPayload {
  stepNumber: number;
  title: string;
  actionType: string;
  description: string;
}

export interface AgentPlanPayload {
  planId: string;
  goal: string;
  projectId?: string;
  approvalToken: string;
  requiresApproval: true;
  createdAt: number;
  status: 'awaiting_approval' | 'executed' | 'failed';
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
  goal: string;
  status: 'blocked' | 'executed' | 'failed';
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

export interface EngineGenerateRequest {
  conversationId: string;
  userId?: string;
  prompt: string;
  history: EngineMessageInput[];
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
