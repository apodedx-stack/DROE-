import { APP_CONFIG, type AppTheme } from '../config/appConfig';
import { UI_COPY } from '../constants/copy';
import { DROE_MODULE_REGISTRY } from '../modules/registry';

interface SettingsSheetProps {
  isOpen: boolean;
  theme: AppTheme;
  onChangeTheme: (theme: AppTheme) => void;
  onClose: () => void;
}

export function SettingsSheet({
  isOpen,
  theme,
  onChangeTheme,
  onClose,
}: SettingsSheetProps) {
  if (!isOpen) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={UI_COPY.settingsTitle}
      className="fixed inset-0 z-40 flex items-end justify-center p-0 sm:items-center sm:p-4"
    >
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 bg-slate-950/55 backdrop-blur-xs"
      />

      <div className="relative z-50 flex max-h-[88dvh] w-full max-w-xl flex-col rounded-t-2xl border border-slate-200 bg-white text-slate-900 dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100 sm:rounded-2xl">
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 px-5 dark:border-white/[0.08]">
          <h2 className="text-base font-semibold">{UI_COPY.settingsTitle}</h2>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] rounded-lg px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:text-slate-400 dark:hover:bg-white/[0.07] dark:hover:text-slate-100"
          >
            {UI_COPY.close}
          </button>
        </div>

        <div className="droe-scroll flex-1 space-y-6 overflow-y-auto p-5">
          <section aria-labelledby="settings-appearance-heading">
            <h3
              id="settings-appearance-heading"
              className="text-sm font-semibold text-slate-900 dark:text-slate-100"
            >
              {UI_COPY.appearanceSectionTitle}
            </h3>
            <div className="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-slate-100 p-1.5 dark:bg-white/[0.04]">
              <button
                type="button"
                onClick={() => onChangeTheme('dark')}
                className={`min-h-[42px] rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                  theme === 'dark'
                    ? 'bg-slate-900 text-white dark:bg-indigo-500'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                }`}
              >
                {UI_COPY.darkModeLabel}
              </button>
              <button
                type="button"
                onClick={() => onChangeTheme('light')}
                className={`min-h-[42px] rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                  theme === 'light'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                }`}
              >
                {UI_COPY.lightModeLabel}
              </button>
            </div>
          </section>

          <section
            aria-labelledby="settings-architecture-heading"
            className="border-t border-slate-200 pt-5 dark:border-white/[0.08]"
          >
            <h3
              id="settings-architecture-heading"
              className="text-sm font-semibold text-slate-900 dark:text-slate-100"
            >
              {UI_COPY.architectureSectionTitle}
            </h3>
            <div className="mt-3 space-y-2.5 text-sm">
              {APP_CONFIG.supportedTracks.map((track) => (
                <div
                  key={track.id}
                  className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 dark:border-white/[0.07] dark:bg-white/[0.02]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-900 dark:text-slate-100">
                      {track.label}
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {track.id === APP_CONFIG.releaseTrack ? 'المسار الحالي' : 'مستقبلاً'}
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                    {track.description}
                  </p>
                </div>
              ))}
            </div>
          </section>

          <section
            aria-labelledby="settings-modules-heading"
            className="border-t border-slate-200 pt-5 dark:border-white/[0.08]"
          >
            <h3
              id="settings-modules-heading"
              className="text-sm font-semibold text-slate-900 dark:text-slate-100"
            >
              {UI_COPY.modulesSectionTitle}
            </h3>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              {UI_COPY.modulesSectionHint}
            </p>
            <ul className="mt-3 divide-y divide-slate-200 rounded-xl border border-slate-200 dark:divide-white/[0.07] dark:border-white/[0.07]">
              {DROE_MODULE_REGISTRY.map((mod) => (
                <li key={mod.id} className="p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      {mod.nameAr}
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {UI_COPY.modulePlannedBadge}
                      {mod.requiresUserConsent ? ` · ${UI_COPY.moduleConsentRequired}` : ''}
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                    {mod.summaryAr}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
