import { DroeEngineError } from '../core/ErrorHandler.ts';
import { validateSafeServerEndpoint } from '../providers/OpenWeightHttpProvider.ts';

export type MediaAssetKind = 'image' | 'audio' | 'video';

export interface MediaCapabilityStatus {
  kind: MediaAssetKind;
  configured: boolean;
  providerLabel: string;
  modelId: string | null;
  noteAr: string;
}

export interface MediaGenerationOutput {
  kind: MediaAssetKind;
  mimeType: string;
  url?: string;
  dataUrl?: string;
  providerLabel: string;
}

function validateMediaEndpoint(rawUrl: string): URL | null {
  if (!rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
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

export function getMediaProvidersStatus(): MediaCapabilityStatus[] {
  const imageEndpoint = validateMediaEndpoint(
    process.env.DROE_MEDIA_IMAGE_ENDPOINT ?? ''
  );
  const imageModel = process.env.DROE_MEDIA_IMAGE_MODEL?.trim() || null;

  const audioEndpoint = validateMediaEndpoint(
    process.env.DROE_MEDIA_AUDIO_ENDPOINT ?? ''
  );
  const audioModel = process.env.DROE_MEDIA_AUDIO_MODEL?.trim() || null;

  const videoEndpoint = validateMediaEndpoint(
    process.env.DROE_MEDIA_VIDEO_ENDPOINT ?? ''
  );
  const videoModel = process.env.DROE_MEDIA_VIDEO_MODEL?.trim() || null;

  return [
    {
      kind: 'image',
      configured: Boolean(imageEndpoint && imageModel),
      providerLabel: imageEndpoint ? 'Server Media Image Endpoint' : 'غير مضبوط',
      modelId: imageModel,
      noteAr:
        imageEndpoint && imageModel
          ? 'مزود الصور مهيأ على الخادم وجاهز للاختبار.'
          : 'لم يُضبط مزود توليد صور على الخادم (DROE_MEDIA_IMAGE_ENDPOINT / DROE_MEDIA_IMAGE_MODEL).',
    },
    {
      kind: 'audio',
      configured: Boolean(audioEndpoint && audioModel),
      providerLabel: audioEndpoint ? 'Server Media Audio Endpoint' : 'غير مضبوط',
      modelId: audioModel,
      noteAr:
        audioEndpoint && audioModel
          ? 'مزود توليد الصوتيات مهيأ على الخادم وجاهز للاختبار.'
          : 'توليد الصوتيات عبر الخادم غير مضبوط؛ النطق المحلي بالمتصفح متاح كبديل.',
    },
    {
      kind: 'video',
      configured: Boolean(videoEndpoint && videoModel),
      providerLabel: videoEndpoint ? 'Server Media Video Endpoint' : 'غير مضبوط',
      modelId: videoModel,
      noteAr:
        videoEndpoint && videoModel
          ? 'مزود توليد الفيديو مهيأ على الخادم وجاهز للاختبار.'
          : 'لم يُضبط مزود توليد فيديو على الخادم (DROE_MEDIA_VIDEO_ENDPOINT / DROE_MEDIA_VIDEO_MODEL).',
    },
  ];
}

export async function generateMediaAsset(input: {
  kind: MediaAssetKind;
  prompt: string;
}): Promise<MediaGenerationOutput> {
  const prompt = input.prompt.trim();
  if (!prompt || prompt.length < 3 || prompt.length > 600) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: 'وصف الوسائط يجب أن يكون بين 3 و600 حرف.',
      messageEn: 'Media prompt must be between 3 and 600 characters.',
      retryable: false,
    });
  }

  const endpointRaw =
    input.kind === 'image'
      ? process.env.DROE_MEDIA_IMAGE_ENDPOINT ?? ''
      : input.kind === 'audio'
        ? process.env.DROE_MEDIA_AUDIO_ENDPOINT ?? ''
        : process.env.DROE_MEDIA_VIDEO_ENDPOINT ?? '';

  const modelId =
    input.kind === 'image'
      ? process.env.DROE_MEDIA_IMAGE_MODEL?.trim() ?? ''
      : input.kind === 'audio'
        ? process.env.DROE_MEDIA_AUDIO_MODEL?.trim() ?? ''
        : process.env.DROE_MEDIA_VIDEO_MODEL?.trim() ?? '';

  const apiKey =
    input.kind === 'image'
      ? process.env.DROE_MEDIA_IMAGE_API_KEY?.trim() ?? ''
      : input.kind === 'audio'
        ? process.env.DROE_MEDIA_AUDIO_API_KEY?.trim() ?? ''
        : process.env.DROE_MEDIA_VIDEO_API_KEY?.trim() ?? '';

  const endpoint = validateMediaEndpoint(endpointRaw);
  if (!endpoint || !modelId) {
    throw new DroeEngineError({
      code: 'MODEL_NOT_CONFIGURED',
      messageAr:
        'مزود توليد الوسائط غير مضبوط في متغيرات الخادم بعد. لا ينتج DROE وسائط وهمية.',
      messageEn: `Media provider for ${input.kind} is not configured in server env.`,
      retryable: false,
    });
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  let body: Record<string, unknown>;
  if (input.kind === 'image') {
    body = { model: modelId, prompt, n: 1, size: '1024x1024' };
  } else if (input.kind === 'audio') {
    body = { model: modelId, input: prompt, voice: 'alloy' };
  } else {
    body = { model: modelId, prompt };
  }

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    });
  } catch (error) {
    throw new DroeEngineError(
      {
        code: 'PROVIDER_UNAVAILABLE',
        messageAr: 'تعذر الوصول إلى مزود توليد الوسائط على الخادم.',
        messageEn: 'Unable to reach server media provider.',
        retryable: true,
      },
      error
    );
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new DroeEngineError({
      code: response.status === 401 || response.status === 403 ? 'MODEL_NOT_CONFIGURED' : 'PROVIDER_UNAVAILABLE',
      messageAr: `أعاد مزود الوسائط حالة خطأ (${response.status}).`,
      messageEn: `Media provider returned HTTP ${response.status}.`,
      retryable: response.status >= 500,
    });
  }

  const ct = (response.headers.get('content-type') || '').toLowerCase();
  if (input.kind === 'audio' && ct.startsWith('audio/')) {
    const buf = Buffer.from(await response.arrayBuffer());
    return {
      kind: 'audio',
      mimeType: ct.split(';')[0],
      dataUrl: `data:${ct.split(';')[0]};base64,${buf.toString('base64')}`,
      providerLabel: endpoint.hostname,
    };
  }

  const json = (await response.json().catch(() => null)) as {
    url?: string;
    data?: Array<{ url?: string; b64_json?: string }>;
  } | null;

  const firstItem = json?.data?.[0];
  if (firstItem?.url && (firstItem.url.startsWith('https://') || firstItem.url.startsWith('http://'))) {
    return {
      kind: input.kind,
      mimeType: input.kind === 'image' ? 'image/png' : 'video/mp4',
      url: firstItem.url,
      providerLabel: endpoint.hostname,
    };
  }
  if (firstItem?.b64_json) {
    const mimeType =
      input.kind === 'video'
        ? 'video/mp4'
        : input.kind === 'audio'
          ? 'audio/mpeg'
          : 'image/png';
    return {
      kind: input.kind,
      mimeType,
      dataUrl: `data:${mimeType};base64,${firstItem.b64_json}`,
      providerLabel: endpoint.hostname,
    };
  }
  if (json?.url && (json.url.startsWith('https://') || json.url.startsWith('http://'))) {
    return {
      kind: input.kind,
      mimeType: input.kind === 'video' ? 'video/mp4' : 'image/png',
      url: json.url,
      providerLabel: endpoint.hostname,
    };
  }

  throw new DroeEngineError({
    code: 'PROVIDER_UNAVAILABLE',
    messageAr: 'استلم الخادم استجابة غير متوقعة من مزود الوسائط.',
    messageEn: 'Unexpected response payload from media provider.',
    retryable: true,
  });
}
