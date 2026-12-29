import { APP_CONFIG } from '../config/appConfig';
import type {
  InstagramAssistantProject,
  InstagramAssistantThread,
  InstagramChatMessage,
} from '../core/instagram/instagramAssistantService';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Strips any accidental sensitive keys before persisting locally.
 * Passwords and OAuth tokens are never allowed in localStorage.
 */
function sanitizeProject(raw: unknown): InstagramAssistantProject | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id.trim()) return null;
  const spec = isRecord(raw.spec) ? raw.spec : {};
  const parts = Array.isArray(raw.parts)
    ? raw.parts
        .filter(isRecord)
        .filter((p) => typeof p.id === 'string' && typeof p.partNumber === 'number')
        .map((p): InstagramAssistantProject['parts'][number] => ({
          id: String(p.id),
          partNumber: Number(p.partNumber),
          title: typeof p.title === 'string' ? p.title : `الجزء ${p.partNumber}`,
          script: typeof p.script === 'string' ? p.script : '',
          visualPrompt: typeof p.visualPrompt === 'string' ? p.visualPrompt : '',
          durationSec:
            typeof p.durationSec === 'number' && Number.isFinite(p.durationSec)
              ? p.durationSec
              : undefined,
          status:
            p.status === 'generating' ||
            p.status === 'generated' ||
            p.status === 'failed'
              ? p.status
              : 'draft',
          videoUrl: typeof p.videoUrl === 'string' ? p.videoUrl : undefined,
          dataUrl:
            typeof p.dataUrl === 'string' && p.dataUrl.length < 300_000
              ? p.dataUrl
              : undefined,
          mimeType: typeof p.mimeType === 'string' ? p.mimeType : undefined,
          providerLabel:
            typeof p.providerLabel === 'string' ? p.providerLabel : undefined,
          errorAr: typeof p.errorAr === 'string' ? p.errorAr : undefined,
          approved: Boolean(p.approved),
        }))
    : [];

  const schedule = Array.isArray(raw.schedule)
    ? raw.schedule
        .filter(isRecord)
        .filter((s) => typeof s.id === 'string' && typeof s.scheduledIso === 'string')
        .map((s): InstagramAssistantProject['schedule'][number] => ({
          id: String(s.id),
          partNumber: typeof s.partNumber === 'number' ? s.partNumber : 1,
          partTitle: typeof s.partTitle === 'string' ? s.partTitle : 'الجزء 1',
          scheduledIso: String(s.scheduledIso),
          humanLabelAr:
            typeof s.humanLabelAr === 'string' ? s.humanLabelAr : String(s.scheduledIso),
          targetAccountId:
            typeof s.targetAccountId === 'string' ? s.targetAccountId : undefined,
          targetUsername:
            typeof s.targetUsername === 'string' ? s.targetUsername : undefined,
          caption: typeof s.caption === 'string' ? s.caption : '',
          mediaUrl: typeof s.mediaUrl === 'string' ? s.mediaUrl : undefined,
          status:
            s.status === 'approved_manual_ready' ||
            s.status === 'publishing' ||
            s.status === 'published' ||
            s.status === 'failed'
              ? s.status
              : 'pending_approval',
          publishedMediaId:
            typeof s.publishedMediaId === 'string' ? s.publishedMediaId : undefined,
          errorAr: typeof s.errorAr === 'string' ? s.errorAr : undefined,
        }))
    : [];

  const references = Array.isArray(raw.references)
    ? raw.references
        .filter(isRecord)
        .filter((r) => typeof r.id === 'string' && typeof r.filename === 'string')
        .map((r): InstagramAssistantProject['references'][number] => ({
          id: String(r.id),
          filename: String(r.filename),
          kind:
            r.kind === 'image' || r.kind === 'video' || r.kind === 'script'
              ? r.kind
              : 'file',
          mimeType: typeof r.mimeType === 'string' ? r.mimeType : 'application/octet-stream',
          summary: typeof r.summary === 'string' ? r.summary : '',
          sizeBytes: typeof r.sizeBytes === 'number' ? r.sizeBytes : 0,
        }))
    : [];

  const allowedStages = new Set([
    'idea_discussion',
    'spec_gathering',
    'scripting',
    'producing',
    'review',
    'schedule_pending_approval',
    'published',
    'manual_ready',
  ]);
  const allowedContentTypes = new Set(['reel', 'series', 'post', 'story', 'carousel']);

  return {
    id: raw.id,
    title: typeof raw.title === 'string' ? raw.title : 'مشروع إنستغرام',
    contentType: allowedContentTypes.has(String(raw.contentType))
      ? (raw.contentType as InstagramAssistantProject['contentType'])
      : 'series',
    stage: allowedStages.has(String(raw.stage))
      ? (raw.stage as InstagramAssistantProject['stage'])
      : 'idea_discussion',
    ideaSummary: typeof raw.ideaSummary === 'string' ? raw.ideaSummary : '',
    ideaApproved: Boolean(raw.ideaApproved),
    caption: typeof raw.caption === 'string' ? raw.caption : '',
    hashtags: Array.isArray(raw.hashtags)
      ? raw.hashtags.filter((h): h is string => typeof h === 'string')
      : [],
    spec: {
      totalDurationSec:
        typeof spec.totalDurationSec === 'number' ? spec.totalDurationSec : undefined,
      partsCount: typeof spec.partsCount === 'number' ? spec.partsCount : undefined,
      partDurationSec:
        typeof spec.partDurationSec === 'number' ? spec.partDurationSec : undefined,
      style: typeof spec.style === 'string' ? spec.style : undefined,
      voiceAudioMusic:
        typeof spec.voiceAudioMusic === 'string' ? spec.voiceAudioMusic : undefined,
      language: typeof spec.language === 'string' ? spec.language : undefined,
      referenceSummary:
        typeof spec.referenceSummary === 'string' ? spec.referenceSummary : undefined,
      consistencyBible:
        typeof spec.consistencyBible === 'string' ? spec.consistencyBible : undefined,
    },
    parts,
    schedule,
    references,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
  };
}

function sanitizeMessage(raw: unknown): InstagramChatMessage | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null;
  const role = raw.role === 'user' || raw.role === 'assistant' ? raw.role : null;
  if (!role) return null;
  return {
    id: raw.id,
    role,
    content: typeof raw.content === 'string' ? raw.content : '',
    timestamp: typeof raw.timestamp === 'string' ? raw.timestamp : '',
    direction: raw.direction === 'ltr' ? 'ltr' : 'rtl',
    isError: Boolean(raw.isError),
    card: isRecord(raw.card)
      ? (raw.card as unknown as InstagramChatMessage['card'])
      : undefined,
  };
}

export function normalizeInstagramAssistantThreads(
  raw: unknown
): InstagramAssistantThread[] {
  if (!Array.isArray(raw)) return [];
  const out: InstagramAssistantThread[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || seen.has(entry.id)) continue;
    seen.add(entry.id);
    const messages = Array.isArray(entry.messages)
      ? entry.messages
          .map(sanitizeMessage)
          .filter((m): m is InstagramChatMessage => m !== null)
      : [];
    out.push({
      id: entry.id,
      title: typeof entry.title === 'string' && entry.title.trim() ? entry.title : 'محادثة إنستغرام',
      createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : Date.now(),
      updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : Date.now(),
      messages,
      project: sanitizeProject(entry.project),
    });
  }
  return out;
}

export function loadInstagramAssistantThreads(
  storage: Pick<Storage, 'getItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): InstagramAssistantThread[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(APP_CONFIG.storageKeys.instagramAssistant);
    if (!raw) return [];
    return normalizeInstagramAssistantThreads(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveInstagramAssistantThreads(
  threads: InstagramAssistantThread[],
  storage: Pick<Storage, 'setItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined
): { ok: boolean; errorMessage: string | null } {
  if (!storage) return { ok: false, errorMessage: 'التخزين المحلي غير متاح.' };
  try {
    const clean = normalizeInstagramAssistantThreads(threads);
    storage.setItem(APP_CONFIG.storageKeys.instagramAssistant, JSON.stringify(clean));
    return { ok: true, errorMessage: null };
  } catch {
    return {
      ok: false,
      errorMessage: 'تعذر حفظ سجل محادثات إنستغرام في التخزين المحلي.',
    };
  }
}
