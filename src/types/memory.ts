export type MemoryCategory = 'preference' | 'project_fact' | 'workflow' | 'general';

export interface LongTermMemoryEntry {
  id: string;
  userId: string;
  projectId: string | 'global';
  category: MemoryCategory;
  content: string;
  sourceConversationId?: string;
  approvedByUser: true;
  createdAt: number;
  updatedAt: number;
}

export interface PendingMemoryCandidate {
  id: string;
  userId: string;
  projectId: string | 'global';
  category: MemoryCategory;
  content: string;
  reason: string;
  sourceConversationId?: string;
  createdAt: number;
}

export interface MemoryActionResult {
  ok: boolean;
  errorMessage?: string;
}
