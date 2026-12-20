import type {
  AgentExecutionLogPayload,
  CloudSyncStatusPayload,
  EngineHealthPayload,
  MediaCapabilityStatusPayload,
} from '../engine/AIEnginePort';
import { EngineClientError } from '../engine/HttpEngineAdapter';

export interface DevOverviewPayload {
  uptimeMs: number;
  startedAt: number;
  nodeVersion: string;
  environment: string;
  maintenanceReadOnly: boolean;
  memoryUsageMb: { rss: number; heapUsed: number; heapTotal: number };
  engine: EngineHealthPayload & {
    activeStreams: number;
    sessionCount: number;
    runtimeOverrides: { providerId: string | null; modelId: string | null };
  };
  media: MediaCapabilityStatusPayload[];
  sync: CloudSyncStatusPayload;
  agent: { logsCount: number; plansCount: number };
  counts: {
    recentErrors: number;
    recentRequests: number;
    recentAuditEvents: number;
    journalEntries: number;
  };
  recentErrors: DevErrorLogItem[];
  latestJournal: DevJournalEntry | null;
}

export interface DevRequestLogItem {
  id: string;
  timestamp: number;
  method: string;
  path: string;
  statusCode: number;
  durationMs: number;
  category: string;
}

export interface DevErrorLogItem {
  id: string;
  timestamp: number;
  source: string;
  code: string;
  messageAr: string;
  messageEn: string;
}

export interface DevAuditEventItem {
  id: string;
  timestamp: number;
  level: 'info' | 'warn' | 'error';
  category: string;
  action: string;
  detail: string;
}

export interface DevEngineDetailsPayload {
  status: EngineHealthPayload;
  runtimeOverrides: { providerId: string | null; modelId: string | null };
  activeStreams: number;
  sessions: Array<{
    sessionKey: string;
    messageCount: number;
    createdAt: number;
    updatedAt: number;
  }>;
  recentErrors: DevErrorLogItem[];
  recentRequests: DevRequestLogItem[];
}

export interface DevFeatureItem {
  id: string;
  nameAr: string;
  status: 'working' | 'stopped' | 'needs_config';
  statusReasonAr: string;
  testable: boolean;
  toggleAllowed: false;
  codeFiles: string[];
}

export interface DevAgentsPayload {
  logs: AgentExecutionLogPayload[];
  plans: Array<{
    planId: string;
    goal: string;
    projectId?: string;
    createdAt: number;
    status: 'awaiting_approval' | 'executed' | 'failed';
    stepsCount: number;
  }>;
  activeStreams: number;
  sessions: Array<{
    sessionKey: string;
    messageCount: number;
    createdAt: number;
    updatedAt: number;
  }>;
}

export interface DevStoragePayload {
  databaseStatus: {
    relationalDbConfigured: boolean;
    cloudDbMode: string;
    noteAr: string;
  };
  syncStatus: CloudSyncStatusPayload;
  fileAnalyzerPolicy: {
    maxBytes: number;
    allowedTypes: string[];
    binaryMagicCheckEnabled: boolean;
    persistentServerStorage: boolean;
  };
  serverDataFiles: Array<{
    name: string;
    sizeBytes: number;
    updatedAt: number;
  }>;
}

export interface DevDiagnosticsResult {
  suite: 'health' | 'connections' | 'typescript' | 'tests';
  passed: boolean;
  durationMs: number;
  checks: Array<{
    nameAr: string;
    passed: boolean;
    detailAr: string;
  }>;
}

export interface DevSettingsPayload {
  maintenanceReadOnly: boolean;
  securityPosture: {
    personalDirectMode: boolean;
    secretsStrippedFromClient: boolean;
    rateLimitingActive: boolean;
    privateNetworkProtection: string;
    agentApprovalGateRequired: boolean;
  };
  envMatrix: Array<{
    name: string;
    category: string;
    isSecret: boolean;
    purposeAr: string;
    isSet: boolean;
    valuePreview: string;
  }>;
}

export interface DevJournalEntry {
  id: string;
  timestamp: number;
  title: string;
  summary: string;
  changedFiles: string[];
  completedFeatures: string[];
  remainingItems: string[];
  testSummary?: string;
}

export interface DevCheckpointItem {
  id: string;
  label: string;
  createdAt: number;
  checksum: string;
  activeProviderOverride: string | null;
  activeModelOverride: string | null;
  journalCount: number;
}

export interface DevContinuityPayload {
  journal: DevJournalEntry[];
  diagnosticsHistory: Array<{
    id: string;
    timestamp: number;
    kind: 'health' | 'connections' | 'typescript' | 'tests';
    passed: boolean;
    durationMs: number;
    summary: string;
  }>;
  checkpoints: DevCheckpointItem[];
}

function getEngineBaseUrl(): string {
  try {
    const raw = (import.meta as { env?: Record<string, unknown> }).env
      ?.VITE_DROE_ENGINE_URL;
    if (typeof raw === 'string' && raw.trim()) {
      return raw.trim().replace(/\/+$/, '');
    }
  } catch {
    // Ignore outside Vite
  }
  return '';
}

async function parseDevError(response: Response): Promise<EngineClientError> {
  try {
    const parsed = (await response.json()) as {
      error?: { code?: string; messageAr?: string; messageEn?: string; retryable?: boolean };
    };
    if (parsed?.error?.messageAr) {
      return new EngineClientError({
        code: parsed.error.code || `HTTP_${response.status}`,
        messageAr: parsed.error.messageAr,
        messageEn: parsed.error.messageEn || `HTTP ${response.status}`,
        retryable: Boolean(parsed.error.retryable),
      });
    }
  } catch {
    // Ignore non-JSON body
  }
  return new EngineClientError({
    code: `HTTP_${response.status}`,
    messageAr: `تعذر إتمام طلب لوحة المطور (${response.status}).`,
    messageEn: `Developer API HTTP error ${response.status}`,
    retryable: response.status >= 500,
  });
}

export class DevControlClient {
  private readonly baseUrl: string;

  constructor(baseUrl?: string) {
    this.baseUrl = (baseUrl ?? getEngineBaseUrl()).replace(/\/+$/, '');
  }

  private async requestJson<T>(
    path: string,
    options: RequestInit = {}
  ): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...((options.headers as Record<string, string>) ?? {}),
    };
    const response = await fetch(`${this.baseUrl}/api/dev${path}`, {
      ...options,
      cache: 'no-store',
      headers,
    });
    if (!response.ok) {
      throw await parseDevError(response);
    }
    return (await response.json()) as T;
  }

  public fetchOverview(): Promise<DevOverviewPayload> {
    return this.requestJson('/overview');
  }

  public fetchEngine(): Promise<DevEngineDetailsPayload> {
    return this.requestJson('/engine');
  }

  public testEngine(
    params: { providerId?: string; modelId?: string } = {}
  ): Promise<{
    ok: boolean;
    latencyMs: number;
    code?: string;
    messageAr: string;
    preview?: string;
  }> {
    return this.requestJson('/engine/test', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  public updateEngineConfig(
    params: {
      confirmed: boolean;
      action?: 'set' | 'reset';
      providerId?: string;
      modelId?: string;
    }
  ): Promise<{
    ok: boolean;
    status: EngineHealthPayload;
    runtimeOverrides: { providerId: string | null; modelId: string | null };
  }> {
    return this.requestJson('/engine/config', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  public fetchFeatures(): Promise<{ features: DevFeatureItem[] }> {
    return this.requestJson('/features');
  }

  public testFeature(
    featureId: string
  ): Promise<{
    featureId: string;
    passed: boolean;
    latencyMs: number;
    detailAr: string;
  }> {
    return this.requestJson('/features/test', {
      method: 'POST',
      body: JSON.stringify({ featureId }),
    });
  }

  public fetchAgents(): Promise<DevAgentsPayload> {
    return this.requestJson('/agents');
  }

  public fetchMedia(): Promise<{
    capabilities: MediaCapabilityStatusPayload[];
    errors: DevErrorLogItem[];
    requests: DevRequestLogItem[];
  }> {
    return this.requestJson('/media');
  }

  public testMedia(
    kind: 'image' | 'audio' | 'video'
  ): Promise<{
    ok: boolean;
    kind: 'image' | 'audio' | 'video';
    latencyMs: number;
    code?: string;
    messageAr: string;
  }> {
    return this.requestJson('/media/test', {
      method: 'POST',
      body: JSON.stringify({ kind }),
    });
  }

  public fetchStorage(): Promise<DevStoragePayload> {
    return this.requestJson('/storage');
  }

  public fetchLogs(
    params: { category?: string; search?: string; limit?: number } = {}
  ): Promise<{
    requests: DevRequestLogItem[];
    errors: DevErrorLogItem[];
    events: DevAuditEventItem[];
  }> {
    const qs = new URLSearchParams();
    if (params.category) qs.set('category', params.category);
    if (params.search) qs.set('search', params.search);
    if (params.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.requestJson(`/logs${suffix}`);
  }

  public clearLogs(confirmed: boolean): Promise<{ ok: boolean }> {
    return this.requestJson('/logs/clear', {
      method: 'POST',
      body: JSON.stringify({ confirmed }),
    });
  }

  public runDiagnostic(
    suite: 'health' | 'connections' | 'typescript' | 'tests'
  ): Promise<DevDiagnosticsResult> {
    return this.requestJson('/diagnostics/run', {
      method: 'POST',
      body: JSON.stringify({ suite }),
    });
  }

  public fetchSettings(): Promise<DevSettingsPayload> {
    return this.requestJson('/settings');
  }

  public setMaintenanceMode(
    enabled: boolean,
    confirmed: boolean
  ): Promise<{ ok: boolean; maintenanceReadOnly: boolean }> {
    return this.requestJson('/settings/maintenance', {
      method: 'POST',
      body: JSON.stringify({ enabled, confirmed }),
    });
  }

  public fetchContinuity(): Promise<DevContinuityPayload> {
    return this.requestJson('/continuity');
  }

  public addJournalEntry(
    entry: {
      title: string;
      summary: string;
      changedFiles: string[];
      completedFeatures: string[];
      remainingItems: string[];
      testSummary?: string;
    }
  ): Promise<{ entry: DevJournalEntry }> {
    return this.requestJson('/continuity/entries', {
      method: 'POST',
      body: JSON.stringify(entry),
    });
  }

  public createCheckpoint(
    label: string
  ): Promise<{ checkpoint: DevCheckpointItem }> {
    return this.requestJson('/continuity/checkpoints', {
      method: 'POST',
      body: JSON.stringify({ label }),
    });
  }

  public restoreCheckpoint(
    checkpointId: string,
    confirmed: boolean
  ): Promise<{
    ok: boolean;
    checkpoint: DevCheckpointItem;
    runtimeOverrides: { providerId: string | null; modelId: string | null };
  }> {
    return this.requestJson('/continuity/restore', {
      method: 'POST',
      body: JSON.stringify({ checkpointId, confirmed }),
    });
  }
}
