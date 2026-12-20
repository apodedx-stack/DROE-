import { useMemo } from 'react';
import type { AppTheme } from '../config/appConfig';
import type { MediaCapabilityStatusPayload } from '../core/engine/AIEnginePort';
import { detectVoiceCapabilities } from '../core/media/voiceMediaService';
import type { SettingsFocusSection, SettingsTab } from './SettingsSheet';
import type { EngineUiConnectionStatus } from './TopBar';

interface ChatToolsHubProps {
  isOpen: boolean;
  onClose: () => void;
  theme: AppTheme;
  onChangeTheme: (theme: AppTheme) => void;
  activeSurface: 'chat' | 'workspace' | 'developer';
  hasMessages: boolean;
  engineStatus: EngineUiConnectionStatus;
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
  onStartNewChat: () => void;
  onToggleWorkspace: () => void;
  onOpenConversations: () => void;
  onOpenSettings: (tab: SettingsTab, focusSection?: SettingsFocusSection) => void;
  onOpenDeveloperCenter: () => void;
  onAttachFileClick: () => void;
  onToggleVoice: () => void;
  onToggleSpeakLastReply: () => void;
  onOpenWebSearch: () => void;
}

const ENGINE_STATUS_BADGE: Record<EngineUiConnectionStatus, string> = {
  connecting: 'جارٍ الاتصال',
  connected: 'متصل',
  disconnected: 'غير متصل',
  error: 'خطأ اتصال',
};

export function ChatToolsHub({
  isOpen,
  onClose,
  theme,
  onChangeTheme,
  activeSurface,
  hasMessages,
  engineStatus,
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
  onStartNewChat,
  onToggleWorkspace,
  onOpenConversations,
  onOpenSettings,
  onOpenDeveloperCenter,
  onAttachFileClick,
  onToggleVoice,
  onToggleSpeakLastReply,
  onOpenWebSearch,
}: ChatToolsHubProps) {
  const voiceCaps = useMemo(() => detectVoiceCapabilities(), []);

  if (!isOpen) {
    return null;
  }

  const configuredMediaCount = mediaCapabilities.filter((c) => c.configured).length;
  const isWorkspaceOpen = activeSurface === 'workspace';
  const canStartNewChat = hasMessages || activeSurface !== 'chat';

  const runAndClose = (action: () => void) => {
    onClose();
    action();
  };

  return (
    <div
      id="droe-chat-tools-hub"
      role="dialog"
      aria-label="مركز أدوات وميزات DROE"
      className="droe-scroll absolute end-0 top-full z-40 mt-2 max-h-[min(78dvh,38rem)] w-[min(24.5rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white/98 p-2.5 shadow-2xl shadow-slate-900/15 backdrop-blur-xl dark:border-white/10 dark:bg-[#0e1422]/98 dark:shadow-black/60"
    >
      {/* Header strip inside hub */}
      <div className="mb-2 flex items-center justify-between gap-2 border-b border-slate-200/80 px-2 pb-2 dark:border-white/[0.08]">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            مركز أدوات محادثة DROE
          </p>
          <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
            {activeModelLabel
              ? `النموذج: ${activeModelLabel}`
              : ENGINE_STATUS_BADGE[engineStatus]}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="min-h-[32px] shrink-0 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.08] dark:hover:text-white"
        >
          إغلاق
        </button>
      </div>

      <div className="space-y-3">
        {/* 1. Files & Attachments */}
        <section aria-label="الملفات والمرفقات" className="space-y-1">
          <h3 className="px-2 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            الملفات والمرفقات
          </h3>
          <button
            type="button"
            onClick={() => {
              onAttachFileClick();
              onClose();
            }}
            className="flex min-h-[42px] w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:hover:bg-white/[0.06]"
          >
            <span className="flex min-w-0 items-center gap-2.5 font-medium text-slate-800 dark:text-slate-100">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400"
              >
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
              </svg>
              <span className="truncate">إرفاق وتحليل ملف</span>
            </span>
            <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
              {attachmentsCount > 0 ? `${attachmentsCount} مرفق` : 'PDF / مستند / صورة'}
            </span>
          </button>
        </section>

        {/* 2. Voice & Speech */}
        <section
          aria-label="الصوت والتحدث"
          className="space-y-1 border-t border-slate-200/70 pt-2.5 dark:border-white/[0.07]"
        >
          <h3 className="px-2 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            الصوت والتحدث
          </h3>
          <button
            type="button"
            onClick={() => runAndClose(onToggleVoice)}
            className="flex min-h-[42px] w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:hover:bg-white/[0.06]"
          >
            <span className="flex min-w-0 items-center gap-2.5 font-medium text-slate-800 dark:text-slate-100">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className={`h-4 w-4 shrink-0 ${
                  isListeningVoice
                    ? 'text-rose-500'
                    : 'text-indigo-600 dark:text-indigo-400'
                }`}
              >
                <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                <line x1="12" x2="12" y1="19" y2="22" />
              </svg>
              <span className="truncate">
                {isListeningVoice ? 'إيقاف الإملاء الصوتي' : 'الإدخال الصوتي المباشر'}
              </span>
            </span>
            <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
              {isListeningVoice
                ? 'جارٍ الاستماع'
                : voiceCaps.supportsSpeechToText
                  ? 'متاح'
                  : 'غير مدعوم'}
            </span>
          </button>

          <button
            type="button"
            onClick={() =>
              runAndClose(() => {
                if (hasAssistantReply) {
                  onToggleSpeakLastReply();
                } else {
                  onOpenSettings('general', 'media');
                }
              })
            }
            className="flex min-h-[42px] w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:hover:bg-white/[0.06]"
          >
            <span className="flex min-w-0 items-center gap-2.5 font-medium text-slate-800 dark:text-slate-100">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className={`h-4 w-4 shrink-0 ${
                  isSpeakingTts
                    ? 'text-rose-500'
                    : 'text-indigo-600 dark:text-indigo-400'
                }`}
              >
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
              </svg>
              <span className="truncate">
                {isSpeakingTts
                  ? 'إيقاف القراءة الصوتية'
                  : hasAssistantReply
                    ? 'قراءة آخر رد صوتياً'
                    : 'النطق الصوتي للردود (TTS)'}
              </span>
            </span>
            <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
              {!voiceCaps.supportsTextToSpeech
                ? 'غير مدعوم'
                : isSpeakingTts
                  ? 'يقرأ الآن'
                  : hasAssistantReply
                    ? 'تشغيل'
                    : 'على كل رسالة'}
            </span>
          </button>
        </section>

        {/* 3. Web Search */}
        <section
          aria-label="البحث على الإنترنت"
          className="space-y-1 border-t border-slate-200/70 pt-2.5 dark:border-white/[0.07]"
        >
          <h3 className="px-2 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            البحث على الإنترنت
          </h3>
          <button
            type="button"
            onClick={() => runAndClose(onOpenWebSearch)}
            className="flex min-h-[42px] w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:hover:bg-white/[0.06]"
          >
            <span className="flex min-w-0 items-center gap-2.5 font-medium text-slate-800 dark:text-slate-100">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400"
              >
                <circle cx="12" cy="12" r="10" />
                <line x1="2" x2="22" y1="12" y2="12" />
                <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
              </svg>
              <span className="truncate">البحث على الويب بمصادر موثقة</span>
            </span>
            <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
              {webSourcesCount > 0 ? `${webSourcesCount} مصدر` : 'بحث حي'}
            </span>
          </button>
        </section>

        {/* 4. Image & Video Generation */}
        <section
          aria-label="إنشاء الصور والفيديو"
          className="space-y-1 border-t border-slate-200/70 pt-2.5 dark:border-white/[0.07]"
        >
          <h3 className="px-2 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            إنشاء الصور والفيديو
          </h3>
          <button
            type="button"
            onClick={() => runAndClose(() => onOpenSettings('general', 'media'))}
            className="flex min-h-[42px] w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:hover:bg-white/[0.06]"
          >
            <span className="flex min-w-0 items-center gap-2.5 font-medium text-slate-800 dark:text-slate-100">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400"
              >
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>
              <span className="truncate">توليد الصور والفيديو والصوتيات</span>
            </span>
            <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
              {configuredMediaCount > 0
                ? `${configuredMediaCount} مهيأ`
                : 'فحص التوفر'}
            </span>
          </button>
        </section>

        {/* 5. AI Engine, Agents, Memory & Continuity */}
        <section
          aria-label="أدوات الذكاء الاصطناعي والوكلاء"
          className="space-y-1 border-t border-slate-200/70 pt-2.5 dark:border-white/[0.07]"
        >
          <h3 className="px-2 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            أدوات الذكاء الاصطناعي والوكلاء
          </h3>

          <button
            type="button"
            onClick={() => runAndClose(() => onOpenSettings('general', 'engine'))}
            className="flex min-h-[42px] w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:hover:bg-white/[0.06]"
          >
            <span className="flex min-w-0 items-center gap-2.5 font-medium text-slate-800 dark:text-slate-100">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400"
              >
                <rect x="4" y="4" width="16" height="16" rx="2" />
                <rect x="9" y="9" width="6" height="6" />
                <path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" />
              </svg>
              <span className="truncate">محرك الذكاء الاصطناعي والنماذج</span>
            </span>
            <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
              {ENGINE_STATUS_BADGE[engineStatus]}
            </span>
          </button>

          <button
            type="button"
            onClick={() => runAndClose(() => onOpenSettings('studio-agent', 'agent'))}
            className="flex min-h-[42px] w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:hover:bg-white/[0.06]"
          >
            <span className="flex min-w-0 items-center gap-2.5 font-medium text-slate-800 dark:text-slate-100">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400"
              >
                <path d="M12 8V4H8" />
                <rect width="16" height="12" x="4" y="8" rx="2" />
                <path d="M2 14h2M20 14h2M15 13v2M9 13v2" />
              </svg>
              <span className="truncate">وكيل المهام الذكي</span>
            </span>
            <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
              خطة بموافقتك
            </span>
          </button>

          <button
            type="button"
            onClick={() => runAndClose(() => onOpenSettings('memory'))}
            className="flex min-h-[42px] w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:hover:bg-white/[0.06]"
          >
            <span className="flex min-w-0 items-center gap-2.5 font-medium text-slate-800 dark:text-slate-100">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400"
              >
                <path d="M9.5 2A2.5 2.5 0 0 1 12 4.5v15a2.5 2.5 0 0 1-4.96.44 2.5 2.5 0 0 1-2.96-3.08 3 3 0 0 1-.34-5.58 2.5 2.5 0 0 1 1.32-4.24 2.5 2.5 0 0 1 1.98-3A2.5 2.5 0 0 1 9.5 2Z" />
                <path d="M14.5 2A2.5 2.5 0 0 0 12 4.5v15a2.5 2.5 0 0 0 4.96.44 2.5 2.5 0 0 0 2.96-3.08 3 3 0 0 0 .34-5.58 2.5 2.5 0 0 0-1.32-4.24 2.5 2.5 0 0 0-1.98-3A2.5 2.5 0 0 0 14.5 2Z" />
              </svg>
              <span className="truncate">الذاكرة طويلة المدى</span>
            </span>
            <span
              className={`shrink-0 text-[11px] ${
                pendingMemoriesCount > 0
                  ? 'font-semibold text-indigo-600 dark:text-indigo-300'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {pendingMemoriesCount > 0
                ? `${pendingMemoriesCount} بانتظار الموافقة`
                : 'سياقك المعتمد'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => runAndClose(onToggleWorkspace)}
            className="flex min-h-[42px] w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:hover:bg-white/[0.06]"
          >
            <span className="flex min-w-0 items-center gap-2.5 font-medium text-slate-800 dark:text-slate-100">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400"
              >
                <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
              </svg>
              <span className="truncate">
                {isWorkspaceOpen ? 'العودة إلى المحادثة' : 'مساحة عملي (Continuity)'}
              </span>
            </span>
            <span className="max-w-[9rem] truncate text-[11px] text-slate-500 dark:text-slate-400">
              {isWorkspaceOpen
                ? 'مفتوحة الآن'
                : linkedProjectName
                  ? linkedProjectName
                  : 'إدارة المشاريع'}
            </span>
          </button>
        </section>

        {/* 6. Creator Studio */}
        <section
          aria-label="الاستوديو والأدوات الإبداعية"
          className="space-y-1 border-t border-slate-200/70 pt-2.5 dark:border-white/[0.07]"
        >
          <h3 className="px-2 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            الاستوديو والأدوات الإبداعية
          </h3>
          <button
            type="button"
            onClick={() => runAndClose(() => onOpenSettings('studio-agent', 'studio'))}
            className="flex min-h-[42px] w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:hover:bg-white/[0.06]"
          >
            <span className="flex min-w-0 items-center gap-2.5 font-medium text-slate-800 dark:text-slate-100">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400"
              >
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4Z" />
              </svg>
              <span className="truncate">أستوديو المحتوى الإبداعي</span>
            </span>
            <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
              {studioItemsCount > 0 ? `${studioItemsCount} مسودة` : 'مقال / منشور / نص'}
            </span>
          </button>
        </section>

        {/* 7. Chat Settings & Options */}
        <section
          aria-label="الإعدادات والخيارات المتعلقة بالمحادثة"
          className="space-y-1 border-t border-slate-200/70 pt-2.5 dark:border-white/[0.07]"
        >
          <h3 className="px-2 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            الإعدادات والخيارات المتعلقة بالمحادثة
          </h3>

          <button
            type="button"
            disabled={!canStartNewChat}
            onClick={() => runAndClose(onStartNewChat)}
            className="flex min-h-[40px] w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/[0.06]"
          >
            <span className="flex min-w-0 items-center gap-2.5 font-medium text-slate-800 dark:text-slate-100">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400"
              >
                <path d="M12 5v14M5 12h14" />
              </svg>
              <span className="truncate">محادثة جديدة</span>
            </span>
            <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
              {canStartNewChat ? 'بدء حوار جديد' : 'حوار فارغ'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => runAndClose(onOpenConversations)}
            className="flex min-h-[40px] w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:hover:bg-white/[0.06]"
          >
            <span className="flex min-w-0 items-center gap-2.5 font-medium text-slate-800 dark:text-slate-100">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400"
              >
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
              <span className="truncate">المحادثات المحفوظة</span>
            </span>
            <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
              {conversationsCount} محادثة
            </span>
          </button>

          <button
            type="button"
            onClick={() =>
              runAndClose(() => onChangeTheme(theme === 'dark' ? 'light' : 'dark'))
            }
            className="flex min-h-[40px] w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:hover:bg-white/[0.06]"
          >
            <span className="flex min-w-0 items-center gap-2.5 font-medium text-slate-800 dark:text-slate-100">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400"
              >
                {theme === 'dark' ? (
                  <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                ) : (
                  <>
                    <circle cx="12" cy="12" r="4" />
                    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
                  </>
                )}
              </svg>
              <span className="truncate">
                المظهر: {theme === 'dark' ? 'الوضع الداكن' : 'الوضع الفاتح'}
              </span>
            </span>
            <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
              تبديل فوري
            </span>
          </button>

          <button
            type="button"
            onClick={() => runAndClose(() => onOpenSettings('backup'))}
            className="flex min-h-[40px] w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:hover:bg-white/[0.06]"
          >
            <span className="flex min-w-0 items-center gap-2.5 font-medium text-slate-800 dark:text-slate-100">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" x2="12" y1="15" y2="3" />
              </svg>
              <span className="truncate">النسخ الاحتياطي والاستيراد</span>
            </span>
            <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
              JSON محلي
            </span>
          </button>

          <button
            type="button"
            onClick={() => runAndClose(() => onOpenSettings('general'))}
            className="flex min-h-[40px] w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:hover:bg-white/[0.06]"
          >
            <span className="flex min-w-0 items-center gap-2.5 font-medium text-slate-800 dark:text-slate-100">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400"
              >
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
              <span className="truncate">إعدادات DROE العامة</span>
            </span>
            <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
              المظهر والنظام
            </span>
          </button>
        </section>

        <section
          aria-label="إدارة المطور"
          className="space-y-1 border-t border-indigo-200/80 pt-2.5 dark:border-indigo-400/20"
        >
          <h3 className="px-2 text-[11px] font-semibold text-indigo-600 dark:text-indigo-300">
            إدارة المطور
          </h3>
          <button
            type="button"
            id="droe-hub-developer-btn"
            onClick={() => runAndClose(onOpenDeveloperCenter)}
            className={`flex min-h-[42px] w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-start text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 ${
              activeSurface === 'developer'
                ? 'bg-indigo-50 text-indigo-900 dark:bg-indigo-500/20 dark:text-indigo-100'
                : 'hover:bg-indigo-50/70 dark:hover:bg-indigo-500/10'
            }`}
          >
            <span className="flex min-w-0 items-center gap-2.5 font-semibold text-indigo-700 dark:text-indigo-200">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-4 w-4 shrink-0"
              >
                <polyline points="16 18 22 12 16 6" />
                <polyline points="8 6 2 12 8 18" />
              </svg>
              <span className="truncate">المطور</span>
            </span>
            <span className="shrink-0 text-[11px] text-indigo-600 dark:text-indigo-300">
              {activeSurface === 'developer' ? 'مفتوحة الآن' : 'لوحة التحكم المباشرة'}
            </span>
          </button>
        </section>
      </div>
    </div>
  );
}
