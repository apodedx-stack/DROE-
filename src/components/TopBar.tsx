import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import type { AppTheme } from '../config/appConfig';
import { UI_COPY } from '../constants/copy';
import type { MediaCapabilityStatusPayload } from '../core/engine/AIEnginePort';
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
  activeSurface: 'chat' | 'workspace' | 'developer';
  engineStatus?: EngineUiConnectionStatus;
  activeModelLabel?: string | null;
  conversationsCount: number;
  studioItemsCount: number;
  pendingMemoriesCount: number;
  attachmentsCount: number;
  webSourcesCount: number;
  isListeningVoice: boolean;
  isSpeakingTts: boolean;
  hasAssistantReply: boolean;
  mediaCapabilities: MediaCapabilityStatusPayload[];
  linkedProjectName?: string | null;
  onToggleWorkspace: () => void;
  onStartNewChat: () => void;
  onOpenConversations: () => void;
  onOpenSettings: (tab: SettingsTab, focusSection?: SettingsFocusSection) => void;
  onOpenDeveloperCenter: () => void;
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
  activeSurface,
  engineStatus = 'disconnected',
  activeModelLabel,
  conversationsCount,
  studioItemsCount,
  pendingMemoriesCount,
  attachmentsCount,
  webSourcesCount,
  isListeningVoice,
  isSpeakingTts,
  hasAssistantReply,
  mediaCapabilities,
  linkedProjectName,
  onToggleWorkspace,
  onStartNewChat,
  onOpenConversations,
  onOpenSettings,
  onOpenDeveloperCenter,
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
      <div className="mx-auto flex h-13 max-w-4xl items-center justify-between gap-2 px-3 sm:h-14 sm:gap-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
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
            className={`inline-flex items-center gap-1.5 truncate text-[11px] font-medium ${statusInfo.textClass}`}
          >
            <span
              aria-hidden="true"
              className={`h-2 w-2 shrink-0 rounded-full ${statusInfo.dotClass}`}
            />
            <span className="truncate">{statusInfo.label}</span>
          </span>
        </div>

        <nav aria-label="مركز أدوات المحادثة" className="flex items-center">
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
              onClick={() => setIsHubOpen((prev) => !prev)}
              className={`inline-flex min-h-[38px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 rtl:flex-row-reverse sm:px-3.5 ${
                isHubOpen
                  ? 'border-indigo-500 bg-indigo-600 text-white dark:border-indigo-400/60 dark:bg-indigo-500'
                  : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-100 hover:text-slate-950 dark:border-white/10 dark:bg-white/[0.05] dark:text-slate-100 dark:hover:bg-white/[0.1] dark:hover:text-white'
              }`}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-4 w-4 shrink-0"
              >
                <line x1="4" y1="6" x2="20" y2="6" />
                <line x1="4" y1="12" x2="20" y2="12" />
                <line x1="4" y1="18" x2="20" y2="18" />
              </svg>
              <span>مركز الأدوات</span>
              {hasAttentionBadge && (
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 shrink-0 rounded-full ${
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
              activeSurface={activeSurface}
              hasMessages={hasMessages}
              engineStatus={engineStatus}
              activeModelLabel={activeModelLabel}
              conversationsCount={conversationsCount}
              studioItemsCount={studioItemsCount}
              pendingMemoriesCount={pendingMemoriesCount}
              attachmentsCount={attachmentsCount}
              webSourcesCount={webSourcesCount}
              isListeningVoice={isListeningVoice}
              isSpeakingTts={isSpeakingTts}
              hasAssistantReply={hasAssistantReply}
              mediaCapabilities={mediaCapabilities}
              linkedProjectName={linkedProjectName}
              onStartNewChat={onStartNewChat}
              onToggleWorkspace={onToggleWorkspace}
              onOpenConversations={onOpenConversations}
              onOpenSettings={onOpenSettings}
              onOpenDeveloperCenter={onOpenDeveloperCenter}
              onAttachFileClick={handleAttachFileClick}
              onToggleVoice={onToggleVoice}
              onToggleSpeakLastReply={onToggleSpeakLastReply}
              onOpenWebSearch={onOpenWebSearch}
            />
          </div>
        </nav>
      </div>
    </header>
  );
}
