import { useMemo } from 'react';
import type { AppTheme } from '../config/appConfig';
import { detectVoiceCapabilities } from '../core/media/voiceMediaService';
import type { SettingsFocusSection, SettingsTab } from './SettingsSheet';
import type { EngineUiConnectionStatus } from './TopBar';

interface ChatToolsHubProps {
  isOpen: boolean;
  onClose: () => void;
  theme: AppTheme;
  onChangeTheme: (theme: AppTheme) => void;
  hasMessages: boolean;
  engineStatus: EngineUiConnectionStatus;
  activeModelLabel?: string | null;
  attachmentsCount: number;
  webSourcesCount: number;
  isListeningVoice: boolean;
  isSpeakingTts: boolean;
  hasAssistantReply: boolean;
  onStartNewChat: () => void;
  onOpenSettings: (tab: SettingsTab, focusSection?: SettingsFocusSection) => void;
  onAttachFileClick: () => void;
  onToggleVoice: () => void;
  onToggleSpeakLastReply: () => void;
  onOpenWebSearch: () => void;
}

const ENGINE_STATUS_LABEL: Record<EngineUiConnectionStatus, string> = {
  connecting: 'جارٍ الاتصال',
  connected: 'متصل',
  disconnected: 'غير متصل',
  error: 'خطأ اتصال',
};

/**
 * Compact in-chat quick tools hub.
 * Full 7-section workspace navigation lives strictly in ConversationsDrawer
 * so functions are not duplicated across both menus.
 */
export function ChatToolsHub({
  isOpen,
  onClose,
  theme,
  onChangeTheme,
  hasMessages,
  engineStatus,
  activeModelLabel,
  attachmentsCount,
  webSourcesCount,
  isListeningVoice,
  isSpeakingTts,
  hasAssistantReply,
  onStartNewChat,
  onOpenSettings,
  onAttachFileClick,
  onToggleVoice,
  onToggleSpeakLastReply,
  onOpenWebSearch,
}: ChatToolsHubProps) {
  const voiceCaps = useMemo(() => detectVoiceCapabilities(), []);

  if (!isOpen) {
    return null;
  }

  const runAndClose = (action: () => void) => {
    onClose();
    action();
  };

  return (
    <div
      id="droe-chat-tools-hub"
      dir="rtl"
      role="dialog"
      aria-label="أدوات المحادثة السريعة"
      className="droe-scroll absolute left-0 top-full z-40 mt-2 max-h-[min(74dvh,32rem)] w-[min(21rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white/98 p-2.5 shadow-2xl shadow-slate-900/15 backdrop-blur-xl dark:border-white/10 dark:bg-[#0e1422]/98 dark:shadow-black/60"
    >
      <div className="mb-2 flex items-center justify-between gap-2 border-b border-slate-200/80 px-2 pb-2 dark:border-white/[0.08]">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            أدوات المحادثة السريعة
          </p>
          <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
            {activeModelLabel
              ? activeModelLabel
              : ENGINE_STATUS_LABEL[engineStatus]}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="min-h-[30px] shrink-0 whitespace-nowrap rounded-lg px-2.5 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/[0.08] dark:hover:text-white"
        >
          إغلاق
        </button>
      </div>

      <div className="space-y-2.5">
        <section aria-label="إجراءات الرسالة" className="space-y-0.5">
          <button
            type="button"
            onClick={() => {
              onAttachFileClick();
              onClose();
            }}
            className="flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:hover:bg-white/[0.06]"
          >
            <span className="font-medium text-slate-800 dark:text-slate-100">
              إرفاق ملف للرسالة
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {attachmentsCount > 0 ? `${attachmentsCount} مرفق` : 'PDF / مستند / صورة'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => runAndClose(onToggleVoice)}
            className="flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:hover:bg-white/[0.06]"
          >
            <span className="font-medium text-slate-800 dark:text-slate-100">
              {isListeningVoice ? 'إيقاف الإملاء الصوتي' : 'الإملاء الصوتي المباشر'}
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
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
            className="flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:hover:bg-white/[0.06]"
          >
            <span className="font-medium text-slate-800 dark:text-slate-100">
              {isSpeakingTts
                ? 'إيقاف القراءة الصوتية'
                : hasAssistantReply
                  ? 'قراءة آخر رد صوتياً'
                  : 'النطق الصوتي (TTS)'}
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {!voiceCaps.supportsTextToSpeech
                ? 'غير مدعوم'
                : isSpeakingTts
                  ? 'يقرأ الآن'
                  : 'متاح'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => runAndClose(onOpenWebSearch)}
            className="flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-start text-xs transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:hover:bg-white/[0.06]"
          >
            <span className="font-medium text-slate-800 dark:text-slate-100">
              بحث ويب فوري داخل المحادثة
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {webSourcesCount > 0 ? `${webSourcesCount} مصدر` : 'حي'}
            </span>
          </button>
        </section>

        <section
          aria-label="خيارات الجلسة"
          className="space-y-0.5 border-t border-slate-200/70 pt-2 dark:border-white/[0.07]"
        >
          <button
            type="button"
            disabled={!hasMessages}
            onClick={() => runAndClose(onStartNewChat)}
            className="flex min-h-[38px] w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-start text-xs transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/[0.06]"
          >
            <span className="font-medium text-slate-800 dark:text-slate-100">
              محادثة جديدة
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {hasMessages ? 'بدء' : 'فارغة'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => runAndClose(() => onOpenSettings('general', 'engine'))}
            className="flex min-h-[38px] w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-start text-xs transition-colors hover:bg-slate-100 dark:hover:bg-white/[0.06]"
          >
            <span className="font-medium text-slate-800 dark:text-slate-100">
              اختيار النموذج والمزود
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {ENGINE_STATUS_LABEL[engineStatus]}
            </span>
          </button>

          <button
            type="button"
            onClick={() =>
              runAndClose(() => onChangeTheme(theme === 'dark' ? 'light' : 'dark'))
            }
            className="flex min-h-[38px] w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-start text-xs transition-colors hover:bg-slate-100 dark:hover:bg-white/[0.06]"
          >
            <span className="font-medium text-slate-800 dark:text-slate-100">
              تبديل المظهر
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {theme === 'dark' ? 'داكن' : 'فاتح'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => runAndClose(() => onOpenSettings('general'))}
            className="flex min-h-[38px] w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-start text-xs transition-colors hover:bg-slate-100 dark:hover:bg-white/[0.06]"
          >
            <span className="font-medium text-slate-800 dark:text-slate-100">
              إعدادات الجلسة والنظام
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">فتح</span>
          </button>
        </section>

        <p className="border-t border-slate-200/70 px-2 pt-2 text-[11px] leading-5 text-slate-500 dark:border-white/[0.07] dark:text-slate-400">
          للتنقل بين الأقسام السبعة المستقلة افتح القائمة الجانبية من أعلى اليمين.
        </p>
      </div>
    </div>
  );
}
