interface WorkspaceWelcomeViewProps {
  onStartWorkspace: () => void;
  onBackToChat: () => void;
}

const WORKSPACE_CAPABILITIES: readonly string[] = [
  'إنشاء مشاريعك وتنظيمها.',
  'متابعة تقدم كل مشروع والخطوة القادمة.',
  'حفظ القرارات وأسباب اتخاذها.',
  'تسجيل المشكلات والعقبات ومتابعة حلولها.',
  'تنظيم المهام والإنجازات.',
  'مراجعة التحديثات المقترحة وقبولها أو رفضها.',
  'إضافة الملفات والروابط المرتبطة بالمشاريع.',
  'مراجعة السجل التاريخي لتطور المشاريع.',
  'أرشفة المشاريع واستعادتها.',
];

export function WorkspaceWelcomeView({
  onStartWorkspace,
  onBackToChat,
}: WorkspaceWelcomeViewProps) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center px-3.5 py-6 sm:px-6 sm:py-10">
      <section
        aria-labelledby="workspace-welcome-title"
        className="rounded-2xl border border-slate-200/90 bg-white/90 p-5 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#0d121d]/85 sm:p-8"
      >
        <h1
          id="workspace-welcome-title"
          className="text-xl font-semibold leading-relaxed text-slate-900 dark:text-slate-50 sm:text-2xl"
        >
          أهلاً بك في DROE – مساحة عملي
        </h1>

        <p className="mt-2.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
          مساحة عمل منظمة لحفظ ذاكرة مشاريعك المستمرة والرجوع إليها في أي وقت دون البدء من الصفر، حيث يمكنك:
        </p>

        <ol className="mt-5 grid gap-2.5 sm:grid-cols-2">
          {WORKSPACE_CAPABILITIES.map((item, index) => (
            <li
              key={item}
              className="flex items-start gap-2.5 rounded-xl border border-slate-200/80 bg-slate-50/80 px-3.5 py-2.5 text-sm leading-relaxed text-slate-800 dark:border-white/[0.07] dark:bg-white/[0.03] dark:text-slate-200"
            >
              <span className="mt-0.5 shrink-0 font-mono text-xs font-semibold text-indigo-600 tabular-nums dark:text-indigo-300">
                {index + 1}.
              </span>
              <span>{item}</span>
            </li>
          ))}
        </ol>

        <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-slate-200/80 pt-5 dark:border-white/[0.08]">
          <button
            type="button"
            onClick={onStartWorkspace}
            className="min-h-[44px] rounded-xl bg-indigo-600 px-6 py-2.5 text-sm font-medium text-white transition-colors duration-150 hover:bg-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 dark:bg-indigo-500 dark:hover:bg-indigo-400"
          >
            ابدأ الآن
          </button>

          <button
            type="button"
            onClick={onBackToChat}
            className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.09]"
          >
            العودة للمحادثة
          </button>
        </div>
      </section>
    </div>
  );
}
