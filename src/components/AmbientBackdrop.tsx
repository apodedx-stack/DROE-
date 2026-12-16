export function AmbientBackdrop() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 overflow-hidden bg-[#f8fafc] transition-colors duration-300 dark:bg-[#07090f]"
    >
      <div
        className="droe-ambient-one absolute -top-36 -right-24 h-[26rem] w-[26rem] rounded-full blur-3xl sm:h-[34rem] sm:w-[34rem] opacity-55 dark:opacity-100"
        style={{
          background:
            'radial-gradient(circle, rgba(79, 102, 186, 0.24) 0%, rgba(48, 69, 134, 0.08) 55%, transparent 72%)',
        }}
      />
      <div
        className="droe-ambient-two absolute -bottom-40 -left-24 h-[28rem] w-[28rem] rounded-full blur-3xl sm:h-[36rem] sm:w-[36rem] opacity-55 dark:opacity-100"
        style={{
          background:
            'radial-gradient(circle, rgba(20, 108, 128, 0.2) 0%, rgba(19, 75, 90, 0.07) 55%, transparent 72%)',
        }}
      />
      <div
        className="droe-ambient-three absolute top-1/3 left-1/2 h-[22rem] w-[22rem] -translate-x-1/2 rounded-full blur-3xl sm:h-[28rem] sm:w-[28rem] opacity-50 dark:opacity-100"
        style={{
          background:
            'radial-gradient(circle, rgba(96, 82, 168, 0.18) 0%, rgba(64, 52, 114, 0.05) 58%, transparent 74%)',
        }}
      />
      <div className="absolute inset-0 bg-gradient-to-b from-white/30 via-transparent to-slate-100/75 dark:from-[#07090f]/35 dark:via-transparent dark:to-[#07090f]/80" />
    </div>
  );
}
