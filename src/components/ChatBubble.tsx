import { useEffect, useState } from 'react';
import { UI_COPY } from '../constants/copy';
import {
  speakTextAloud,
  stopSpeakingText,
} from '../core/media/voiceMediaService';
import type { ChatMessage } from '../types/chat';

interface ChatBubbleProps {
  message: ChatMessage;
}

export function ChatBubble({ message }: ChatBubbleProps) {
  const isUser = message.role === 'user';
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const canSpeak = !isUser && !message.isError && message.content.trim().length > 0;

  useEffect(() => {
    return () => {
      if (isSpeaking) {
        stopSpeakingText();
      }
    };
  }, [isSpeaking]);

  const handleToggleSpeak = () => {
    if (isSpeaking) {
      stopSpeakingText();
      setIsSpeaking(false);
      return;
    }

    setVoiceError(null);
    setIsSpeaking(true);
    const res = speakTextAloud(message.content, {
      onEnd: () => setIsSpeaking(false),
      onError: (errMsg) => {
        setIsSpeaking(false);
        setVoiceError(errMsg);
      },
    });
    if (!res.ok) {
      setIsSpeaking(false);
      setVoiceError(res.errorAr ?? 'النطق الصوتي غير مدعوم في هذا المتصفح.');
    }
  };

  return (
    <article
      className={`flex w-full flex-col ${isUser ? 'items-end' : 'items-start'}`}
    >
      <div
        className={`w-full max-w-[90%] rounded-2xl border px-4 py-3.5 sm:max-w-[78%] sm:px-5 sm:py-4 ${
          isUser
            ? 'border-indigo-200 bg-indigo-50/90 text-slate-900 dark:border-indigo-400/20 dark:bg-[#151e32]/85 dark:text-slate-100'
            : 'border-slate-200/90 bg-white/90 text-slate-800 dark:border-white/[0.08] dark:bg-[#0d121d]/85 dark:text-slate-200'
        }`}
      >
        <div className="mb-1.5 flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-2">
            <span className="font-medium text-slate-700 dark:text-slate-300">
              {isUser ? UI_COPY.userLabel : UI_COPY.assistantLabel}
            </span>
            <span aria-hidden="true">·</span>
            <time className="font-mono tabular-nums" dateTime={message.timestamp}>
              {message.timestamp}
            </time>
          </div>

          {canSpeak && (
            <button
              type="button"
              onClick={handleToggleSpeak}
              className="rounded-md border border-slate-200/80 px-2 py-0.5 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.08]"
            >
              {isSpeaking ? 'إيقاف القراءة' : 'استماع'}
            </button>
          )}
        </div>

        {voiceError && (
          <p role="status" className="mb-2 text-[11px] text-amber-700 dark:text-amber-300">
            {voiceError}
          </p>
        )}

        <p
          dir={message.direction}
          className={`whitespace-pre-wrap break-words text-[15px] leading-7 tracking-[0.005em] sm:text-base ${
            message.direction === 'ltr' ? 'text-left' : 'text-right'
          }`}
        >
          {message.content}
        </p>
      </div>
    </article>
  );
}
