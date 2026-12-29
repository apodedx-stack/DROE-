import crypto from 'node:crypto';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import type { EngineManager } from '../core/EngineManager.ts';
import type {
  ClipContinuityMode,
  MediaClip,
  ProductionProject,
  ProviderCapabilities,
  StoryBible,
  StoryCharacter,
  StoryLocation,
  VideoTransitionType,
} from './types.ts';

export interface SceneDraftInput {
  partNumber?: number;
  sceneNumber?: number;
  title?: string;
  visualDescription: string;
  narrationText?: string;
  subtitleText?: string;
  characterIds?: string[];
  locationId?: string;
  continuityNote?: string;
  desiredDurationSec?: number;
  transitionAfter?: VideoTransitionType;
}

export interface SegmentPlanResult {
  clips: MediaClip[];
  estimatedRawTotalSec: number;
  estimatedAssembledSec: number;
  clipLimitSec: number;
}

function clampDurationToProvider(
  rawSec: number,
  caps: Pick<
    ProviderCapabilities,
    'minClipDurationSec' | 'maxClipDurationSec' | 'durationStepSec'
  >
): number {
  const step = Math.max(1, Math.round(caps.durationStepSec || 1));
  const minSec = Math.max(1, Math.round(caps.minClipDurationSec || 2));
  const maxSec = Math.max(minSec, Math.round(caps.maxClipDurationSec || 10));
  const clamped = Math.max(minSec, Math.min(maxSec, rawSec));
  const stepped = Math.round(clamped / step) * step;
  return Math.max(minSec, Math.min(maxSec, stepped));
}

function selectInitialContinuityMode(
  index: number,
  caps: Pick<
    ProviderCapabilities,
    | 'supportsReferenceImages'
    | 'supportsStartFrame'
    | 'supportsEndFrame'
    | 'supportsVideoExtension'
  >
): ClipContinuityMode {
  if (index === 0) {
    return caps.supportsReferenceImages ? 'ref_images' : 'none';
  }
  if (caps.supportsVideoExtension) return 'extend';
  if (caps.supportsStartFrame) return 'start_frame';
  if (caps.supportsReferenceImages) return 'ref_images';
  return 'none';
}

function buildClipId(): string {
  return `clip_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

/**
 * Splits a free target final duration (e.g., 60s, 180s, 600s, dozens of scenes)
 * into provider-compatible clip segments accounting for transition overlaps.
 * Never imposes artificial maximum clip count or commercial duration quotas.
 */
export function segmentLongVideoPlan(input: {
  storyPrompt: string;
  targetDurationSec: number;
  providerCaps: ProviderCapabilities;
  transitionDurationSec: number;
  defaultTransition: VideoTransitionType;
  storyBible: StoryBible;
  existingScenes?: SceneDraftInput[];
}): SegmentPlanResult {
  const caps = input.providerCaps;
  const minSec = Math.max(1, Math.round(caps.minClipDurationSec || 2));
  const maxSec = Math.max(minSec, Math.round(caps.maxClipDurationSec || 10));
  const step = Math.max(1, Math.round(caps.durationStepSec || 1));
  const targetSec = Math.max(minSec, Math.round(input.targetDurationSec));
  const safeTransitionDur =
    input.defaultTransition === 'cut'
      ? 0
      : Math.max(0, Math.min(input.transitionDurationSec, minSec * 0.45));

  const now = Date.now();
  const baseScenes: SceneDraftInput[] =
    input.existingScenes && input.existingScenes.length > 0
      ? input.existingScenes
      : [];

  const clips: MediaClip[] = [];

  if (baseScenes.length > 0) {
    // Expand any scene longer than maxSec into multiple connected sub-clips
    let clipIdx = 0;
    for (let sIdx = 0; sIdx < baseScenes.length; sIdx++) {
      const scene = baseScenes[sIdx]!;
      const sceneDuration = Math.max(
        minSec,
        Math.round(scene.desiredDurationSec ?? maxSec)
      );
      const subCount = Math.max(1, Math.ceil(sceneDuration / maxSec));
      const perSub = sceneDuration / subCount;

      for (let part = 0; part < subCount; part++) {
        const remaining = sceneDuration - part * Math.floor(perSub);
        const rawDur = part === subCount - 1 ? remaining : Math.floor(perSub);
        const plannedDurationSec = clampDurationToProvider(rawDur, caps);
        const transitionAfter =
          part === subCount - 1
            ? scene.transitionAfter ?? input.defaultTransition
            : input.defaultTransition === 'cut'
              ? 'cut'
              : 'dissolve';

        const partLabel =
          subCount > 1 ? ` (جزء ${part + 1}/${subCount})` : '';
        const title = (scene.title?.trim() || `مشهد ${sIdx + 1}`) + partLabel;
        const visualDescription =
          subCount > 1
            ? `${scene.visualDescription.trim()} — متابعة بصرية متصلة للمشهد (${part + 1}/${subCount})`
            : scene.visualDescription.trim();
        const narrationText =
          part === 0 ? (scene.narrationText ?? '').trim() : '';
        const subtitleText =
          part === 0
            ? ((scene.subtitleText ?? scene.narrationText) ?? '').trim()
            : '';

        clips.push({
          id: buildClipId(),
          partNumber: scene.partNumber ?? Math.floor(sIdx / 4) + 1,
          sceneNumber: scene.sceneNumber ?? sIdx + 1,
          clipIndex: clipIdx,
          title,
          visualDescription,
          compiledPrompt: '',
          narrationText,
          subtitleText,
          characterIds: scene.characterIds ?? input.storyBible.characters.map((c) => c.id),
          locationId: scene.locationId ?? input.storyBible.locations[0]?.id,
          continuityNote:
            (scene.continuityNote ?? '').trim() ||
            (clipIdx > 0 ? 'الحفاظ على نفس الشخصيات والإضاءة والملابس وزاوية المشهد السابق' : 'لقطة افتتاحية تؤسس الهوية البصرية للمشروع'),
          plannedDurationSec,
          continuityMode: selectInitialContinuityMode(clipIdx, caps),
          transitionAfter,
          locked: false,
          status: 'planned',
          attempts: 0,
          updatedAt: now,
        });
        clipIdx += 1;
      }
    }
  } else {
    // Pure duration-driven segmentation compensating for xfade overlap
    const effectiveClipNet = Math.max(1, maxSec - safeTransitionDur);
    let count = Math.max(1, Math.ceil((targetSec - safeTransitionDur) / effectiveClipNet));

    // When target is close to exact boundary, ensure total assembled >= target - 0.5s
    const rawTotalNeeded = targetSec + Math.max(0, count - 1) * safeTransitionDur;
    let remaining = Math.round(rawTotalNeeded);
    const durations: number[] = [];

    // Distribute durations evenly while respecting min/max/step
    const avg = remaining / count;
    if (avg < minSec && count > 1) {
      count = Math.max(1, Math.floor(rawTotalNeeded / minSec));
      remaining = Math.round(targetSec + Math.max(0, count - 1) * safeTransitionDur);
    }

    for (let i = 0; i < count; i++) {
      const slotsLeft = count - i;
      const ideal = remaining / slotsLeft;
      let dur = clampDurationToProvider(ideal, {
        minClipDurationSec: minSec,
        maxClipDurationSec: maxSec,
        durationStepSec: step,
      });
      if (i === count - 1) {
        dur = clampDurationToProvider(remaining, {
          minClipDurationSec: minSec,
          maxClipDurationSec: maxSec,
          durationStepSec: step,
        });
      }
      durations.push(dur);
      remaining -= dur;
    }

    const baseDesc =
      input.storyPrompt.trim() ||
      input.storyBible.synopsis.trim() ||
      'لقطة سينمائية متصلة من القصة';

    const totalParts = Math.max(1, Math.ceil(durations.length / 4));
    for (let i = 0; i < durations.length; i++) {
      const partNumber = Math.floor(i / 4) + 1;
      const sceneNumber = i + 1;
      const phaseLabel =
        i === 0
          ? 'المشهد الافتتاحي'
          : i === durations.length - 1
            ? 'المشهد الختامي'
            : `متابعة القصة (${i + 1}/${durations.length})`;

      clips.push({
        id: buildClipId(),
        partNumber,
        sceneNumber,
        clipIndex: i,
        title:
          totalParts > 1
            ? `الفصل ${partNumber} · ${phaseLabel}`
            : phaseLabel,
        visualDescription: `${baseDesc} — ${phaseLabel} مع تطوّر طبيعي للحركة والكاميرا.`,
        compiledPrompt: '',
        narrationText: '',
        subtitleText: '',
        characterIds: input.storyBible.characters.map((c) => c.id),
        locationId: input.storyBible.locations[0]?.id,
        continuityNote:
          i === 0
            ? 'تأسيس المظهر الرئيسي للشخصيات والمكان ولوحة الألوان.'
            : 'الاستمرار المباشر من آخر إطار في المقطع السابق بنفس الإضاءة والملابس.',
        plannedDurationSec: durations[i]!,
        continuityMode: selectInitialContinuityMode(i, caps),
        transitionAfter:
          i === durations.length - 1 ? 'cut' : input.defaultTransition,
        locked: false,
        status: 'planned',
        attempts: 0,
        updatedAt: now,
      });
    }
  }

  const estimatedRawTotalSec = clips.reduce(
    (sum, c) => sum + c.plannedDurationSec,
    0
  );
  const overlapTotal =
    clips.length > 1
      ? clips
          .slice(0, -1)
          .reduce(
            (sum, c) => sum + (c.transitionAfter === 'cut' ? 0 : safeTransitionDur),
            0
          )
      : 0;
  const estimatedAssembledSec = Math.max(0, estimatedRawTotalSec - overlapTotal);

  return {
    clips,
    estimatedRawTotalSec: Math.round(estimatedRawTotalSec * 100) / 100,
    estimatedAssembledSec: Math.round(estimatedAssembledSec * 100) / 100,
    clipLimitSec: maxSec,
  };
}

/**
 * Compiles a rich continuity prompt embedding the Story Bible, active characters,
 * active location, cinematography, lighting, color palette, and scene details.
 * Preserves long descriptions (>600 chars) bounded cleanly by the provider's maxPromptChars.
 */
export function compileClipPrompt(
  project: Pick<ProductionProject, 'storyBible' | 'assembly'>,
  clip: MediaClip,
  maxPromptChars: number
): string {
  const bible = project.storyBible;
  const sections: string[] = [];

  sections.push(`Scene ${clip.sceneNumber} (${clip.title}): ${clip.visualDescription.trim()}`);

  if (clip.continuityNote.trim()) {
    sections.push(`Continuity: ${clip.continuityNote.trim()}`);
  }

  const activeCharacters: StoryCharacter[] =
    clip.characterIds.length > 0
      ? bible.characters.filter((c) => clip.characterIds.includes(c.id))
      : bible.characters;

  if (activeCharacters.length > 0) {
    const charLines = activeCharacters.map((c) => {
      const parts = [c.name];
      if (c.appearance) parts.push(`appearance: ${c.appearance}`);
      if (c.wardrobe) parts.push(`wardrobe: ${c.wardrobe}`);
      if (c.colorNotes) parts.push(`colors: ${c.colorNotes}`);
      return parts.join(', ');
    });
    sections.push(`Characters (keep exact identity & outfit): ${charLines.join(' | ')}`);
  }

  const activeLocation: StoryLocation | undefined = clip.locationId
    ? bible.locations.find((l) => l.id === clip.locationId)
    : bible.locations[0];

  if (activeLocation) {
    const locParts = [activeLocation.name];
    if (activeLocation.description) locParts.push(activeLocation.description);
    if (activeLocation.timeOfDay) locParts.push(`time: ${activeLocation.timeOfDay}`);
    if (activeLocation.lightingMood) locParts.push(`lighting: ${activeLocation.lightingMood}`);
    if (activeLocation.props) locParts.push(`props: ${activeLocation.props}`);
    sections.push(`Location: ${locParts.join(', ')}`);
  }

  const styleParts: string[] = [];
  if (bible.visualStyle.trim()) styleParts.push(`style: ${bible.visualStyle.trim()}`);
  if (bible.cinematography.trim()) styleParts.push(`camera: ${bible.cinematography.trim()}`);
  if (bible.lightingStyle.trim()) styleParts.push(`lighting: ${bible.lightingStyle.trim()}`);
  if (bible.colorPalette.trim()) styleParts.push(`palette: ${bible.colorPalette.trim()}`);
  if (styleParts.length > 0) {
    sections.push(`Cinematography: ${styleParts.join('; ')}`);
  }

  if (bible.synopsis.trim()) {
    sections.push(`Story context: ${bible.synopsis.trim()}`);
  }

  sections.push(
    `Framing: ${project.assembly.aspectRatio} vertical/social safe composition, smooth natural motion, no text overlays or watermarks.`
  );

  const full = sections.join('\n');
  const limit = Math.max(300, Math.round(maxPromptChars || 2500));
  if (full.length <= limit) return full;

  // Smart truncation that keeps the scene description + continuity + characters intact first
  const priorityHead = sections.slice(0, 3).join('\n');
  if (priorityHead.length >= limit - 10) {
    return priorityHead.slice(0, limit).trim();
  }
  const rest = sections.slice(3).join('\n');
  const remainingBudget = limit - priorityHead.length - 1;
  return `${priorityHead}\n${rest.slice(0, Math.max(0, remainingBudget))}`.trim();
}

/**
 * When a clip is edited or regenerated, downstream clips that depend on its tail
 * frame or extension chain are marked `stale` — NEVER deleted.
 */
export function markDownstreamClipsStale(
  project: ProductionProject,
  changedClipId: string
): { clips: MediaClip[]; staleCount: number } {
  const ordered = [...project.clips].sort((a, b) => a.clipIndex - b.clipIndex);
  const idx = ordered.findIndex((c) => c.id === changedClipId);
  if (idx === -1) {
    return { clips: project.clips, staleCount: 0 };
  }

  let staleCount = 0;
  const now = Date.now();
  const next = ordered.map((clip, i) => {
    if (i <= idx) return clip;
    const dependsOnPrevious =
      clip.continuityMode === 'start_frame' ||
      clip.continuityMode === 'start_end_frames' ||
      clip.continuityMode === 'extend';
    if (!dependsOnPrevious) return clip;
    if (clip.status === 'ready') {
      staleCount += 1;
      return {
        ...clip,
        status: 'stale' as const,
        errorAr:
          'تغيّر المقطع السابق؛ يُنصح بإعادة توليد هذا المقطع للحفاظ على الاستمرارية البصرية.',
        updatedAt: now,
      };
    }
    return clip;
  });

  return { clips: next, staleCount };
}

export function normalizeClipIndexes(clips: MediaClip[]): MediaClip[] {
  return clips.map((clip, index) => ({
    ...clip,
    clipIndex: index,
    sceneNumber: index + 1,
    partNumber: Math.max(1, clip.partNumber || Math.floor(index / 4) + 1),
  }));
}

function extractFirstJsonObject(raw: string): Record<string, unknown> | null {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]! : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Uses the real DROE text EngineManager to draft a structured Story Bible and
 * multi-scene breakdown for long videos. Throws honest error when no text provider is configured.
 */
export async function draftStoryBibleAndScenesWithAi(
  engineManager: EngineManager,
  input: {
    title: string;
    storyPrompt: string;
    targetDurationSec: number;
    aspectRatio: string;
    clipLimitSec: number;
    userId: string;
    mode: 'default' | 'developer';
  }
): Promise<{
  storyBible: Partial<StoryBible>;
  scenes: SceneDraftInput[];
  providerLabel: string;
}> {
  const idealSceneCount = Math.max(
    2,
    Math.ceil(input.targetDurationSec / Math.max(4, input.clipLimitSec))
  );

  const systemPrompt = [
    'أنت مخرج سينمائي وكاتب سيناريو محترف متخصص في إنتاج الفيديوهات الطويلة ومتعددة الأجزاء لإنستغرام.',
    'أجب بكائن JSON صالح فقط بدون أي نص خارجه.',
    'الهيكل المطلوب:',
    JSON.stringify({
      synopsis: 'ملخص القصة الكامل',
      visualStyle: 'أسلوب التصوير والمظهر العام',
      colorPalette: 'لوحة الألوان الدقيقة',
      cinematography: 'عدسات وحركة الكاميرا وتكوين اللقطات',
      lightingStyle: 'نوع الإضاءة والمزاج الضوئي',
      audioDirection: 'توجيه الصوت والتعليق',
      narrationLanguage: 'العربية',
      musicMood: 'مزاج الموسيقى الخلفية',
      timelineNotes: 'ملاحظات تسلسل الأحداث والاستمرارية بين المشاهد',
      characters: [
        {
          name: 'اسم الشخصية',
          role: 'دورها',
          appearance: 'ملامح دقيقة ثابتة',
          wardrobe: 'ملابس ثابتة',
          colorNotes: 'ألوان مميزة',
        },
      ],
      locations: [
        {
          name: 'اسم المكان',
          description: 'وصف البيئة',
          lightingMood: 'الإضاءة',
          props: 'عناصر ثابتة',
          timeOfDay: 'الوقت',
        },
      ],
      scenes: [
        {
          partNumber: 1,
          sceneNumber: 1,
          title: 'عنوان المشهد',
          visualDescription: 'وصف بصري دقيق قابل للتوليد بالفيديو بالإنجليزية أو العربية الواضحة',
          narrationText: 'نص التعليق الصوتي بالعربية',
          continuityNote: 'ملاحظة الربط بالمشهد السابق',
          desiredDurationSec: 8,
          transitionAfter: 'fade',
        },
      ],
    }),
  ].join('\n');

  const userPrompt = [
    `عنوان المشروع: ${input.title}`,
    `فكرة القصة: ${input.storyPrompt}`,
    `المدة الإجمالية المستهدفة: ${input.targetDurationSec} ثانية`,
    `نسبة العرض: ${input.aspectRatio}`,
    `الحد الأقصى لمقطع المزود الواحد: ${input.clipLimitSec} ثانية`,
    `أنشئ ما يقارب ${idealSceneCount} مشهداً متسلسلاً بحيث مجموع desiredDurationSec يغطي المدة المستهدفة كاملة، مع الحفاظ التام على هوية الشخصيات والملابس والأماكن في Story Bible.`,
  ].join('\n');

  const collected = await new Promise<{ fullText: string; providerId: string }>(
    (resolve, reject) => {
      let fullText = '';
      let providerId = 'DROE Engine';
      let settled = false;

      engineManager
        .streamChat(
          {
            conversationId: `story_bible_${Date.now()}`,
            mode: input.mode,
            userId: input.userId,
            message: userPrompt,
            systemPrompt,
            taskIntent: 'studio',
            temperature: 0.6,
            maxTokens: 4096,
          },
          {
            onStart: (meta) => {
              providerId = meta.providerId || providerId;
            },
            onDelta: (delta) => {
              fullText += delta;
            },
            onDone: (res) => {
              if (!settled) {
                settled = true;
                resolve({
                  fullText: res.fullText || fullText,
                  providerId: res.providerId || providerId,
                });
              }
            },
            onError: (err) => {
              if (!settled) {
                settled = true;
                reject(
                  new DroeEngineError({
                    code: err.code,
                    messageAr: err.messageAr,
                    messageEn: err.messageEn,
                    retryable: err.retryable,
                  })
                );
              }
            },
          }
        )
        .catch((err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
    }
  );

  const parsed = extractFirstJsonObject(collected.fullText);
  if (!parsed) {
    throw new DroeEngineError({
      code: 'PROVIDER_UNAVAILABLE',
      messageAr: 'أعاد نموذج النص استجابة غير قابلة للتحليل كـ Story Bible منظمة.',
      messageEn: 'Failed to parse Story Bible JSON from text engine.',
      retryable: true,
    });
  }

  const characters: StoryCharacter[] = Array.isArray(parsed.characters)
    ? parsed.characters
        .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
        .map((c, idx) => ({
          id: `char_${idx + 1}_${crypto.randomBytes(2).toString('hex')}`,
          name: String(c.name ?? `شخصية ${idx + 1}`).trim(),
          role: String(c.role ?? '').trim(),
          appearance: String(c.appearance ?? '').trim(),
          wardrobe: String(c.wardrobe ?? '').trim(),
          colorNotes: String(c.colorNotes ?? '').trim(),
          referenceAssetIds: [],
        }))
    : [];

  const locations: StoryLocation[] = Array.isArray(parsed.locations)
    ? parsed.locations
        .filter((l): l is Record<string, unknown> => Boolean(l && typeof l === 'object'))
        .map((l, idx) => ({
          id: `loc_${idx + 1}_${crypto.randomBytes(2).toString('hex')}`,
          name: String(l.name ?? `مكان ${idx + 1}`).trim(),
          description: String(l.description ?? '').trim(),
          lightingMood: String(l.lightingMood ?? '').trim(),
          props: String(l.props ?? '').trim(),
          timeOfDay: String(l.timeOfDay ?? '').trim(),
          referenceAssetIds: [],
        }))
    : [];

  const allowedTransitions = new Set<VideoTransitionType>([
    'cut',
    'fade',
    'dissolve',
    'fadewhite',
    'slideleft',
  ]);

  const scenes: SceneDraftInput[] = Array.isArray(parsed.scenes)
    ? parsed.scenes
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
        .map((s, idx) => {
          const rawTr = String(s.transitionAfter ?? 'fade') as VideoTransitionType;
          const dur = Number(s.desiredDurationSec);
          return {
            partNumber:
              Number.isFinite(Number(s.partNumber)) && Number(s.partNumber) >= 1
                ? Math.round(Number(s.partNumber))
                : Math.floor(idx / 4) + 1,
            sceneNumber: idx + 1,
            title: String(s.title ?? `مشهد ${idx + 1}`).trim(),
            visualDescription: String(s.visualDescription ?? input.storyPrompt).trim(),
            narrationText: String(s.narrationText ?? '').trim(),
            subtitleText: String(s.narrationText ?? '').trim(),
            continuityNote: String(s.continuityNote ?? '').trim(),
            desiredDurationSec:
              Number.isFinite(dur) && dur >= 2 ? Math.round(dur) : input.clipLimitSec,
            transitionAfter: allowedTransitions.has(rawTr) ? rawTr : 'fade',
            characterIds: characters.map((c) => c.id),
            locationId: locations[0]?.id,
          };
        })
    : [];

  const storyBible: Partial<StoryBible> = {
    synopsis: typeof parsed.synopsis === 'string' ? parsed.synopsis.trim() : input.storyPrompt,
    visualStyle: typeof parsed.visualStyle === 'string' ? parsed.visualStyle.trim() : '',
    colorPalette: typeof parsed.colorPalette === 'string' ? parsed.colorPalette.trim() : '',
    cinematography:
      typeof parsed.cinematography === 'string' ? parsed.cinematography.trim() : '',
    lightingStyle: typeof parsed.lightingStyle === 'string' ? parsed.lightingStyle.trim() : '',
    audioDirection:
      typeof parsed.audioDirection === 'string' ? parsed.audioDirection.trim() : '',
    narrationLanguage:
      typeof parsed.narrationLanguage === 'string'
        ? parsed.narrationLanguage.trim()
        : 'العربية',
    musicMood: typeof parsed.musicMood === 'string' ? parsed.musicMood.trim() : '',
    timelineNotes: typeof parsed.timelineNotes === 'string' ? parsed.timelineNotes.trim() : '',
    characters,
    locations,
  };

  return {
    storyBible,
    scenes,
    providerLabel: collected.providerId || 'DROE Engine',
  };
}
