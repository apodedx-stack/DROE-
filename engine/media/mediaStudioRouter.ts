import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Request, Response } from 'express';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import type { EngineManager } from '../core/EngineManager.ts';
import { getSystemMediaRuntimeInfo, probeMediaFile } from './ffmpegAssembler.ts';
import {
  createNewProductionProject,
  type MediaProjectStore,
} from './mediaProjectStore.ts';
import type { ProductionOrchestrator } from './productionOrchestrator.ts';
import {
  compileClipPrompt,
  draftStoryBibleAndScenesWithAi,
  markDownstreamClipsStale,
  normalizeClipIndexes,
  segmentLongVideoPlan,
} from './storyPlanner.ts';
import {
  ASPECT_RATIO_PRESETS,
  type AssemblySettings,
  type MediaClip,
  type ProjectScopeMode,
  type ReferenceAsset,
  type StoryBible,
  type VideoAspectRatio,
  type VideoTransitionType,
} from './types.ts';
import type { VideoProviderRegistry } from './videoProviderRegistry.ts';

function readScope(req: Request): { userId: string; mode: ProjectScopeMode } {
  const modeHeader = String(req.headers['x-droe-mode'] ?? req.query.mode ?? 'default').trim();
  const mode: ProjectScopeMode = modeHeader === 'developer' ? 'developer' : 'default';
  const rawUserId = String(req.headers['x-droe-user-id'] ?? req.query.userId ?? 'local-user').trim();
  const userId = /^[a-zA-Z0-9._-]{1,80}$/.test(rawUserId) ? rawUserId : 'local-user';
  return { userId, mode };
}

function sendError(res: Response, err: unknown): void {
  if (err instanceof DroeEngineError) {
    const status =
      err.code === 'INVALID_INPUT'
        ? 400
        : err.code === 'MODEL_NOT_CONFIGURED'
          ? 422
          : err.code === 'RATE_LIMITED'
            ? 429
            : 502;
    res.status(status).json({
      error: {
        code: err.code,
        messageAr: err.messageAr,
        messageEn: err.messageEn,
        retryable: err.retryable,
      },
    });
    return;
  }
  const msg = err instanceof Error ? err.message : 'Internal error';
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      messageAr: msg,
      messageEn: msg,
      retryable: false,
    },
  });
}

function parseDataUrl(raw: string): { mimeType: string; buffer: Buffer } | null {
  const match = /^data:([^;]+);base64,(.+)$/s.exec(raw.trim());
  if (!match) return null;
  const mimeType = match[1]!.trim().toLowerCase();
  const buffer = Buffer.from(match[2]!, 'base64');
  if (buffer.length === 0) return null;
  return { mimeType, buffer };
}

function mimeToExt(mime: string): string {
  if (mime.includes('png')) return 'png';
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('wav')) return 'wav';
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'mp3';
  if (mime.includes('ogg')) return 'ogg';
  if (mime.includes('m4a') || mime.includes('aac')) return 'm4a';
  if (mime.includes('mp4')) return 'mp4';
  if (mime.includes('webm')) return 'webm';
  return 'bin';
}

function contentTypeFromExt(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.mp4':
      return 'video/mp4';
    case '.webm':
      return 'video/webm';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.wav':
      return 'audio/wav';
    case '.mp3':
      return 'audio/mpeg';
    case '.ogg':
      return 'audio/ogg';
    case '.m4a':
      return 'audio/mp4';
    case '.srt':
      return 'text/plain; charset=utf-8';
    case '.ass':
      return 'text/plain; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

export function createMediaStudioRouter(deps: {
  store: MediaProjectStore;
  registry: VideoProviderRegistry;
  orchestrator: ProductionOrchestrator;
  engineManager: EngineManager;
  dataDir: string;
}) {
  const router = express.Router();
  router.use(express.json({ limit: '25mb' }));

  const { store, registry, orchestrator, engineManager, dataDir } = deps;

  // Providers, companion capabilities, presets & real FFmpeg/ffprobe runtime status
  router.get('/providers', async (_req, res) => {
    try {
      const runtime = await getSystemMediaRuntimeInfo(dataDir);
      res.json({
        videoProviders: registry.listCapabilities(),
        companionCapabilities: registry.listCompanionCapabilities(),
        aspectPresets: ASPECT_RATIO_PRESETS,
        runtime,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  // List projects (scoped by userId + mode)
  router.get('/projects', (req, res) => {
    try {
      const scope = readScope(req);
      const projects = store.listProjects(scope);
      res.json({ projects });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Create project
  router.post('/projects', (req, res) => {
    try {
      const scope = readScope(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      if (!title) {
        res.status(400).json({
          error: {
            code: 'INVALID_INPUT',
            messageAr: 'أدخل عنواناً للمشروع.',
            messageEn: 'Project title is required.',
            retryable: false,
          },
        });
        return;
      }

      const rawAspect = String(body.aspectRatio ?? '9:16') as VideoAspectRatio;
      const aspectRatio: VideoAspectRatio =
        rawAspect in ASPECT_RATIO_PRESETS ? rawAspect : '9:16';
      const resolutionTier = body.resolutionTier === '720p' ? '720p' : '1080p';
      const targetDurationSec = Number(body.targetDurationSec);

      const project = createNewProductionProject({
        title,
        storyPrompt: typeof body.storyPrompt === 'string' ? body.storyPrompt : '',
        targetDurationSec: Number.isFinite(targetDurationSec) ? targetDurationSec : 60,
        providerId: typeof body.providerId === 'string' ? body.providerId : 'auto',
        userId: scope.userId,
        mode: scope.mode,
        assembly: { aspectRatio, resolutionTier },
      });

      const saved = store.saveProject(project);
      res.status(201).json({ project: saved });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Get single project
  router.get('/projects/:id', (req, res) => {
    try {
      const scope = readScope(req);
      const project = store.getProject(String(req.params.id), scope);
      if (!project) {
        res.status(404).json({
          error: {
            code: 'INVALID_INPUT',
            messageAr: 'المشروع غير موجود.',
            messageEn: 'Project not found.',
            retryable: false,
          },
        });
        return;
      }
      res.json({ project });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Patch project metadata & assembly settings
  router.patch('/projects/:id', (req, res) => {
    try {
      const scope = readScope(req);
      const project = store.getProject(String(req.params.id), scope);
      if (!project) {
        res.status(404).json({
          error: { code: 'INVALID_INPUT', messageAr: 'المشروع غير موجود.', messageEn: 'Not found', retryable: false },
        });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const nextAssembly: AssemblySettings =
        body.assembly && typeof body.assembly === 'object'
          ? { ...project.assembly, ...(body.assembly as Partial<AssemblySettings>) }
          : project.assembly;

      const updated = store.saveProject({
        ...project,
        title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : project.title,
        storyPrompt: typeof body.storyPrompt === 'string' ? body.storyPrompt : project.storyPrompt,
        targetDurationSec:
          typeof body.targetDurationSec === 'number' &&
          Number.isFinite(body.targetDurationSec) &&
          body.targetDurationSec >= 3
            ? Math.round(body.targetDurationSec)
            : project.targetDurationSec,
        providerId:
          typeof body.providerId === 'string' && body.providerId.trim()
            ? body.providerId.trim()
            : project.providerId,
        assembly: nextAssembly,
      });
      res.json({ project: updated });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Delete project
  router.delete('/projects/:id', (req, res) => {
    try {
      const scope = readScope(req);
      const id = String(req.params.id);
      orchestrator.cancel(id, scope);
      const ok = store.deleteProject(id, scope);
      if (!ok) {
        res.status(404).json({
          error: { code: 'INVALID_INPUT', messageAr: 'المشروع غير موجود.', messageEn: 'Not found', retryable: false },
        });
        return;
      }
      res.json({ deleted: true });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Save Story Bible
  router.put('/projects/:id/story-bible', (req, res) => {
    try {
      const scope = readScope(req);
      const project = store.getProject(String(req.params.id), scope);
      if (!project) {
        res.status(404).json({ error: { code: 'INVALID_INPUT', messageAr: 'المشروع غير موجود.', messageEn: 'Not found', retryable: false } });
        return;
      }
      const incoming = (req.body ?? {}) as Partial<StoryBible>;
      const nextBible: StoryBible = {
        ...project.storyBible,
        ...incoming,
        characters: Array.isArray(incoming.characters)
          ? incoming.characters
          : project.storyBible.characters,
        locations: Array.isArray(incoming.locations)
          ? incoming.locations
          : project.storyBible.locations,
        globalReferenceAssetIds: Array.isArray(incoming.globalReferenceAssetIds)
          ? incoming.globalReferenceAssetIds
          : project.storyBible.globalReferenceAssetIds,
        updatedAt: Date.now(),
      };
      const caps = registry.getCapabilitiesFor(project.providerId);
      const recompiled = project.clips.map((c) => ({
        ...c,
        compiledPrompt: compileClipPrompt(
          { storyBible: nextBible, assembly: project.assembly },
          c,
          caps?.maxPromptChars ?? 2500
        ),
      }));
      const saved = store.saveProject({
        ...project,
        storyBible: nextBible,
        clips: recompiled,
      });
      res.json({ project: saved });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Draft Story Bible & multi-scene script using real DROE text engine
  router.post('/projects/:id/story-bible/generate', async (req, res) => {
    try {
      const scope = readScope(req);
      const project = store.getProject(String(req.params.id), scope);
      if (!project) {
        res.status(404).json({ error: { code: 'INVALID_INPUT', messageAr: 'المشروع غير موجود.', messageEn: 'Not found', retryable: false } });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const storyPrompt =
        (typeof body.storyPrompt === 'string' && body.storyPrompt.trim()) ||
        project.storyPrompt.trim();
      if (!storyPrompt) {
        res.status(400).json({
          error: {
            code: 'INVALID_INPUT',
            messageAr: 'اكتب فكرة القصة أو الوصف العام للمشروع أولاً.',
            messageEn: 'Story prompt is required.',
            retryable: false,
          },
        });
        return;
      }

      const caps = registry.getCapabilitiesFor(project.providerId) ?? registry.listCapabilities()[0]!;
      const draft = await draftStoryBibleAndScenesWithAi(engineManager, {
        title: project.title,
        storyPrompt,
        targetDurationSec: project.targetDurationSec,
        aspectRatio: project.assembly.aspectRatio,
        clipLimitSec: caps.maxClipDurationSec,
        userId: scope.userId,
        mode: scope.mode,
      });

      const nextBible: StoryBible = {
        ...project.storyBible,
        ...draft.storyBible,
        characters: draft.storyBible.characters ?? project.storyBible.characters,
        locations: draft.storyBible.locations ?? project.storyBible.locations,
        updatedAt: Date.now(),
      };

      const plan = segmentLongVideoPlan({
        storyPrompt,
        targetDurationSec: project.targetDurationSec,
        providerCaps: caps,
        transitionDurationSec: project.assembly.transitionDurationSec,
        defaultTransition: project.assembly.defaultTransition,
        storyBible: nextBible,
        existingScenes: draft.scenes,
      });

      const compiled = plan.clips.map((c) => ({
        ...c,
        compiledPrompt: compileClipPrompt(
          { storyBible: nextBible, assembly: project.assembly },
          c,
          caps.maxPromptChars
        ),
      }));

      const saved = store.saveProject({
        ...project,
        storyPrompt,
        storyBible: nextBible,
        clips: compiled,
        status: 'draft',
      });
      res.json({
        project: saved,
        providerLabel: draft.providerLabel,
        planSummary: {
          clipCount: compiled.length,
          estimatedRawTotalSec: plan.estimatedRawTotalSec,
          estimatedAssembledSec: plan.estimatedAssembledSec,
          clipLimitSec: plan.clipLimitSec,
        },
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Auto-segment target duration into provider-compatible clips
  router.post('/projects/:id/plan', (req, res) => {
    try {
      const scope = readScope(req);
      const project = store.getProject(String(req.params.id), scope);
      if (!project) {
        res.status(404).json({ error: { code: 'INVALID_INPUT', messageAr: 'المشروع غير موجود.', messageEn: 'Not found', retryable: false } });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const targetDurationSec =
        typeof body.targetDurationSec === 'number' && body.targetDurationSec >= 3
          ? Math.round(body.targetDurationSec)
          : project.targetDurationSec;
      const caps =
        registry.getCapabilitiesFor(
          typeof body.providerId === 'string' ? body.providerId : project.providerId
        ) ?? registry.listCapabilities()[0]!;

      const plan = segmentLongVideoPlan({
        storyPrompt:
          typeof body.storyPrompt === 'string' && body.storyPrompt.trim()
            ? body.storyPrompt.trim()
            : project.storyPrompt,
        targetDurationSec,
        providerCaps: caps,
        transitionDurationSec: project.assembly.transitionDurationSec,
        defaultTransition: project.assembly.defaultTransition,
        storyBible: project.storyBible,
      });

      const compiled = plan.clips.map((c) => ({
        ...c,
        compiledPrompt: compileClipPrompt(project, c, caps.maxPromptChars),
      }));

      const saved = store.saveProject({
        ...project,
        targetDurationSec,
        clips: compiled,
        status: 'draft',
      });
      res.json({
        project: saved,
        planSummary: {
          clipCount: compiled.length,
          estimatedRawTotalSec: plan.estimatedRawTotalSec,
          estimatedAssembledSec: plan.estimatedAssembledSec,
          clipLimitSec: plan.clipLimitSec,
        },
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Upload reference image / music / narration audio via base64 dataUrl
  router.post('/projects/:id/references', async (req, res) => {
    try {
      const scope = readScope(req);
      const project = store.getProject(String(req.params.id), scope);
      if (!project) {
        res.status(404).json({ error: { code: 'INVALID_INPUT', messageAr: 'المشروع غير موجود.', messageEn: 'Not found', retryable: false } });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const kind = String(body.kind ?? 'style') as ReferenceAsset['kind'];
      const label = typeof body.label === 'string' ? body.label.trim() : 'مرجع';
      const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
      const targetId = typeof body.targetId === 'string' ? body.targetId.trim() : undefined;
      const parsed = parseDataUrl(dataUrl);
      if (!parsed) {
        res.status(400).json({
          error: { code: 'INVALID_INPUT', messageAr: 'صيغة الملف المرفوع غير صالحة.', messageEn: 'Invalid dataUrl.', retryable: false },
        });
        return;
      }

      const refId = `ref_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      const subdir = kind === 'music' || kind === 'narration' ? 'audio' : 'refs';
      const relPath = `${subdir}/${refId}.${mimeToExt(parsed.mimeType)}`;
      const savedFile = store.writeBinaryFile(project.id, relPath, parsed.buffer);

      const asset: ReferenceAsset = {
        id: refId,
        kind,
        label,
        mimeType: parsed.mimeType,
        relPath: savedFile.relPath,
        sizeBytes: savedFile.sizeBytes,
        createdAt: Date.now(),
      };

      const nextBible = { ...project.storyBible };
      let nextClips = project.clips;
      let nextAssembly = project.assembly;

      if (kind === 'character' && targetId) {
        nextBible.characters = nextBible.characters.map((ch) =>
          ch.id === targetId ? { ...ch, referenceAssetIds: [...ch.referenceAssetIds, refId] } : ch
        );
      } else if (kind === 'location' && targetId) {
        nextBible.locations = nextBible.locations.map((loc) =>
          loc.id === targetId ? { ...loc, referenceAssetIds: [...loc.referenceAssetIds, refId] } : loc
        );
      } else if (kind === 'narration' && targetId) {
        const probe = await probeMediaFile(savedFile.absPath);
        nextClips = project.clips.map((c) =>
          c.id === targetId
            ? {
                ...c,
                narrationAudioRelPath: savedFile.relPath,
                narrationDurationSec: probe.ok ? probe.durationSec : undefined,
                updatedAt: Date.now(),
              }
            : c
        );
      } else if (kind === 'music') {
        nextAssembly = { ...project.assembly, musicAssetId: refId };
      } else {
        nextBible.globalReferenceAssetIds = [...nextBible.globalReferenceAssetIds, refId];
      }

      const updated = store.saveProject({
        ...project,
        storyBible: nextBible,
        references: [...project.references, asset],
        clips: nextClips,
        assembly: nextAssembly,
      });
      res.status(201).json({ project: updated, asset });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Generate reference image or background music via configured provider
  router.post('/projects/:id/references/generate', async (req, res) => {
    try {
      const scope = readScope(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const kind = String(body.kind ?? 'style') as 'character' | 'location' | 'style' | 'music';
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
      if (!prompt) {
        res.status(400).json({
          error: { code: 'INVALID_INPUT', messageAr: 'أدخل وصفاً لتوليد المرجع.', messageEn: 'Prompt required.', retryable: false },
        });
        return;
      }
      const result = await orchestrator.generateReferenceAsset(
        String(req.params.id),
        {
          kind,
          label: typeof body.label === 'string' ? body.label : prompt.slice(0, 40),
          prompt,
          targetId: typeof body.targetId === 'string' ? body.targetId : undefined,
          aspectRatio: typeof body.aspectRatio === 'string' ? (body.aspectRatio as VideoAspectRatio) : undefined,
        },
        scope
      );
      res.status(201).json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  // Add a single clip
  router.post('/projects/:id/clips', (req, res) => {
    try {
      const scope = readScope(req);
      const project = store.getProject(String(req.params.id), scope);
      if (!project) {
        res.status(404).json({ error: { code: 'INVALID_INPUT', messageAr: 'المشروع غير موجود.', messageEn: 'Not found', retryable: false } });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const caps = registry.getCapabilitiesFor(project.providerId) ?? registry.listCapabilities()[0]!;
      const idx = project.clips.length;
      const newClip: MediaClip = {
        id: `clip_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
        partNumber: Math.floor(idx / 4) + 1,
        sceneNumber: idx + 1,
        clipIndex: idx,
        title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : `مشهد ${idx + 1}`,
        visualDescription: typeof body.visualDescription === 'string' ? body.visualDescription.trim() : '',
        compiledPrompt: '',
        narrationText: typeof body.narrationText === 'string' ? body.narrationText.trim() : '',
        subtitleText:
          typeof body.subtitleText === 'string'
            ? body.subtitleText.trim()
            : typeof body.narrationText === 'string'
              ? body.narrationText.trim()
              : '',
        characterIds: Array.isArray(body.characterIds)
          ? (body.characterIds as string[])
          : project.storyBible.characters.map((c) => c.id),
        locationId:
          typeof body.locationId === 'string'
            ? body.locationId
            : project.storyBible.locations[0]?.id,
        continuityNote: typeof body.continuityNote === 'string' ? body.continuityNote.trim() : '',
        plannedDurationSec: Math.max(
          caps.minClipDurationSec,
          Math.min(caps.maxClipDurationSec, Math.round(Number(body.plannedDurationSec) || caps.maxClipDurationSec))
        ),
        continuityMode: idx === 0 ? 'ref_images' : caps.supportsStartFrame ? 'start_frame' : 'ref_images',
        transitionAfter:
          (typeof body.transitionAfter === 'string'
            ? body.transitionAfter
            : project.assembly.defaultTransition) as VideoTransitionType,
        locked: false,
        status: 'planned',
        attempts: 0,
        updatedAt: Date.now(),
      };
      newClip.compiledPrompt = compileClipPrompt(project, newClip, caps.maxPromptChars);
      const saved = store.saveProject({
        ...project,
        clips: [...project.clips, newClip],
      });
      res.status(201).json({ project: saved, clip: newClip });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Update a single clip (marks downstream continuity clips stale if prompt/duration/continuity changed)
  router.patch('/projects/:id/clips/:clipId', (req, res) => {
    try {
      const scope = readScope(req);
      const project = store.getProject(String(req.params.id), scope);
      if (!project) {
        res.status(404).json({ error: { code: 'INVALID_INPUT', messageAr: 'المشروع غير موجود.', messageEn: 'Not found', retryable: false } });
        return;
      }
      const clipId = String(req.params.clipId);
      const existing = project.clips.find((c) => c.id === clipId);
      if (!existing) {
        res.status(404).json({ error: { code: 'INVALID_INPUT', messageAr: 'المقطع غير موجود.', messageEn: 'Clip not found', retryable: false } });
        return;
      }
      const body = (req.body ?? {}) as Partial<MediaClip>;
      const caps = registry.getCapabilitiesFor(project.providerId) ?? registry.listCapabilities()[0]!;
      const merged: MediaClip = {
        ...existing,
        ...body,
        id: existing.id,
        updatedAt: Date.now(),
      };
      merged.compiledPrompt = compileClipPrompt(project, merged, caps.maxPromptChars);

      const contentChanged =
        (body.visualDescription !== undefined && body.visualDescription !== existing.visualDescription) ||
        (body.plannedDurationSec !== undefined && body.plannedDurationSec !== existing.plannedDurationSec) ||
        (body.continuityMode !== undefined && body.continuityMode !== existing.continuityMode);

      let nextClips = project.clips.map((c) => (c.id === clipId ? merged : c));
      if (contentChanged && existing.status === 'ready') {
        const resStale = markDownstreamClipsStale({ ...project, clips: nextClips }, clipId);
        nextClips = resStale.clips;
      }

      const saved = store.saveProject({ ...project, clips: nextClips });
      res.json({ project: saved });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Delete single clip
  router.delete('/projects/:id/clips/:clipId', (req, res) => {
    try {
      const scope = readScope(req);
      const project = store.getProject(String(req.params.id), scope);
      if (!project) {
        res.status(404).json({ error: { code: 'INVALID_INPUT', messageAr: 'المشروع غير موجود.', messageEn: 'Not found', retryable: false } });
        return;
      }
      const clipId = String(req.params.clipId);
      const nextClips = normalizeClipIndexes(
        project.clips.filter((c) => c.id !== clipId).sort((a, b) => a.clipIndex - b.clipIndex)
      );
      const saved = store.saveProject({ ...project, clips: nextClips });
      res.json({ project: saved });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Reorder clips
  router.post('/projects/:id/clips/reorder', (req, res) => {
    try {
      const scope = readScope(req);
      const project = store.getProject(String(req.params.id), scope);
      if (!project) {
        res.status(404).json({ error: { code: 'INVALID_INPUT', messageAr: 'المشروع غير موجود.', messageEn: 'Not found', retryable: false } });
        return;
      }
      const orderedIds = Array.isArray(req.body?.orderedIds)
        ? (req.body.orderedIds as string[])
        : [];
      const map = new Map(project.clips.map((c) => [c.id, c]));
      const reordered: MediaClip[] = [];
      for (const id of orderedIds) {
        const clip = map.get(id);
        if (clip) {
          reordered.push(clip);
          map.delete(id);
        }
      }
      for (const remaining of map.values()) {
        reordered.push(remaining);
      }
      const saved = store.saveProject({
        ...project,
        clips: normalizeClipIndexes(reordered),
      });
      res.json({ project: saved });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Trigger single clip generation (async background; client watches SSE or polls GET /projects/:id)
  router.post('/projects/:id/clips/:clipId/generate', (req, res) => {
    const scope = readScope(req);
    const id = String(req.params.id);
    const clipId = String(req.params.clipId);
    const project = store.getProject(id, scope);
    if (!project) {
      res.status(404).json({ error: { code: 'INVALID_INPUT', messageAr: 'المشروع غير موجود.', messageEn: 'Not found', retryable: false } });
      return;
    }
    if (orchestrator.isRunning(id)) {
      res.status(429).json({
        error: { code: 'RATE_LIMITED', messageAr: 'هناك عملية إنتاج قيد التشغيل بالفعل.', messageEn: 'Busy', retryable: true },
      });
      return;
    }
    void orchestrator.generateSingleClip(id, clipId, scope).catch(() => {
      // Error state persisted in manifest and emitted via SSE
    });
    res.status(202).json({ started: true, projectId: id, clipId });
  });

  // Generate TTS narration for a single clip
  router.post('/projects/:id/clips/:clipId/narration', async (req, res) => {
    try {
      const scope = readScope(req);
      const updated = await orchestrator.generateClipNarration(
        String(req.params.id),
        String(req.params.clipId),
        scope
      );
      res.json({ project: updated });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Generate all pending/failed/interrupted/stale clips sequentially (resumable)
  router.post('/projects/:id/generate-all', (req, res) => {
    const scope = readScope(req);
    const id = String(req.params.id);
    const project = store.getProject(id, scope);
    if (!project) {
      res.status(404).json({ error: { code: 'INVALID_INPUT', messageAr: 'المشروع غير موجود.', messageEn: 'Not found', retryable: false } });
      return;
    }
    if (orchestrator.isRunning(id)) {
      res.status(429).json({
        error: { code: 'RATE_LIMITED', messageAr: 'هناك عملية إنتاج قيد التشغيل بالفعل.', messageEn: 'Busy', retryable: true },
      });
      return;
    }
    const includeStale = req.body?.includeStale !== false;
    void orchestrator.generateAllClips(id, scope, { includeStale }).catch(() => {
      // Persisted + emitted via SSE
    });
    res.status(202).json({ started: true, projectId: id });
  });

  // Cancel active generation or assembly
  router.post('/projects/:id/cancel', (req, res) => {
    const scope = readScope(req);
    const cancelled = orchestrator.cancel(String(req.params.id), scope);
    res.json({ cancelled });
  });

  // Trigger real FFmpeg final assembly + mandatory ffprobe verification
  router.post('/projects/:id/assemble', (req, res) => {
    const scope = readScope(req);
    const id = String(req.params.id);
    const project = store.getProject(id, scope);
    if (!project) {
      res.status(404).json({ error: { code: 'INVALID_INPUT', messageAr: 'المشروع غير موجود.', messageEn: 'Not found', retryable: false } });
      return;
    }
    if (orchestrator.isRunning(id)) {
      res.status(429).json({
        error: { code: 'RATE_LIMITED', messageAr: 'هناك عملية نشطة بالفعل.', messageEn: 'Busy', retryable: true },
      });
      return;
    }
    try {
      orchestrator.validateReadyForAssembly(id, scope);
    } catch (err) {
      sendError(res, err);
      return;
    }
    void orchestrator.assembleProject(id, scope).catch(() => {
      // Persisted + emitted via SSE
    });
    res.status(202).json({ started: true, projectId: id });
  });

  // Live SSE progress stream
  router.get('/projects/:id/events', (req, res) => {
    const scope = readScope(req);
    const id = String(req.params.id);
    const project = store.getProject(id, scope);
    if (!project) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    res.write(`data: ${JSON.stringify({ type: 'snapshot', project })}\n\n`);

    const unsubscribe = orchestrator.subscribe(id, (payload) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    });
    const ping = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 15_000);

    req.on('close', () => {
      clearInterval(ping);
      unsubscribe();
    });
  });

  // Serve project files safely with HTTP Range (206 Partial Content) for long MP4 previews
  router.get(/^\/projects\/([a-zA-Z0-9_-]{3,80})\/files\/(.+)$/, (req, res) => {
    try {
      const scope = readScope(req);
      const id = req.params[0] ?? '';
      const rel = decodeURIComponent(req.params[1] ?? '');
      const project = store.getProject(id, scope);
      if (!project) {
        res.status(404).end();
        return;
      }
      const absPath = store.resolveProjectFilePath(id, rel);
      if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
        res.status(404).end();
        return;
      }

      const stat = fs.statSync(absPath);
      const total = stat.size;
      const ct = contentTypeFromExt(absPath);
      res.setHeader('Content-Type', ct);
      res.setHeader('Accept-Ranges', 'bytes');
      if (req.query.download === '1') {
        res.setHeader('Content-Disposition', `attachment; filename="${path.basename(absPath)}"`);
      }

      const range = req.headers.range;
      if (range && /^bytes=\d*-\d*$/.test(range)) {
        const [startStr, endStr] = range.replace('bytes=', '').split('-');
        const start = startStr ? Number.parseInt(startStr, 10) : 0;
        const end = endStr ? Math.min(total - 1, Number.parseInt(endStr, 10)) : total - 1;
        if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
          res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
          return;
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(end - start + 1));
        fs.createReadStream(absPath, { start, end }).pipe(res);
        return;
      }

      res.setHeader('Content-Length', String(total));
      fs.createReadStream(absPath).pipe(res);
    } catch (err) {
      sendError(res, err);
    }
  });

  // Download generated SRT subtitles
  router.get('/projects/:id/subtitles.srt', (req, res) => {
    try {
      const scope = readScope(req);
      const project = store.getProject(String(req.params.id), scope);
      if (!project || !project.finalOutput?.srtRelPath) {
        res.status(404).end();
        return;
      }
      const absPath = store.resolveProjectFilePath(project.id, project.finalOutput.srtRelPath);
      if (!fs.existsSync(absPath)) {
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${project.id}.srt"`);
      fs.createReadStream(absPath).pipe(res);
    } catch (err) {
      sendError(res, err);
    }
  });

  // Export project manifest JSON
  router.get('/projects/:id/export', (req, res) => {
    try {
      const scope = readScope(req);
      const project = store.getProject(String(req.params.id), scope);
      if (!project) {
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${project.id}-manifest.json"`);
      res.send(JSON.stringify(project, null, 2));
    } catch (err) {
      sendError(res, err);
    }
  });

  return router;
}
