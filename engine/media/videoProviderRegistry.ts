import { GoogleGenAI } from '@google/genai';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import { validateSafeServerEndpoint } from '../providers/OpenWeightHttpProvider.ts';
import type {
  CompanionCapability,
  ProviderCapabilities,
  ReferenceImageInput,
  VideoAspectRatio,
  VideoGenerationRequest,
  VideoGenerationResult,
  VideoProviderPort,
} from './types.ts';

function validateSafeMediaUrl(rawUrl: string): URL | null {
  if (!rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === '169.254.169.254' ||
      host.startsWith('169.254.') ||
      host === 'metadata.google.internal' ||
      host === 'metadata' ||
      host === '0.0.0.0' ||
      host === '[::]'
    ) {
      return null;
    }
    if (
      !validateSafeServerEndpoint(`${parsed.origin}/v1/chat/completions`, {
        allowPrivateEndpoints: process.env.DROE_ALLOW_PRIVATE_ENDPOINTS === 'true',
      })
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function getGeminiApiKey(): string {
  return (process.env.GEMINI_API_KEY || process.env.DROE_GEMINI_API_KEY || '').trim();
}

let cachedBetaClientKey = '';
let cachedBetaClient: GoogleGenAI | null = null;

function getMediaBetaClient(): GoogleGenAI | null {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return null;
  if (!cachedBetaClient || cachedBetaClientKey !== apiKey) {
    cachedBetaClientKey = apiKey;
    cachedBetaClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        timeout: 300_000,
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });
  }
  return cachedBetaClient;
}

function parseIntEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = Number.parseInt(process.env[name] ?? '', 10);
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, raw));
}

function parseAspectRatiosEnv(name: string, fallback: VideoAspectRatio[]): VideoAspectRatio[] {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const allowed = new Set<VideoAspectRatio>(['9:16', '4:5', '1:1', '16:9']);
  const parsed = raw
    .split(',')
    .map((s) => s.trim() as VideoAspectRatio)
    .filter((s) => allowed.has(s));
  return parsed.length > 0 ? parsed : fallback;
}

/**
 * Provider 1: Google Gemini Omni 1.2 Flash (Interactions API on v1beta).
 * Supports 3s-15s clips, 9:16 & 16:9, up to 6 reference images, start/end keyframes,
 * and seamless tail extension up to 30s chains.
 */
export class GeminiOmniVideoProvider implements VideoProviderPort {
  public readonly id = 'gemini-omni-1.2-flash';

  public getCapabilities(): ProviderCapabilities {
    const configured = Boolean(getGeminiApiKey());
    return {
      id: this.id,
      displayName: 'Gemini Omni 1.2 Flash (Google)',
      configured,
      requiresPaidKey: true,
      minClipDurationSec: 3,
      maxClipDurationSec: 15,
      durationStepSec: 1,
      supportedAspectRatios: ['9:16', '16:9'],
      supportedResolutions: ['360p', '720p', '1080p', '4k'],
      supportsReferenceImages: true,
      maxReferenceImages: 6,
      supportsStartFrame: true,
      supportsEndFrame: true,
      supportsVideoExtension: true,
      maxExtensionClipSec: 10,
      maxExtensionChainSec: 30,
      supportsSeed: false,
      supportsAsyncPolling: false,
      maxPromptChars: 4000,
      missingEnvVars: configured ? [] : ['GEMINI_API_KEY (مفتاح مدفوع)'],
      statusNoteAr: configured
        ? 'مهيأ عبر Interactions API (v1beta): مقاطع 3–15 ثانية، حتى 6 صور مرجعية، إطارات بداية/نهاية، وتمديد متسلسل حتى 30 ثانية.'
        : 'يتطلب اختيار مفتاح Gemini مدفوع (GEMINI_API_KEY) لتفعيل توليد الفيديو الفعلي عبر gemini-omni-1.2-flash.',
    };
  }

  public async generateClip(request: VideoGenerationRequest): Promise<VideoGenerationResult> {
    const apiKey = getGeminiApiKey();
    const client = getMediaBetaClient();
    if (!apiKey || !client) {
      throw new DroeEngineError({
        code: 'MODEL_NOT_CONFIGURED',
        messageAr:
          'مزود Gemini Omni 1.2 Flash غير مهيأ. يتطلب مفتاح Gemini مدفوعاً في إعدادات الأسرار.',
        messageEn: 'GEMINI_API_KEY is not configured for gemini-omni-1.2-flash.',
        retryable: false,
      });
    }

    const aspectRatio = request.aspectRatio === '16:9' ? '16:9' : '9:16';
    const isTwoFrame = Boolean(request.startFrame && request.endFrame);
    const maxSec = request.extendFromInteractionId || request.extendFromVideo
      ? 10
      : isTwoFrame
        ? 10
        : 15;
    const clampedSec = Math.max(3, Math.min(maxSec, Math.round(request.durationSec)));

    request.onProgress?.('جارٍ تجهيز المدخلات والمراجع لمزود Gemini Omni...');

    const contentBlocks: Array<Record<string, unknown>> = [];

    if (request.extendFromVideo && !request.extendFromInteractionId) {
      const uploaded = await client.files.upload({
        file: new Blob([new Uint8Array(request.extendFromVideo.buffer)], {
          type: request.extendFromVideo.mimeType || 'video/mp4',
        }),
        config: { mimeType: request.extendFromVideo.mimeType || 'video/mp4' },
      });
      let currentFile = uploaded;
      while (currentFile.state === 'PROCESSING') {
        if (request.signal?.aborted) throw new Error('ABORTED');
        await new Promise((resolve) => setTimeout(resolve, 4000));
        currentFile = await client.files.get({ name: currentFile.name || '' });
      }
      if (currentFile.state === 'FAILED' || !currentFile.uri) {
        throw new DroeEngineError({
          code: 'PROVIDER_UNAVAILABLE',
          messageAr: 'فشل تجهيز الفيديو السابق لتمديده لدى Google Files API.',
          messageEn: 'Video upload processing failed before extension.',
          retryable: true,
        });
      }
      contentBlocks.push({
        type: 'video',
        uri: currentFile.uri,
      });
    }

    if (request.startFrame) {
      contentBlocks.push({
        type: 'image',
        mime_type: request.startFrame.mimeType,
        data: request.startFrame.buffer.toString('base64'),
      });
    }

    if (request.endFrame) {
      contentBlocks.push({
        type: 'image',
        mime_type: request.endFrame.mimeType,
        data: request.endFrame.buffer.toString('base64'),
      });
    }

    const remainingRefSlots = Math.max(
      0,
      6 - (request.startFrame ? 1 : 0) - (request.endFrame ? 1 : 0)
    );
    for (const ref of (request.referenceImages ?? []).slice(0, remainingRefSlots)) {
      contentBlocks.push({
        type: 'image',
        mime_type: ref.mimeType,
        data: ref.buffer.toString('base64'),
      });
    }

    contentBlocks.push({
      type: 'text',
      text: request.prompt.slice(0, 4000),
    });

    request.onProgress?.(`جارٍ توليد مقطع (${clampedSec}ث · ${aspectRatio}) عبر Gemini Omni...`);

    try {
      const payload: Record<string, unknown> = {
        model: this.id,
        input: contentBlocks.length === 1 ? request.prompt.slice(0, 4000) : contentBlocks,
        background: false,
        store: request.storeForContinuation ?? true,
        stream: false,
        response_format: {
          type: 'video',
          aspect_ratio: aspectRatio,
          duration: `${clampedSec}s`,
          resolution: request.resolution === '1080p' ? '1080p' : '720p',
        },
      };
      if (request.extendFromInteractionId) {
        payload.previous_interaction_id = request.extendFromInteractionId;
      }

      const interaction = await client.interactions.create(
        payload as Parameters<typeof client.interactions.create>[0],
        { timeout: 300_000, signal: request.signal } as Parameters<
          typeof client.interactions.create
        >[1]
      );

      const videoPart = (interaction as unknown as {
        id?: string;
        status?: string;
        output_video?: { data?: string; uri?: string; mime_type?: string };
      }).output_video;
      const interactionId = (interaction as unknown as { id?: string }).id;

      let buffer: Buffer;
      if (videoPart?.data) {
        buffer = Buffer.from(videoPart.data, 'base64');
      } else if (videoPart?.uri) {
        const parsedUri = new URL(videoPart.uri);
        if (
          parsedUri.protocol !== 'https:' ||
          parsedUri.hostname !== 'generativelanguage.googleapis.com'
        ) {
          throw new DroeEngineError({
            code: 'PROVIDER_UNAVAILABLE',
            messageAr: 'عاد رابط فيديو من نطاق غير موثوق؛ تم رفض التنزيل لحماية الأمان.',
            messageEn: `Unexpected video output host: ${parsedUri.origin}`,
            retryable: false,
          });
        }
        request.onProgress?.('جارٍ تنزيل ملف الفيديو من Google...');
        const upstream = await fetch(parsedUri, {
          headers: { 'x-goog-api-key': apiKey },
          signal: request.signal ?? AbortSignal.timeout(120_000),
        });
        if (!upstream.ok) {
          throw new DroeEngineError({
            code: 'PROVIDER_UNAVAILABLE',
            messageAr: `تعذر تنزيل الفيديو المولّد من المزود (HTTP ${upstream.status}).`,
            messageEn: `Video download failed: HTTP ${upstream.status}`,
            retryable: upstream.status >= 500,
          });
        }
        buffer = Buffer.from(await upstream.arrayBuffer());
      } else {
        throw new DroeEngineError({
          code: 'PROVIDER_UNAVAILABLE',
          messageAr: 'لم يرجع المزود ملف فيديو صالحاً في الاستجابة.',
          messageEn: 'No video output returned from Gemini Omni.',
          retryable: true,
        });
      }

      return {
        buffer,
        mimeType: videoPart.mime_type || 'video/mp4',
        providerId: this.id,
        providerLabel: 'Gemini Omni 1.2 Flash',
        interactionId,
        actualDurationHintSec: clampedSec,
      };
    } catch (error) {
      throw mapGeminiMediaError(error, 'Gemini Omni 1.2 Flash');
    }
  }
}

function mapGeminiMediaError(error: unknown, modelLabel: string): DroeEngineError {
  if (error instanceof DroeEngineError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const isAuth = /PERMISSION_DENIED|API_KEY_INVALID|401|403/i.test(message);
  const isRate = /RESOURCE_EXHAUSTED|429|Rate limit/i.test(message);
  const isFreeTierZero = /limit:\s*0|Free Tier/i.test(message);
  return new DroeEngineError(
    {
      code: isAuth
        ? 'MODEL_NOT_CONFIGURED'
        : isRate
          ? 'RATE_LIMITED'
          : 'PROVIDER_UNAVAILABLE',
      messageAr: isAuth
        ? `تحقق من مفتاح Gemini المدفوع في Settings > Secrets لتشغيل ${modelLabel}.`
        : isFreeTierZero
          ? `المفتاح الحالي على الباقة المجانية (Free Tier) ولا يشمل حصة للنموذج ${modelLabel}. اختر مفتاح Gemini مدفوعاً (Billing enabled) في Settings > Secrets. (${message.slice(0, 180)})`
          : isRate
            ? `تم الوصول إلى حد معدل الطلبات للمزود (${modelLabel}): ${message.slice(0, 180)}`
            : `تعذر تنفيذ الطلب عبر ${modelLabel}: ${message.slice(0, 180)}`,
      messageEn: message,
      retryable: isRate && !isFreeTierZero,
    },
    error
  );
}

/**
 * Provider 2: Upgraded generic HTTP REST video adapter using DROE_MEDIA_VIDEO_*.
 * Supports BOTH synchronous JSON responses and async job creation + polling,
 * configurable clip limits, reference images, start/end keyframes, and seed.
 */
export class GenericHttpVideoProvider implements VideoProviderPort {
  public readonly id = 'http-video-generic';

  private getEndpoint(): URL | null {
    return validateSafeMediaUrl(process.env.DROE_MEDIA_VIDEO_ENDPOINT ?? '');
  }

  private getModelId(): string {
    return (process.env.DROE_MEDIA_VIDEO_MODEL ?? '').trim();
  }

  private getApiKey(): string {
    return (process.env.DROE_MEDIA_VIDEO_API_KEY ?? '').trim();
  }

  public getCapabilities(): ProviderCapabilities {
    const endpoint = this.getEndpoint();
    const model = this.getModelId();
    const configured = Boolean(endpoint && model);
    const missingEnvVars: string[] = [];
    if (!endpoint) missingEnvVars.push('DROE_MEDIA_VIDEO_ENDPOINT');
    if (!model) missingEnvVars.push('DROE_MEDIA_VIDEO_MODEL');

    return {
      id: this.id,
      displayName: endpoint ? `HTTP Video (${endpoint.hostname})` : 'HTTP Video مخصص (غير مضبوط)',
      configured,
      minClipDurationSec: parseIntEnv('DROE_MEDIA_VIDEO_MIN_CLIP_SEC', 2, 1, 60),
      maxClipDurationSec: parseIntEnv('DROE_MEDIA_VIDEO_MAX_CLIP_SEC', 10, 2, 120),
      durationStepSec: 1,
      supportedAspectRatios: parseAspectRatiosEnv('DROE_MEDIA_VIDEO_ASPECT_RATIOS', [
        '9:16',
        '4:5',
        '1:1',
        '16:9',
      ]),
      supportedResolutions: ['720p', '1080p'],
      supportsReferenceImages: process.env.DROE_MEDIA_VIDEO_SUPPORTS_REFS !== 'false',
      maxReferenceImages: parseIntEnv('DROE_MEDIA_VIDEO_MAX_REFS', 4, 0, 12),
      supportsStartFrame: process.env.DROE_MEDIA_VIDEO_SUPPORTS_FRAMES !== 'false',
      supportsEndFrame: process.env.DROE_MEDIA_VIDEO_SUPPORTS_END_FRAME === 'true',
      supportsVideoExtension: process.env.DROE_MEDIA_VIDEO_SUPPORTS_EXTEND === 'true',
      maxExtensionClipSec: parseIntEnv('DROE_MEDIA_VIDEO_MAX_EXTEND_SEC', 10, 1, 60),
      maxExtensionChainSec: parseIntEnv('DROE_MEDIA_VIDEO_MAX_CHAIN_SEC', 30, 5, 180),
      supportsSeed: true,
      supportsAsyncPolling: true,
      maxPromptChars: parseIntEnv('DROE_MEDIA_VIDEO_MAX_PROMPT_CHARS', 2500, 300, 16000),
      missingEnvVars,
      statusNoteAr: configured
        ? `مهيأ على نقطة الاتصال ${endpoint!.hostname} (النموذج: ${model}) — يدعم الاستجابة المتزامنة وغير المتزامنة (Async Polling).`
        : 'لم يُضبط DROE_MEDIA_VIDEO_ENDPOINT / DROE_MEDIA_VIDEO_MODEL على الخادم بعد.',
    };
  }

  public async generateClip(request: VideoGenerationRequest): Promise<VideoGenerationResult> {
    const endpoint = this.getEndpoint();
    const model = this.getModelId();
    const apiKey = this.getApiKey();
    const caps = this.getCapabilities();

    if (!endpoint || !model) {
      throw new DroeEngineError({
        code: 'MODEL_NOT_CONFIGURED',
        messageAr:
          'لم يُضبط مزود الفيديو المخصص (DROE_MEDIA_VIDEO_ENDPOINT / DROE_MEDIA_VIDEO_MODEL) في إعدادات الخادم.',
        messageEn: 'Generic HTTP video provider is not configured.',
        retryable: false,
      });
    }

    const timeoutMs = parseIntEnv('DROE_MEDIA_VIDEO_TIMEOUT_MS', 300_000, 15_000, 900_000);
    const pollIntervalMs = parseIntEnv('DROE_MEDIA_VIDEO_POLL_INTERVAL_MS', 4_000, 500, 30_000);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const durationSec = Math.max(
      caps.minClipDurationSec,
      Math.min(caps.maxClipDurationSec, Math.round(request.durationSec))
    );

    const body: Record<string, unknown> = {
      model,
      prompt: request.prompt.slice(0, caps.maxPromptChars),
      duration_sec: durationSec,
      duration: durationSec,
      aspect_ratio: request.aspectRatio,
      resolution: request.resolution,
    };

    if (request.seed !== undefined) body.seed = request.seed;
    if (caps.supportsStartFrame && request.startFrame) {
      body.start_frame = `data:${request.startFrame.mimeType};base64,${request.startFrame.buffer.toString('base64')}`;
    }
    if (caps.supportsEndFrame && request.endFrame) {
      body.end_frame = `data:${request.endFrame.mimeType};base64,${request.endFrame.buffer.toString('base64')}`;
    }
    if (caps.supportsReferenceImages && request.referenceImages?.length) {
      body.reference_images = request.referenceImages
        .slice(0, caps.maxReferenceImages)
        .map((r) => ({
          mime_type: r.mimeType,
          data_url: `data:${r.mimeType};base64,${r.buffer.toString('base64')}`,
          label: r.label,
        }));
    }

    request.onProgress?.(`جارٍ إرسال طلب توليد المقطع إلى ${endpoint.hostname}...`);

    const startedAt = Date.now();
    const initialResp = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: request.signal ?? AbortSignal.timeout(Math.min(timeoutMs, 120_000)),
    });

    if (!initialResp.ok) {
      await initialResp.body?.cancel().catch(() => {});
      throw new DroeEngineError({
        code:
          initialResp.status === 401 || initialResp.status === 403
            ? 'MODEL_NOT_CONFIGURED'
            : initialResp.status === 429
              ? 'RATE_LIMITED'
              : 'PROVIDER_UNAVAILABLE',
        messageAr: `أعاد مزود الفيديو حالة خطأ (${initialResp.status}).`,
        messageEn: `HTTP video provider returned HTTP ${initialResp.status}.`,
        retryable: initialResp.status === 429 || initialResp.status >= 500,
      });
    }

    const ct = (initialResp.headers.get('content-type') || '').toLowerCase();
    if (ct.startsWith('video/')) {
      const buf = Buffer.from(await initialResp.arrayBuffer());
      return {
        buffer: buf,
        mimeType: ct.split(';')[0] || 'video/mp4',
        providerId: this.id,
        providerLabel: endpoint.hostname,
        actualDurationHintSec: durationSec,
      };
    }

    let json = (await initialResp.json().catch(() => null)) as Record<string, unknown> | null;
    if (!json) {
      throw new DroeEngineError({
        code: 'PROVIDER_UNAVAILABLE',
        messageAr: 'أعاد مزود الفيديو استجابة غير صالحة.',
        messageEn: 'Invalid JSON response from HTTP video provider.',
        retryable: true,
      });
    }

    const jobId = typeof json.id === 'string' ? json.id : typeof json.job_id === 'string' ? json.job_id : undefined;

    // Async job polling when provider returns queued/processing/status_url/poll_url
    const extractStatus = (obj: Record<string, unknown>): string =>
      typeof obj.status === 'string' ? obj.status.toLowerCase() : '';

    const extractVideoUrl = (obj: Record<string, unknown>): string | null => {
      if (typeof obj.video_url === 'string' && obj.video_url) return obj.video_url;
      if (typeof obj.url === 'string' && obj.url) return obj.url;
      if (obj.output && typeof obj.output === 'object' && obj.output !== null) {
        const out = obj.output as Record<string, unknown>;
        if (typeof out.video_url === 'string') return out.video_url;
        if (typeof out.url === 'string') return out.url;
      }
      if (Array.isArray(obj.data) && obj.data[0] && typeof obj.data[0] === 'object') {
        const first = obj.data[0] as Record<string, unknown>;
        if (typeof first.url === 'string') return first.url;
      }
      return null;
    };

    const extractB64 = (obj: Record<string, unknown>): string | null => {
      if (typeof obj.b64_json === 'string' && obj.b64_json) return obj.b64_json;
      if (Array.isArray(obj.data) && obj.data[0] && typeof obj.data[0] === 'object') {
        const first = obj.data[0] as Record<string, unknown>;
        if (typeof first.b64_json === 'string' && first.b64_json) return first.b64_json;
      }
      return null;
    };

    const pollTemplate = (process.env.DROE_MEDIA_VIDEO_STATUS_URL ?? '').trim();
    const rawPollUrl =
      (typeof json.poll_url === 'string' && json.poll_url) ||
      (typeof json.status_url === 'string' && json.status_url) ||
      (jobId && pollTemplate ? pollTemplate.replace('{id}', encodeURIComponent(jobId)) : '');

    let status = extractStatus(json);
    while (
      !extractVideoUrl(json) &&
      !extractB64(json) &&
      rawPollUrl &&
      ['queued', 'pending', 'processing', 'in_progress', 'running', 'starting'].includes(
        status
      )
    ) {
      if (request.signal?.aborted) {
        throw new DroeEngineError({
          code: 'ABORTED',
          messageAr: 'تم إلغاء توليد المقطع بناءً على طلبك.',
          messageEn: 'Video generation aborted.',
          retryable: false,
        });
      }
      if (Date.now() - startedAt > timeoutMs) {
        throw new DroeEngineError({
          code: 'PROVIDER_UNAVAILABLE',
          messageAr: 'انتهت مهلة انتظار اكتمال توليد الفيديو لدى المزود.',
          messageEn: 'Timed out polling async video generation job.',
          retryable: true,
        });
      }
      const safePollUrl = validateSafeMediaUrl(rawPollUrl);
      if (!safePollUrl) {
        throw new DroeEngineError({
          code: 'PROVIDER_UNAVAILABLE',
          messageAr: 'عنوان متابعة حالة الفيديو غير آمن أو غير صالح.',
          messageEn: 'Rejected unsafe poll URL.',
          retryable: false,
        });
      }
      request.onProgress?.(`المقطع قيد المعالجة لدى المزود (${status})...`);
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      const pollResp = await fetch(safePollUrl, {
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
        signal: request.signal ?? AbortSignal.timeout(30_000),
      });
      if (!pollResp.ok) {
        await pollResp.body?.cancel().catch(() => {});
        throw new DroeEngineError({
          code: 'PROVIDER_UNAVAILABLE',
          messageAr: `تعذر الاستعلام عن حالة المهمة (HTTP ${pollResp.status}).`,
          messageEn: `Polling returned HTTP ${pollResp.status}.`,
          retryable: pollResp.status >= 500,
        });
      }
      json = (await pollResp.json().catch(() => null)) as Record<string, unknown> | null;
      if (!json) break;
      status = extractStatus(json);
      if (['failed', 'error', 'cancelled', 'canceled'].includes(status)) {
        const errDetail =
          typeof json.error === 'string'
            ? json.error
            : typeof json.message === 'string'
              ? json.message
              : status;
        throw new DroeEngineError({
          code: 'PROVIDER_UNAVAILABLE',
          messageAr: `فشل توليد المقطع لدى المزود: ${errDetail}`,
          messageEn: `Async video job failed: ${errDetail}`,
          retryable: true,
        });
      }
    }

    if (json) {
      const b64 = extractB64(json);
      if (b64) {
        return {
          buffer: Buffer.from(b64, 'base64'),
          mimeType: 'video/mp4',
          providerId: this.id,
          providerLabel: endpoint.hostname,
          providerJobId: jobId,
          actualDurationHintSec: durationSec,
        };
      }
      const videoUrlRaw = extractVideoUrl(json);
      if (videoUrlRaw) {
        const safeVideoUrl = validateSafeMediaUrl(videoUrlRaw);
        if (!safeVideoUrl) {
          throw new DroeEngineError({
            code: 'PROVIDER_UNAVAILABLE',
            messageAr: 'رفض الخادم تنزيل رابط فيديو غير آمن.',
            messageEn: 'Rejected unsafe remote video URL.',
            retryable: false,
          });
        }
        request.onProgress?.('جارٍ تنزيل ملف الفيديو من المزود...');
        const dlResp = await fetch(safeVideoUrl, {
          signal: request.signal ?? AbortSignal.timeout(120_000),
        });
        if (!dlResp.ok) {
          throw new DroeEngineError({
            code: 'PROVIDER_UNAVAILABLE',
            messageAr: `تعذر تنزيل الفيديو من الرابط المرجع (HTTP ${dlResp.status}).`,
            messageEn: `Video download returned HTTP ${dlResp.status}.`,
            retryable: dlResp.status >= 500,
          });
        }
        const dlCt = (dlResp.headers.get('content-type') || 'video/mp4').split(';')[0]!;
        return {
          buffer: Buffer.from(await dlResp.arrayBuffer()),
          mimeType: dlCt.startsWith('video/') ? dlCt : 'video/mp4',
          providerId: this.id,
          providerLabel: endpoint.hostname,
          providerJobId: jobId,
          remoteUrl: safeVideoUrl.toString(),
          actualDurationHintSec: durationSec,
        };
      }
    }

    throw new DroeEngineError({
      code: 'PROVIDER_UNAVAILABLE',
      messageAr: 'لم يرجع مزود الفيديو ملفاً أو رابط فيديو صالحاً.',
      messageEn: 'HTTP video provider response lacked video url/data.',
      retryable: true,
    });
  }
}

/**
 * Planned multi-provider registry descriptors for external 3P APIs (Runway, Kling, fal.ai, Replicate).
 * Honestly reported as unconfigured until dedicated adapter keys are wired and supplied.
 */
function buildExternalProviderDescriptors(): ProviderCapabilities[] {
  return [
    {
      id: 'runway-extensible',
      displayName: 'Runway API (قيد الربط عند توفر المفتاح)',
      configured: false,
      minClipDurationSec: 5,
      maxClipDurationSec: 10,
      durationStepSec: 5,
      supportedAspectRatios: ['9:16', '16:9'],
      supportedResolutions: ['720p', '1080p'],
      supportsReferenceImages: true,
      maxReferenceImages: 3,
      supportsStartFrame: true,
      supportsEndFrame: false,
      supportsVideoExtension: false,
      maxExtensionClipSec: 0,
      maxExtensionChainSec: 0,
      supportsSeed: true,
      supportsAsyncPolling: true,
      maxPromptChars: 1000,
      missingEnvVars: ['RUNWAYML_API_SECRET'],
      statusNoteAr: 'واجهة المزود مجهّزة معمارياً؛ يمكن توصيله عبر DROE_MEDIA_VIDEO_ENDPOINT أو إضافة مفتاح Runway الرسمي.',
    },
    {
      id: 'fal-extensible',
      displayName: 'fal.ai / Kling / Luma (عبر موصّل HTTP المخصص)',
      configured: false,
      minClipDurationSec: 5,
      maxClipDurationSec: 10,
      durationStepSec: 5,
      supportedAspectRatios: ['9:16', '1:1', '16:9'],
      supportedResolutions: ['720p', '1080p'],
      supportsReferenceImages: true,
      maxReferenceImages: 4,
      supportsStartFrame: true,
      supportsEndFrame: true,
      supportsVideoExtension: false,
      maxExtensionClipSec: 0,
      maxExtensionChainSec: 0,
      supportsSeed: true,
      supportsAsyncPolling: true,
      maxPromptChars: 2500,
      missingEnvVars: ['DROE_MEDIA_VIDEO_ENDPOINT', 'DROE_MEDIA_VIDEO_MODEL', 'DROE_MEDIA_VIDEO_API_KEY'],
      statusNoteAr: 'يمكن ربط أي بوابة متوافقة مع REST/Async Polling عبر DROE_MEDIA_VIDEO_ENDPOINT دون تغيير الكود.',
    },
  ];
}

export class VideoProviderRegistry {
  private readonly providers: Map<string, VideoProviderPort> = new Map();

  constructor() {
    this.register(new GeminiOmniVideoProvider());
    this.register(new GenericHttpVideoProvider());
  }

  public register(provider: VideoProviderPort): void {
    this.providers.set(provider.id, provider);
  }

  public listCapabilities(): ProviderCapabilities[] {
    const active = [...this.providers.values()].map((p) => p.getCapabilities());
    return [...active, ...buildExternalProviderDescriptors()];
  }

  public resolveProvider(preferredId?: string): VideoProviderPort | null {
    const clean = (preferredId ?? '').trim();
    if (clean && clean !== 'auto') {
      const explicit = this.providers.get(clean);
      if (explicit && explicit.getCapabilities().configured) {
        return explicit;
      }
      return null;
    }
    // Auto-select first configured provider (Generic HTTP override takes precedence if explicitly configured)
    const httpProvider = this.providers.get('http-video-generic');
    if (httpProvider?.getCapabilities().configured) return httpProvider;
    const omniProvider = this.providers.get('gemini-omni-1.2-flash');
    if (omniProvider?.getCapabilities().configured) return omniProvider;
    return null;
  }

  public getCapabilitiesFor(preferredId?: string): ProviderCapabilities | null {
    const resolved = this.resolveProvider(preferredId);
    if (resolved) return resolved.getCapabilities();
    if (preferredId && preferredId !== 'auto') {
      return this.listCapabilities().find((c) => c.id === preferredId) ?? null;
    }
    return this.providers.get('gemini-omni-1.2-flash')?.getCapabilities() ?? null;
  }

  public listCompanionCapabilities(): CompanionCapability[] {
    const hasGemini = Boolean(getGeminiApiKey());
    const hasImgEndpoint = Boolean(
      validateSafeMediaUrl(process.env.DROE_MEDIA_IMAGE_ENDPOINT ?? '') &&
        process.env.DROE_MEDIA_IMAGE_MODEL?.trim()
    );
    const hasAudioEndpoint = Boolean(
      validateSafeMediaUrl(process.env.DROE_MEDIA_AUDIO_ENDPOINT ?? '') &&
        process.env.DROE_MEDIA_AUDIO_MODEL?.trim()
    );

    return [
      {
        kind: 'image',
        id: hasImgEndpoint ? 'http-image-generic' : 'gemini-3.1-flash-lite-image',
        displayName: hasImgEndpoint
          ? 'HTTP Image Endpoint'
          : 'Gemini 3.1 Flash Lite Image',
        configured: hasImgEndpoint || hasGemini,
        requiresPaidKey: !hasImgEndpoint,
        noteAr: hasImgEndpoint || hasGemini
          ? 'جاهز لتوليد الصور المرجعية للشخصيات والأماكن داخل Story Bible.'
          : 'غير مضبوط حالياً — يمكنك رفع صور مرجعية محلياً أو ضبط مفتاح Gemini المدفوع.',
      },
      {
        kind: 'tts',
        id: hasAudioEndpoint ? 'http-audio-generic' : 'gemini-3.8-flash-lite-tts',
        displayName: hasAudioEndpoint
          ? 'HTTP Audio Endpoint'
          : 'Gemini 3.8 Flash Lite TTS',
        configured: hasAudioEndpoint || hasGemini,
        noteAr: hasAudioEndpoint || hasGemini
          ? 'جاهز لتوليد التعليق الصوتي (WAV حقيقي 24kHz) لكل مشهد.'
          : 'غير مضبوط حالياً — يمكنك رفع ملفات تعليق صوتي يدوياً لكل مشهد.',
      },
      {
        kind: 'music',
        id: 'lyria-4',
        displayName: 'Lyria 4 (موسيقى أصلية)',
        configured: hasGemini,
        requiresPaidKey: true,
        noteAr: hasGemini
          ? 'جاهز لتوليد موسيقى خلفية أصلية (45 ثانية – 5 دقائق).'
          : 'غير مضبوط حالياً — يمكنك رفع ملف موسيقى خلفية (MP3/WAV) يدوياً.',
      },
      {
        kind: 'transcribe',
        id: 'gemini-3.5-transcribe',
        displayName: 'Gemini 3.5 Transcribe',
        configured: hasGemini,
        noteAr: hasGemini
          ? 'جاهز لتفريغ الصوتيات ومطابقة الترجمة.'
          : 'تُنشأ الترجمة تلقائياً من نصوص المشاهد وتوقيتات ffprobe الفعلية.',
      },
    ];
  }

  /**
   * Generates a real reference image for Story Bible characters/locations.
   */
  public async generateReferenceImage(
    prompt: string,
    aspectRatio: VideoAspectRatio = '1:1'
  ): Promise<{ buffer: Buffer; mimeType: string; providerLabel: string }> {
    const client = getMediaBetaClient();
    if (!client) {
      throw new DroeEngineError({
        code: 'MODEL_NOT_CONFIGURED',
        messageAr: 'لا يوجد مزود صور مهيأ على الخادم. ارفع صورة مرجعية من جهازك أو اضبط مفتاح Gemini.',
        messageEn: 'Image provider not configured.',
        retryable: false,
      });
    }
    let interaction: unknown;
    try {
      interaction = await client.interactions.create({
        model: 'gemini-3.1-flash-lite-image',
        input: prompt.slice(0, 2000),
        response_format: {
          type: 'image',
          aspect_ratio: aspectRatio,
        },
        store: false,
      });
    } catch (error) {
      throw mapGeminiMediaError(error, 'gemini-3.1-flash-lite-image');
    }
    const img = (interaction as {
      output_image?: { data?: string; mime_type?: string };
    }).output_image;
    if (!img?.data) {
      throw new DroeEngineError({
        code: 'PROVIDER_UNAVAILABLE',
        messageAr: 'لم يرجع مزود الصور صورة صالحة.',
        messageEn: 'No image output returned.',
        retryable: true,
      });
    }
    return {
      buffer: Buffer.from(img.data, 'base64'),
      mimeType: img.mime_type || 'image/png',
      providerLabel: 'gemini-3.1-flash-lite-image',
    };
  }

  /**
   * Generates real narration audio (WAV 24kHz mono 16-bit) using Gemini 3.8 TTS.
   */
  public async generateNarrationTts(input: {
    text: string;
    voice?: string;
    style?: string;
    language?: string;
  }): Promise<{ buffer: Buffer; mimeType: string; providerLabel: string }> {
    const client = getMediaBetaClient();
    if (!client) {
      throw new DroeEngineError({
        code: 'MODEL_NOT_CONFIGURED',
        messageAr:
          'مزود التعليق الصوتي غير مهيأ. ارفع ملفاً صوتياً للمشهد أو اضبط مفتاح Gemini.',
        messageEn: 'TTS provider not configured.',
        retryable: false,
      });
    }
    const ttsPayload: Record<string, unknown> = {
      model: 'gemini-3.8-flash-lite-tts',
      input: [
        {
          type: 'text',
          text: input.text.slice(0, 4000),
          annotations: [
            {
              type: 'speech_metadata',
              style: input.style || 'Clear, warm, natural storyteller',
            },
          ],
        },
      ],
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [
          {
            language: input.language?.includes('en') ? 'en-US' : 'ar-EG',
            voice: input.voice || 'Kore',
          },
        ],
      },
      store: false,
    };
    let interaction: unknown;
    try {
      interaction = await client.interactions.create(
        ttsPayload as Parameters<typeof client.interactions.create>[0]
      );
    } catch (error) {
      throw mapGeminiMediaError(error, 'gemini-3.8-flash-lite-tts');
    }
    const audio = (interaction as {
      output_audio?: { data?: string; mime_type?: string };
    }).output_audio;
    if (!audio?.data) {
      throw new DroeEngineError({
        code: 'PROVIDER_UNAVAILABLE',
        messageAr: 'لم يرجع مزود الصوت ملفاً صوتياً صالحاً.',
        messageEn: 'No TTS audio output returned.',
        retryable: true,
      });
    }
    return {
      buffer: Buffer.from(audio.data, 'base64'),
      mimeType: audio.mime_type || 'audio/wav',
      providerLabel: 'gemini-3.8-flash-lite-tts',
    };
  }

  /**
   * Generates real instrumental/background music via Lyria 4.
   */
  public async generateBackgroundMusic(
    prompt: string
  ): Promise<{ buffer: Buffer; mimeType: string; providerLabel: string }> {
    const client = getMediaBetaClient();
    if (!client) {
      throw new DroeEngineError({
        code: 'MODEL_NOT_CONFIGURED',
        messageAr: 'مزود الموسيقى (Lyria 4) غير مهيأ. يمكنك رفع ملف MP3 أو WAV للموسيقى يدوياً.',
        messageEn: 'Lyria 4 requires GEMINI_API_KEY.',
        retryable: false,
      });
    }
    let interaction: unknown;
    try {
      interaction = await client.interactions.create({
        model: 'lyria-4',
        input: prompt.slice(0, 2000),
      });
    } catch (error) {
      throw mapGeminiMediaError(error, 'lyria-4');
    }
    const audio = (interaction as {
      output_audio?: { data?: string; mime_type?: string };
    }).output_audio;
    if (!audio?.data) {
      throw new DroeEngineError({
        code: 'PROVIDER_UNAVAILABLE',
        messageAr: 'لم يرجع مزود الموسيقى مقطعاً صوتياً صالحاً.',
        messageEn: 'No Lyria audio returned.',
        retryable: true,
      });
    }
    return {
      buffer: Buffer.from(audio.data, 'base64'),
      mimeType: audio.mime_type || 'audio/mpeg',
      providerLabel: 'lyria-4',
    };
  }
}

export function extractReferenceBufferMime(
  ref: ReferenceImageInput
): ReferenceImageInput {
  const mime = ref.mimeType.startsWith('image/') ? ref.mimeType : 'image/png';
  return { ...ref, mimeType: mime };
}
