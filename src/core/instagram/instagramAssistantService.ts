import type {
  EngineMemoryContextInput,
  EngineProjectContextInput,
  MediaCapabilityStatusPayload,
} from '../engine/AIEnginePort';
import type { ConnectedInstagramAccount } from './instagramOAuthClient';

export type InstagramProjectStage =
  | 'idea_discussion'
  | 'spec_gathering'
  | 'scripting'
  | 'producing'
  | 'review'
  | 'schedule_pending_approval'
  | 'published'
  | 'manual_ready';

export interface InstagramVideoSpec {
  totalDurationSec?: number;
  partsCount?: number;
  partDurationSec?: number;
  style?: string;
  voiceAudioMusic?: string;
  language?: string;
  referenceSummary?: string;
  consistencyBible?: string;
}

export interface InstagramVideoPart {
  id: string;
  partNumber: number;
  title: string;
  script: string;
  visualPrompt: string;
  durationSec?: number;
  status: 'draft' | 'generating' | 'generated' | 'failed';
  videoUrl?: string;
  dataUrl?: string;
  mimeType?: string;
  providerLabel?: string;
  errorAr?: string;
  approved: boolean;
}

export interface InstagramPublishScheduleItem {
  id: string;
  partNumber: number;
  partTitle: string;
  scheduledIso: string;
  humanLabelAr: string;
  targetAccountId?: string;
  targetUsername?: string;
  caption: string;
  mediaUrl?: string;
  status: 'pending_approval' | 'approved_manual_ready' | 'publishing' | 'published' | 'failed';
  publishedMediaId?: string;
  errorAr?: string;
}

export interface InstagramReferenceAttachment {
  id: string;
  filename: string;
  kind: 'image' | 'video' | 'script' | 'file';
  mimeType: string;
  summary: string;
  sizeBytes: number;
}

export interface InstagramAssistantProject {
  id: string;
  title: string;
  contentType: 'reel' | 'series' | 'post' | 'story' | 'carousel';
  stage: InstagramProjectStage;
  ideaSummary: string;
  ideaApproved: boolean;
  caption: string;
  hashtags: string[];
  spec: InstagramVideoSpec;
  parts: InstagramVideoPart[];
  schedule: InstagramPublishScheduleItem[];
  references: InstagramReferenceAttachment[];
  updatedAt: number;
}

export interface InstagramChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  direction: 'rtl' | 'ltr';
  isError?: boolean;
  card?:
    | { kind: 'idea_approval'; title: string; summary: string }
    | { kind: 'video_plan' }
    | { kind: 'schedule_approval'; items: InstagramPublishScheduleItem[] };
}

export interface InstagramAssistantThread {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: InstagramChatMessage[];
  project: InstagramAssistantProject | null;
}

const ARABIC_ORDINALS: Array<{ regex: RegExp; num: number }> = [
  { regex: /(?:الجزء|الحلقة|الفيديو|المنشور|القطعة)?\s*(?:الأول|الاول|1|١)\b/u, num: 1 },
  { regex: /(?:الجزء|الحلقة|الفيديو|المنشور|القطعة)?\s*(?:الثاني|الثانى|2|٢)\b/u, num: 2 },
  { regex: /(?:الجزء|الحلقة|الفيديو|المنشور|القطعة)?\s*(?:الثالث|3|٣)\b/u, num: 3 },
  { regex: /(?:الجزء|الحلقة|الفيديو|المنشور|القطعة)?\s*(?:الرابع|4|٤)\b/u, num: 4 },
  { regex: /(?:الجزء|الحلقة|الفيديو|المنشور|القطعة)?\s*(?:الخامس|5|٥)\b/u, num: 5 },
  { regex: /(?:الجزء|الحلقة|الفيديو|المنشور|القطعة)?\s*(?:السادس|6|٦)\b/u, num: 6 },
  { regex: /(?:الجزء|الحلقة|الفيديو|المنشور|القطعة)?\s*(?:السابع|7|٧)\b/u, num: 7 },
  { regex: /(?:الجزء|الحلقة|الفيديو|المنشور|القطعة)?\s*(?:الثامن|8|٨)\b/u, num: 8 },
  { regex: /(?:الجزء|الحلقة|الفيديو|المنشور|القطعة)?\s*(?:التاسع|9|٩)\b/u, num: 9 },
  { regex: /(?:الجزء|الحلقة|الفيديو|المنشور|القطعة)?\s*(?:العاشر|10|١٠)\b/u, num: 10 },
];

const ARABIC_HOUR_WORDS: Record<string, number> = {
  الواحدة: 1,
  واحدة: 1,
  الثانية: 2,
  ثانية: 2,
  اثنتين: 2,
  الثالثة: 3,
  ثالثة: 3,
  الرابعة: 4,
  رابعة: 4,
  الخامسة: 5,
  خامسة: 5,
  السادسة: 6,
  سادسة: 6,
  السابعة: 7,
  سابعة: 7,
  الثامنة: 8,
  ثامنة: 8,
  التاسعة: 9,
  تاسعة: 9,
  العاشرة: 10,
  عاشرة: 10,
  'الحادية عشرة': 11,
  'الثانية عشرة': 12,
};

function normalizeDigits(text: string): string {
  const arabicIndic = '٠١٢٣٤٥٦٧٨٩';
  return text.replace(/[٠-٩]/g, (ch) => String(arabicIndic.indexOf(ch)));
}

function detectExplicitPartNumber(clause: string, fallbackNumber: number): number {
  const normalized = normalizeDigits(clause);
  const explicitMatch = normalized.match(/(?:الجزء|الحلقة|part|ep)\s*(\d{1,2})/i);
  if (explicitMatch?.[1]) {
    const n = Number.parseInt(explicitMatch[1], 10);
    if (Number.isFinite(n) && n >= 1) return n;
  }
  for (const item of ARABIC_ORDINALS) {
    if (
      /(?:الجزء|الحلقة|الفيديو|المنشور|القطعة)/.test(clause) &&
      item.regex.test(normalized)
    ) {
      return item.num;
    }
  }
  return fallbackNumber;
}

function parseTimeFromClause(
  clause: string,
  defaultHour: number,
  defaultMinute: number
): { hour: number; minute: number } {
  const normalized = normalizeDigits(clause);
  let hour: number | null = null;
  let minute = defaultMinute;

  const colonMatch = normalized.match(/\b(\d{1,2}):(\d{2})\b/);
  if (colonMatch?.[1] && colonMatch[2]) {
    hour = Number.parseInt(colonMatch[1], 10);
    minute = Number.parseInt(colonMatch[2], 10);
  } else {
    const digitHourMatch = normalized.match(/(?:الساعة|الساعه|at)\s*(\d{1,2})\b/i);
    if (digitHourMatch?.[1]) {
      hour = Number.parseInt(digitHourMatch[1], 10);
    } else {
      for (const [word, value] of Object.entries(ARABIC_HOUR_WORDS)) {
        if (normalized.includes(word)) {
          hour = value;
          break;
        }
      }
    }
  }

  if (hour === null || !Number.isFinite(hour)) {
    return { hour: defaultHour, minute: defaultMinute };
  }

  if (normalized.includes('ونصف')) minute = 30;
  else if (normalized.includes('وربع')) minute = 15;

  const isPm =
    /(?:مساءً|مساءا|مساء|بالليل|ليلاً|ليلا|ظهراً|ظهرا|عصراً|عصرا|pm)/i.test(normalized);
  const isAm = /(?:صباحاً|صباحا|صباح|فجراً|فجرا|am)/i.test(normalized);

  if (isPm && hour < 12) hour += 12;
  if (isAm && hour === 12) hour = 0;

  hour = Math.max(0, Math.min(23, hour));
  minute = Math.max(0, Math.min(59, minute));
  return { hour, minute };
}

function parseDayOffsetFromClause(clause: string): number | null {
  const normalized = normalizeDigits(clause).toLowerCase();
  if (/(?:اليوم|today)/i.test(normalized)) return 0;
  if (/(?:بعد\s*غد|بعد\s*بكرا|بعد\s*بكرة|day after tomorrow)/i.test(normalized)) return 2;
  if (/(?:غداً|غدا|بكرة|بكرا|tomorrow)/i.test(normalized)) return 1;
  if (/(?:بعد\s*يومين|in\s*2\s*days)/i.test(normalized)) return 2;
  if (/(?:بعد\s*أسبوع|بعد\s*اسبوع|in\s*a\s*week|next week)/i.test(normalized)) return 7;
  const daysMatch = normalized.match(/(?:بعد|in)\s*(\d{1,3})\s*(?:أيام|ايام|يوم|days?)/i);
  if (daysMatch?.[1]) {
    const n = Number.parseInt(daysMatch[1], 10);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

export function formatScheduleHumanAr(date: Date): string {
  try {
    return new Intl.DateTimeFormat('ar', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

export function isScheduleIntentText(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  return /(?:انشر|جدول|جدولة|موعد النشر|ميعاد النشر|وقت النشر|schedule|publish)/i.test(
    clean
  );
}

/**
 * Parses natural Arabic or English publishing schedules such as:
 * "انشر الجزء الأول غداً الساعة السادسة مساءً، والجزء الثاني بعد يومين"
 */
export function parseNaturalPublishSchedule(
  text: string,
  options?: {
    now?: Date;
    parts?: InstagramVideoPart[];
    account?: ConnectedInstagramAccount | null;
    defaultCaption?: string;
  }
): InstagramPublishScheduleItem[] {
  if (!isScheduleIntentText(text)) return [];
  const now = options?.now ? new Date(options.now.getTime()) : new Date();
  const clauses = text
    .split(/[،,;\n]+|\s+و(?=(?:الجزء|الحلقة|الفيديو|المنشور|part\b|ep\b))/iu)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);

  const results: InstagramPublishScheduleItem[] = [];
  let lastTime = { hour: 18, minute: 0 };
  let partCounter = 1;

  for (const clause of clauses) {
    const dayOffset = parseDayOffsetFromClause(clause);
    const hasExplicitDate = clause.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
    if (dayOffset === null && !hasExplicitDate) continue;

    const partNumber = detectExplicitPartNumber(clause, partCounter);
    partCounter = Math.max(partCounter + 1, partNumber + 1);
    const parsedTime = parseTimeFromClause(clause, lastTime.hour, lastTime.minute);
    lastTime = parsedTime;

    let targetDate: Date;
    if (hasExplicitDate?.[1]) {
      targetDate = new Date(`${hasExplicitDate[1]}T00:00:00`);
      targetDate.setHours(parsedTime.hour, parsedTime.minute, 0, 0);
    } else {
      targetDate = new Date(now.getTime());
      targetDate.setDate(targetDate.getDate() + (dayOffset ?? 1));
      targetDate.setHours(parsedTime.hour, parsedTime.minute, 0, 0);
    }

    const matchedPart = options?.parts?.find((p) => p.partNumber === partNumber);
    results.push({
      id: `sch_${Date.now()}_${partNumber}_${Math.random().toString(36).slice(2, 6)}`,
      partNumber,
      partTitle: matchedPart?.title || `الجزء ${partNumber}`,
      scheduledIso: targetDate.toISOString(),
      humanLabelAr: formatScheduleHumanAr(targetDate),
      ...(options?.account
        ? {
            targetAccountId: options.account.id,
            targetUsername: options.account.username,
          }
        : {}),
      caption: matchedPart?.script || options?.defaultCaption || '',
      mediaUrl: matchedPart?.videoUrl,
      status: 'pending_approval',
    });
  }

  return results;
}

export function createAssistantThread(title = 'محادثة إنستغرام جديدة'): InstagramAssistantThread {
  const now = Date.now();
  return {
    id: `ig_t_${now}_${Math.random().toString(36).slice(2, 7)}`,
    title,
    createdAt: now,
    updatedAt: now,
    messages: [],
    project: null,
  };
}

export function formatClockLabel(): string {
  try {
    return new Date().toLocaleTimeString('ar-EG', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
}

export function detectTextDirection(text: string): 'rtl' | 'ltr' {
  return /[\u0600-\u06FF]/.test(text) ? 'rtl' : 'ltr';
}

export function createEmptyProject(ideaTitle: string, ideaSummary = ''): InstagramAssistantProject {
  return {
    id: `ig_p_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    title: ideaTitle.trim() || 'مشروع محتوى إنستغرام',
    contentType: 'series',
    stage: 'idea_discussion',
    ideaSummary,
    ideaApproved: false,
    caption: '',
    hashtags: [],
    spec: {
      language: 'العربية',
    },
    parts: [],
    schedule: [],
    references: [],
    updatedAt: Date.now(),
  };
}

export function buildConsistencyBible(project: InstagramAssistantProject): string {
  const chunks: string[] = [];
  if (project.spec.style?.trim()) {
    chunks.push(`Style: ${project.spec.style.trim()}`);
  }
  if (project.spec.voiceAudioMusic?.trim()) {
    chunks.push(`Audio/Voice: ${project.spec.voiceAudioMusic.trim()}`);
  }
  if (project.spec.language?.trim()) {
    chunks.push(`Language: ${project.spec.language.trim()}`);
  }
  if (project.spec.referenceSummary?.trim()) {
    chunks.push(`Reference: ${project.spec.referenceSummary.trim()}`);
  }
  if (project.spec.consistencyBible?.trim()) {
    chunks.push(project.spec.consistencyBible.trim());
  }
  return chunks.join(' | ');
}

/**
 * Builds a bounded prompt (<= 580 chars to satisfy backend media endpoint 600-char max)
 * embedding cross-part visual/style/character consistency.
 */
export function buildPartVideoPrompt(
  project: InstagramAssistantProject,
  part: InstagramVideoPart
): string {
  const bible = buildConsistencyBible(project);
  const parts: string[] = [
    `Instagram Reel (${project.title}) - Part ${part.partNumber}${project.spec.partsCount ? `/${project.spec.partsCount}` : ''}: ${part.title}.`,
  ];
  if (part.durationSec || project.spec.partDurationSec) {
    parts.push(`Duration: ${part.durationSec ?? project.spec.partDurationSec}s.`);
  }
  if (bible) {
    parts.push(`Consistency: ${bible.slice(0, 180)}.`);
  }
  const sceneCore = (part.visualPrompt || part.script || '').replace(/\s+/g, ' ').trim();
  if (sceneCore) {
    parts.push(`Scene: ${sceneCore}`);
  }
  return parts.join(' ').slice(0, 580);
}

/**
 * Splits a multi-part script produced by the assistant into editable InstagramVideoPart items.
 */
export function parseScriptIntoParts(
  scriptText: string,
  expectedPartsCount?: number,
  partDurationSec?: number
): InstagramVideoPart[] {
  const cleaned = scriptText.trim();
  if (!cleaned) return [];

  const headingRegex = /(?:^|\n)\s*(?:#{1,3}\s*|\*{0,2})(?:الجزء|الحلقة|المشهد|Part|Episode)\s*(?:الأول|الاول|الثاني|الثالث|الرابع|الخامس|السادس|\d+|[٠-٩]+)[^\n]*/giu;
  const matches = [...cleaned.matchAll(headingRegex)];

  if (matches.length >= 2) {
    const built: InstagramVideoPart[] = [];
    for (let i = 0; i < matches.length; i += 1) {
      const start = matches[i]!.index ?? 0;
      const end = i + 1 < matches.length ? (matches[i + 1]!.index ?? cleaned.length) : cleaned.length;
      const block = cleaned.slice(start, end).trim();
      const lines = block.split('\n');
      const titleLine = (lines[0] || `الجزء ${i + 1}`).replace(/^[#*\s]+|[*:\s]+$/g, '').trim();
      const body = lines.slice(1).join('\n').trim() || block;
      built.push({
        id: `part_${Date.now()}_${i + 1}`,
        partNumber: i + 1,
        title: titleLine.slice(0, 100) || `الجزء ${i + 1}`,
        script: body,
        visualPrompt: body.slice(0, 260),
        durationSec: partDurationSec,
        status: 'draft',
        approved: false,
      });
    }
    return built;
  }

  const targetCount =
    expectedPartsCount && expectedPartsCount > 0 ? expectedPartsCount : 1;
  if (targetCount === 1) {
    return [
      {
        id: `part_${Date.now()}_1`,
        partNumber: 1,
        title: 'الجزء 1',
        script: cleaned,
        visualPrompt: cleaned.slice(0, 260),
        durationSec: partDurationSec,
        status: 'draft',
        approved: false,
      },
    ];
  }

  const paragraphs = cleaned
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const perPart = Math.max(1, Math.ceil(paragraphs.length / targetCount));
  const items: InstagramVideoPart[] = [];
  for (let i = 0; i < targetCount; i += 1) {
    const slice = paragraphs.slice(i * perPart, (i + 1) * perPart).join('\n\n').trim();
    if (!slice && i > 0) break;
    items.push({
      id: `part_${Date.now()}_${i + 1}`,
      partNumber: i + 1,
      title: `الجزء ${i + 1}`,
      script: slice || cleaned,
      visualPrompt: (slice || cleaned).slice(0, 260),
      durationSec: partDurationSec,
      status: 'draft',
      approved: false,
    });
  }
  return items;
}

export function buildInstagramEngineContext(params: {
  thread: InstagramAssistantThread;
  activeAccount: ConnectedInstagramAccount | null;
  videoCapability: MediaCapabilityStatusPayload | undefined;
}): {
  projectContext: EngineProjectContextInput;
  memoryContext: EngineMemoryContextInput[];
} {
  const { thread, activeAccount, videoCapability } = params;
  const project = thread.project;
  const stageLabel = project?.stage ?? 'idea_discussion';
  const accountSummary = activeAccount
    ? `Connected Instagram account: @${activeAccount.username} (${activeAccount.accountType}), publish permission: ${activeAccount.canPublish ? 'granted' : 'not granted'}.`
    : 'No Instagram account connected via OAuth yet. Do NOT pretend to read real audience metrics or publish directly.';
  const videoSummary = videoCapability?.configured
    ? `Video generation provider configured: ${videoCapability.providerLabel} (${videoCapability.modelId ?? 'active'}).`
    : 'Video generation provider NOT configured on server yet (DROE_MEDIA_VIDEO_ENDPOINT / DROE_MEDIA_VIDEO_MODEL). Never claim a video was rendered.';

  const projectContext: EngineProjectContextInput = {
    projectId: project?.id ?? thread.id,
    name: `مساعد إنستغرام المتخصص — ${project?.title ?? thread.title}`,
    mainGoal:
      'أنت مساعد محادثة ذكي ومخرج محتوى متخصص حصرياً في إدارة وصناعة محتوى إنستغرام (منشورات، قصص Stories، ريلز، سلاسل فيديو متعددة الأجزاء). تحاور المستخدم بشكل طبيعي باللغة العربية (أو لغته)، واقترح أفكاراً قابلة للتعديل، ولا تبدأ أبداً في إنتاج الفيديو قبل موافقته الصريحة على الفكرة. بعد الموافقة اجمع بشكل طبيعي: المدة الكلية، عدد الأجزاء، مدة كل جزء، أسلوب الفيديو، نوع الصوت/التعليق/الموسيقى، اللغة، والمرجع إن وجد. حافظ على اتساق الشخصية والمكان والأسلوب بين جميع الأجزاء. لا تدّعِ أبداً تنفيذ نشر أو توليد فيديو أو جلب إحصاءات إلا إذا كانت متاحة ومنفذة فعلياً.',
    lastDocumentedStage: stageLabel,
    nextStep: project?.ideaApproved
      ? project.parts.length > 0
        ? 'مراجعة الأجزاء والاتساق البصري أو تعديل السيناريو أو تأكيد جدول النشر.'
        : 'جمع مواصفات إنتاج الفيديو الناقصة ثم كتابة السيناريو المقسّم إلى أجزاء واضحة بعناوين (الجزء 1، الجزء 2...).'
      : 'مناقشة الفكرة وتعديلها حتى يوافق المستخدم صراحةً عليها.',
    decisions: [
      ...(project?.ideaApproved
        ? [
            {
              title: 'فكرة معتمدة',
              rationale: (project.ideaSummary || project.title).slice(0, 220),
            },
          ]
        : []),
      ...(project?.spec.style
        ? [{ title: 'الأسلوب البصري', rationale: project.spec.style.slice(0, 180) }]
        : []),
      ...(project?.spec.voiceAudioMusic
        ? [{ title: 'الصوت والموسيقى', rationale: project.spec.voiceAudioMusic.slice(0, 180) }]
        : []),
    ],
  };

  const memoryContext: EngineMemoryContextInput[] = [
    { id: 'ig_account_state', category: 'fact', content: accountSummary },
    { id: 'ig_video_provider', category: 'fact', content: videoSummary },
  ];

  if (project) {
    const specLine = [
      project.spec.totalDurationSec ? `المدة الكلية: ${project.spec.totalDurationSec} ثانية` : '',
      project.spec.partsCount ? `عدد الأجزاء: ${project.spec.partsCount}` : '',
      project.spec.partDurationSec ? `مدة كل جزء: ${project.spec.partDurationSec} ثانية` : '',
      project.spec.language ? `اللغة: ${project.spec.language}` : '',
      project.spec.referenceSummary ? `المرجع: ${project.spec.referenceSummary}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    if (specLine) {
      memoryContext.push({
        id: 'ig_video_spec',
        category: 'preference',
        content: `مواصفات الفيديو الحالية: ${specLine}`,
      });
    }
    const bible = buildConsistencyBible(project);
    if (bible) {
      memoryContext.push({
        id: 'ig_consistency',
        category: 'project_note',
        content: `دليل الاتساق بين الأجزاء: ${bible.slice(0, 300)}`,
      });
    }
  }

  return { projectContext, memoryContext };
}

export function buildIcsReminderContent(items: InstagramPublishScheduleItem[], projectTitle: string): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const toIcsDate = (iso: string) => {
    const d = new Date(iso);
    return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`;
  };
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//DROE//Instagram Assistant//AR',
    'CALSCALE:GREGORIAN',
  ];
  for (const item of items) {
    const start = new Date(item.scheduledIso);
    const end = new Date(start.getTime() + 15 * 60 * 1000);
    lines.push(
      'BEGIN:VEVENT',
      `UID:${item.id}@droe.local`,
      `DTSTAMP:${toIcsDate(new Date().toISOString())}`,
      `DTSTART:${toIcsDate(start.toISOString())}`,
      `DTEND:${toIcsDate(end.toISOString())}`,
      `SUMMARY:نشر إنستغرام: ${projectTitle} — ${item.partTitle}`.replace(/\n/g, ' '),
      `DESCRIPTION:${(item.caption || 'تذكير بالنشر اليدوي عبر إنستغرام').replace(/\n/g, '\\n').slice(0, 400)}`,
      'END:VEVENT'
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

export function buildProjectExportText(project: InstagramAssistantProject): string {
  const lines: string[] = [
    `مشروع إنستغرام: ${project.title}`,
    `الحالة: ${project.stage}`,
    '',
    '--- الفكرة ---',
    project.ideaSummary || '(غير محددة)',
    '',
    '--- مواصفات الفيديو ---',
    `المدة الكلية: ${project.spec.totalDurationSec ?? 'غير محدد'} ثانية`,
    `عدد الأجزاء: ${project.spec.partsCount ?? project.parts.length ?? 'غير محدد'}`,
    `مدة الجزء: ${project.spec.partDurationSec ?? 'غير محدد'} ثانية`,
    `الأسلوب: ${project.spec.style || 'غير محدد'}`,
    `الصوت / الموسيقى: ${project.spec.voiceAudioMusic || 'غير محدد'}`,
    `اللغة: ${project.spec.language || 'العربية'}`,
    `دليل الاتساق: ${project.spec.consistencyBible || 'غير محدد'}`,
  ];

  if (project.parts.length > 0) {
    lines.push('', '--- السيناريو والأجزاء ---');
    for (const part of project.parts) {
      lines.push(
        `\n[الجزء ${part.partNumber}] ${part.title}`,
        part.script,
        part.videoUrl ? `رابط الفيديو: ${part.videoUrl}` : 'حالة الفيديو: غير مُنتَج بعد'
      );
    }
  }

  if (project.schedule.length > 0) {
    lines.push('', '--- جدول النشر ---');
    for (const s of project.schedule) {
      lines.push(
        `- ${s.partTitle}: ${s.humanLabelAr} (${s.targetUsername ? `@${s.targetUsername}` : 'بدون حساب متصل'}) [${s.status}]`
      );
    }
  }

  return lines.join('\n');
}
