import crypto from 'node:crypto';
import type {
  ConversationSession,
  EngineAttachmentContextItem,
  EngineChatMode,
  EngineChatRequest,
  EngineMessage,
  StreamCallbacks,
} from '../types.ts';
import type { ChunkIndexer } from '../context/ChunkIndexer.ts';
import { ContextBudgeter } from '../context/ContextBudgeter.ts';
import { SessionDigestStore } from '../context/SessionDigest.ts';
import type { ModelManager } from '../models/ModelManager.ts';
import type { ContextManager } from './ContextManager.ts';
import { DroeEngineError, type ErrorHandler } from './ErrorHandler.ts';
import type { PromptManager } from './PromptManager.ts';
import type { ResponseStreamHandler } from './ResponseStreamHandler.ts';

export class ConversationOrchestrator {
  private readonly sessions = new Map<string, ConversationSession>();
  private readonly activeRequests = new Map<string, AbortController>();
  private readonly modelManager: ModelManager;
  private readonly contextManager: ContextManager;
  private readonly contextBudgeter: ContextBudgeter;
  private readonly sessionDigests: SessionDigestStore;
  private readonly chunkIndexer?: ChunkIndexer;
  private readonly promptManager: PromptManager;
  private readonly streamHandler: ResponseStreamHandler;
  private readonly errorHandler: ErrorHandler;
  private readonly requestTimeoutMs: number;
  private readonly maxSessions: number;
  private readonly maxMessagesPerSession: number;

  constructor(deps: {
    modelManager: ModelManager;
    contextManager: ContextManager;
    contextBudgeter?: ContextBudgeter;
    sessionDigests?: SessionDigestStore;
    chunkIndexer?: ChunkIndexer;
    promptManager: PromptManager;
    streamHandler: ResponseStreamHandler;
    errorHandler: ErrorHandler;
    requestTimeoutMs?: number;
    maxSessions?: number;
    maxMessagesPerSession?: number;
  }) {
    this.modelManager = deps.modelManager;
    this.contextManager = deps.contextManager;
    this.contextBudgeter = deps.contextBudgeter ?? new ContextBudgeter();
    this.sessionDigests = deps.sessionDigests ?? new SessionDigestStore();
    this.chunkIndexer = deps.chunkIndexer;
    this.promptManager = deps.promptManager;
    this.streamHandler = deps.streamHandler;
    this.errorHandler = deps.errorHandler;
    this.requestTimeoutMs = Math.max(25, deps.requestTimeoutMs ?? 60_000);
    this.maxSessions = Math.max(10, deps.maxSessions ?? 200);
    this.maxMessagesPerSession = Math.max(8, deps.maxMessagesPerSession ?? 48);
  }

  public getOrCreateSession(conversationId: string): ConversationSession {
    const cleanId = conversationId.trim() || crypto.randomUUID();
    const existing = this.sessions.get(cleanId);
    if (existing) {
      // Refresh LRU insertion order
      this.sessions.delete(cleanId);
      this.sessions.set(cleanId, existing);
      return existing;
    }

    while (this.sessions.size >= this.maxSessions) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.sessions.delete(oldestKey);
    }

    const now = Date.now();
    const created: ConversationSession = {
      id: cleanId,
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(cleanId, created);
    return created;
  }

  public buildScopedSessionKey(
    conversationId: string,
    userId = 'local-user',
    projectId = 'global',
    mode: EngineChatMode = 'default'
  ): string {
    const cleanConv = conversationId.trim() || 'default';
    if (cleanConv.includes('::')) {
      return cleanConv;
    }
    const userScope = userId.trim() || 'local-user';
    const projectScope = projectId.trim() || 'global';
    const modeScope: EngineChatMode = mode === 'developer' ? 'developer' : 'default';
    if (modeScope === 'default') {
      // Preserve legacy 3-part key format for default user conversations
      return `${userScope}::${projectScope}::${cleanConv}`;
    }
    // Strictly isolate developer sessions in a dedicated namespace
    return `${userScope}::${modeScope}::${projectScope}::${cleanConv}`;
  }

  public getSession(
    conversationId: string,
    userId = 'local-user',
    projectId = 'global',
    mode: EngineChatMode = 'default'
  ): ConversationSession | null {
    const direct = this.sessions.get(conversationId.trim());
    if (direct && mode === 'default') {
      return direct;
    }
    return (
      this.sessions.get(
        this.buildScopedSessionKey(conversationId, userId, projectId, mode)
      ) ?? null
    );
  }

  public deleteSession(
    conversationId: string,
    userId = 'local-user',
    projectId = 'global',
    mode: EngineChatMode = 'default'
  ): boolean {
    const key = this.buildScopedSessionKey(conversationId, userId, projectId, mode);
    const direct = mode === 'default' ? this.sessions.delete(conversationId.trim()) : false;
    const scoped = this.sessions.delete(key);
    this.sessionDigests.deleteDigest(key);
    return direct || scoped;
  }

  public abortRequest(requestId: string): boolean {
    const controller = this.activeRequests.get(requestId);
    if (!controller) {
      return false;
    }
    controller.abort(new DOMException('Stopped by user', 'AbortError'));
    this.activeRequests.delete(requestId);
    return true;
  }

  public getActiveRequestCount(): number {
    return this.activeRequests.size;
  }

  public getSessionSummaries(): Array<{
    sessionKey: string;
    messageCount: number;
    createdAt: number;
    updatedAt: number;
  }> {
    return Array.from(this.sessions.entries()).map(([sessionKey, session]) => ({
      sessionKey,
      messageCount: session.messages.length,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    }));
  }

  private trimSessionMessages(session: ConversationSession): void {
    if (session.messages.length > this.maxMessagesPerSession) {
      const evicted = session.messages.splice(
        0,
        session.messages.length - this.maxMessagesPerSession
      );
      this.sessionDigests.updateDigest(session.id, evicted);
    }
  }

  public async runTurn(
    request: EngineChatRequest,
    callbacks: StreamCallbacks = {},
    externalSignal?: AbortSignal
  ): Promise<{ requestId: string; fullText: string }> {
    const requestId = crypto.randomUUID();
    const controller = new AbortController();

    const timeoutTimer = setTimeout(() => {
      controller.abort(new DOMException('Engine request timeout', 'TimeoutError'));
    }, this.requestTimeoutMs);

    const onExternalAbort = () => {
      controller.abort(
        externalSignal?.reason ?? new DOMException('Client disconnected', 'AbortError')
      );
    };

    if (externalSignal) {
      if (externalSignal.aborted) {
        onExternalAbort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    this.activeRequests.set(requestId, controller);

    try {
      const cleanMessage = this.contextManager.validateUserInput(request.message);
      const userScope = request.userId?.trim() || 'local-user';
      const projectScope = request.projectContext?.projectId?.trim() || 'global';
      const modeScope: EngineChatMode = request.mode === 'developer' ? 'developer' : 'default';
      const scopedSessionKey = this.buildScopedSessionKey(
        request.conversationId,
        userScope,
        projectScope,
        modeScope
      );
      const session = this.getOrCreateSession(scopedSessionKey);

      const sanitizedHistory: EngineMessage[] = Array.isArray(request.history)
        ? request.history
            .filter(
              (item): item is { role: 'user' | 'assistant'; content: string } =>
                Boolean(item) &&
                (item.role === 'user' || item.role === 'assistant') &&
                typeof item.content === 'string' &&
                item.content.trim().length > 0
            )
            .map((item) => {
              const content = item.content.trim();
              return {
                id: crypto.randomUUID(),
                role: item.role,
                content,
                language: this.promptManager.detectLanguage(content),
                createdAt: Date.now(),
              };
            })
        : [];

      if (session.messages.length === 0 && sanitizedHistory.length > 0) {
        session.messages.push(...sanitizedHistory);
        this.trimSessionMessages(session);
      }

      const effectiveHistory =
        sanitizedHistory.length > 0 ? sanitizedHistory : session.messages;

      // Retrieve only relevant indexed chunks from requested Library assets within scope
      let mergedAttachments: EngineAttachmentContextItem[] = [
        ...(request.attachmentContexts ?? []),
      ];
      if (this.chunkIndexer && request.assetIds && request.assetIds.length > 0) {
        const retrieved = await this.chunkIndexer.search(cleanMessage, {
          scope: {
            userId: userScope,
            mode: modeScope,
            projectId:
              request.projectContext?.projectId?.trim() || undefined,
          },
          assetIds: request.assetIds,
          limit: 4,
        });
        const chunkAttachments: EngineAttachmentContextItem[] = retrieved.map((r) => ({
          filename: `${r.filename} [مقطع #${r.chunkIndex + 1}]`,
          fileType: r.fileType,
          extractedText: r.text,
        }));
        mergedAttachments = [...mergedAttachments, ...chunkAttachments];
      }

      const userMsg: EngineMessage = {
        id: crypto.randomUUID(),
        role: 'user',
        content: cleanMessage,
        language: this.promptManager.detectLanguage(cleanMessage),
        createdAt: Date.now(),
      };

      const { decision, orderedTargets } = this.modelManager.planGatewayRoute({
        message: cleanMessage,
        mode: request.mode,
        requestedIntent: request.taskIntent,
        attachmentContexts: mergedAttachments,
        webSources: request.webSources,
        requestedProviderId: request.providerId,
        requestedModelId: request.modelId,
        routingPreference: request.routingPreference,
        privacyBoundary: request.privacyBoundary,
      });

      if (orderedTargets.length === 0) {
        // Fallback to strict resolver only when no explicit privacy restriction blocked all providers
        if (request.privacyBoundary && request.privacyBoundary !== 'external_api') {
          throw new DroeEngineError({
            code: 'MODEL_NOT_CONFIGURED',
            messageAr: `لا يوجد مزود نشط يحقق مستوى الخصوصية المطلوب (${request.privacyBoundary}).`,
            messageEn: `No configured provider satisfies the requested privacy boundary (${request.privacyBoundary}).`,
            retryable: false,
          });
        }
        const resolved = this.modelManager.resolveProviderAndModel({
          requestedProviderId: request.providerId,
          requestedModelId: request.modelId,
        });
        orderedTargets.push({
          provider: resolved.provider,
          modelId: resolved.modelId,
          spec: {
            id: resolved.modelId,
            name: resolved.modelId,
            providerId: resolved.provider.id,
            providerType: resolved.provider.providerType,
            family: resolved.provider.id,
            contextWindow: 32_768,
            capabilities: ['streaming'],
            costTier: 'low',
            latencyTier: 'balanced',
            privacyTier: 'external_api',
            healthStatus: 'healthy',
          },
        });
      }

      // Compute dynamic 5-tier context budget and compress overflow into SessionDigest
      const existingDigestBlock = this.sessionDigests.buildDigestPromptBlock(scopedSessionKey);
      const preliminaryPacket = this.contextBudgeter.buildPacket({
        intent: decision.intent,
        userMessage: cleanMessage,
        systemPromptChars: 1_200,
        projectContext: request.projectContext,
        memoryContext: request.memoryContext,
        attachmentContexts: mergedAttachments,
        webSources: request.webSources,
        history: effectiveHistory,
        sessionDigestText: existingDigestBlock,
      });

      let digestPromptBlock = preliminaryPacket.sessionDigestText;
      if (preliminaryPacket.overflowHistory.length > 0) {
        this.sessionDigests.updateDigest(
          scopedSessionKey,
          preliminaryPacket.overflowHistory
        );
        digestPromptBlock = this.sessionDigests.buildDigestPromptBlock(scopedSessionKey);
      }

      const promptMessages = this.promptManager.buildMessages({
        history: preliminaryPacket.history,
        userMessage: cleanMessage,
        mode: request.mode,
        customSystemPrompt: request.systemPrompt,
        projectContext: preliminaryPacket.projectContext,
        memoryContext: preliminaryPacket.memoryContext,
        attachmentContexts: preliminaryPacket.attachmentContexts,
        webSources: preliminaryPacket.webSources,
        sessionDigest: digestPromptBlock,
      });

      session.messages.push(userMsg);
      this.trimSessionMessages(session);
      session.updatedAt = Date.now();

      let finalResult: { requestId: string; fullText: string } | null = null;
      let lastError: unknown = null;
      let fallbackAttempts = 0;

      for (let i = 0; i < orderedTargets.length; i += 1) {
        const target = orderedTargets[i];
        let emittedAnyDelta = false;
        const routeMeta = {
          ...decision,
          selectedProviderId: target.provider.id,
          selectedModelId: target.modelId,
          usedFallback: i > 0,
          fallbackAttempts,
        };

        callbacks.onRouteMeta?.(routeMeta);

        try {
          const stream = target.provider.generateStream({
            requestId,
            modelId: target.modelId,
            messages: promptMessages,
            temperature: request.temperature,
            maxTokens: request.maxTokens,
            signal: controller.signal,
          });

          const result = await this.streamHandler.consume(
            stream,
            controller.signal,
            {
              onStart: callbacks.onStart,
              onDelta: (delta) => {
                emittedAnyDelta = true;
                callbacks.onDelta?.(delta);
              },
              onDone: callbacks.onDone,
            }
          );

          this.modelManager.router.recordSuccess(target.provider.id);
          this.modelManager.router.recordRouteOutcome(routeMeta);
          finalResult = { requestId, fullText: result.fullText };
          break;
        } catch (attemptError) {
          lastError = attemptError;
          const payload = this.errorHandler.handle(attemptError);
          const canFallback =
            !emittedAnyDelta &&
            !controller.signal.aborted &&
            (payload.code === 'RATE_LIMITED' ||
              payload.code === 'PROVIDER_UNAVAILABLE' ||
              payload.code === 'TIMEOUT');

          if (canFallback) {
            this.modelManager.router.recordRetryableFailure(target.provider.id);
            fallbackAttempts += 1;
            if (i + 1 < orderedTargets.length) {
              continue;
            }
          }
          throw attemptError;
        }
      }

      if (!finalResult) {
        throw lastError ?? new DroeEngineError({
          code: 'MODEL_NOT_CONFIGURED',
          messageAr: 'لم يتم العثور على مزود متاح لتنفيذ الطلب.',
          messageEn: 'No available provider could execute the request.',
          retryable: false,
        });
      }

      if (finalResult.fullText.trim()) {
        const assistantMsg: EngineMessage = {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: finalResult.fullText,
          language: this.promptManager.detectLanguage(finalResult.fullText),
          createdAt: Date.now(),
        };
        session.messages.push(assistantMsg);
        this.trimSessionMessages(session);
        session.updatedAt = Date.now();
      }

      return finalResult;
    } catch (error) {
      const payload = this.errorHandler.handle(error);
      callbacks.onError?.(payload);
      throw new DroeEngineError(payload, error);
    } finally {
      clearTimeout(timeoutTimer);
      this.activeRequests.delete(requestId);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }
}
