import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import {
  assembleFinalVideo,
  extractFrameFromVideo,
  probeMediaFile,
} from './ffmpegAssembler.ts';
import type { MediaProjectStore } from './mediaProjectStore.ts';
import { compileClipPrompt, markDownstreamClipsStale } from './storyPlanner.ts';
import type {
  MediaClip,
  ProductionProject,
  ProjectScopeMode,
  ReferenceAsset,
  ReferenceImageInput,
  VideoAspectRatio,
} from './types.ts';
import type { VideoProviderRegistry } from './videoProviderRegistry.ts';

export type ProjectEventPayload = {
  type: 'snapshot' | 'progress' | 'error' | 'completed';
  project: ProductionProject;
  messageAr?: string;
};

type EventListener = (payload: ProjectEventPayload) => void;

function extFromMime(mimeType: string, fallback: string): string {
  const m = mimeType.toLowerCase();
  if (m.includes('png')) return 'png';
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  if (m.includes('webp')) return 'webp';
  if (m.includes('mp4')) return 'mp4';
  if (m.includes('webm')) return 'webm';
  if (m.includes('wav')) return 'wav';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('ogg')) return 'ogg';
  if (m.includes('m4a') || m.includes('aac')) return 'm4a';
  return fallback;
}

function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DroeEngineError && err.code === 'ABORTED') return true;
  if (err instanceof Error && (err.name === 'AbortError' || err.message === 'ABORTED')) {
    return true;
  }
  return false;
}

export class ProductionOrchestrator {
  private readonly store: MediaProjectStore;
  private readonly registry: VideoProviderRegistry;
  private readonly controllers = new Map<string, AbortController>();
  private readonly listeners = new Map<string, Set<EventListener>>();

  constructor(store: MediaProjectStore, registry: VideoProviderRegistry) {
    this.store = store;
    this.registry = registry;
  }

  public subscribe(projectId: string, listener: EventListener): () => void {
    let set = this.listeners.get(projectId);
    if (!set) {
      set = new Set();
      this.listeners.set(projectId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) this.listeners.delete(projectId);
    };
  }

  private emit(
    project: ProductionProject,
    type: ProjectEventPayload['type'],
    messageAr?: string
  ): void {
    const set = this.listeners.get(project.id);
    if (!set || set.size === 0) return;
    const payload: ProjectEventPayload = { type, project, messageAr };
    for (const listener of set) {
      try {
        listener(payload);
      } catch {
        // Ignore listener delivery error
      }
    }
  }

  public isRunning(projectId: string): boolean {
    return this.controllers.has(projectId);
  }

  public cancel(projectId: string, scope?: { userId?: string; mode?: ProjectScopeMode }): boolean {
    const existing = this.store.getProject(projectId, scope);
    if (!existing) return false;
    const ctrl = this.controllers.get(projectId);
    if (ctrl) {
      ctrl.abort();
      this.controllers.delete(projectId);
      return true;
    }
    return false;
  }

  private saveAndEmit(
    project: ProductionProject,
    type: ProjectEventPayload['type'] = 'progress',
    messageAr?: string
  ): ProductionProject {
    const saved = this.store.saveProject(project);
    this.emit(saved, type, messageAr);
    return saved;
  }

  private ensureProject(
    projectId: string,
    scope?: { userId?: string; mode?: ProjectScopeMode }
  ): ProductionProject {
    const project = this.store.getProject(projectId, scope);
    if (!project) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'المشروع غير موجود أو لا تملك صلاحية الوصول إليه.',
        messageEn: 'Production project not found.',
        retryable: false,
      });
    }
    return project;
  }

  private collectReferenceImages(
    project: ProductionProject,
    clip: MediaClip,
    maxCount: number
  ): ReferenceImageInput[] {
    if (maxCount <= 0) return [];
    const orderedIds = new Set<string>();

    // Character references appearing in this clip first
    for (const charId of clip.characterIds) {
      const ch = project.storyBible.characters.find((c) => c.id === charId);
      ch?.referenceAssetIds.forEach((id) => orderedIds.add(id));
    }
    // Active location references
    if (clip.locationId) {
      const loc = project.storyBible.locations.find((l) => l.id === clip.locationId);
      loc?.referenceAssetIds.forEach((id) => orderedIds.add(id));
    }
    // Global Story Bible style/character references
    for (const id of project.storyBible.globalReferenceAssetIds) {
      orderedIds.add(id);
    }

    const result: ReferenceImageInput[] = [];
    for (const refId of orderedIds) {
      if (result.length >= maxCount) break;
      const asset = project.references.find((r) => r.id === refId);
      if (!asset || !asset.mimeType.startsWith('image/')) continue;
      const buf = this.store.readBinaryFile(project.id, asset.relPath);
      if (!buf) continue;
      result.push({ mimeType: asset.mimeType, buffer: buf, label: asset.label });
    }
    return result;
  }

  private async runSingleClipInternal(
    projectId: string,
    clipId: string,
    scope: { userId?: string; mode?: ProjectScopeMode } | undefined,
    signal: AbortSignal,
    options: { markProjectActive: boolean; completedBase: number; totalCount: number }
  ): Promise<ProductionProject> {
    let project = this.ensureProject(projectId, scope);
    const ordered = [...project.clips].sort((a, b) => a.clipIndex - b.clipIndex);
    const clipPos = ordered.findIndex((c) => c.id === clipId);
    if (clipPos === -1) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'المقطع غير موجود في المشروع.',
        messageEn: 'Clip not found.',
        retryable: false,
      });
    }

    const clip = ordered[clipPos]!;
    const provider = this.registry.resolveProvider(project.providerId);
    if (!provider) {
      const capsHint = this.registry.getCapabilitiesFor(project.providerId);
      const errMsg =
        capsHint?.statusNoteAr ||
        'لا يوجد مزود توليد فيديو مهيأ على الخادم. اضبط GEMINI_API_KEY (مدفوع) أو DROE_MEDIA_VIDEO_ENDPOINT.';
      this.saveAndEmit(
        {
          ...project,
          clips: project.clips.map((c) =>
            c.id === clipId
              ? {
                  ...c,
                  status: 'failed',
                  errorCode: 'MODEL_NOT_CONFIGURED',
                  errorAr: errMsg,
                  updatedAt: Date.now(),
                }
              : c
          ),
        },
        'error',
        errMsg
      );
      throw new DroeEngineError({
        code: 'MODEL_NOT_CONFIGURED',
        messageAr: errMsg,
        messageEn: 'No configured video provider.',
        retryable: false,
      });
    }

    const caps = provider.getCapabilities();
    const compiledPrompt = compileClipPrompt(project, clip, caps.maxPromptChars);
    const prevClip = clipPos > 0 ? ordered[clipPos - 1] : undefined;

    // Resolve continuity frames / extension chain honestly based on actual provider capabilities
    let startFrame: ReferenceImageInput | undefined;
    let endFrame: ReferenceImageInput | undefined;
    let extendFromInteractionId: string | undefined;
    let extendFromVideo: { buffer: Buffer; mimeType: string } | undefined;
    let extensionChainSec = clip.plannedDurationSec;

    if (clip.startFrameOverrideRelPath) {
      const buf = this.store.readBinaryFile(project.id, clip.startFrameOverrideRelPath);
      if (buf) startFrame = { buffer: buf, mimeType: 'image/png', label: 'start_frame' };
    }
    if (clip.endFrameOverrideRelPath && caps.supportsEndFrame) {
      const buf = this.store.readBinaryFile(project.id, clip.endFrameOverrideRelPath);
      if (buf) endFrame = { buffer: buf, mimeType: 'image/png', label: 'end_frame' };
    }

    if (clip.continuityMode === 'extend' && prevClip && prevClip.status === 'ready') {
      const prevChain = prevClip.extensionChainSec ?? prevClip.probe?.durationSec ?? 0;
      const canExtendChain =
        caps.supportsVideoExtension &&
        prevChain + clip.plannedDurationSec <= caps.maxExtensionChainSec;
      if (canExtendChain && prevClip.providerId === provider.id && prevClip.interactionId) {
        extendFromInteractionId = prevClip.interactionId;
        extensionChainSec = prevChain + clip.plannedDurationSec;
      } else if (canExtendChain && prevClip.videoRelPath) {
        const prevBuf = this.store.readBinaryFile(project.id, prevClip.videoRelPath);
        if (prevBuf) {
          extendFromVideo = { buffer: prevBuf, mimeType: 'video/mp4' };
          extensionChainSec = prevChain + clip.plannedDurationSec;
        }
      } else if (!startFrame && caps.supportsStartFrame && prevClip.lastFrameRelPath) {
        const lastBuf = this.store.readBinaryFile(project.id, prevClip.lastFrameRelPath);
        if (lastBuf) startFrame = { buffer: lastBuf, mimeType: 'image/png', label: 'prev_last_frame' };
      }
    } else if (
      (clip.continuityMode === 'start_frame' || clip.continuityMode === 'start_end_frames') &&
      !startFrame &&
      caps.supportsStartFrame &&
      prevClip?.lastFrameRelPath
    ) {
      const lastBuf = this.store.readBinaryFile(project.id, prevClip.lastFrameRelPath);
      if (lastBuf) startFrame = { buffer: lastBuf, mimeType: 'image/png', label: 'prev_last_frame' };
    }

    const referenceImages = caps.supportsReferenceImages
      ? this.collectReferenceImages(project, clip, caps.maxReferenceImages)
      : [];

    const updateClipState = (patch: Partial<MediaClip>, stageLabelAr?: string) => {
      project = this.ensureProject(projectId, scope);
      const nextClips = project.clips.map((c) =>
        c.id === clipId ? { ...c, ...patch, updatedAt: Date.now() } : c
      );
      const pct = options.totalCount
        ? Math.min(99, Math.round((options.completedBase / options.totalCount) * 100))
        : 0;
      project = this.saveAndEmit(
        {
          ...project,
          status: options.markProjectActive ? 'generating' : project.status,
          clips: nextClips,
          job: options.markProjectActive
            ? {
                ...project.job,
                active: true,
                currentClipId: clipId,
                stageLabelAr: stageLabelAr || project.job.stageLabelAr,
                completedCount: options.completedBase,
                totalCount: options.totalCount,
                progressPct: pct,
                updatedAt: Date.now(),
              }
            : project.job,
        },
        'progress',
        stageLabelAr
      );
    };

    const nextAttempts = clip.attempts + 1;
    updateClipState(
      {
        status: 'generating',
        attempts: nextAttempts,
        compiledPrompt,
        providerId: provider.id,
        errorCode: undefined,
        errorAr: undefined,
      },
      `جارٍ توليد المقطع ${clip.sceneNumber}: ${clip.title}`
    );

    const requestAspect: VideoAspectRatio = caps.supportedAspectRatios.includes(
      project.assembly.aspectRatio
    )
      ? project.assembly.aspectRatio
      : caps.supportedAspectRatios[0] ?? '9:16';

    let genResult = null;
    let lastError: unknown = null;
    const maxAttempts = 2;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (signal.aborted) {
        updateClipState(
          { status: 'interrupted', errorAr: 'تم إلغاء التوليد بناءً على طلبك.' },
          'تم الإلغاء'
        );
        throw new DroeEngineError({
          code: 'ABORTED',
          messageAr: 'تم إلغاء التوليد.',
          messageEn: 'Aborted by user.',
          retryable: true,
        });
      }
      try {
        genResult = await provider.generateClip({
          prompt: compiledPrompt,
          durationSec: clip.plannedDurationSec,
          aspectRatio: requestAspect,
          resolution: project.assembly.resolutionTier,
          referenceImages,
          startFrame,
          endFrame,
          seed: clip.seed,
          extendFromInteractionId,
          extendFromVideo,
          storeForContinuation: caps.supportsVideoExtension,
          signal,
          onProgress: (labelAr) => {
            updateClipState(
              { status: labelAr.includes('تنزيل') ? 'downloading' : 'generating' },
              labelAr
            );
          },
        });
        break;
      } catch (err) {
        lastError = err;
        if (isAbortError(err)) {
          updateClipState(
            { status: 'interrupted', errorAr: 'تم إلغاء توليد المقطع.' },
            'تم الإلغاء'
          );
          throw err;
        }
        const retryable = err instanceof DroeEngineError ? err.retryable : false;
        const isAuth =
          err instanceof DroeEngineError && err.code === 'MODEL_NOT_CONFIGURED';
        if (attempt < maxAttempts && retryable && !isAuth) {
          const delayMs = err instanceof DroeEngineError && err.code === 'RATE_LIMITED' ? 5000 : 2500;
          updateClipState(
            { status: 'generating' },
            `إعادة محاولة مؤقتة (${attempt}/${maxAttempts}) للمقطع ${clip.sceneNumber}...`
          );
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          continue;
        }
        break;
      }
    }

    if (!genResult) {
      const errCode =
        lastError instanceof DroeEngineError ? lastError.code : 'PROVIDER_UNAVAILABLE';
      const errAr =
        lastError instanceof DroeEngineError
          ? lastError.messageAr
          : lastError instanceof Error
            ? lastError.message
            : 'فشل توليد المقطع.';
      updateClipState(
        { status: 'failed', errorCode: errCode, errorAr: errAr },
        errAr
      );
      throw lastError instanceof Error ? lastError : new Error(errAr);
    }

    // Save MP4 & verify with ffprobe
    updateClipState({ status: 'verifying' }, `جارٍ التحقق من سلامة المقطع ${clip.sceneNumber}...`);
    const ext = extFromMime(genResult.mimeType, 'mp4');
    const videoRelPath = `clips/${clip.id}.${ext}`;
    const savedVideo = this.store.writeBinaryFile(project.id, videoRelPath, genResult.buffer);
    const probe = await probeMediaFile(savedVideo.absPath);

    if (!probe.ok || !probe.hasVideo || probe.sizeBytes <= 0) {
      const errAr = `عاد الملف من المزود لكن فشل فحص ffprobe: ${probe.error ?? 'ملف فيديو غير صالح'}`;
      updateClipState(
        { status: 'failed', errorCode: 'PROVIDER_UNAVAILABLE', errorAr: errAr, probe },
        errAr
      );
      throw new DroeEngineError({
        code: 'PROVIDER_UNAVAILABLE',
        messageAr: errAr,
        messageEn: 'Generated clip failed ffprobe verification.',
        retryable: true,
      });
    }

    // Extract opening and closing frames for continuity chaining & UI previews
    const firstFrameRel = `frames/${clip.id}_first.png`;
    const lastFrameRel = `frames/${clip.id}_last.png`;
    const firstOk = await extractFrameFromVideo(
      savedVideo.absPath,
      this.store.resolveProjectFilePath(project.id, firstFrameRel),
      'first',
      signal
    );
    const lastOk = await extractFrameFromVideo(
      savedVideo.absPath,
      this.store.resolveProjectFilePath(project.id, lastFrameRel),
      'last',
      signal
    );

    project = this.ensureProject(projectId, scope);
    const updatedClips = project.clips.map((c) =>
      c.id === clipId
        ? {
            ...c,
            status: 'ready' as const,
            compiledPrompt,
            providerId: genResult!.providerId,
            providerJobId: genResult!.providerJobId,
            interactionId: genResult!.interactionId,
            extensionChainSec,
            videoRelPath: savedVideo.relPath,
            firstFrameRelPath: firstOk ? firstFrameRel : c.firstFrameRelPath,
            lastFrameRelPath: lastOk ? lastFrameRel : c.lastFrameRelPath,
            probe,
            errorCode: undefined,
            errorAr: undefined,
            updatedAt: Date.now(),
          }
        : c
    );

    // Mark downstream continuity-dependent clips stale without deleting them
    const stalePass = markDownstreamClipsStale(
      { ...project, clips: updatedClips },
      clipId
    );
    const allReady =
      stalePass.clips.length > 0 && stalePass.clips.every((c) => c.status === 'ready');

    project = this.saveAndEmit(
      {
        ...project,
        status: allReady ? 'ready_to_assemble' : options.markProjectActive ? 'generating' : project.status,
        clips: stalePass.clips,
      },
      'progress',
      stalePass.staleCount > 0
        ? `تم توليد المقطع ${clip.sceneNumber} ووُضع ${stalePass.staleCount} مقطع لاحق بحالة «يحتاج تحديث» للحفاظ على الاستمرارية.`
        : `اكتمل توليد المقطع ${clip.sceneNumber} والتحقق منه.`
    );
    return project;
  }

  public async generateSingleClip(
    projectId: string,
    clipId: string,
    scope?: { userId?: string; mode?: ProjectScopeMode }
  ): Promise<ProductionProject> {
    if (this.controllers.has(projectId)) {
      throw new DroeEngineError({
        code: 'RATE_LIMITED',
        messageAr: 'هناك عملية إنتاج نشطة بالفعل لهذا المشروع.',
        messageEn: 'Project already has an active job.',
        retryable: true,
      });
    }
    const ctrl = new AbortController();
    this.controllers.set(projectId, ctrl);
    const startedAt = Date.now();
    try {
      let project = this.ensureProject(projectId, scope);
      project = this.saveAndEmit({
        ...project,
        job: {
          active: true,
          kind: 'generate_clip',
          currentClipId: clipId,
          stageLabelAr: 'بدء توليد المقطع...',
          completedCount: 0,
          totalCount: 1,
          progressPct: 5,
          startedAt,
          updatedAt: startedAt,
        },
      });
      project = await this.runSingleClipInternal(projectId, clipId, scope, ctrl.signal, {
        markProjectActive: true,
        completedBase: 0,
        totalCount: 1,
      });
      const allReady = project.clips.every((c) => c.status === 'ready');
      return this.saveAndEmit(
        {
          ...project,
          status: allReady ? 'ready_to_assemble' : 'draft',
          job: {
            active: false,
            kind: 'idle',
            stageLabelAr: 'اكتمل توليد المقطع',
            completedCount: 1,
            totalCount: 1,
            progressPct: 100,
            startedAt,
            updatedAt: Date.now(),
          },
        },
        'completed'
      );
    } catch (err) {
      const current = this.store.getProject(projectId, scope);
      if (current) {
        const msg = err instanceof DroeEngineError ? err.messageAr : err instanceof Error ? err.message : 'خطأ أثناء توليد المقطع';
        this.saveAndEmit(
          {
            ...current,
            status: isAbortError(err) ? 'interrupted' : 'failed',
            job: {
              active: false,
              kind: 'idle',
              stageLabelAr: msg,
              completedCount: 0,
              totalCount: 1,
              progressPct: 0,
              startedAt,
              updatedAt: Date.now(),
              errorAr: msg,
            },
          },
          'error',
          msg
        );
      }
      throw err;
    } finally {
      this.controllers.delete(projectId);
    }
  }

  public async generateAllClips(
    projectId: string,
    scope?: { userId?: string; mode?: ProjectScopeMode },
    options: { includeStale?: boolean } = {}
  ): Promise<ProductionProject> {
    if (this.controllers.has(projectId)) {
      throw new DroeEngineError({
        code: 'RATE_LIMITED',
        messageAr: 'هناك عملية إنتاج نشطة بالفعل لهذا المشروع.',
        messageEn: 'Project already has an active job.',
        retryable: true,
      });
    }
    const ctrl = new AbortController();
    this.controllers.set(projectId, ctrl);
    const startedAt = Date.now();
    try {
      let project = this.ensureProject(projectId, scope);
      const ordered = [...project.clips].sort((a, b) => a.clipIndex - b.clipIndex);
      const queue = ordered.filter((c) => {
        if (c.locked) return false;
        if (c.status === 'ready') return false;
        if (c.status === 'stale' && options.includeStale === false) return false;
        return true;
      });

      if (queue.length === 0) {
        const allReady = ordered.length > 0 && ordered.every((c) => c.status === 'ready');
        return this.saveAndEmit(
          {
            ...project,
            status: allReady ? 'ready_to_assemble' : project.status,
            job: {
              active: false,
              kind: 'idle',
              stageLabelAr: allReady
                ? 'جميع المقاطع جاهزة للتجميع.'
                : 'لا توجد مقاطع مطلوبة للتوليد.',
              completedCount: ordered.filter((c) => c.status === 'ready').length,
              totalCount: ordered.length,
              progressPct: allReady ? 100 : 0,
              updatedAt: Date.now(),
            },
          },
          'completed'
        );
      }

      project = this.saveAndEmit({
        ...project,
        status: 'generating',
        job: {
          active: true,
          kind: 'generate_all',
          stageLabelAr: `جارٍ إنتاج ${queue.length} مقطع بالتسلسل...`,
          completedCount: 0,
          totalCount: queue.length,
          progressPct: 1,
          startedAt,
          updatedAt: startedAt,
        },
      });

      let completed = 0;
      for (const clip of queue) {
        if (ctrl.signal.aborted) break;
        project = await this.runSingleClipInternal(projectId, clip.id, scope, ctrl.signal, {
          markProjectActive: true,
          completedBase: completed,
          totalCount: queue.length,
        });
        completed += 1;
      }

      const finalProj = this.ensureProject(projectId, scope);
      const allReady =
        finalProj.clips.length > 0 &&
        finalProj.clips.every((c) => c.status === 'ready');
      return this.saveAndEmit(
        {
          ...finalProj,
          status: ctrl.signal.aborted
            ? 'interrupted'
            : allReady
              ? 'ready_to_assemble'
              : 'draft',
          job: {
            active: false,
            kind: 'idle',
            stageLabelAr: ctrl.signal.aborted
              ? 'توقف الإنتاج — يمكنك الاستكمال من نفس النقطة.'
              : allReady
                ? 'جميع المقاطع جاهزة للتجميع النهائي!'
                : 'انتهت الدفعة.',
            completedCount: completed,
            totalCount: queue.length,
            progressPct: Math.round((completed / Math.max(1, queue.length)) * 100),
            startedAt,
            updatedAt: Date.now(),
          },
        },
        'completed'
      );
    } catch (err) {
      const current = this.store.getProject(projectId, scope);
      if (current) {
        const msg =
          err instanceof DroeEngineError
            ? err.messageAr
            : err instanceof Error
              ? err.message
              : 'توقف الإنتاج بسبب خطأ.';
        this.saveAndEmit(
          {
            ...current,
            status: isAbortError(err) ? 'interrupted' : 'failed',
            job: {
              active: false,
              kind: 'idle',
              stageLabelAr: msg,
              completedCount: current.job.completedCount,
              totalCount: current.job.totalCount,
              progressPct: current.job.progressPct,
              startedAt,
              updatedAt: Date.now(),
              errorAr: msg,
            },
          },
          'error',
          msg
        );
      }
      throw err;
    } finally {
      this.controllers.delete(projectId);
    }
  }

  public async generateClipNarration(
    projectId: string,
    clipId: string,
    scope?: { userId?: string; mode?: ProjectScopeMode }
  ): Promise<ProductionProject> {
    const project = this.ensureProject(projectId, scope);
    const clip = project.clips.find((c) => c.id === clipId);
    if (!clip) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'المقطع غير موجود.',
        messageEn: 'Clip not found.',
        retryable: false,
      });
    }
    const text = (clip.narrationText || clip.subtitleText || '').trim();
    if (!text) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'اكتب نص التعليق الصوتي للمقطع أولاً.',
        messageEn: 'Narration text is empty.',
        retryable: false,
      });
    }
    const audio = await this.registry.generateNarrationTts({
      text,
      voice: project.storyBible.narrationVoice || 'Kore',
      style: project.storyBible.audioDirection || undefined,
      language: project.storyBible.narrationLanguage || 'ar',
    });
    const ext = extFromMime(audio.mimeType, 'wav');
    const relPath = `audio/narr_${clip.id}.${ext}`;
    const saved = this.store.writeBinaryFile(project.id, relPath, audio.buffer);
    const probe = await probeMediaFile(saved.absPath);

    return this.saveAndEmit({
      ...project,
      clips: project.clips.map((c) =>
        c.id === clipId
          ? {
              ...c,
              narrationAudioRelPath: saved.relPath,
              narrationDurationSec: probe.ok ? probe.durationSec : undefined,
              updatedAt: Date.now(),
            }
          : c
      ),
    });
  }

  public async generateReferenceAsset(
    projectId: string,
    input: {
      kind: 'character' | 'location' | 'style' | 'music';
      label: string;
      prompt: string;
      targetId?: string;
      aspectRatio?: VideoAspectRatio;
    },
    scope?: { userId?: string; mode?: ProjectScopeMode }
  ): Promise<{ project: ProductionProject; asset: ReferenceAsset }> {
    const project = this.ensureProject(projectId, scope);
    const refId = `ref_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;

    let buf: Buffer;
    let mimeType: string;
    let relPath: string;

    if (input.kind === 'music') {
      const music = await this.registry.generateBackgroundMusic(input.prompt);
      buf = music.buffer;
      mimeType = music.mimeType;
      relPath = `audio/${refId}.${extFromMime(mimeType, 'mp3')}`;
    } else {
      const img = await this.registry.generateReferenceImage(
        input.prompt,
        input.aspectRatio || (input.kind === 'location' ? '9:16' : '1:1')
      );
      buf = img.buffer;
      mimeType = img.mimeType;
      relPath = `refs/${refId}.${extFromMime(mimeType, 'png')}`;
    }

    const saved = this.store.writeBinaryFile(project.id, relPath, buf);
    const asset: ReferenceAsset = {
      id: refId,
      kind: input.kind,
      label: input.label.trim() || input.prompt.slice(0, 40),
      mimeType,
      relPath: saved.relPath,
      sizeBytes: saved.sizeBytes,
      createdAt: Date.now(),
    };

    const nextBible = { ...project.storyBible };
    if (input.kind === 'character' && input.targetId) {
      nextBible.characters = nextBible.characters.map((ch) =>
        ch.id === input.targetId
          ? { ...ch, referenceAssetIds: [...ch.referenceAssetIds, asset.id] }
          : ch
      );
    } else if (input.kind === 'location' && input.targetId) {
      nextBible.locations = nextBible.locations.map((loc) =>
        loc.id === input.targetId
          ? { ...loc, referenceAssetIds: [...loc.referenceAssetIds, asset.id] }
          : loc
      );
    } else if (input.kind !== 'music') {
      nextBible.globalReferenceAssetIds = [...nextBible.globalReferenceAssetIds, asset.id];
    }

    const nextAssembly =
      input.kind === 'music'
        ? { ...project.assembly, musicAssetId: asset.id }
        : project.assembly;

    const updated = this.saveAndEmit({
      ...project,
      storyBible: nextBible,
      references: [...project.references, asset],
      assembly: nextAssembly,
    });
    return { project: updated, asset };
  }

  public validateReadyForAssembly(
    projectId: string,
    scope?: { userId?: string; mode?: ProjectScopeMode }
  ): ProductionProject {
    const project = this.ensureProject(projectId, scope);
    const ordered = [...project.clips].sort((a, b) => a.clipIndex - b.clipIndex);
    if (ordered.length === 0) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'أضف مقاطع إلى المشروع قبل بدء التجميع.',
        messageEn: 'Cannot assemble empty project.',
        retryable: false,
      });
    }

    // Strict readiness gate — NEVER silently drop missing or unready clips
    const notReady = ordered.filter(
      (c) => !c.videoRelPath || !this.store.fileExists(project.id, c.videoRelPath)
    );
    if (notReady.length > 0) {
      const names = notReady
        .slice(0, 5)
        .map((c) => `#${c.sceneNumber} (${c.title})`)
        .join('، ');
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `لا يمكن إعلان التجميع النهائي قبل اكتمال جميع المقاطع. مقاطع غير متوفرة: ${names}`,
        messageEn: `${notReady.length} clips missing video files.`,
        retryable: false,
      });
    }
    return project;
  }

  public async assembleProject(
    projectId: string,
    scope?: { userId?: string; mode?: ProjectScopeMode }
  ): Promise<ProductionProject> {
    if (this.controllers.has(projectId)) {
      throw new DroeEngineError({
        code: 'RATE_LIMITED',
        messageAr: 'هناك عملية نشطة بالفعل لهذا المشروع.',
        messageEn: 'Project already has an active job.',
        retryable: true,
      });
    }

    let project = this.validateReadyForAssembly(projectId, scope);
    const ordered = [...project.clips].sort((a, b) => a.clipIndex - b.clipIndex);

    const ctrl = new AbortController();
    this.controllers.set(projectId, ctrl);
    const startedAt = Date.now();

    try {
      project = this.saveAndEmit({
        ...project,
        status: 'assembling',
        job: {
          active: true,
          kind: 'assemble',
          stageLabelAr: 'بدء التجميع الفعلي عبر FFmpeg...',
          completedCount: 0,
          totalCount: ordered.length,
          progressPct: 3,
          startedAt,
          updatedAt: startedAt,
        },
      });

      const workDir = path.join(this.store.getProjectDir(project.id), 'tmp', `asm_${startedAt}`);
      const mp4Rel = `final/final_${startedAt}.mp4`;
      const srtRel = 'subtitles/final.srt';
      const assRel = 'subtitles/final.ass';

      const outputMp4Path = this.store.resolveProjectFilePath(project.id, mp4Rel);
      const outputSrtPath = this.store.resolveProjectFilePath(project.id, srtRel);
      const outputAssPath = this.store.resolveProjectFilePath(project.id, assRel);

      const musicAsset = project.assembly.musicAssetId
        ? project.references.find((r) => r.id === project.assembly.musicAssetId)
        : undefined;
      const musicAbsPath =
        musicAsset && this.store.fileExists(project.id, musicAsset.relPath)
          ? this.store.resolveProjectFilePath(project.id, musicAsset.relPath)
          : undefined;

      const result = await assembleFinalVideo({
        clips: ordered.map((c) => ({
          id: c.id,
          title: c.title,
          videoAbsPath: this.store.resolveProjectFilePath(project.id, c.videoRelPath!),
          narrationAbsPath:
            c.narrationAudioRelPath && this.store.fileExists(project.id, c.narrationAudioRelPath)
              ? this.store.resolveProjectFilePath(project.id, c.narrationAudioRelPath)
              : undefined,
          subtitleText: c.subtitleText || c.narrationText,
          transitionAfter: c.transitionAfter,
        })),
        settings: project.assembly,
        workDir,
        outputMp4Path,
        outputSrtPath,
        outputAssPath,
        musicAbsPath,
        signal: ctrl.signal,
        onProgress: (stageLabelAr, progressPct) => {
          const cur = this.store.getProject(projectId, scope);
          if (cur) {
            this.saveAndEmit({
              ...cur,
              status: progressPct >= 90 ? 'verifying' : 'assembling',
              job: {
                ...cur.job,
                active: true,
                kind: 'assemble',
                stageLabelAr,
                progressPct,
                updatedAt: Date.now(),
              },
            });
          }
        },
      });

      // Clean temporary assembly directory
      try {
        if (fs.existsSync(workDir)) fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup failure
      }

      const fresh = this.ensureProject(projectId, scope);
      const finalStatus = result.verified ? 'completed' : 'verification_failed';
      return this.saveAndEmit(
        {
          ...fresh,
          status: finalStatus,
          finalOutput: {
            relPath: mp4Rel,
            srtRelPath: srtRel,
            assRelPath: assRel,
            sizeBytes: result.sizeBytes,
            mimeType: 'video/mp4',
            probe: result.probe,
            verified: result.verified,
            checks: result.checks,
            expectedDurationSec: result.expectedDurationSec,
            assembledAt: Date.now(),
            assemblyLog: result.assemblyLog,
          },
          job: {
            active: false,
            kind: 'idle',
            stageLabelAr: result.verified
              ? 'اكتمل الإنتاج وتم التحقق من الفيديو النهائي عبر ffprobe.'
              : 'فشل أحد فحوص التحقق النهائي (ffprobe).',
            completedCount: ordered.length,
            totalCount: ordered.length,
            progressPct: 100,
            startedAt,
            updatedAt: Date.now(),
            errorAr: result.verified
              ? undefined
              : 'لم يجتز الملف النهائي جميع فحوص التحقق.',
          },
        },
        result.verified ? 'completed' : 'error'
      );
    } catch (err) {
      const current = this.store.getProject(projectId, scope);
      if (current) {
        const msg =
          err instanceof DroeEngineError
            ? err.messageAr
            : err instanceof Error
              ? err.message
              : 'فشل تجميع الفيديو النهائي.';
        this.saveAndEmit(
          {
            ...current,
            status: isAbortError(err) ? 'interrupted' : 'failed',
            job: {
              active: false,
              kind: 'idle',
              stageLabelAr: msg,
              completedCount: current.job.completedCount,
              totalCount: current.job.totalCount,
              progressPct: 0,
              startedAt,
              updatedAt: Date.now(),
              errorAr: msg,
            },
          },
          'error',
          msg
        );
      }
      throw err;
    } finally {
      this.controllers.delete(projectId);
    }
  }
}
