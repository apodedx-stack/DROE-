import { UI_COPY } from '../constants/copy';

interface TopBarProps {
  hasMessages: boolean;
  onStartNewChat: () => void;
  onOpenConversations: () => void;
  onOpenSettings: () => void;
}

export function TopBar({
  hasMessages,
  onStartNewChat,
  onOpenConversations,
  onOpenSettings,
}: TopBarProps) {
  return (
    <header className="relative z-10 w-full shrink-0 border-b border-slate-200/80 bg-white/75 backdrop-blur-md dark:border-white/[0.07] dark:bg-[#07090f]/60">
      <div className="mx-auto flex h-13 max-w-4xl items-center justify-between gap-3 px-3.5 sm:h-14 sm:px-6">
        <span className="shrink-0 whitespace-nowrap text-lg font-semibold tracking-wide text-slate-900 dark:text-slate-100">
          {UI_COPY.brandName}
        </span>

        <nav
          aria-label="التنقل الرئيسي"
          className="flex items-center gap-1.5 sm:gap-2"
        >
          {hasMessages && (
            <button
              type="button"
              onClick={onStartNewChat}
              className="min-h-[38px] shrink-0 whitespace-nowrap rounded-lg border border-slate-200 bg-slate-100/80 px-2.5 py-1.5 text-xs font-medium text-slate-800 transition-colors duration-150 hover:bg-slate-200/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.09] dark:hover:text-white sm:px-3.5"
            >
              {UI_COPY.newChat}
            </button>
          )}

          <button
            type="button"
            onClick={onOpenConversations}
            className="min-h-[38px] shrink-0 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.09] dark:hover:text-white sm:px-3.5"
          >
            {UI_COPY.conversationsButton}
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            className="min-h-[38px] shrink-0 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.09] dark:hover:text-white sm:px-3.5"
          >
            {UI_COPY.settingsButton}
          </button>
        </nav>
      </div>
    </header>
  );
}
