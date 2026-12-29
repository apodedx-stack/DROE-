import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { UI_COPY } from '../constants/copy';
import { extractContinuityProposalsFromTurn } from '../core/continuity/continuityAnalyzer';
import type { StageProposalInput } from '../core/continuity/continuityService';
import type {
  AIEnginePort,
  EngineAttachmentContextInput,
  EngineMemoryContextInput,
  EngineProjectContextInput,
  EngineWebSourceInput,
} from '../core/engine/AIEnginePort';
import { EngineClientError, HttpEngineAdapter } from '../core/engine/HttpEngineAdapter';
import {
  loadActiveConversationId,
  loadActiveDeveloperConversationId,
  loadStoredConversationsWithReport,
  saveActiveConversationId,
  saveActiveDeveloperConversationId,
  saveStoredConversations,
} from '../storage/chatStorage';
import type { ChatMessage, Conversation, ConversationKind } from '../types/chat';
import type { ContinuityProject } from '../types/continuity';
import { detectTextDirection, formatMessageTime } from '../utils/textDirection';

const defaultHttpEngine = new HttpEngineAdapter();

export interface UseConversationsIntegrationOptions {
  userId?: string;
  activeScope?: ConversationKind;
  providerId?: string;
  modelId?: string;
  linkedProject?: ContinuityProject | null;
  developerProject?: ContinuityProject | null;
  getRelevantMemories?: (
    prompt: string,
    projectId?: string | null
  ) => EngineMemoryContextInput[];
  onQueueMemoryFromPrompt?: (
    prompt: string,
    context: { projectId?: string | 'global'; conversationId?: string }
  ) => void;
  onStageContinuityProposals?: (
    projectId: string,
    proposals: StageProposalInput[]
  ) => void;
  pendingAttachments?: EngineAttachmentContextInput[];
  pendingWebSources?: EngineWebSourceInput[];
  onClearPendingContextAfterSend?: () => void;
}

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
  if (signalAborted) return true;
  if (error instanceof DOMException && error.name === 'AbortError') return true;
  if (error instanceof Error && error.name === 'AbortError') return true;
  if (error instanceof EngineClientError && error.code === 'ABORTED') return true;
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

function toEngineProjectContext(
  project: ContinuityProject | null | undefined
): EngineProjectContextInput | undefined {
  if (!project) return undefined;
  return {
    projectId: project.id,
    name: project.name,
    mainGoal: project.mainGoal || undefined,
    lastDocumentedStage: project.lastDocumentedStage || undefined,
    nextStep: project.nextStep || undefined,
    decisions: project.decisions
      .filter((d) => d.status !== 'superseded')
      .slice(0, 6)
      .map((d) => ({ title: d.title, rationale: d.rationale })),
    openIssues: project.openIssues
      .filter((i) => i.status === 'open')
      .slice(0, 6)
      .map((i) => ({ title: i.title, severity: i.severity })),
  };
}

export function useConversations(
  engine: AIEnginePort = defaultHttpEngine,
  options: UseConversationsIntegrationOptions = {}
) {
  const engineRef = useRef<AIEnginePort>(engine);
  useEffect(() => {
    engineRef.current = engine;
  }, [engine]);

  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  const activeScope: ConversationKind =
    options.activeScope === 'developer' ? 'developer' : 'chat';

  const initialLoad = useMemo(() => loadStoredConversationsWithReport(), []);
  const [allConversations, setAllConversations] = useState<Conversation[]>(
    initialLoad.conversations
  );
  const [storageError, setStorageError] = useState<string | null>(
    initialLoad.errorMessage
  );
  const [activeRegularId, setActiveRegularId] = useState<string | null>(() =>
    loadActiveConversationId()
  );
  const [activeDeveloperId, setActiveDeveloperId] = useState<string | null>(() =>
    loadActiveDeveloperConversationId()
  );
  const [input, setInput] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeGenerationIdRef = useRef<string | null>(null);

  useEffect(() => {
    const saved = saveStoredConversations(allConversations);
    if (!saved.ok) {
      setStorageError(saved.errorMessage);
    } else if (storageError && storageError.includes('المحادثات')) {
      setStorageError(null);
    }
  }, [allConversations, storageError]);

  useEffect(() => {
    saveActiveConversationId(activeRegularId);
  }, [activeRegularId]);

  useEffect(() => {
    saveActiveDeveloperConversationId(activeDeveloperId);
  }, [activeDeveloperId]);

  useEffect(() => {
    return () => {
      activeGenerationIdRef.current = null;
      abortControllerRef.current?.abort();
    };
  }, []);

  const conversations = useMemo(
    () => allConversations.filter((c) => c.kind !== 'developer'),
    [allConversations]
  );

  const developerConversations = useMemo(
    () => allConversations.filter((c) => c.kind === 'developer'),
    [allConversations]
  );

  const activeRegularConversation = useMemo(
    () => conversations.find((c) => c.id === activeRegularId) ?? null,
    [conversations, activeRegularId]
  );

  const activeDeveloperConversation = useMemo(
    () => developerConversations.find((c) => c.id === activeDeveloperId) ?? null,
    [developerConversations, activeDeveloperId]
  );

  const activeConversation =
    activeScope === 'developer'
      ? activeDeveloperConversation
      : activeRegularConversation;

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
    setActiveRegularId(null);
    setInput('');
  }, [stopGeneration]);

  const startNewDeveloperChat = useCallback(() => {
    stopGeneration();
    setActiveDeveloperId(null);
    setInput('');
  }, [stopGeneration]);

  const selectConversation = useCallback(
    (id: string) => {
      stopGeneration();
      setActiveRegularId(id);
      setInput('');
    },
    [stopGeneration]
  );

  const selectDeveloperConversation = useCallback(
    (id: string) => {
      stopGeneration();
      setActiveDeveloperId(id);
      setInput('');
    },
    [stopGeneration]
  );

  const deleteConversation = useCallback(
    (id: string) => {
      if (id === activeRegularId || id === activeDeveloperId) {
        stopGeneration();
      }
      if (id === activeRegularId) {
        setActiveRegularId(null);
      }
      if (id === activeDeveloperId) {
        setActiveDeveloperId(null);
      }
      setAllConversations((prev) => prev.filter((item) => item.id !== id));
    },
    [activeRegularId, activeDeveloperId, stopGeneration]
  );

  const togglePinConversation = useCallback((id: string) => {
    setAllConversations((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        if (item.pinned) {
          const { pinned: _removed, ...rest } = item;
          return rest;
        }
        return { ...item, pinned: true };
      })
    );
  }, []);

  const replaceAllConversations = useCallback((nextConversations: Conversation[]) => {
    const saved = saveStoredConversations(nextConversations);
    if (!saved.ok) {
      setStorageError(saved.errorMessage);
      return false;
    }
    setStorageError(null);
    setAllConversations(nextConversations);
    setActiveRegularId(
      nextConversations.find((c) => c.kind !== 'developer')?.id ?? null
    );
    setActiveDeveloperId(
      nextConversations.find((c) => c.kind === 'developer')?.id ?? null
    );
    return true;
  }, []);

  const sendMessage = useCallback(async () => {
    const trimmed = input.trim();
    if (!trimmed || isGenerating) {
      return;
    }

    const currentOptions = optionsRef.current;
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
      .filter(
        (m) =>
          !m.isError &&
          m.content.trim().length > 0 &&
          m.content.trim() !== UI_COPY.generationStopped
      )
      .slice(-24);
    const engineHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    let historyChars = 0;
    const stopSuffix = `\n\n${UI_COPY.generationStopped}`;
    for (let i = candidateHistory.length - 1; i >= 0; i -= 1) {
      const item = candidateHistory[i];
      const rawText = item.content.trim();
      const cleaned =
        item.role === 'assistant' && rawText.endsWith(stopSuffix)
          ? rawText.slice(0, -stopSuffix.length).trim()
          : rawText;
      const text = cleaned.slice(0, 8_000);
      if (!text) continue;
      if (historyChars + text.length > 22_000 && engineHistory.length > 0) {
        break;
      }
      historyChars += text.length;
      engineHistory.unshift({ role: item.role, content: text });
    }

    const isDeveloperScope = currentOptions.activeScope === 'developer';
    const targetProjectSnapshot = isDeveloperScope
      ? currentOptions.developerProject ?? currentOptions.linkedProject
      : currentOptions.linkedProject;

    // Queue explicit memory request candidate without auto-saving
    currentOptions.onQueueMemoryFromPrompt?.(trimmed, {
      projectId: targetProjectSnapshot?.id ?? 'global',
      conversationId: targetId,
    });

    setAllConversations((prev) => {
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
        ...(isDeveloperScope ? { kind: 'developer' as const } : {}),
        ...(targetProjectSnapshot?.id ? { projectId: targetProjectSnapshot.id } : {}),
      };
      return [created, ...prev];
    });

    if (isDeveloperScope) {
      setActiveDeveloperId(targetId);
    } else {
      setActiveRegularId(targetId);
    }
    setInput('');

    if (!engineRef.current.isConnected) {
      return;
    }

    const generationId = createId();
    const assistantMessageId = createId();
    const controller = new AbortController();

    activeGenerationIdRef.current = generationId;
    abortControllerRef.current = controller;
    setIsGenerating(true);

    const linkedProjectSnapshot = targetProjectSnapshot;
    const projectContext = toEngineProjectContext(linkedProjectSnapshot);
    const memoryContext = currentOptions.getRelevantMemories?.(
      trimmed,
      linkedProjectSnapshot?.id ?? null
    );
    const attachmentContexts = currentOptions.pendingAttachments?.length
      ? currentOptions.pendingAttachments
      : undefined;
    const webSources = currentOptions.pendingWebSources?.length
      ? currentOptions.pendingWebSources
      : undefined;

    currentOptions.onClearPendingContextAfterSend?.();

    let streamedText = '';

    const upsertAssistantMessage = (
      text: string,
      opts: { isError?: boolean; forceDirection?: 'rtl' | 'ltr' } = {}
    ) => {
      const updateTime = Date.now();
      const direction = opts.forceDirection ?? detectTextDirection(text);
      const timestamp = formatMessageTime(new Date(updateTime));

      setAllConversations((prev) =>
        prev.map((c) => {
          if (c.id !== targetId) return c;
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
                      isError: opts.isError ?? m.isError,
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
            isError: opts.isError,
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
        userId: currentOptions.userId ?? 'local-user',
        prompt: trimmed,
        history: engineHistory,
        mode: isDeveloperScope ? 'developer' : 'default',
        providerId: currentOptions.providerId,
        modelId: currentOptions.modelId,
        projectContext,
        memoryContext,
        attachmentContexts,
        webSources,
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

      // Analyze turn for candidate Continuity updates (queued only in pendingProposals)
      if (linkedProjectSnapshot && currentOptions.onStageContinuityProposals) {
        const proposals = extractContinuityProposalsFromTurn({
          project: linkedProjectSnapshot,
          userPrompt: trimmed,
          assistantReply: finalText,
        });
        if (proposals.length > 0) {
          currentOptions.onStageContinuityProposals(linkedProjectSnapshot.id, proposals);
        }
      }
    } catch (error) {
      if (isAbortLikeError(error, controller.signal.aborted)) {
        if (!streamedText.trim()) {
          upsertAssistantMessage(UI_COPY.generationStopped, {
            isError: false,
            forceDirection: 'rtl',
          });
        } else {
          upsertAssistantMessage(`${streamedText}\n\n${UI_COPY.generationStopped}`, {
            isError: false,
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
    allConversations,
    conversations,
    developerConversations,
    activeConversationId: activeConversation?.id ?? null,
    activeRegularConversationId: activeRegularConversation?.id ?? null,
    activeDeveloperConversationId: activeDeveloperConversation?.id ?? null,
    messages,
    input,
    setInput,
    isGenerating,
    storageError,
    sendMessage,
    stopGeneration,
    startNewChat,
    startNewDeveloperChat,
    selectConversation,
    selectDeveloperConversation,
    deleteConversation,
    togglePinConversation,
    replaceAllConversations,
  };
}
