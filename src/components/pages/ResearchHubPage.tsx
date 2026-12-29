import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import type {
  ExtractedAttachmentPayload,
  StudioGenerateOutputPayload,
  VerifiedWebSearchSource,
} from '../../core/engine/AIEnginePort';
import { EngineClientError, type HttpEngineAdapter } from '../../core/engine/HttpEngineAdapter';
import type {
  NavigationScope,
  ResearchSubpage,
} from '../../core/navigation/navigationEngine';
import {
  loadSavedResearchSources,
  saveResearchSources,
  type SavedResearchSource,
} from '../../storage/researchStorage';
import type { StudioContentFormat } from '../../types/studio';
import { PageShell } from './PageShell';

interface ResearchHubPageProps {
  scope: NavigationScope;
  subpage: ResearchSubpage;
  searchQuery: string;
  webSources: VerifiedWebSearchSource[];
  engineAdapter: HttpEngineAdapter;
  onSelectSubpage: (subpage: ResearchSubpage) => void;
  onSearchQueryChange: (query: string) => void;
  onSearchWeb: (
    query: string
  ) => Promise<{ ok: boolean; errorMessage?: string; count?: number }>;
  onGenerateStudioDraft: (
    topic: string,
    format: StudioContentFormat,
    tone?: string
  ) => Promise<StudioGenerateOutputPayload>;
  onSaveReportToStudio: (payload: {
    title: string;
    format: StudioContentFormat;
    body?: string;
  }) => { ok: boolean; errorMessage?: string };
  onOpenFilesLibrary: () => void;
  onOpenStudioDesigns: () => void;
  onBackToChat: () => void;
  onSwitchScope: () => void;
}

function downloadTextFile(filename: string, content: string, mime = 'text/markdown;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function ResearchHubPage({
  scope,
  subpage,
  searchQuery,
  webSources,
  engineAdapter,
  onSelectSubpage,
  onSearchQueryChange,
  onSearchWeb,
  onGenerateStudioDraft,
  onSaveReportToStudio,
  onOpenFilesLibrary,
  onOpenStudioDesigns,
  onBackToChat,
  onSwitchScope,
}: ResearchHubPageProps) {
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(webSources.length > 0);
  const [notice, setNotice] = useState<string | null>(null);

  const [savedSources, setSavedSources] = useState<SavedResearchSource[]>(() =>
    loadSavedResearchSources()
  );

  const [isExtracting, setIsExtracting] = useState(false);
  const [isIndexing, setIsIndexing] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [extracted, setExtracted] = useState<ExtractedAttachmentPayload | null>(null);
  const lastFileRef = useRef<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Real structured report generator (uses DROE engine /api/engine/studio/generate)
  const [reportTopic, setReportTopic] = useState('');
  const [reportNotes, setReportNotes] = useState('');
  const [reportTitle, setReportTitle] = useState('');
  const [reportBody, setReportBody] = useState('');
  const [reportBusy, setReportBusy] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  useEffect(() => {
    saveResearchSources(savedSources);
  }, [savedSources]);

  const savedUrlSet = new Set(savedSources.map((s) => s.url));

  const toggleSaveSource = (source: VerifiedWebSearchSource) => {
    setNotice(null);
    setSavedSources((prev) => {
      if (prev.some((item) => item.url === source.url)) {
        setNotice('تمت إزالة المصدر من المحفوظات.');
        return prev.filter((item) => item.url !== source.url);
      }
      setNotice('تم حفظ المصدر محلياً بنجاح.');
      return [{ ...source, savedAt: Date.now() }, ...prev];
    });
  };

  const handleCopy = async (text: string, okMsg: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(okMsg);
    } catch {
      setNotice('تعذر النسخ التلقائي إلى الحافظة.');
    }
  };

  const handleWebSearchSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const clean = searchQuery.trim();
    if (clean.length < 2) {
      setSearchError('أدخل عبارة بحث من حرفين على الأقل.');
      return;
    }
    setSearchError(null);
    setNotice(null);
    setIsSearching(true);
    try {
      const res = await onSearchWeb(clean);
      setHasSearched(true);
      if (!res.ok) {
        setSearchError(res.errorMessage ?? 'تعذر البحث على الويب.');
      }
    } finally {
      setIsSearching(false);
    }
  };

  const handleExtractFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    lastFileRef.current = file;
    setExtractError(null);
    setNotice(null);
    setExtracted(null);
    setIsExtracting(true);
    try {
      const res = await engineAdapter.extractAttachment(file);
      setExtracted(res);
    } catch (error) {
      setExtractError(
        error instanceof EngineClientError
          ? error.messageAr
          : error instanceof Error
            ? error.message
            : 'تعذر تحليل الملف.'
      );
    } finally {
      setIsExtracting(false);
    }
  };

  const handleIndexExtractedFile = async () => {
    const file = lastFileRef.current;
    if (!file) return;
    setExtractError(null);
    setNotice(null);
    setIsIndexing(true);
    try {
      const res = await engineAdapter.uploadLibraryAsset(file, {
        userId: 'local-user',
        mode: scope,
      });
      setNotice(
        `تم حفظ وفهرسة "${res.asset.filename}" في المكتبة (${res.asset.chunksCount} مقطع).`
      );
    } catch (error) {
      setExtractError(
        error instanceof EngineClientError
          ? error.messageAr
          : error instanceof Error
            ? error.message
            : 'تعذر حفظ الملف في المكتبة.'
      );
    } finally {
      setIsIndexing(false);
    }
  };

  const handleGenerateReport = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const topic = reportTopic.trim();
    if (topic.length < 3) {
      setReportError('أدخل عنواناً أو موضوعاً للتقرير من 3 أحرف على الأقل.');
      return;
    }
    setReportError(null);
    setNotice(null);
    setReportBusy(true);
    try {
      const contextLines: string[] = [];
      if (reportNotes.trim()) {
        contextLines.push(`ملاحظات: ${reportNotes.trim().slice(0, 180)}`);
      }
      if (savedSources.length > 0) {
        const refs = savedSources
          .slice(0, 3)
          .map((s) => s.title.slice(0, 40))
          .join('، ');
        contextLines.push(`مراجع: ${refs}`);
      }
      const fullTopic =
        contextLines.length > 0
          ? `${topic} | ${contextLines.join(' | ')}`.slice(0, 390)
          : topic.slice(0, 390);
      const generated = await onGenerateStudioDraft(
        fullTopic,
        'article',
        'تقرير بحثي منظم ومحايد بمقاطع واضحة'
      );
      setReportTitle(generated.title);
      setReportBody(generated.body);
      setNotice('تم إنشاء مسودة التقرير عبر محرك DROE. يمكنك تعديلها أو حفظها أو تنزيلها.');
    } catch (error) {
      setReportError(
        error instanceof EngineClientError
          ? error.messageAr
          : error instanceof Error
            ? error.message
            : 'تعذر إنشاء التقرير من محرك DROE.'
      );
    } finally {
      setReportBusy(false);
    }
  };

  const renderSourcesList = (
    list: VerifiedWebSearchSource[],
    emptyText: string,
    isSavedView = false
  ) => {
    if (list.length === 0) {
      return (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white/70 p-8 text-center text-xs leading-6 text-slate-500 dark:border-white/10 dark:bg-white/[0.02] dark:text-slate-400">
          {emptyText}
        </div>
      );
    }

    return (
      <ul className="space-y-3">
        {list.map((source) => {
          const isSaved = savedUrlSet.has(source.url);
          return (
            <li
              key={source.url}
              className="rounded-2xl border border-slate-200 bg-white/90 p-4 dark:border-white/[0.08] dark:bg-[#0d121d]/85"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <a
                  href={source.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-w-0 flex-1 text-sm font-semibold text-indigo-700 hover:underline dark:text-indigo-300"
                >
                  {source.title}
                </a>
                <div className="flex shrink-0 items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => toggleSaveSource(source)}
                    className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${
                      isSaved
                        ? 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-500/15 dark:text-indigo-200'
                        : 'border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.06]'
                    }`}
                  >
                    {isSavedView ? 'إزالة' : isSaved ? 'محفوظ' : 'حفظ'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void handleCopy(source.url, 'تم نسخ رابط المصدر.');
                    }}
                    className="rounded-lg border border-slate-200 px-2.5 py-1 font-medium text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.06]"
                  >
                    نسخ الرابط
                  </button>
                </div>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                {source.sourceName}
                {source.date ? ` · ${source.date}` : ''}
              </p>
              <p className="mt-2 text-xs leading-6 text-slate-700 dark:text-slate-300">
                {source.snippet}
              </p>
            </li>
          );
        })}
      </ul>
    );
  };

  const renderContent = () => {
    switch (subpage) {
      case 'web':
        return (
          <div className="space-y-4">
            <form
              onSubmit={(e) => {
                void handleWebSearchSubmit(e);
              }}
              className="flex flex-col gap-2 sm:flex-row"
            >
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => onSearchQueryChange(e.target.value)}
                placeholder="ابحث في الويب بمصادر موثقة..."
                className="min-h-[42px] flex-1 rounded-xl border border-slate-200 bg-white px-4 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0d121d] dark:text-slate-100"
              />
              <button
                type="submit"
                disabled={isSearching}
                className="min-h-[42px] whitespace-nowrap rounded-xl bg-indigo-600 px-5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-60 dark:bg-indigo-500"
              >
                {isSearching ? 'جارٍ البحث...' : 'بحث الويب'}
              </button>
            </form>
            {searchError && (
              <p
                role="alert"
                className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-2.5 text-xs text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-200"
              >
                {searchError}
              </p>
            )}
            {renderSourcesList(
              webSources,
              hasSearched
                ? 'لم يرجع البحث أي مصادر موثقة لهذه العبارة.'
                : 'أدخل عبارة البحث لعرض نتائج موثقة بالمصادر الحقيقية من محرك DROE.'
            )}
          </div>
        );

      case 'saved':
        return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white/90 px-4 py-3 text-xs text-slate-600 dark:border-white/[0.08] dark:bg-[#0d121d]/85 dark:text-slate-300">
              <span>
                المصادر المحفوظة محلياً:{' '}
                <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {savedSources.length}
                </strong>
              </span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => onSelectSubpage('reports')}
                  className="font-medium text-indigo-600 hover:underline dark:text-indigo-300"
                >
                  إنشاء تقرير من المصادر
                </button>
                {savedSources.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSavedSources([]);
                      setNotice('تم مسح جميع المصادر المحفوظة.');
                    }}
                    className="font-medium text-rose-600 hover:underline dark:text-rose-300"
                  >
                    مسح الكل
                  </button>
                )}
              </div>
            </div>
            {renderSourcesList(
              savedSources,
              'لا توجد مصادر محفوظة بعد. نفّذ بحثاً في «بحث الويب» واضغط على «حفظ» بجانب أي مصدر.',
              true
            )}
          </div>
        );

      case 'files':
        return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white/90 p-5 dark:border-white/[0.08] dark:bg-[#0d121d]/85">
              <div className="min-w-0 max-w-xl">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  استخراج النص وتحليل الملفات الفوري
                </h2>
                <p className="mt-1 text-xs leading-6 text-slate-600 dark:text-slate-400">
                  يدعم PDF وDOCX وXLSX/XLS وCSV وTXT وMD وJSON وLOG (بالإضافة للتحقق من ترويسة الصور). للحفظ والبحث المتكرر يمكنك فهرسة الملف مباشرة في المكتبة.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.docx,.xlsx,.xls,.csv,.txt,.md,.json,.log,.png,.jpg,.jpeg,.webp"
                  className="hidden"
                  onChange={(e) => {
                    void handleExtractFileChange(e);
                  }}
                />
                <button
                  type="button"
                  disabled={isExtracting}
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[40px] whitespace-nowrap rounded-xl bg-indigo-600 px-4 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-60 dark:bg-indigo-500"
                >
                  {isExtracting ? 'جارٍ التحليل...' : 'اختيار ملف للتحليل'}
                </button>
                <button
                  type="button"
                  onClick={onOpenFilesLibrary}
                  className="min-h-[40px] whitespace-nowrap rounded-xl border border-slate-200 bg-white px-4 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200"
                >
                  فتح المكتبة
                </button>
              </div>
            </div>

            {extractError && (
              <p
                role="alert"
                className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-2.5 text-xs text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-200"
              >
                {extractError}
              </p>
            )}

            {extracted && (
              <article className="rounded-2xl border border-slate-200 bg-white/90 p-5 dark:border-white/[0.08] dark:bg-[#0d121d]/85">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3 dark:border-white/[0.08]">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {extracted.filename}
                  </h3>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {extracted.fileType} · {(extracted.byteLength / 1024).toFixed(1)} KB
                      {extracted.truncated ? ' · تم اقتطاع النص' : ''}
                    </span>
                    <button
                      type="button"
                      disabled={isIndexing}
                      onClick={() => {
                        void handleIndexExtractedFile();
                      }}
                      className="rounded-lg bg-indigo-600 px-2.5 py-1 font-medium text-white hover:bg-indigo-500 disabled:opacity-60 dark:bg-indigo-500"
                    >
                      {isIndexing ? 'جارٍ الحفظ...' : 'حفظ في المكتبة'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void handleCopy(
                          extracted.extractedText || '',
                          'تم نسخ النص المستخرج.'
                        );
                      }}
                      className="rounded-lg border border-slate-200 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:text-slate-200"
                    >
                      نسخ النص
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextFile(
                          `${extracted.filename}.txt`,
                          extracted.extractedText || '',
                          'text/plain;charset=utf-8'
                        )
                      }
                      className="rounded-lg border border-slate-200 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:text-slate-200"
                    >
                      تنزيل TXT
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setReportTopic(`ملخص وتحليل الملف: ${extracted.filename}`);
                        setReportNotes(extracted.extractedText.slice(0, 1200));
                        onSelectSubpage('reports');
                      }}
                      className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-400/25 dark:bg-indigo-500/15 dark:text-indigo-200"
                    >
                      إنشاء تقرير منه
                    </button>
                  </div>
                </div>
                {extracted.warnings.length > 0 && (
                  <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
                    {extracted.warnings.join(' · ')}
                  </p>
                )}
                <pre className="droe-scroll mt-3 max-h-96 overflow-auto whitespace-pre-wrap rounded-xl bg-slate-50 p-4 text-xs leading-6 text-slate-800 dark:bg-[#07090f] dark:text-slate-200">
                  {extracted.extractedText || 'لا يوجد نص مستخرج من هذا الملف.'}
                </pre>
              </article>
            )}
          </div>
        );

      case 'reports':
        return (
          <div className="space-y-4">
            <form
              onSubmit={(e) => {
                void handleGenerateReport(e);
              }}
              className="space-y-3 rounded-2xl border border-slate-200 bg-white/90 p-5 dark:border-white/[0.08] dark:bg-[#0d121d]/85"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  إعداد تقرير بحثي منظم عبر محرك DROE
                </h2>
                <button
                  type="button"
                  onClick={onOpenStudioDesigns}
                  className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-300"
                >
                  عرض مسودات الاستوديو
                </button>
              </div>
              <p className="text-xs leading-6 text-slate-600 dark:text-slate-400">
                يُستخدم محرك DROE المضبوط فعلياً على الخادم لتوليد مسودة تقرير من موضوعك{savedSources.length > 0 ? ` مع إرفاق ${Math.min(5, savedSources.length)} مصادر محفوظة تلقائياً كمرجع.` : '.'}
              </p>
              <input
                type="text"
                value={reportTopic}
                onChange={(e) => setReportTopic(e.target.value)}
                placeholder="موضوع التقرير أو سؤاله الرئيسي..."
                className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
              />
              <textarea
                rows={4}
                value={reportNotes}
                onChange={(e) => setReportNotes(e.target.value)}
                placeholder="ملاحظات أو مقتطفات مرجعية اختيارية..."
                className="w-full rounded-xl border border-slate-200 bg-white p-3.5 text-xs leading-6 text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
              />
              {reportError && (
                <p
                  role="alert"
                  className="rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2 text-xs text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-200"
                >
                  {reportError}
                </p>
              )}
              <button
                type="submit"
                disabled={reportBusy}
                className="min-h-[40px] whitespace-nowrap rounded-xl bg-indigo-600 px-5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-60 dark:bg-indigo-500"
              >
                {reportBusy ? 'جارٍ إعداد التقرير...' : 'توليد التقرير بالذكاء الاصطناعي'}
              </button>
            </form>

            {(reportTitle || reportBody) && (
              <article className="space-y-3 rounded-2xl border border-slate-200 bg-white/90 p-5 dark:border-white/[0.08] dark:bg-[#0d121d]/85">
                <input
                  type="text"
                  value={reportTitle}
                  onChange={(e) => setReportTitle(e.target.value)}
                  className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-semibold text-slate-900 dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
                />
                <textarea
                  rows={10}
                  value={reportBody}
                  onChange={(e) => setReportBody(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-white p-3.5 text-xs leading-6 text-slate-800 dark:border-white/10 dark:bg-[#07090f] dark:text-slate-200"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const res = onSaveReportToStudio({
                        title: reportTitle.trim() || 'تقرير بحثي',
                        format: 'article',
                        body: reportBody,
                      });
                      setNotice(
                        res.ok
                          ? 'تم حفظ التقرير في مسودات استوديو الإبداع.'
                          : res.errorMessage ?? 'تعذر حفظ التقرير.'
                      );
                    }}
                    className="min-h-[38px] rounded-xl bg-indigo-600 px-4 text-xs font-semibold text-white hover:bg-indigo-500 dark:bg-indigo-500"
                  >
                    حفظ في الاستوديو
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void handleCopy(
                        `# ${reportTitle}\n\n${reportBody}`,
                        'تم نسخ التقرير إلى الحافظة.'
                      );
                    }}
                    className="min-h-[38px] rounded-xl border border-slate-200 bg-white px-4 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200"
                  >
                    نسخ
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const safeName =
                        reportTitle.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 50) ||
                        'droe_report';
                      downloadTextFile(
                        `${safeName}.md`,
                        `# ${reportTitle}\n\n${reportBody}\n`
                      );
                    }}
                    className="min-h-[38px] rounded-xl border border-slate-200 bg-white px-4 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200"
                  >
                    تنزيل Markdown
                  </button>
                </div>
              </article>
            )}
          </div>
        );
    }
  };

  return (
    <PageShell
      section="research"
      subpage={subpage}
      scope={scope}
      onSelectSubpage={onSelectSubpage}
      onBackToChat={onBackToChat}
      onSwitchScope={onSwitchScope}
    >
      {notice && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/90 px-4 py-2.5 text-xs text-indigo-900 dark:border-indigo-400/30 dark:bg-[#151e32] dark:text-indigo-100"
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="shrink-0 font-semibold underline underline-offset-2"
          >
            إخفاء
          </button>
        </div>
      )}
      {renderContent()}
    </PageShell>
  );
}
