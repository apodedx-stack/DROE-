import { UI_COPY } from '../constants/copy';

export function WelcomeView() {
  return (
    <section
      aria-label="الترحيب"
      className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center px-5 py-8 text-center sm:px-6"
    >
      <h1 className="text-balance text-2xl font-semibold leading-relaxed tracking-normal text-slate-900 dark:text-slate-50 sm:text-3xl sm:leading-relaxed">
        {UI_COPY.welcomeTitle}
      </h1>
      <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-400 sm:text-base">
        {UI_COPY.welcomeHint}
      </p>
    </section>
  );
}
