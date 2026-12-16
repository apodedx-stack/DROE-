import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { UI_COPY } from '../constants/copy';
import type { AIEnginePort } from '../core/engine/AIEnginePort';
import { LocalPreviewEngine } from '../core/engine/LocalPreviewEngine';
import {
  loadActiveConversationId,
  loadStoredConversations,
  saveActiveConversationId,
  saveStoredConversations,
} from '../storage/chatStorage';
import type { ChatMessage, Conversation } from '../types/chat';
import { detectTextDirection, formatMessageTime } from '../utils/textDirection';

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

export function useConversations(engine: AIEnginePort = new LocalPreviewEngine()) {
  const engineRef = useRef<AIEnginePort>(engine);
  const [conversations, setConversations] = useState<Conversation[]>(() =>
    loadStoredConversations()
  );
  const [activeId, setActiveId] = useState<string | null>(() =>
    loadActiveConversationId()
  );
  const [input, setInput] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    saveStoredConversations(conversations);
  }, [conversations]);

  useEffect(() => {
    saveActiveConversationId(activeId);
  }, [activeId]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeId) ?? null,
    [conversations, activeId]
  );

  const messages = activeConversation?.messages ?? [];

  const stopGeneration = useCallback(() => {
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

    if (!engineRef.current.isConnected) {
      return;
    }

    setIsGenerating(true);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const response = await engineRef.current.generateReply({
        conversationId: targetId,
        prompt: trimmed,
        history: existingMessages.map((m) => ({
          role: m.role,
          content: m.content,
        })),
        signal: controller.signal,
      });

      if (!response.content.trim()) {
        return;
      }

      const replyTime = Date.now();
      const assistantMessage: ChatMessage = {
        id: createId(),
        role: 'assistant',
        content: response.content,
        direction: detectTextDirection(response.content),
        timestamp: formatMessageTime(new Date(replyTime)),
      };

      setConversations((prev) =>
        prev.map((c) =>
          c.id === targetId
            ? {
                ...c,
                messages: [...c.messages, assistantMessage],
                updatedAt: replyTime,
              }
            : c
        )
      );
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        const stopTime = Date.now();
        const stoppedMessage: ChatMessage = {
          id: createId(),
          role: 'assistant',
          content: UI_COPY.generationStopped,
          direction: 'rtl',
          timestamp: formatMessageTime(new Date(stopTime)),
        };
        setConversations((prev) =>
          prev.map((c) =>
            c.id === targetId
              ? {
                  ...c,
                  messages: [...c.messages, stoppedMessage],
                  updatedAt: stopTime,
                }
              : c
          )
        );
      }
    } finally {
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
