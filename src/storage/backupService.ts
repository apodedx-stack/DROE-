import { APP_CONFIG } from '../config/appConfig';
import type { Conversation } from '../types/chat';
import type { ContinuityProject } from '../types/continuity';
import type { LongTermMemoryEntry } from '../types/memory';
import type { CreatorStudioItem } from '../types/studio';
import { parseStoredConversations } from './chatStorage';
import { parseContinuityPayload } from './continuityStorage';
import { normalizeMemoryEntries } from './memoryStorage';
import { normalizeStudioItems } from './studioStorage';

export interface DroeBackupEnvelope {
  app: 'DROE';
  schemaVersion: 1;
  exportedAt: string;
  data: {
    conversations: Conversation[];
    continuityProjects: ContinuityProject[];
    longTermMemories: LongTermMemoryEntry[];
    creatorStudioItems: CreatorStudioItem[];
  };
}

export interface BackupImportValidationResult {
  ok: boolean;
  errorMessage: string | null;
  envelope: DroeBackupEnvelope | null;
  summary: {
    conversationsCount: number;
    projectsCount: number;
    memoriesCount: number;
    studioCount: number;
  } | null;
}

export function buildDroeBackupEnvelope(input: {
  conversations: Conversation[];
  continuityProjects: ContinuityProject[];
  longTermMemories: LongTermMemoryEntry[];
  creatorStudioItems: CreatorStudioItem[];
}): DroeBackupEnvelope {
  return {
    app: 'DROE',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    data: {
      conversations: input.conversations,
      continuityProjects: input.continuityProjects,
      longTermMemories: input.longTermMemories,
      creatorStudioItems: input.creatorStudioItems,
    },
  };
}

export function validateDroeBackupJson(rawText: string): BackupImportValidationResult {
  if (!rawText || !rawText.trim()) {
    return {
      ok: false,
      errorMessage: 'ملف النسخة الاحتياطية فارغ.',
      envelope: null,
      summary: null,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      errorMessage: 'الملف ليس بصيغة JSON صالحة.',
      envelope: null,
      summary: null,
    };
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Array.isArray(parsed) ||
    (parsed as Record<string, unknown>).app !== APP_CONFIG.appName ||
    (parsed as Record<string, unknown>).schemaVersion !== 1 ||
    typeof (parsed as Record<string, unknown>).data !== 'object' ||
    (parsed as Record<string, unknown>).data === null
  ) {
    return {
      ok: false,
      errorMessage:
        'تنسيق النسخة الاحتياطية غير مدعوم أو لا يطابق هيكل DROE المعتمد.',
      envelope: null,
      summary: null,
    };
  }

  const dataObj = (parsed as Record<string, unknown>).data as Record<string, unknown>;

  if (
    !Array.isArray(dataObj.conversations) ||
    !Array.isArray(dataObj.continuityProjects)
  ) {
    return {
      ok: false,
      errorMessage:
        'النسخة الاحتياطية تفتقد سجلات المحادثات أو المشاريع بصيغة صحيحة.',
      envelope: null,
      summary: null,
    };
  }

  const parsedConversations = parseStoredConversations(
    JSON.stringify(dataObj.conversations)
  );
  const parsedProjects = parseContinuityPayload(
    JSON.stringify(dataObj.continuityProjects)
  );
  const parsedMemories = normalizeMemoryEntries(dataObj.longTermMemories ?? []);
  const parsedStudio = normalizeStudioItems(dataObj.creatorStudioItems ?? []);

  const envelope: DroeBackupEnvelope = {
    app: 'DROE',
    schemaVersion: 1,
    exportedAt:
      typeof (parsed as Record<string, unknown>).exportedAt === 'string'
        ? ((parsed as Record<string, unknown>).exportedAt as string)
        : new Date().toISOString(),
    data: {
      conversations: parsedConversations.conversations,
      continuityProjects: parsedProjects.projects,
      longTermMemories: parsedMemories,
      creatorStudioItems: parsedStudio,
    },
  };

  return {
    ok: true,
    errorMessage: null,
    envelope,
    summary: {
      conversationsCount: envelope.data.conversations.length,
      projectsCount: envelope.data.continuityProjects.length,
      memoriesCount: envelope.data.longTermMemories.length,
      studioCount: envelope.data.creatorStudioItems.length,
    },
  };
}
