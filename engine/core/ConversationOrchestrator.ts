import crypto from 'node:crypto';
import type {
  ConversationSession,
  EngineChatRequest,
  EngineMessage,
  StreamCallbacks,
} from '../types.ts';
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
  private readonly promptManager: PromptManager;
  private readonly streamHandler: ResponseStreamHandler;
  private readonly errorHandler: ErrorHandler;
  private readonly requestTimeoutMs: number;
  private readonly maxSessions: number;
  private readonly maxMessagesPerSession: number;

  constructor(deps: {
    modelManager: ModelManager;
    contextManager: ContextManager;
    promptManager: PromptManager;
    streamHandler: ResponseStreamHandler;
    errorHandler: ErrorHandler;
    requestTimeoutMs?: number;
    maxSessions?: number;
    maxMessagesPerSession?: number;
  }) {
    this.modelManager = deps.modelManager;
    this.contextManager = deps.contextManager;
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

  public getSession(conversationId: string): ConversationSession | null {
    return this.sessions.get(conversationId.trim()) ?? null;
  }

  public deleteSession(conversationId: string): boolean {
    return this.sessions.delete(conversationId.trim());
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

  private trimSessionMessages(session: ConversationSession): void {
    if (session.messages.length > this.maxMessagesPerSession) {
      session.messages.splice(0, session.messages.length - this.maxMessagesPerSession);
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
      const session = this.getOrCreateSession(request.conversationId);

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
      const contextWindow = this.contextManager.selectContextWindow(effectiveHistory);

      const userMsg: EngineMessage = {
        id: crypto.randomUUID(),
        role: 'user',
        content: cleanMessage,
        language: this.promptManager.detectLanguage(cleanMessage),
        createdAt: Date.now(),
      };

      const { provider, modelId } = this.modelManager.resolveProviderAndModel({
        requestedProviderId: request.providerId,
        requestedModelId: request.modelId,
      });

      const promptMessages = this.promptManager.buildMessages({
        history: contextWindow,
        userMessage: cleanMessage,
        customSystemPrompt: request.systemPrompt,
      });

      session.messages.push(userMsg);
      this.trimSessionMessages(session);
      session.updatedAt = Date.now();

      const stream = provider.generateStream({
        requestId,
        modelId,
        messages: promptMessages,
        temperature: request.temperature,
        maxTokens: request.maxTokens,
        signal: controller.signal,
      });

      const result = await this.streamHandler.consume(
        stream,
        controller.signal,
        callbacks
      );

      if (result.fullText.trim()) {
        const assistantMsg: EngineMessage = {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: result.fullText,
          language: this.promptManager.detectLanguage(result.fullText),
          createdAt: Date.now(),
        };
        session.messages.push(assistantMsg);
        this.trimSessionMessages(session);
        session.updatedAt = Date.now();
      }

      return {
        requestId,
        fullText: result.fullText,
      };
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
