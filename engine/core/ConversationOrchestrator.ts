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

  constructor(deps: {
    modelManager: ModelManager;
    contextManager: ContextManager;
    promptManager: PromptManager;
    streamHandler: ResponseStreamHandler;
    errorHandler: ErrorHandler;
  }) {
    this.modelManager = deps.modelManager;
    this.contextManager = deps.contextManager;
    this.promptManager = deps.promptManager;
    this.streamHandler = deps.streamHandler;
    this.errorHandler = deps.errorHandler;
  }

  public getOrCreateSession(conversationId: string): ConversationSession {
    const cleanId = conversationId.trim() || crypto.randomUUID();
    const existing = this.sessions.get(cleanId);
    if (existing) {
      return existing;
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
    controller.abort();
    this.activeRequests.delete(requestId);
    return true;
  }

  public async runTurn(
    request: EngineChatRequest,
    callbacks: StreamCallbacks = {},
    externalSignal?: AbortSignal
  ): Promise<{ requestId: string; fullText: string }> {
    const requestId = crypto.randomUUID();
    const controller = new AbortController();

    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    this.activeRequests.set(requestId, controller);

    try {
      const cleanMessage = this.contextManager.validateUserInput(request.message);
      const session = this.getOrCreateSession(request.conversationId);
      const contextWindow = this.contextManager.selectContextWindow(session.messages);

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
      this.activeRequests.delete(requestId);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }
}
