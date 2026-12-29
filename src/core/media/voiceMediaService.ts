export type MicrophonePermissionState =
  | 'granted'
  | 'prompt'
  | 'denied'
  | 'unsupported'
  | 'insecure';

export interface VoiceCapabilities {
  supportsSpeechToText: boolean;
  supportsTextToSpeech: boolean;
  supportsMediaRecorder: boolean;
  isSecureContext: boolean;
  hasMediaDevices: boolean;
  hasGetUserMedia: boolean;
  supportsPermissionsApi: boolean;
}

export interface RecordedAudioResult {
  blob: Blob;
  mimeType: string;
  durationSec: number;
  transcript: string;
  transcriptionSource: 'browser_speech_recognition' | 'none';
  recognitionSupported: boolean;
  recognitionErrorCode?: string;
  hadInterimOnly?: boolean;
  noteAr: string;
}

export interface AudioRecordingSession {
  stop: () => Promise<RecordedAudioResult | null>;
  cancel: () => void;
}

export interface MediaGenerationPort {
  readonly status: 'unconfigured';
  generateMedia(input: {
    kind: 'image' | 'video' | 'audio';
    prompt: string;
  }): Promise<{ ok: false; reasonAr: string }>;
}

interface SpeechRecognitionAlternativeLike {
  transcript?: string;
}

interface SpeechRecognitionResultLike {
  0?: SpeechRecognitionAlternativeLike;
  isFinal?: boolean;
}

interface SpeechRecognitionEventLike {
  resultIndex?: number;
  results?: ArrayLike<SpeechRecognitionResultLike>;
}

export function extractRecognitionTranscriptParts(
  results: ArrayLike<SpeechRecognitionResultLike> | undefined
): { finalParts: string[]; interimText: string } {
  const finalParts: string[] = [];
  const interimParts: string[] = [];
  if (!results) {
    return { finalParts, interimText: '' };
  }
  for (let i = 0; i < results.length; i += 1) {
    const item = results[i];
    const text = item?.[0]?.transcript?.trim() ?? '';
    if (!text) continue;
    if (item?.isFinal === true) {
      finalParts.push(text);
    } else {
      interimParts.push(text);
    }
  }
  return {
    finalParts,
    interimText: interimParts.join(' ').trim(),
  };
}

export function mergeTranscriptIntoDraft(
  existingDraft: string,
  finalTranscript: string
): string {
  const cleanTranscript = finalTranscript.trim();
  if (!cleanTranscript) {
    return existingDraft;
  }
  const cleanExisting = existingDraft.trimEnd();
  if (!cleanExisting) {
    return cleanTranscript;
  }
  return `${cleanExisting} ${cleanTranscript}`;
}

export function mapSpeechRecognitionErrorAr(errorCode?: string): string {
  switch (errorCode) {
    case 'no-speech':
      return 'تم تسجيل المقطع الصوتي، لكن لم يُلتقط كلام واضح لتحويله إلى نص.';
    case 'audio-capture':
      return 'تعذر التقاط الصوت لمحرك تحويل الكلام بالتزامن مع التسجيل على هذا الجهاز. يمكنك تشغيل المقطع أو كتابة الرسالة يدوياً.';
    case 'network':
      return 'تعذر تحويل الصوت إلى نص بسبب خطأ في اتصال الشبكة بخدمة التعرف الصوتي في المتصفح.';
    case 'not-allowed':
    case 'service-not-allowed':
      return 'خدمة تحويل الصوت إلى نص غير مسموح بها في هذا المتصفح أو الإطار.';
    case 'language-not-supported':
      return 'اللغة العربية غير مدعومة في محرك التعرف الصوتي لهذا المتصفح.';
    default:
      return 'تم تسجيل المقطع الصوتي محلياً، لكن تعذر استخراج نص نهائي عبر المتصفح.';
  }
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface SpeechRecognitionInstanceLike {
  lang: string;
  continuous?: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstanceLike;

function getSpeechRecognitionConstructor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function detectVoiceCapabilities(): VoiceCapabilities {
  const hasWindow = typeof window !== 'undefined';
  const hasNavigator = typeof navigator !== 'undefined';
  const isSecureContext = hasWindow ? Boolean(window.isSecureContext) : false;
  const hasMediaDevices = hasNavigator && Boolean(navigator.mediaDevices);
  const hasGetUserMedia =
    hasMediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function';
  const supportsMediaRecorder =
    hasWindow && hasGetUserMedia && typeof window.MediaRecorder !== 'undefined';
  const supportsPermissionsApi =
    hasNavigator &&
    Boolean(navigator.permissions) &&
    typeof navigator.permissions.query === 'function';
  const supportsSpeechToText = getSpeechRecognitionConstructor() !== null;
  const supportsTextToSpeech = hasWindow && 'speechSynthesis' in window;

  return {
    supportsSpeechToText,
    supportsTextToSpeech,
    supportsMediaRecorder,
    isSecureContext,
    hasMediaDevices,
    hasGetUserMedia,
    supportsPermissionsApi,
  };
}

export async function queryMicrophonePermissionState(): Promise<MicrophonePermissionState> {
  const caps = detectVoiceCapabilities();
  if (!caps.isSecureContext) {
    return 'insecure';
  }
  if (!caps.hasGetUserMedia) {
    return 'unsupported';
  }
  if (!caps.supportsPermissionsApi) {
    return 'prompt';
  }
  try {
    const status = await navigator.permissions.query({
      name: 'microphone' as PermissionName,
    });
    if (
      status.state === 'granted' ||
      status.state === 'prompt' ||
      status.state === 'denied'
    ) {
      return status.state;
    }
    return 'prompt';
  } catch {
    return 'prompt';
  }
}

function selectPreferredAudioMimeType(): string | undefined {
  if (typeof window === 'undefined' || typeof window.MediaRecorder === 'undefined') {
    return undefined;
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  if (typeof window.MediaRecorder.isTypeSupported !== 'function') {
    return undefined;
  }
  return candidates.find((mime) => window.MediaRecorder.isTypeSupported(mime));
}

export function mapMicrophoneErrorAr(
  error: unknown,
  permissionState?: MicrophonePermissionState
): string {
  const name =
    error && typeof error === 'object' && 'name' in error
      ? String((error as { name?: unknown }).name ?? '')
      : '';
  const message =
    error && typeof error === 'object' && 'message' in error
      ? String((error as { message?: unknown }).message ?? '')
      : '';
  const lowerMessage = message.toLowerCase();

  if (name === 'SecurityError') {
    return 'المتصفح يمنع الوصول إلى الميكروفون في هذا السياق غير الآمن (يتطلب HTTPS أو localhost).';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'لم يُعثر على ميكروفون متصل بهذا الجهاز.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'الميكروفون مستخدم حالياً من تطبيق آخر أو تعذر فتحه.';
  }
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    if (
      lowerMessage.includes('permissions policy') ||
      lowerMessage.includes('feature policy') ||
      lowerMessage.includes('not allowed in this document') ||
      lowerMessage.includes('disallowed')
    ) {
      return 'تم حجب الميكروفون من سياسة الإطار (iframe) أو الصفحة وليس من اختيارك. افتح رابط التطبيق مباشرة عبر HTTPS أو فعّل صلاحية الميكروفون للإطار.';
    }
    if (permissionState === 'denied') {
      return 'إذن الميكروفون مرفوض مسبقاً لهذا الموقع، ولن يعرض المتصفح نافذة السماح مجدداً حتى تغيّره من إعدادات إذن الموقع في المتصفح.';
    }
    if (permissionState === 'prompt' || lowerMessage.includes('dismiss')) {
      return 'لم يُمنح إذن الميكروفون في نافذة المتصفح. اضغط على زر الميكروفون مجدداً للموافقة.';
    }
    return 'تعذر الحصول على إذن الميكروفون من المتصفح. حاول الضغط مجدداً، وإذا استمر الرفض دون ظهور نافذة السماح فغيّر إذن الموقع من إعدادات المتصفح.';
  }
  if (permissionState === 'insecure') {
    return 'الوصول إلى الميكروفون يتطلب اتصالاً آمناً عبر HTTPS أو localhost.';
  }
  if (permissionState === 'unsupported') {
    return 'هذا المتصفح أو WebView الحالي لا يدعم واجهة الميكروفون (navigator.mediaDevices.getUserMedia).';
  }
  return 'تعذر بدء تسجيل الصوت عبر الميكروفون على هذا الجهاز.';
}

/**
 * Starts a real MediaRecorder session after invoking navigator.mediaDevices.getUserMedia({ audio: true })
 * directly inside the user click gesture (no prior await) so browsers show their native permission prompt.
 * Checks Permissions API only after a rejection to deliver an accurate Arabic message.
 */
export async function startAudioRecordingSession(options: {
  language?: 'ar-SA' | 'en-US';
  maxDurationSec?: number;
  onInterimTranscript?: (preview: { finalText: string; interimText: string }) => void;
  onMaxDurationReached?: (result: RecordedAudioResult | null) => void;
  onError?: (messageAr: string) => void;
}): Promise<{ ok: true; session: AudioRecordingSession } | { ok: false; errorAr: string }> {
  const caps = detectVoiceCapabilities();
  if (!caps.isSecureContext) {
    return {
      ok: false,
      errorAr:
        'المتصفح يمنع الوصول إلى الميكروفون لأن الصفحة ليست في سياق آمن (HTTPS أو localhost).',
    };
  }
  if (!caps.hasMediaDevices || !caps.hasGetUserMedia) {
    return {
      ok: false,
      errorAr:
        'هذا المتصفح أو WebView الحالي لا يدعم واجهة الميكروفون (navigator.mediaDevices.getUserMedia).',
    };
  }
  if (!caps.supportsMediaRecorder) {
    return {
      ok: false,
      errorAr:
        'هذا المتصفح أو WebView الحالي لا يدعم تسجيل الصوت عبر MediaRecorder.',
    };
  }

  // IMPORTANT: Invoke getUserMedia synchronously inside the user-gesture stack (zero await before this line!)
  let streamPromise: Promise<MediaStream>;
  try {
    streamPromise = navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    const permState = await queryMicrophonePermissionState();
    return {
      ok: false,
      errorAr: mapMicrophoneErrorAr(error, permState),
    };
  }

  let stream: MediaStream;
  try {
    stream = await streamPromise;
  } catch (error) {
    const permState = await queryMicrophonePermissionState();
    return {
      ok: false,
      errorAr: mapMicrophoneErrorAr(error, permState),
    };
  }

  const preferredMime = selectPreferredAudioMimeType();
  let recorder: MediaRecorder;
  try {
    recorder = preferredMime
      ? new window.MediaRecorder(stream, { mimeType: preferredMime })
      : new window.MediaRecorder(stream);
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop());
    return {
      ok: false,
      errorAr: mapMicrophoneErrorAr(error),
    };
  }

  const chunks: BlobPart[] = [];
  const startedAt = Date.now();
  let settled = false;
  let cancelled = false;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;

  // Optional native browser SpeechRecognition captured alongside real recording
  const SpeechCtor = getSpeechRecognitionConstructor();
  let recognition: SpeechRecognitionInstanceLike | null = null;
  let recognitionActive = false;
  let stopping = false;
  let lastRecognitionError: string | undefined;
  let hadInterimText = false;
  const committedFinalParts: string[] = [];
  let currentFinalParts: string[] = [];
  let currentInterimText = '';
  let recognitionDoneResolve: (() => void) | null = null;
  const resolveRecognition = () => {
    const fn = recognitionDoneResolve;
    recognitionDoneResolve = null;
    fn?.();
  };
  const recognitionFinished = SpeechCtor
    ? new Promise<void>((resolve) => {
        recognitionDoneResolve = resolve;
      })
    : Promise.resolve();

  const buildFinalTranscript = () =>
    [...committedFinalParts, ...currentFinalParts]
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' ')
      .trim();

  const stopTracks = () => {
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        // Ignore track stop failures
      }
    });
  };

  if (SpeechCtor) {
    try {
      recognition = new SpeechCtor();
      recognition.lang = options.language ?? 'ar-SA';
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      recognition.onresult = (event) => {
        if (cancelled) return;
        const parsed = extractRecognitionTranscriptParts(event.results);
        currentFinalParts = parsed.finalParts;
        currentInterimText = parsed.interimText;
        if (parsed.interimText) {
          hadInterimText = true;
        }
        options.onInterimTranscript?.({
          finalText: buildFinalTranscript(),
          interimText: parsed.interimText,
        });
      };

      recognition.onerror = (event) => {
        const code = event?.error?.trim();
        if (code && code !== 'aborted') {
          lastRecognitionError = code;
        }
        // Preserve already-captured final results; never abort MediaRecorder.
      };

      recognition.onend = () => {
        recognitionActive = false;
        if (currentFinalParts.length > 0) {
          committedFinalParts.push(...currentFinalParts);
          currentFinalParts = [];
        }
        currentInterimText = '';
        if (!stopping && !cancelled && !lastRecognitionError) {
          // Notify live preview with preserved final text when browser ends early after a pause.
          options.onInterimTranscript?.({
            finalText: buildFinalTranscript(),
            interimText: '',
          });
        }
        resolveRecognition();
      };

      recognitionActive = true;
      recognition.start();
    } catch {
      recognition = null;
      recognitionActive = false;
      resolveRecognition();
    }
  }

  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) {
      chunks.push(event.data);
    }
  };

  recorder.onerror = () => {
    if (!cancelled) {
      options.onError?.('حدث خطأ أثناء تسجيل الصوت. أوقفنا التسجيل حفاظاً على سلامة البيانات.');
    }
  };

  const cleanupTimers = () => {
    if (maxTimer !== null) {
      clearTimeout(maxTimer);
      maxTimer = null;
    }
  };

  const finalizeStop = (): Promise<RecordedAudioResult | null> => {
    if (settled) {
      return Promise.resolve(null);
    }
    settled = true;
    stopping = true;
    cleanupTimers();

    const durationSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));

    const recorderStopped = new Promise<void>((resolve) => {
      if (recorder.state === 'inactive') {
        resolve();
        return;
      }
      recorder.addEventListener('stop', () => resolve(), { once: true });
      try {
        recorder.stop();
      } catch {
        resolve();
      }
    });

    if (recognition && recognitionActive) {
      try {
        recognition.stop();
      } catch {
        resolveRecognition();
      }
    } else {
      resolveRecognition();
    }

    // Wait up to 2500ms for cloud/browser SpeechRecognition to emit final Arabic onresult + onend.
    const waitRecognition = Promise.race([
      recognitionFinished,
      new Promise<void>((resolve) => setTimeout(resolve, 2500)),
    ]);

    return Promise.all([recorderStopped, waitRecognition]).then(() => {
      stopTracks();
      if (cancelled) {
        return null;
      }

      const finalMime = recorder.mimeType || preferredMime || 'audio/webm';
      const blob = new Blob(chunks, { type: finalMime });
      // Strictly commit FINAL transcripts only; never insert interim-only text into composer.
      const finalTranscript = buildFinalTranscript();
      const hadInterimOnly = !finalTranscript && (hadInterimText || Boolean(currentInterimText));

      if (finalTranscript) {
        return {
          blob,
          mimeType: finalMime,
          durationSec,
          transcript: finalTranscript,
          transcriptionSource: 'browser_speech_recognition',
          recognitionSupported: true,
          recognitionErrorCode: lastRecognitionError,
          hadInterimOnly: false,
          noteAr:
            'تم تحويل الصوت إلى نص نهائي ووضعه في حقل الرسالة للمراجعة والتعديل قبل الإرسال.',
        };
      }

      let noteAr: string;
      if (!SpeechCtor) {
        noteAr =
          'تم تسجيل المقطع الصوتي محلياً، لكن هذا المتصفح لا يدعم تحويل الصوت إلى نص (SpeechRecognition) ولا توجد خدمة STT متصلة بالخادم.';
      } else if (lastRecognitionError) {
        noteAr = mapSpeechRecognitionErrorAr(lastRecognitionError);
      } else if (hadInterimOnly) {
        noteAr =
          'تم تسجيل المقطع الصوتي والتقاط نتائج مؤقتة فقط قبل اكتمال التحويل النهائي، لذا لم يُدرج نص غير مؤكد في حقل الكتابة. حاول التحدث ببطء والانتظار لحظة قبل إيقاف التسجيل.';
      } else {
        noteAr =
          'تم تسجيل المقطع الصوتي محلياً، لكن لم يُلتقط نص نهائي واضح لتحويله. يمكنك تشغيل التسجيل أو حذفه أو الكتابة يدوياً.';
      }

      return {
        blob,
        mimeType: finalMime,
        durationSec,
        transcript: '',
        transcriptionSource: 'none',
        recognitionSupported: Boolean(SpeechCtor),
        recognitionErrorCode: lastRecognitionError,
        hadInterimOnly,
        noteAr,
      };
    });
  };

  const cancel = () => {
    if (settled) return;
    cancelled = true;
    settled = true;
    cleanupTimers();
    chunks.length = 0;
    if (recognition) {
      try {
        if (typeof recognition.abort === 'function') {
          recognition.abort();
        } else {
          recognition.stop();
        }
      } catch {
        // Ignore abort errors
      }
      resolveRecognition();
    }
    try {
      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
    } catch {
      // Ignore stop errors
    }
    stopTracks();
  };

  try {
    recorder.start(250);
  } catch (error) {
    cancel();
    return {
      ok: false,
      errorAr: mapMicrophoneErrorAr(error),
    };
  }

  const maxSec = options.maxDurationSec ?? 120;
  maxTimer = setTimeout(() => {
    void finalizeStop().then((result) => {
      options.onMaxDurationReached?.(result);
    });
  }, maxSec * 1000);

  return {
    ok: true,
    session: {
      stop: finalizeStop,
      cancel,
    },
  };
}

export function startVoiceDictation(options: {
  language?: 'ar-SA' | 'en-US';
  onTranscript: (text: string) => void;
  onError: (messageAr: string) => void;
  onEnd?: () => void;
}): (() => void) | null {
  const Ctor = getSpeechRecognitionConstructor();
  if (!Ctor) {
    options.onError(
      'الإدخال الصوتي المباشر (Web Speech API) غير مدعوم في هذا المتصفح أو داخل WebView الحالي.'
    );
    return null;
  }

  try {
    const recognition = new Ctor();
    recognition.lang = options.language ?? 'ar-SA';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      const text = event.results?.[0]?.[0]?.transcript?.trim() ?? '';
      if (text) {
        options.onTranscript(text);
      }
    };

    recognition.onerror = (event) => {
      const code = event.error ?? '';
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        options.onError('تم رفض إذن الميكروفون. فعّل الإذن من إعدادات المتصفح أو التطبيق.');
      } else if (code === 'no-speech') {
        options.onError('لم يُلتقط صوت واضح. حاول التحدث مجدداً.');
      } else {
        options.onError('تعذر إتمام التعرف الصوتي على هذا الجهاز.');
      }
    };

    recognition.onend = () => {
      options.onEnd?.();
    };

    recognition.start();
    return () => {
      try {
        recognition.stop();
      } catch {
        // Ignore already-stopped recognition instance
      }
    };
  } catch {
    options.onError('تعذر تشغيل الميكروفون على هذا المتصفح.');
    return null;
  }
}

export function stopSpeakingText(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return;
  }
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore cancellation failures
  }
}

export function speakTextAloud(
  text: string,
  callbacks: { onEnd?: () => void; onError?: (errorAr: string) => void } = {}
): { ok: boolean; errorAr?: string } {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return {
      ok: false,
      errorAr: 'النطق الصوتي غير مدعوم في هذا المتصفح أو داخل WebView الحالي.',
    };
  }
  const trimmed = text.trim();
  if (!trimmed) {
    return { ok: false, errorAr: 'لا يوجد نص لقراءته.' };
  }
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(trimmed.slice(0, 2000));
    utterance.lang = /[\u0600-\u06FF]/.test(trimmed) ? 'ar-SA' : 'en-US';
    utterance.onend = () => {
      callbacks.onEnd?.();
    };
    utterance.onerror = () => {
      callbacks.onError?.('تعذر إتمام النطق الصوتي على هذا الجهاز.');
    };
    window.speechSynthesis.speak(utterance);
    return { ok: true };
  } catch {
    return { ok: false, errorAr: 'تعذر تشغيل النطق الصوتي.' };
  }
}

/**
 * Honest contract for Image/Video/Audio generation providers.
 * Refuses to fabricate fake assets when no generation backend is configured.
 */
export const UNCONFIGURED_MEDIA_PORT: MediaGenerationPort = {
  status: 'unconfigured',
  async generateMedia({ kind }) {
    const label =
      kind === 'image' ? 'الصور' : kind === 'video' ? 'الفيديو' : 'الصوتيات';
    return {
      ok: false,
      reasonAr: `توليد ${label} غير مضبوط حالياً بمزود خارجي. لا ينتج DROE مخرجات وهمية عند غياب المزود.`,
    };
  },
};
