export default function App() {
  return (
    <main className="min-h-screen bg-neutral-950 text-neutral-100 flex items-center justify-center p-6">
      <div className="max-w-lg w-full border border-neutral-800 bg-neutral-900/60 rounded-xl p-8">
        <p className="text-xs font-mono uppercase tracking-widest text-neutral-400 mb-3">
          apodedx-stack/DROE-
        </p>
        <h1 className="text-3xl font-semibold tracking-tight text-white mb-2">
          DROE
        </h1>
        <p className="text-neutral-300 text-base leading-relaxed mb-6">
          DROE AI Project — Main development repository.
        </p>
        <div className="border-t border-neutral-800 pt-5 text-sm text-neutral-400 leading-relaxed">
          This repository contained only <code className="text-neutral-200 font-mono">README.md</code> and{' '}
          <code className="text-neutral-200 font-mono">.gitignore</code>. A minimal web runtime has been
          configured so the app boots and builds in AI Studio.
        </div>
      </div>
    </main>
  );
}
