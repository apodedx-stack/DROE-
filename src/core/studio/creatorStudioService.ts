import type {
  CreatorStudioItem,
  StudioContentFormat,
  StudioDraftStage,
} from '../../types/studio';

function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `studio_${crypto.randomUUID()}`;
  }
  return `studio_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function createCreatorStudioDraft(input: {
  title: string;
  format: StudioContentFormat;
  body?: string;
  projectId?: string;
}): CreatorStudioItem {
  const title = input.title.trim();
  if (!title || title.length < 2 || title.length > 160) {
    throw new Error('عنوان المسودة يجب أن يكون بين حرفين و160 حرفاً.');
  }
  const now = Date.now();
  return {
    id: createId(),
    title,
    format: input.format,
    stage: 'idea',
    body: (input.body ?? '').trim(),
    projectId: input.projectId?.trim() || undefined,
    autoPublishEnabled: false,
    createdAt: now,
    updatedAt: now,
  };
}

export function advanceCreatorStudioStage(
  item: CreatorStudioItem,
  stage: StudioDraftStage,
  bodyPatch?: string
): CreatorStudioItem {
  return {
    ...item,
    stage,
    body: bodyPatch !== undefined ? bodyPatch : item.body,
    autoPublishEnabled: false,
    updatedAt: Date.now(),
  };
}
