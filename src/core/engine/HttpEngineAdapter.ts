import type {
  AgentAppliedActionPayload,
  AgentExecutionLogPayload,
  AgentPlanPayload,
  AgentScopePayload,
  AIEnginePort,
  CloudSyncStatusPayload,
  EngineGenerateRequest,
  EngineGenerateResponse,
  EngineHealthPayload,
  ExtractedAttachmentPayload,
  LibraryAssetKindPayload,
  LibraryAssetMetadataPayload,
  LibraryAssetScopePayload,
  LibraryChunkSearchResultPayload,
  MediaAssetKindPayload,
  MediaCapabilityStatusPayload,
  MediaGenerationOutputPayload,
  SessionDigestPayload,
  StudioGenerateOutputPayload,
  WebSearchResultPayload,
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

function isNativeCapacitorRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  if (cap?.isNativePlatform?.()) return true;
  return window.location.protocol === 'capacitor:';
}

function isLoopbackUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(url);
}

function resolveDefaultBaseUrl(): string {
  let rawEnvUrl = '';
  try {
    const envUrl = (import.meta as { env?: Record<string, unknown> }).env
      ?.VITE_DROE_ENGINE_URL;
    if (typeof envUrl === 'string' && envUrl.trim()) {
      rawEnvUrl = envUrl.trim().replace(/\/+$/, '');
    }
  } catch {
    // Ignore outside Vite environment
  }

  if (rawEnvUrl) {
    // Reject cleartext HTTP in native/production remote targets unless localhost dev
    if (
      rawEnvUrl.startsWith('http://') &&
      !isLoopbackUrl(rawEnvUrl) &&
      (isNativeCapacitorRuntime() ||
        (typeof window !== 'undefined' && window.location.protocol === 'https:'))
    ) {
      throw new EngineClientError({
        code: 'INSECURE_ENGINE_URL',
        messageAr:
          'تم رفض عنوان المحرك: يجب استخدام HTTPS في البيئة الإنتاجية وتطبيق الهاتف.',
        messageEn: 'Insecure engine URL rejected: HTTPS is required in production/native.',
        retryable: false,
      });
    }
    return rawEnvUrl;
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

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('تعذر قراءة الملف المرفق.'));
      }
    };
    reader.onerror = () => reject(new Error('فشل قراءة الملف من الجهاز.'));
    reader.readAsDataURL(file);
  });
}

async function parseErrorResponse(response: Response): Promise<EngineClientError> {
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
    return new EngineClientError({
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

  return new EngineClientError({
    code: `HTTP_${response.status}`,
    messageAr: `تعذر إتمام الطلب من محرك DROE (رمز الحالة ${response.status}).`,
    messageEn: `Engine HTTP error: ${response.status}`,
    retryable: response.status >= 500,
  });
}

/**
 * HTTP/SSE client adapter connecting the DROE UI/APK
 * to the decoupled backend DROE AI ENGINE (/api/engine/*).
 */
export class HttpEngineAdapter implements AIEnginePort {
  public readonly id = 'droe-http-engine';
  public readonly isConnected = true;
  private readonly explicitBaseUrl?: string;

  constructor(baseUrl?: string) {
    this.explicitBaseUrl = baseUrl?.replace(/\/+$/, '');
  }

  private getBaseUrl(): string {
    if (this.explicitBaseUrl !== undefined) {
      return this.explicitBaseUrl;
    }
    const resolved = resolveDefaultBaseUrl();
    if (!resolved && isNativeCapacitorRuntime()) {
      throw new EngineClientError({
        code: 'ENGINE_URL_NOT_CONFIGURED',
        messageAr:
          'لم يُضبط عنوان خادم DROE لتطبيق الهاتف (VITE_DROE_ENGINE_URL).',
        messageEn: 'VITE_DROE_ENGINE_URL is not configured for native mobile runtime.',
        retryable: false,
      });
    }
    return resolved;
  }

  private async requestServerStop(requestId: string): Promise<void> {
    if (!requestId) return;
    try {
      const baseUrl = this.getBaseUrl();
      await fetch(`${baseUrl}/api/engine/chat/stop`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ requestId }),
      });
    } catch {
      // Best-effort server stop
    }
  }

  public async fetchEngineHealth(): Promise<EngineHealthPayload> {
    const baseUrl = this.getBaseUrl();
    const response = await fetch(`${baseUrl}/api/engine/health`, {
      cache: 'no-store',
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as EngineHealthPayload;
  }

  public async extractAttachment(file: File): Promise<ExtractedAttachmentPayload> {
    const baseUrl = this.getBaseUrl();
    const base64Content = await readFileAsBase64(file);
    const response = await fetch(`${baseUrl}/api/engine/files/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: file.name,
        mimeType: file.type || 'application/octet-stream',
        base64Content,
      }),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as ExtractedAttachmentPayload;
  }

  public async searchWeb(query: string, limit = 5): Promise<WebSearchResultPayload> {
    const baseUrl = this.getBaseUrl();
    const response = await fetch(`${baseUrl}/api/engine/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, limit }),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as WebSearchResultPayload;
  }

  public async planAgentTask(
    goal: string,
    scope: AgentScopePayload,
    projectId?: string
  ): Promise<{ plan: AgentPlanPayload }> {
    const baseUrl = this.getBaseUrl();
    const response = await fetch(`${baseUrl}/api/engine/agent/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        goal,
        projectId,
        mode: scope.mode,
        conversationId: scope.conversationId,
      }),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as { plan: AgentPlanPayload };
  }

  public async executeAgentPlan(
    planId: string,
    scope: AgentScopePayload,
    approvalToken: string,
    approved: boolean
  ): Promise<{
    plan: AgentPlanPayload;
    log: AgentExecutionLogPayload;
    appliedActions: AgentAppliedActionPayload[];
  }> {
    const baseUrl = this.getBaseUrl();
    const response = await fetch(`${baseUrl}/api/engine/agent/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        planId,
        mode: scope.mode,
        conversationId: scope.conversationId,
        approvalToken,
        approved,
      }),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as {
      plan: AgentPlanPayload;
      log: AgentExecutionLogPayload;
      appliedActions: AgentAppliedActionPayload[];
    };
  }

  public async executeAgentStep(input: {
    planId: string;
    stepId: string;
    mode: AgentScopePayload['mode'];
    conversationId: string;
    approvalToken?: string;
    approved?: boolean;
    extraConfirmed?: boolean;
  }): Promise<{
    plan: AgentPlanPayload;
    step: AgentPlanPayload['steps'][number];
    log: AgentExecutionLogPayload;
    appliedActions: AgentAppliedActionPayload[];
  }> {
    const baseUrl = this.getBaseUrl();
    const response = await fetch(`${baseUrl}/api/engine/agent/step/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as {
      plan: AgentPlanPayload;
      step: AgentPlanPayload['steps'][number];
      log: AgentExecutionLogPayload;
      appliedActions: AgentAppliedActionPayload[];
    };
  }

  public async rejectAgentStep(
    planId: string,
    stepId: string,
    scope: AgentScopePayload,
    reason?: string
  ): Promise<{
    plan: AgentPlanPayload;
    step: AgentPlanPayload['steps'][number];
    log: AgentExecutionLogPayload;
  }> {
    const baseUrl = this.getBaseUrl();
    const response = await fetch(`${baseUrl}/api/engine/agent/step/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        planId,
        stepId,
        mode: scope.mode,
        conversationId: scope.conversationId,
        reason,
      }),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as {
      plan: AgentPlanPayload;
      step: AgentPlanPayload['steps'][number];
      log: AgentExecutionLogPayload;
    };
  }

  public async reissueAgentStepToken(
    planId: string,
    stepId: string,
    scope: AgentScopePayload
  ): Promise<{
    plan: AgentPlanPayload;
    step: AgentPlanPayload['steps'][number];
    log: AgentExecutionLogPayload;
  }> {
    const baseUrl = this.getBaseUrl();
    const response = await fetch(`${baseUrl}/api/engine/agent/step/reissue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        planId,
        stepId,
        mode: scope.mode,
        conversationId: scope.conversationId,
      }),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as {
      plan: AgentPlanPayload;
      step: AgentPlanPayload['steps'][number];
      log: AgentExecutionLogPayload;
    };
  }

  public async cancelAgentPlan(
    planId: string,
    scope: AgentScopePayload,
    reason?: string
  ): Promise<{
    plan: AgentPlanPayload;
    log: AgentExecutionLogPayload;
  }> {
    const baseUrl = this.getBaseUrl();
    const response = await fetch(`${baseUrl}/api/engine/agent/plan/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        planId,
        mode: scope.mode,
        conversationId: scope.conversationId,
        reason,
      }),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as {
      plan: AgentPlanPayload;
      log: AgentExecutionLogPayload;
    };
  }

  public async getAgentPlans(
    scope: AgentScopePayload
  ): Promise<{ plans: AgentPlanPayload[] }> {
    const baseUrl = this.getBaseUrl();
    const params = new URLSearchParams({
      mode: scope.mode,
      conversationId: scope.conversationId,
    });
    const response = await fetch(`${baseUrl}/api/engine/agent/plans?${params.toString()}`);
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as { plans: AgentPlanPayload[] };
  }

  public async getAgentLogs(
    scope: AgentScopePayload
  ): Promise<{ logs: AgentExecutionLogPayload[] }> {
    const baseUrl = this.getBaseUrl();
    const params = new URLSearchParams({
      mode: scope.mode,
      conversationId: scope.conversationId,
    });
    const response = await fetch(`${baseUrl}/api/engine/agent/logs?${params.toString()}`);
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as { logs: AgentExecutionLogPayload[] };
  }

  public async generateStudioDraft(
    topic: string,
    format: 'article' | 'post' | 'script',
    tone?: string
  ): Promise<StudioGenerateOutputPayload> {
    const baseUrl = this.getBaseUrl();
    const response = await fetch(`${baseUrl}/api/engine/studio/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic, format, tone }),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as StudioGenerateOutputPayload;
  }

  public async fetchMediaStatus(): Promise<{
    capabilities: MediaCapabilityStatusPayload[];
  }> {
    const baseUrl = this.getBaseUrl();
    const response = await fetch(`${baseUrl}/api/engine/media/status`, {
      cache: 'no-store',
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as {
      capabilities: MediaCapabilityStatusPayload[];
    };
  }

  public async generateMediaAsset(
    kind: MediaAssetKindPayload,
    prompt: string
  ): Promise<MediaGenerationOutputPayload> {
    const baseUrl = this.getBaseUrl();
    const response = await fetch(`${baseUrl}/api/engine/media/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, prompt }),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as MediaGenerationOutputPayload;
  }

  public async fetchSyncStatus(): Promise<CloudSyncStatusPayload> {
    const baseUrl = this.getBaseUrl();
    const response = await fetch(`${baseUrl}/api/engine/sync/status`, {
      cache: 'no-store',
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as CloudSyncStatusPayload;
  }

  public async listLibraryAssets(
    scope: LibraryAssetScopePayload,
    filter?: {
      kind?: LibraryAssetKindPayload;
      query?: string;
      limit?: number;
    }
  ): Promise<{ assets: LibraryAssetMetadataPayload[] }> {
    const baseUrl = this.getBaseUrl();
    const params = new URLSearchParams({
      userId: scope.userId || 'local-user',
      mode: scope.mode,
    });
    if (scope.projectId) params.set('projectId', scope.projectId);
    if (filter?.kind) params.set('kind', filter.kind);
    if (filter?.query?.trim()) params.set('query', filter.query.trim());
    if (filter?.limit) params.set('limit', String(filter.limit));

    const response = await fetch(`${baseUrl}/api/engine/library/assets?${params.toString()}`, {
      cache: 'no-store',
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as { assets: LibraryAssetMetadataPayload[] };
  }

  public async uploadLibraryAsset(
    file: File,
    scope: LibraryAssetScopePayload,
    kind?: LibraryAssetKindPayload
  ): Promise<{
    asset: LibraryAssetMetadataPayload;
    truncated: boolean;
    warnings: string[];
    untrustedNotice: string;
  }> {
    const baseUrl = this.getBaseUrl();
    const base64Content = await readFileAsBase64(file);
    const response = await fetch(`${baseUrl}/api/engine/library/assets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: file.name,
        mimeType: file.type || 'application/octet-stream',
        base64Content,
        kind,
        userId: scope.userId || 'local-user',
        mode: scope.mode,
        ...(scope.projectId ? { projectId: scope.projectId } : {}),
      }),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as {
      asset: LibraryAssetMetadataPayload;
      truncated: boolean;
      warnings: string[];
      untrustedNotice: string;
    };
  }

  public async deleteLibraryAsset(
    assetId: string,
    scope: LibraryAssetScopePayload
  ): Promise<{ deleted: boolean }> {
    const baseUrl = this.getBaseUrl();
    const params = new URLSearchParams({
      userId: scope.userId || 'local-user',
      mode: scope.mode,
    });
    if (scope.projectId) params.set('projectId', scope.projectId);
    const response = await fetch(
      `${baseUrl}/api/engine/library/assets/${encodeURIComponent(assetId)}?${params.toString()}`,
      { method: 'DELETE' }
    );
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as { deleted: boolean };
  }

  public async searchLibraryChunks(
    query: string,
    scope: LibraryAssetScopePayload,
    options?: { assetIds?: string[]; limit?: number }
  ): Promise<{ results: LibraryChunkSearchResultPayload[] }> {
    const baseUrl = this.getBaseUrl();
    const response = await fetch(`${baseUrl}/api/engine/library/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        userId: scope.userId || 'local-user',
        mode: scope.mode,
        ...(scope.projectId ? { projectId: scope.projectId } : {}),
        ...(options?.assetIds ? { assetIds: options.assetIds } : {}),
        ...(options?.limit ? { limit: options.limit } : {}),
      }),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as { results: LibraryChunkSearchResultPayload[] };
  }

  public async fetchSessionDigest(params: {
    conversationId: string;
    userId?: string;
    mode: LibraryAssetScopePayload['mode'];
    projectId?: string;
  }): Promise<{ digest: SessionDigestPayload | null }> {
    const baseUrl = this.getBaseUrl();
    const qs = new URLSearchParams({
      conversationId: params.conversationId,
      userId: params.userId || 'local-user',
      mode: params.mode,
    });
    if (params.projectId) qs.set('projectId', params.projectId);
    const response = await fetch(`${baseUrl}/api/engine/context/digest?${qs.toString()}`, {
      cache: 'no-store',
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as { digest: SessionDigestPayload | null };
  }

  public async generateReply(
    request: EngineGenerateRequest
  ): Promise<EngineGenerateResponse> {
    if (request.signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const baseUrl = this.getBaseUrl();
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
      const response = await fetch(`${baseUrl}/api/engine/chat/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        signal: request.signal,
        body: JSON.stringify({
          conversationId: request.conversationId,
          userId: request.userId,
          message: request.prompt,
          history: request.history,
          mode: request.mode,
          providerId: request.providerId,
          modelId: request.modelId,
          projectContext: request.projectContext,
          memoryContext: request.memoryContext,
          attachmentContexts: request.attachmentContexts,
          webSources: request.webSources,
        }),
      });

      if (!response.ok) {
        throw await parseErrorResponse(response);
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
        if (!frame) return;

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
          if (request.signal.aborted) return;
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
