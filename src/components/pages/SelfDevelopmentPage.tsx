import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import {
  SelfDevClient,
  SelfDevClientError,
} from '../../core/selfdev/selfDevClient';
import { detectTextDirection } from '../../utils/textDirection';

export interface SelfDevChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  direction: 'rtl' | 'ltr';
  isError?: boolean;
}

export interface SelfDevelopmentPageProps {
  /** Kept optional for route compatibility; no navigation buttons are rendered inside this chat surface. */
  onBackToChat?: () => void;
  /** Optional initial messages for SSR/testing. */
  initialMessages?: SelfDevChatMessage[];
  /** Optional pre-configured client instance. */
  client?: SelfDevClient;
}

export const INITIAL_SELF_DEV_WELCOME_TEXT =
  'أهلاً، أنا DROE في مساحة التطوير الذاتي. اسألني عن حالة المشروع أو النماذج أو التدريب.';

export function shouldSubmitSelfDevKeyDown(params: {
  key: string;
  shiftKey: boolean;
  isComposing?: boolean;
}): boolean {
  return params.key === 'Enter' && !params.shiftKey && !params.isComposing;
}

function formatCurrentTime(): string {
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
}

function createMessageId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function createInitialWelcomeMessage(): SelfDevChatMessage {
  return {
    id: 'sd_welcome',
    role: 'assistant',
    content: INITIAL_SELF_DEV_WELCOME_TEXT,
    timestamp: formatCurrentTime(),
    direction: 'rtl',
  };
}

/**
 * Isolated natural-language Arabic RTL conversation space for DROE Self-Development.
 *
 * - Starts with a short welcome message only (no auto-dumped inspection summary or prompt list).
 * - Always shows a clear 40×40 circular Send button with a white upward arrow on mobile & desktop,
 *   in both light and dark modes.
 * - Supports clicking Send, pressing Enter to send, and Shift+Enter for a newline.
 * - Strictly read-only server inspection (`/api/self-dev/chat`).
 */
export function SelfDevelopmentPage({
  initialMessages,
  client: injectedClient,
}: SelfDevelopmentPageProps) {
  const client = useMemo(
    () => injectedClient ?? new SelfDevClient(),
    [injectedClient]
  );

  const [messages, setMessages] = useState<SelfDevChatMessage[]>(() =>
    initialMessages && initialMessages.length > 0
      ? initialMessages
      : [createInitialWelcomeMessage()]
  );
  const [input, setInput] = useState('');
  const [isInspecting, setIsInspecting] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const isSendingRef = useRef(false);

  const inputDirection = input.trim() ? detectTextDirection(input) : 'rtl';
  const canSend = input.trim().length > 0 && !isInspecting;

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }, [input]);

  useEffect(() => {
    if (messages.length <= 1 && !isInspecting) return;
    bottomRef.current?.scrollIntoView({
      behavior: isInspecting ? 'auto' : 'smooth',
      block: 'end',
    });
  }, [messages.length, isInspecting]);

  const submitMessage = async () => {
    const trimmed = input.trim();
    if (!trimmed || isSendingRef.current) return;

    isSendingRef.current = true;
    const userMessage: SelfDevChatMessage = {
      id: createMessageId('sd_user'),
      role: 'user',
      content: trimmed,
      timestamp: formatCurrentTime(),
      direction: detectTextDirection(trimmed),
    };

    const historySnapshot = messages
      .filter((m) => !m.isError && m.id !== 'sd_welcome')
      .slice(-10)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, userMessage]);
    setInput('');
    setIsInspecting(true);

    try {
      const response = await client.sendChatMessage(trimmed, historySnapshot);
      const assistantMessage: SelfDevChatMessage = {
        id: createMessageId('sd_asst'),
        role: 'assistant',
        content: response.replyAr,
        timestamp: formatCurrentTime(),
        direction: detectTextDirection(response.replyAr),
      };
      setMessages((prev) => [...prev, assistantMessage]);
    } catch (error) {
      const errorText =
        error instanceof SelfDevClientError
          ? error.messageAr
          : 'تعذر إتمام الفحص حالياً. أعد المحاولة بعد لحظات.';
      setMessages((prev) => [
        ...prev,
        {
          id: createMessageId('sd_err'),
          role: 'assistant',
          content: errorText,
          timestamp: formatCurrentTime(),
          direction: 'rtl',
          isError: true,
        },
      ]);
    } finally {
      setIsInspecting(false);
      isSendingRef.current = false;
      textareaRef.current?.focus();
    }
  };

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitMessage();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      shouldSubmitSelfDevKeyDown({
        key: event.key,
        shiftKey: event.shiftKey,
        isComposing: event.nativeEvent.isComposing,
      })
    ) {
      event.preventDefault();
      void submitMessage();
    }
  };

  return (
    <div
      dir="rtl"
      className="flex h-full min-h-0 flex-1 flex-col bg-[#f8fafc] text-slate-900 dark:bg-[#07090f] dark:text-slate-100"
    >
      {/* Scrollable conversation stream */}
      <div className="droe-scroll flex flex-1 flex-col overflow-y-auto overscroll-contain">
        <section
          aria-label="محادثة تطوير ذاتي"
          aria-live="polite"
          className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 px-4 py-5 sm:gap-5 sm:px-6 sm:py-8"
        >
          {messages.map((message) => {
            const isUser = message.role === 'user';
            return (
              <article
                key={message.id}
                className={`flex w-full flex-col ${isUser ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`w-full max-w-[90%] rounded-2xl border px-4 py-3.5 sm:max-w-[78%] sm:px-5 sm:py-4 ${
                    isUser
                      ? 'border-indigo-200 bg-indigo-50/90 text-slate-900 dark:border-indigo-400/20 dark:bg-[#151e32]/85 dark:text-slate-100'
                      : message.isError
                        ? 'border-rose-200/90 bg-rose-50/80 text-rose-900 dark:border-rose-400/25 dark:bg-rose-500/10 dark:text-rose-200'
                        : 'border-slate-200/90 bg-white/90 text-slate-800 dark:border-white/[0.08] dark:bg-[#0d121d]/85 dark:text-slate-200'
                  }`}
                >
                  <div className="mb-1.5 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      {isUser ? 'أنت' : 'DROE'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <time className="font-mono tabular-nums" dateTime={message.timestamp}>
                      {message.timestamp}
                    </time>
                  </div>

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
          })}

          {isInspecting && (
            <div className="flex w-full justify-start">
              <div
                role="status"
                aria-label="جارٍ التحقق"
                className="inline-flex min-h-[44px] items-center rounded-2xl border border-slate-200/90 bg-white/90 px-4 py-3 dark:border-white/[0.08] dark:bg-[#0d121d]/85 sm:px-5"
              >
                <span className="sr-only">جارٍ التحقق</span>
                <span aria-hidden="true" className="flex items-center gap-1.5">
                  <span className="droe-typing-dot h-2 w-2 rounded-full bg-slate-500 dark:bg-indigo-300/80" />
                  <span className="droe-typing-dot h-2 w-2 rounded-full bg-slate-500 dark:bg-indigo-300/80" />
                  <span className="droe-typing-dot h-2 w-2 rounded-full bg-slate-500 dark:bg-indigo-300/80" />
                </span>
              </div>
            </div>
          )}

          <div ref={bottomRef} />
        </section>
      </div>

      {/* Composer with always-visible 40×40 circular Send button (white upward arrow) */}
      <footer className="relative z-10 w-full shrink-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1.5 sm:px-6 sm:pb-4">
        <div className="mx-auto w-full max-w-3xl">
          <form
            dir="ltr"
            onSubmit={handleFormSubmit}
            className="flex items-end gap-2 rounded-2xl border border-slate-200 bg-white/95 p-1.5 backdrop-blur-md transition-colors duration-150 focus-within:border-indigo-500/50 dark:border-white/[0.1] dark:bg-[#0e1422]/90 dark:focus-within:border-indigo-400/40 sm:p-2"
          >
            <button
              type="submit"
              id="droe-selfdev-send-trigger"
              disabled={!canSend}
              aria-label="إرسال الرسالة"
              title="إرسال"
              className="my-0.5 inline-flex h-10 w-10 min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-full bg-indigo-600 text-white transition-all duration-150 ease-out hover:bg-indigo-500 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-[18px] w-[18px] text-white"
              >
                <path d="M12 19V5" />
                <path d="M6 11l6-6 6 6" />
              </svg>
            </button>

            <label htmlFor="droe-selfdev-chat-input" className="sr-only">
              اكتب رسالتك
            </label>
            <textarea
              ref={textareaRef}
              id="droe-selfdev-chat-input"
              rows={1}
              dir={inputDirection}
              enterKeyHint="send"
              inputMode="text"
              autoCapitalize="sentences"
              autoCorrect="on"
              spellCheck
              disabled={isInspecting}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="اكتب رسالتك هنا..."
              className={`max-h-[168px] min-h-[40px] min-w-0 flex-1 resize-none bg-transparent px-2 py-2 text-base leading-6 text-slate-900 placeholder:text-slate-400 focus:outline-none disabled:opacity-60 dark:text-slate-100 dark:placeholder:text-slate-500 sm:min-h-[44px] sm:py-2.5 ${
                inputDirection === 'ltr' ? 'text-left' : 'text-right'
              }`}
            />
          </form>
        </div>
      </footer>
    </div>
  );
}
