export interface VoiceCapabilities {
  supportsSpeechToText: boolean;
  supportsTextToSpeech: boolean;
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
}

interface SpeechRecognitionEventLike {
  results?: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface SpeechRecognitionInstanceLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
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
  const supportsSpeechToText = getSpeechRecognitionConstructor() !== null;
  const supportsTextToSpeech =
    typeof window !== 'undefined' && 'speechSynthesis' in window;
  return {
    supportsSpeechToText,
    supportsTextToSpeech,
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
