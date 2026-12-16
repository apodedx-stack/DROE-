import { useEffect, useRef } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { UI_COPY } from '../constants/copy';
import { detectTextDirection } from '../utils/textDirection';

interface MessageComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  isGenerating: boolean;
}

export function MessageComposer({
  value,
  onChange,
  onSubmit,
  onStop,
  isGenerating,
}: MessageComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const inputDirection = value.trim() ? detectTextDirection(value) : 'rtl';
  const canSend = value.trim().length > 0 && !isGenerating;

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) {
      return;
    }
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }, [value]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isGenerating) {
      onStop();
      return;
    }
    if (canSend) {
      onSubmit();
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (canSend) {
        onSubmit();
      }
    }
  };

  return (
    <footer className="relative z-10 w-full shrink-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2 sm:px-6 sm:pb-4">
      <div className="mx-auto w-full max-w-3xl">
        <form
          onSubmit={handleSubmit}
          className="flex items-end gap-2.5 rounded-2xl border border-slate-200 bg-white/95 p-2 backdrop-blur-md transition-colors duration-150 focus-within:border-indigo-500/50 dark:border-white/[0.1] dark:bg-[#0e1422]/90 dark:focus-within:border-indigo-400/40 sm:gap-3 sm:p-2.5"
        >
          <label htmlFor="droe-composer-input" className="sr-only">
            {UI_COPY.inputAriaLabel}
          </label>
          <textarea
            ref={textareaRef}
            id="droe-composer-input"
            rows={1}
            dir={inputDirection}
            enterKeyHint="send"
            inputMode="text"
            autoCapitalize="sentences"
            autoCorrect="on"
            spellCheck
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={UI_COPY.inputPlaceholder}
            className={`max-h-[168px] min-h-[44px] flex-1 resize-none bg-transparent px-3 py-2.5 text-base leading-6 text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500 ${
              inputDirection === 'ltr' ? 'text-left' : 'text-right'
            }`}
          />

          {isGenerating ? (
            <button
              type="submit"
              className="min-h-[44px] shrink-0 whitespace-nowrap rounded-xl border border-rose-500/30 bg-rose-500/15 px-5 py-2.5 text-sm font-medium text-rose-700 transition-colors duration-150 hover:bg-rose-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 dark:border-rose-400/30 dark:bg-rose-500/20 dark:text-rose-200 dark:hover:bg-rose-500/30"
            >
              {UI_COPY.stop}
            </button>
          ) : (
            <button
              type="submit"
              disabled={!canSend}
              className="min-h-[44px] shrink-0 whitespace-nowrap rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white transition-colors duration-150 hover:bg-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400 dark:bg-indigo-500 dark:hover:bg-indigo-400 dark:disabled:bg-white/[0.06] dark:disabled:text-slate-500"
            >
              {UI_COPY.send}
            </button>
          )}
        </form>

        <p className="mt-2 hidden text-center text-xs text-slate-500 dark:text-slate-500 sm:block">
          {UI_COPY.keyboardHint}
        </p>
      </div>
    </footer>
  );
}
