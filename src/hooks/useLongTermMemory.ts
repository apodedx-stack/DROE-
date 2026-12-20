import { useCallback, useMemo, useState } from 'react';
import {
  assertSafeMemoryContent,
  createApprovedMemoryEntry,
  createPendingMemoryCandidate,
  extractMemoryCandidateFromPrompt,
  retrieveRelevantMemories,
} from '../core/memory/memoryService';
import {
  loadLongTermMemories,
  loadPendingMemoryQueue,
  saveLongTermMemories,
  savePendingMemoryQueue,
} from '../storage/memoryStorage';
import type {
  LongTermMemoryEntry,
  MemoryActionResult,
  MemoryCategory,
  PendingMemoryCandidate,
} from '../types/memory';

export function useLongTermMemory(userId = 'local-user') {
  const [memories, setMemories] = useState<LongTermMemoryEntry[]>(() =>
    loadLongTermMemories()
  );
  const [pendingCandidates, setPendingCandidates] = useState<PendingMemoryCandidate[]>(() =>
    loadPendingMemoryQueue()
  );
  const [storageError, setStorageError] = useState<string | null>(null);

  const scopedMemories = useMemo(
    () => memories.filter((item) => item.userId === userId),
    [memories, userId]
  );

  const scopedPending = useMemo(
    () => pendingCandidates.filter((item) => item.userId === userId),
    [pendingCandidates, userId]
  );

  const addApprovedMemory = useCallback(
    (input: {
      content: string;
      category?: MemoryCategory;
      projectId?: string | 'global';
    }): MemoryActionResult => {
      try {
        const entry = createApprovedMemoryEntry({
          content: input.content,
          category: input.category,
          projectId: input.projectId ?? 'global',
          userId,
        });
        const next = [entry, ...memories];
        const saved = saveLongTermMemories(next);
        if (!saved.ok) {
          setStorageError(saved.errorMessage);
          return { ok: false, errorMessage: saved.errorMessage ?? 'فشل الحفظ المحلي.' };
        }
        setStorageError(null);
        setMemories(next);
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          errorMessage:
            error instanceof Error ? error.message : 'تعذر إضافة عنصر الذاكرة.',
        };
      }
    },
    [memories, userId]
  );

  const updateMemory = useCallback(
    (id: string, content: string, category?: MemoryCategory): MemoryActionResult => {
      try {
        const safeContent = assertSafeMemoryContent(content);
        const next = memories.map((entry) =>
          entry.id === id
            ? {
                ...entry,
                content: safeContent,
                category: category ?? entry.category,
                updatedAt: Date.now(),
              }
            : entry
        );
        const saved = saveLongTermMemories(next);
        if (!saved.ok) {
          setStorageError(saved.errorMessage);
          return { ok: false, errorMessage: saved.errorMessage ?? 'فشل الحفظ المحلي.' };
        }
        setStorageError(null);
        setMemories(next);
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          errorMessage: error instanceof Error ? error.message : 'تعذر تحديث الذاكرة.',
        };
      }
    },
    [memories]
  );

  const deleteMemory = useCallback(
    (id: string): MemoryActionResult => {
      const next = memories.filter((entry) => entry.id !== id);
      const saved = saveLongTermMemories(next);
      if (!saved.ok) {
        setStorageError(saved.errorMessage);
        return { ok: false, errorMessage: saved.errorMessage ?? 'فشل الحذف.' };
      }
      setStorageError(null);
      setMemories(next);
      return { ok: true };
    },
    [memories]
  );

  const queueMemoryCandidate = useCallback(
    (candidateInput: {
      content: string;
      reason: string;
      category?: MemoryCategory;
      projectId?: string | 'global';
      conversationId?: string;
    }) => {
      const cand = createPendingMemoryCandidate({
        ...candidateInput,
        userId,
        sourceConversationId: candidateInput.conversationId,
      });
      if (!cand) return;
      const duplicate =
        pendingCandidates.some(
          (item) => item.content.toLowerCase() === cand.content.toLowerCase()
        ) ||
        memories.some(
          (item) => item.content.toLowerCase() === cand.content.toLowerCase()
        );
      if (duplicate) return;

      const nextQueue = [cand, ...pendingCandidates].slice(0, 20);
      const saved = savePendingMemoryQueue(nextQueue);
      if (saved.ok) {
        setPendingCandidates(nextQueue);
      }
    },
    [memories, pendingCandidates, userId]
  );

  const queueFromPromptIfDetected = useCallback(
    (prompt: string, context: { projectId?: string | 'global'; conversationId?: string }) => {
      const candidate = extractMemoryCandidateFromPrompt(prompt, {
        userId,
        projectId: context.projectId ?? 'global',
        conversationId: context.conversationId,
      });
      if (!candidate) return;
      const duplicate =
        pendingCandidates.some(
          (item) => item.content.toLowerCase() === candidate.content.toLowerCase()
        ) ||
        memories.some(
          (item) => item.content.toLowerCase() === candidate.content.toLowerCase()
        );
      if (duplicate) return;
      const nextQueue = [candidate, ...pendingCandidates].slice(0, 20);
      const saved = savePendingMemoryQueue(nextQueue);
      if (saved.ok) {
        setPendingCandidates(nextQueue);
      }
    },
    [memories, pendingCandidates, userId]
  );

  const approveCandidate = useCallback(
    (candidateId: string): MemoryActionResult => {
      const target = pendingCandidates.find((c) => c.id === candidateId);
      if (!target) {
        return { ok: false, errorMessage: 'العنصر المقترح غير موجود.' };
      }
      try {
        const entry = createApprovedMemoryEntry({
          content: target.content,
          category: target.category,
          projectId: target.projectId,
          userId: target.userId,
          sourceConversationId: target.sourceConversationId,
        });
        const nextMemories = [entry, ...memories];
        const savedMemories = saveLongTermMemories(nextMemories);
        if (!savedMemories.ok) {
          setStorageError(savedMemories.errorMessage);
          return {
            ok: false,
            errorMessage: savedMemories.errorMessage ?? 'فشل حفظ الذاكرة.',
          };
        }
        const nextQueue = pendingCandidates.filter((c) => c.id !== candidateId);
        savePendingMemoryQueue(nextQueue);
        setStorageError(null);
        setMemories(nextMemories);
        setPendingCandidates(nextQueue);
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          errorMessage:
            error instanceof Error ? error.message : 'تعذر اعتماد عنصر الذاكرة.',
        };
      }
    },
    [memories, pendingCandidates]
  );

  const rejectCandidate = useCallback(
    (candidateId: string) => {
      const nextQueue = pendingCandidates.filter((c) => c.id !== candidateId);
      const saved = savePendingMemoryQueue(nextQueue);
      if (saved.ok) {
        setPendingCandidates(nextQueue);
      }
    },
    [pendingCandidates]
  );

  const getRelevantForChat = useCallback(
    (query: string, projectId?: string | null) =>
      retrieveRelevantMemories(memories, query, {
        userId,
        projectId: projectId ?? null,
        limit: 5,
      }),
    [memories, userId]
  );

  const replaceAllMemories = useCallback(
    (nextEntries: LongTermMemoryEntry[]): MemoryActionResult => {
      const saved = saveLongTermMemories(nextEntries);
      if (!saved.ok) {
        setStorageError(saved.errorMessage);
        return { ok: false, errorMessage: saved.errorMessage ?? 'فشل استيراد الذاكرة.' };
      }
      setStorageError(null);
      setMemories(nextEntries);
      return { ok: true };
    },
    []
  );

  return {
    memories: scopedMemories,
    allMemories: memories,
    pendingCandidates: scopedPending,
    storageError,
    addApprovedMemory,
    updateMemory,
    deleteMemory,
    queueMemoryCandidate,
    queueFromPromptIfDetected,
    approveCandidate,
    rejectCandidate,
    getRelevantForChat,
    replaceAllMemories,
  };
}
