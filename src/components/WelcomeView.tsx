import { UI_COPY } from '../constants/copy';

interface WelcomeViewProps {
  hint?: string;
  badge?: string;
}

export function WelcomeView({ hint, badge }: WelcomeViewProps = {}) {
  return (
    <section
      aria-label="الترحيب"
      className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center px-5 py-8 text-center sm:px-6"
    >
      {badge && (
        <span className="mb-3 rounded-lg border border-indigo-200 bg-indigo-50/80 px-2.5 py-1 text-[11px] font-medium text-indigo-700 dark:border-indigo-400/25 dark:bg-indigo-500/15 dark:text-indigo-200">
          {badge}
        </span>
      )}
      <h1 className="text-balance text-2xl font-semibold leading-relaxed tracking-normal text-slate-900 dark:text-slate-50 sm:text-3xl sm:leading-relaxed">
        {UI_COPY.welcomeTitle}
      </h1>
      <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-400 sm:text-base">
        {hint ?? UI_COPY.welcomeHint}
      </p>
    </section>
  );
}
