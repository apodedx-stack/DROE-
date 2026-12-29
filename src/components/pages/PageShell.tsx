import type { ReactNode } from 'react';
import {
  getSectionDefinition,
  type NavigationScope,
  type NavigationSubpage,
  type PrimarySectionId,
} from '../../core/navigation/navigationEngine';

interface PageShellProps<T extends NavigationSubpage = NavigationSubpage> {
  section: PrimarySectionId;
  subpage: T;
  scope: NavigationScope;
  title?: string;
  subtitle?: string;
  primaryAction?: ReactNode;
  onSelectSubpage: (subpage: T) => void;
  onBackToChat: () => void;
  onSwitchScope?: () => void;
  children: ReactNode;
}

export function PageShell<T extends NavigationSubpage = NavigationSubpage>({
  section,
  subpage,
  scope,
  title,
  subtitle,
  primaryAction,
  onSelectSubpage,
  onBackToChat,
  onSwitchScope,
  children,
}: PageShellProps<T>) {
  const def = getSectionDefinition(section);
  const currentSub = def.subpages.find((sp) => sp.id === subpage) ?? def.subpages[0]!;

  return (
    <div
      dir="rtl"
      className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-5 px-4 py-5 sm:px-6 sm:py-6"
    >
      {/* Header with breadcrumb + clean actions */}
      <div className="flex flex-col gap-4 border-b border-slate-200/80 pb-4 dark:border-white/[0.08]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
              <span>{def.label}</span>
              <span aria-hidden="true">/</span>
              <span className="font-medium text-slate-800 dark:text-slate-200">
                {currentSub.label}
              </span>
              {scope === 'developer' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-medium text-indigo-600 dark:text-indigo-300">
                    نطاق المطور المعزول
                  </span>
                </>
              )}
            </p>
            <h1 className="mt-1.5 text-xl font-semibold tracking-tight text-slate-900 text-balance dark:text-slate-50 sm:text-2xl">
              {title ?? currentSub.label}
            </h1>
            <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-600 dark:text-slate-400">
              {subtitle ?? currentSub.description}
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {primaryAction}
            {scope === 'developer' && section !== 'command' && onSwitchScope && (
              <button
                type="button"
                onClick={onSwitchScope}
                className="min-h-[38px] whitespace-nowrap rounded-xl border border-indigo-200 bg-indigo-50/80 px-3.5 py-2 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-100 dark:border-indigo-400/25 dark:bg-indigo-500/15 dark:text-indigo-200 dark:hover:bg-indigo-500/25"
              >
                الخروج من نطاق المطور
              </button>
            )}
            <button
              type="button"
              onClick={onBackToChat}
              className="min-h-[38px] whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.08]"
            >
              العودة للمحادثة
            </button>
          </div>
        </div>

        {/* Subpage navigation strip — single-line scrollable tabs */}
        {def.subpages.length > 1 && (
          <nav
            aria-label={`صفحات قسم ${def.label}`}
            className="droe-scroll -mx-1 flex items-center gap-1 overflow-x-auto px-1 pb-0.5"
          >
            {def.subpages.map((sp) => {
              const isActive = sp.id === subpage;
              return (
                <button
                  key={sp.id}
                  type="button"
                  id={`droe-subtab-${section}-${sp.id}`}
                  aria-current={isActive ? 'page' : undefined}
                  onClick={() => onSelectSubpage(sp.id as T)}
                  className={`min-h-[36px] shrink-0 whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 ${
                    isActive
                      ? 'bg-indigo-600 text-white dark:bg-indigo-500 dark:text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/[0.06] dark:hover:text-white'
                  }`}
                >
                  {sp.label}
                </button>
              );
            })}
          </nav>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-5">{children}</div>
    </div>
  );
}
