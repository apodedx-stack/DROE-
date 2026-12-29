import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import type { AppTheme } from '../config/appConfig';
import { UI_COPY } from '../constants/copy';
import { ChatToolsHub } from './ChatToolsHub';
import type { SettingsFocusSection, SettingsTab } from './SettingsSheet';

export type EngineUiConnectionStatus =
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'error';

interface TopBarProps {
  theme: AppTheme;
  onChangeTheme: (theme: AppTheme) => void;
  hasMessages: boolean;
  engineStatus?: EngineUiConnectionStatus;
  activeModelLabel?: string | null;
  attachmentsCount: number;
  webSourcesCount: number;
  isListeningVoice: boolean;
  isSpeakingTts: boolean;
  hasAssistantReply: boolean;
  pendingMemoriesCount: number;
  onStartNewChat: () => void;
  onOpenConversations: () => void;
  onOpenSettings: (tab: SettingsTab, focusSection?: SettingsFocusSection) => void;
  onAttachFileViaComposer: () => boolean;
  onAttachFileFromHub: (file: File) => Promise<void>;
  onToggleVoice: () => void;
  onToggleSpeakLastReply: () => void;
  onOpenWebSearch: () => void;
}

const ENGINE_STATUS_UI: Record<
  EngineUiConnectionStatus,
  { label: string; dotClass: string; textClass: string }
> = {
  connecting: {
    label: 'جارٍ الاتصال...',
    dotClass: 'bg-amber-500 animate-pulse',
    textClass: 'text-amber-700 dark:text-amber-300',
  },
  connected: {
    label: 'متصل بالنموذج',
    dotClass: 'bg-emerald-500',
    textClass: 'text-emerald-700 dark:text-emerald-300',
  },
  disconnected: {
    label: 'غير متصل',
    dotClass: 'bg-slate-400 dark:bg-slate-500',
    textClass: 'text-slate-600 dark:text-slate-400',
  },
  error: {
    label: 'خطأ في الاتصال',
    dotClass: 'bg-rose-500',
    textClass: 'text-rose-700 dark:text-rose-300',
  },
};

export function TopBar({
  theme,
  onChangeTheme,
  hasMessages,
  engineStatus = 'disconnected',
  activeModelLabel,
  attachmentsCount,
  webSourcesCount,
  isListeningVoice,
  isSpeakingTts,
  hasAssistantReply,
  pendingMemoriesCount,
  onStartNewChat,
  onOpenConversations,
  onOpenSettings,
  onAttachFileViaComposer,
  onAttachFileFromHub,
  onToggleVoice,
  onToggleSpeakLastReply,
  onOpenWebSearch,
}: TopBarProps) {
  const [isHubOpen, setIsHubOpen] = useState(false);
  const hubContainerRef = useRef<HTMLDivElement | null>(null);
  const hubFileInputRef = useRef<HTMLInputElement | null>(null);

  const statusInfo = ENGINE_STATUS_UI[engineStatus];
  const hasAttentionBadge =
    pendingMemoriesCount > 0 || isListeningVoice || isSpeakingTts;

  useEffect(() => {
    if (!isHubOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (hubContainerRef.current && target && !hubContainerRef.current.contains(target)) {
        setIsHubOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsHubOpen(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isHubOpen]);

  const handleAttachFileClick = () => {
    const handledByComposer = onAttachFileViaComposer();
    if (!handledByComposer) {
      hubFileInputRef.current?.click();
    }
  };

  const handleFallbackFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await onAttachFileFromHub(file);
  };

  return (
    <header className="relative z-30 w-full shrink-0 border-b border-slate-200/80 bg-white/75 backdrop-blur-md dark:border-white/[0.07] dark:bg-[#07090f]/60">
      <div
        dir="ltr"
        className="mx-auto grid h-13 max-w-4xl grid-cols-[1fr_auto_1fr] items-center gap-2 px-3 sm:h-14 sm:gap-3 sm:px-6"
      >
        <nav
          dir="ltr"
          aria-label="أدوات الشريط العلوي"
          className="flex shrink-0 items-center justify-self-start gap-1.5 sm:gap-2"
        >
          <input
            ref={hubFileInputRef}
            type="file"
            accept=".pdf,.docx,.xlsx,.xls,.csv,.txt,.md,.json,.png,.jpg,.jpeg,.webp"
            className="hidden"
            onChange={(e) => {
              void handleFallbackFileChange(e);
            }}
          />

          <div ref={hubContainerRef} className="relative">
            <button
              type="button"
              id="droe-tools-hub-trigger"
              aria-haspopup="dialog"
              aria-expanded={isHubOpen}
              aria-controls="droe-chat-tools-hub"
              aria-label="المزيد من الأدوات والخيارات"
              title="المزيد من الأدوات والخيارات"
              onClick={() => setIsHubOpen((prev) => !prev)}
              className={`relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 sm:h-10 sm:w-10 ${
                isHubOpen
                  ? 'border-indigo-500 bg-indigo-600 text-white dark:border-indigo-400/60 dark:bg-indigo-500'
                  : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-100 hover:text-slate-950 dark:border-white/10 dark:bg-white/[0.05] dark:text-slate-100 dark:hover:bg-white/[0.1] dark:hover:text-white'
              }`}
            >
              <svg
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
                className="h-5 w-5 shrink-0"
              >
                <circle cx="5" cy="12" r="1.8" />
                <circle cx="12" cy="12" r="1.8" />
                <circle cx="19" cy="12" r="1.8" />
              </svg>
              {hasAttentionBadge && (
                <span
                  aria-hidden="true"
                  className={`absolute right-1.5 top-1.5 h-2 w-2 rounded-full ${
                    isListeningVoice || isSpeakingTts
                      ? 'bg-rose-500 animate-pulse'
                      : 'bg-indigo-500 dark:bg-indigo-300'
                  }`}
                />
              )}
            </button>

            <ChatToolsHub
              isOpen={isHubOpen}
              onClose={() => setIsHubOpen(false)}
              theme={theme}
              onChangeTheme={onChangeTheme}
              hasMessages={hasMessages}
              engineStatus={engineStatus}
              activeModelLabel={activeModelLabel}
              attachmentsCount={attachmentsCount}
              webSourcesCount={webSourcesCount}
              isListeningVoice={isListeningVoice}
              isSpeakingTts={isSpeakingTts}
              hasAssistantReply={hasAssistantReply}
              onStartNewChat={onStartNewChat}
              onOpenSettings={onOpenSettings}
              onAttachFileClick={handleAttachFileClick}
              onToggleVoice={onToggleVoice}
              onToggleSpeakLastReply={onToggleSpeakLastReply}
              onOpenWebSearch={onOpenWebSearch}
            />
          </div>

          <button
            type="button"
            id="droe-new-chat-trigger"
            aria-label="محادثة جديدة"
            title="محادثة جديدة"
            onClick={onStartNewChat}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-800 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:border-white/10 dark:bg-white/[0.05] dark:text-slate-100 dark:hover:bg-white/[0.1] dark:hover:text-white sm:h-10 sm:w-10"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.9}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="h-[18px] w-[18px] shrink-0"
            >
              <path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
              <path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z" />
            </svg>
          </button>
        </nav>

        <div
          dir="rtl"
          className="flex min-w-0 items-center justify-center gap-1.5 justify-self-center sm:gap-2"
        >
          <span className="shrink-0 whitespace-nowrap text-base font-semibold tracking-wide text-slate-900 dark:text-slate-100 sm:text-lg">
            {UI_COPY.brandName}
          </span>
          <span
            role="status"
            aria-live="polite"
            title={
              activeModelLabel
                ? `${statusInfo.label} (${activeModelLabel})`
                : statusInfo.label
            }
            className={`inline-flex shrink-0 items-center gap-1.5 text-[11px] font-medium ${statusInfo.textClass}`}
          >
            <span
              aria-hidden="true"
              className={`h-2 w-2 shrink-0 rounded-full ${statusInfo.dotClass}`}
            />
            <span className="hidden whitespace-nowrap sm:inline">
              {statusInfo.label}
            </span>
          </span>
        </div>

        <div dir="ltr" className="flex shrink-0 items-center justify-self-end">
          <button
            type="button"
            id="droe-top-conversations-trigger"
            aria-label="المحادثات المحفوظة"
            title="المحادثات المحفوظة"
            onClick={onOpenConversations}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-800 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:border-white/10 dark:bg-white/[0.05] dark:text-slate-100 dark:hover:bg-white/[0.1] dark:hover:text-white sm:h-10 sm:w-10"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="h-[18px] w-[18px] shrink-0"
            >
              <line x1="4" y1="6" x2="20" y2="6" />
              <line x1="4" y1="12" x2="20" y2="12" />
              <line x1="4" y1="18" x2="20" y2="18" />
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
}
