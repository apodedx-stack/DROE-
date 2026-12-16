import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { UI_COPY } from '../constants/copy';
import type { AIEnginePort } from '../core/engine/AIEnginePort';
import { EngineClientError, HttpEngineAdapter } from '../core/engine/HttpEngineAdapter';
import {
  loadActiveConversationId,
  loadStoredConversations,
  saveActiveConversationId,
  saveStoredConversations,
} from '../storage/chatStorage';
import type { ChatMessage, Conversation } from '../types/chat';
import { detectTextDirection, formatMessageTime } from '../utils/textDirection';

const defaultHttpEngine = new HttpEngineAdapter();

function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function deriveTitle(firstMessage: string): string {
  const cleaned = firstMessage.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= 42) {
    return cleaned;
  }
  return `${cleaned.slice(0, 42)}…`;
}

function isAbortLikeError(error: unknown, signalAborted: boolean): boolean {
  if (signalAborted) {
    return true;
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return true;
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return true;
  }
  if (error instanceof EngineClientError && error.code === 'ABORTED') {
    return true;
  }
  return false;
}

function formatEngineErrorMessage(error: unknown): string {
  if (error instanceof EngineClientError && error.messageAr.trim()) {
    return error.messageAr.trim();
  }
  if (error instanceof Error) {
    const lower = error.message.toLowerCase();
    if (
      error.name === 'TypeError' ||
      lower.includes('failed to fetch') ||
      lower.includes('network') ||
      lower.includes('load failed')
    ) {
      return UI_COPY.engineConnectionError;
    }
    if (error.message.trim()) {
      return error.message.trim();
    }
  }
  return UI_COPY.engineConnectionError;
}

export function useConversations(engine: AIEnginePort = defaultHttpEngine) {
  const engineRef = useRef<AIEnginePort>(engine);
  useEffect(() => {
    engineRef.current = engine;
  }, [engine]);

  const [conversations, setConversations] = useState<Conversation[]>(() =>
    loadStoredConversations()
  );
  const [activeId, setActiveId] = useState<string | null>(() =>
    loadActiveConversationId()
  );
  const [input, setInput] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeGenerationIdRef = useRef<string | null>(null);

  useEffect(() => {
    saveStoredConversations(conversations);
  }, [conversations]);

  useEffect(() => {
    saveActiveConversationId(activeId);
  }, [activeId]);

  useEffect(() => {
    return () => {
      activeGenerationIdRef.current = null;
      abortControllerRef.current?.abort();
    };
  }, []);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeId) ?? null,
    [conversations, activeId]
  );

  const messages = activeConversation?.messages ?? [];

  const stopGeneration = useCallback(() => {
    activeGenerationIdRef.current = null;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsGenerating(false);
  }, []);

  const startNewChat = useCallback(() => {
    stopGeneration();
    setActiveId(null);
    setInput('');
  }, [stopGeneration]);

  const selectConversation = useCallback(
    (id: string) => {
      stopGeneration();
      setActiveId(id);
      setInput('');
    },
    [stopGeneration]
  );

  const deleteConversation = useCallback(
    (id: string) => {
      if (id === activeId) {
        stopGeneration();
        setActiveId(null);
      }
      setConversations((prev) => prev.filter((item) => item.id !== id));
    },
    [activeId, stopGeneration]
  );

  const sendMessage = useCallback(async () => {
    const trimmed = input.trim();
    if (!trimmed || isGenerating) {
      return;
    }

    const now = Date.now();
    const targetId = activeConversation?.id ?? createId();

    const userMessage: ChatMessage = {
      id: createId(),
      role: 'user',
      content: trimmed,
      direction: detectTextDirection(trimmed),
      timestamp: formatMessageTime(new Date(now)),
    };

    const existingMessages = activeConversation?.messages ?? [];
    const candidateHistory = existingMessages
      .filter((m) => !m.isError && m.content.trim().length > 0)
      .slice(-24);
    const engineHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    let historyChars = 0;
    for (let i = candidateHistory.length - 1; i >= 0; i -= 1) {
      const item = candidateHistory[i];
      const text = item.content.trim().slice(0, 8_000);
      if (historyChars + text.length > 22_000 && engineHistory.length > 0) {
        break;
      }
      historyChars += text.length;
      engineHistory.unshift({ role: item.role, content: text });
    }

    setConversations((prev) => {
      const exists = prev.some((c) => c.id === targetId);
      if (exists) {
        return prev.map((c) =>
          c.id === targetId
            ? { ...c, messages: [...c.messages, userMessage], updatedAt: now }
            : c
        );
      }
      const created: Conversation = {
        id: targetId,
        title: deriveTitle(trimmed),
        messages: [userMessage],
        createdAt: now,
        updatedAt: now,
      };
      return [created, ...prev];
    });

    setActiveId(targetId);
    setInput('');

    // Keep LocalPreviewEngine support when explicitly provided for UI-only preview
    if (!engineRef.current.isConnected) {
      return;
    }

    const generationId = createId();
    const assistantMessageId = createId();
    const controller = new AbortController();

    activeGenerationIdRef.current = generationId;
    abortControllerRef.current = controller;
    setIsGenerating(true);

    let streamedText = '';

    const upsertAssistantMessage = (
      text: string,
      options: { isError?: boolean; forceDirection?: 'rtl' | 'ltr' } = {}
    ) => {
      const updateTime = Date.now();
      const direction = options.forceDirection ?? detectTextDirection(text);
      const timestamp = formatMessageTime(new Date(updateTime));

      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== targetId) {
            return c;
          }
          const hasBubble = c.messages.some((m) => m.id === assistantMessageId);
          if (hasBubble) {
            return {
              ...c,
              messages: c.messages.map((m) =>
                m.id === assistantMessageId
                  ? {
                      ...m,
                      content: text,
                      direction,
                      isError: options.isError ?? m.isError,
                    }
                  : m
              ),
              updatedAt: updateTime,
            };
          }
          const createdBubble: ChatMessage = {
            id: assistantMessageId,
            role: 'assistant',
            content: text,
            direction,
            timestamp,
            isError: options.isError,
          };
          return {
            ...c,
            messages: [...c.messages, createdBubble],
            updatedAt: updateTime,
          };
        })
      );
    };

    try {
      const response = await engineRef.current.generateReply({
        conversationId: targetId,
        prompt: trimmed,
        history: engineHistory,
        signal: controller.signal,
        onDelta: (delta) => {
          if (
            controller.signal.aborted ||
            activeGenerationIdRef.current !== generationId ||
            !delta
          ) {
            return;
          }
          streamedText += delta;
          upsertAssistantMessage(streamedText);
        },
      });

      if (
        controller.signal.aborted ||
        activeGenerationIdRef.current !== generationId
      ) {
        return;
      }

      const finalText = response.content || streamedText;
      if (!finalText.trim()) {
        upsertAssistantMessage(UI_COPY.engineEmptyReplyError, {
          isError: true,
          forceDirection: 'rtl',
        });
        return;
      }

      upsertAssistantMessage(finalText);
    } catch (error) {
      if (isAbortLikeError(error, controller.signal.aborted)) {
        if (!streamedText.trim()) {
          upsertAssistantMessage(UI_COPY.generationStopped, {
            isError: true,
            forceDirection: 'rtl',
          });
        } else {
          upsertAssistantMessage(`${streamedText}\n\n${UI_COPY.generationStopped}`, {
            isError: true,
          });
        }
        return;
      }

      const errorText = formatEngineErrorMessage(error);
      const errorDirection = detectTextDirection(errorText);
      upsertAssistantMessage(errorText, {
        isError: true,
        forceDirection: errorDirection,
      });
    } finally {
      if (activeGenerationIdRef.current === generationId) {
        activeGenerationIdRef.current = null;
      }
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setIsGenerating(false);
    }
  }, [activeConversation, input, isGenerating]);

  return {
    conversations,
    activeConversationId: activeConversation?.id ?? null,
    messages,
    input,
    setInput,
    isGenerating,
    sendMessage,
    stopGeneration,
    startNewChat,
    selectConversation,
    deleteConversation,
  };
}
