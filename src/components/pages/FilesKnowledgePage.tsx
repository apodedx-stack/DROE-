import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import type {
  LibraryAssetKindPayload,
  LibraryAssetMetadataPayload,
  LibraryChunkSearchResultPayload,
} from '../../core/engine/AIEnginePort';
import { EngineClientError, type HttpEngineAdapter } from '../../core/engine/HttpEngineAdapter';
import type {
  FilesSubpage,
  NavigationScope,
} from '../../core/navigation/navigationEngine';
import { PageShell } from './PageShell';

interface FilesKnowledgePageProps {
  scope: NavigationScope;
  subpage: FilesSubpage;
  projectId: string | null;
  searchQuery: string;
  engineAdapter: HttpEngineAdapter;
  onSelectSubpage: (subpage: FilesSubpage) => void;
  onSearchQueryChange: (query: string) => void;
  onBackToChat: () => void;
  onSwitchScope: () => void;
}

const CODE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'json',
  'css',
  'html',
  'yml',
  'yaml',
  'sql',
  'md',
  'txt',
]);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getFileExtension(filename: string): string {
  const parts = filename.toLowerCase().split('.');
  return parts.length > 1 ? parts[parts.length - 1] ?? '' : '';
}

function formatDate(timestamp: number): string {
  return new Intl.DateTimeFormat('en-GB', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestamp));
}

export function FilesKnowledgePage({
  scope,
  subpage,
  projectId,
  searchQuery,
  engineAdapter,
  onSelectSubpage,
  onSearchQueryChange,
  onBackToChat,
  onSwitchScope,
}: FilesKnowledgePageProps) {
  const [assets, setAssets] = useState<LibraryAssetMetadataPayload[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    kind: 'info' | 'error';
    text: string;
  } | null>(null);
  const [chunkResults, setChunkResults] = useState<LibraryChunkSearchResultPayload[]>([]);
  const [hasSearchedChunks, setHasSearchedChunks] = useState(false);
  const [scopedAsset, setScopedAsset] = useState<{ id: string; filename: string } | null>(
    null
  );
  const [expandedAssetId, setExpandedAssetId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const assetScope = useMemo(
    () => ({
      userId: 'local-user',
      mode: scope,
      ...(projectId ? { projectId } : {}),
    }),
    [scope, projectId]
  );

  const loadAssets = useCallback(async () => {
    setIsLoading(true);
    try {
      const response = await engineAdapter.listLibraryAssets(assetScope);
      setAssets(response.assets);
    } catch (error) {
      const text =
        error instanceof EngineClientError
          ? error.messageAr
          : 'تعذر تحميل ملفات المكتبة من الخادم.';
      setStatusMessage({ kind: 'error', text });
    } finally {
      setIsLoading(false);
    }
  }, [assetScope, engineAdapter]);

  useEffect(() => {
    void loadAssets();
  }, [loadAssets]);

  const filteredAssets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return assets.filter((asset) => {
      if (subpage === 'images' && asset.kind !== 'image' && asset.fileType !== 'image') {
        return false;
      }
      if (subpage === 'videos' && asset.kind !== 'video') {
        return false;
      }
      if (subpage === 'audio' && asset.kind !== 'audio') {
        return false;
      }
      if (
        subpage === 'documents' &&
        !['pdf', 'docx', 'xlsx', 'csv', 'text'].includes(asset.fileType)
      ) {
        return false;
      }
      if (
        subpage === 'code' &&
        !CODE_EXTENSIONS.has(getFileExtension(asset.filename))
      ) {
        return false;
      }
      if (q && subpage !== 'search') {
        const hay = `${asset.filename} ${asset.extractedSummary}`.toLowerCase();
        return hay.includes(q);
      }
      return true;
    });
  }, [assets, subpage, searchQuery]);

  const handleUploadChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setStatusMessage(null);
    setIsUploading(true);
    try {
      const kind: LibraryAssetKindPayload | undefined = file.type.startsWith('image/')
        ? 'image'
        : file.type.startsWith('audio/')
          ? 'audio'
          : file.type.startsWith('video/')
            ? 'video'
            : 'file';
      const result = await engineAdapter.uploadLibraryAsset(file, assetScope, kind);
      setStatusMessage({
        kind: 'info',
        text: `تم رفع وفهرسة "${result.asset.filename}" بنجاح (${result.asset.chunksCount} مقطع).`,
      });
      await loadAssets();
    } catch (error) {
      const text =
        error instanceof EngineClientError
          ? error.messageAr
          : error instanceof Error
            ? error.message
            : 'تعذر رفع الملف إلى المكتبة.';
      setStatusMessage({ kind: 'error', text });
    } finally {
      setIsUploading(false);
    }
  };

  const handleDeleteAsset = async (assetId: string, filename: string) => {
    setStatusMessage(null);
    try {
      const res = await engineAdapter.deleteLibraryAsset(assetId, assetScope);
      if (res.deleted) {
        setAssets((prev) => prev.filter((item) => item.id !== assetId));
        setStatusMessage({ kind: 'info', text: `تم حذف "${filename}" من المكتبة.` });
      }
    } catch (error) {
      const text =
        error instanceof EngineClientError
          ? error.messageAr
          : 'تعذر حذف الملف من المكتبة.';
      setStatusMessage({ kind: 'error', text });
    }
  };

  const handleSearchChunksSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const clean = searchQuery.trim();
    if (clean.length < 2) {
      setStatusMessage({
        kind: 'error',
        text: 'أدخل عبارة بحث من حرفين على الأقل للبحث داخل المقاطع.',
      });
      return;
    }
    setStatusMessage(null);
    setIsSearching(true);
    try {
      const res = await engineAdapter.searchLibraryChunks(clean, assetScope, {
        limit: 12,
        ...(scopedAsset ? { assetIds: [scopedAsset.id] } : {}),
      });
      setChunkResults(res.results);
      setHasSearchedChunks(true);
    } catch (error) {
      const text =
        error instanceof EngineClientError
          ? error.messageAr
          : 'تعذر البحث داخل مقاطع الملفات.';
      setStatusMessage({ kind: 'error', text });
    } finally {
      setIsSearching(false);
    }
  };

  const uploadAction = (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,.docx,.xlsx,.xls,.csv,.txt,.md,.json,.log,.png,.jpg,.jpeg,.webp"
        className="hidden"
        onChange={(e) => {
          void handleUploadChange(e);
        }}
      />
      <button
        type="button"
        disabled={isUploading}
        onClick={() => fileInputRef.current?.click()}
        className="min-h-[38px] whitespace-nowrap rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-indigo-500 disabled:opacity-60 dark:bg-indigo-500 dark:hover:bg-indigo-400"
      >
        {isUploading ? 'جارٍ الرفع والفهرسة...' : 'رفع ملف للمكتبة'}
      </button>
    </>
  );

  return (
    <PageShell
      section="files"
      subpage={subpage}
      scope={scope}
      primaryAction={uploadAction}
      onSelectSubpage={onSelectSubpage}
      onBackToChat={onBackToChat}
      onSwitchScope={onSwitchScope}
    >
      {statusMessage && (
        <div
          role={statusMessage.kind === 'error' ? 'alert' : 'status'}
          className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs ${
            statusMessage.kind === 'error'
              ? 'border-rose-300 bg-rose-50/90 text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-200'
              : 'border-indigo-200 bg-indigo-50/90 text-indigo-900 dark:border-indigo-400/30 dark:bg-[#151e32] dark:text-indigo-100'
          }`}
        >
          <span>{statusMessage.text}</span>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className="shrink-0 font-semibold underline underline-offset-2"
          >
            إخفاء
          </button>
        </div>
      )}

      {/* Honest status notices for unimplemented backend processors */}
      {subpage === 'videos' && (
        <div className="rounded-2xl border border-amber-200/80 bg-amber-50/70 p-4 text-xs leading-6 text-amber-900 dark:border-amber-400/25 dark:bg-amber-500/[0.08] dark:text-amber-100/90">
          معالجة ورفع ملفات الفيديو على الخادم غير مفعّلة بعد (تعمل حالياً كمعاينة محلية فقط داخل المحادثة). عند ربط خدمة تخزين ومعالجة الوسائط ستظهر الفيديوهات المفهرسة هنا تلقائياً.
        </div>
      )}

      {subpage === 'code' && (
        <div className="rounded-2xl border border-slate-200 bg-white/90 p-4 text-xs leading-6 text-slate-600 dark:border-white/[0.08] dark:bg-[#0d121d]/85 dark:text-slate-300">
          يعرض هذا القسم ملفات النصوص والأكواد المرفوعة إلى المكتبة فقط (مثل JSON وMD وTXT). فهرسة مستودع الشيفرة البرمجية الكامل (`WorkspaceIndexer`) لم تُنفّذ بعد.
        </div>
      )}

      {/* Search UI */}
      {subpage === 'search' ? (
        <div className="space-y-4">
          <form
            onSubmit={(e) => {
              void handleSearchChunksSubmit(e);
            }}
            className="flex flex-col gap-2 sm:flex-row"
          >
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => onSearchQueryChange(e.target.value)}
              placeholder="ابحث بالعربية أو الإنجليزية داخل مقاطع المستندات المفهرسة..."
              className="min-h-[42px] flex-1 rounded-xl border border-slate-200 bg-white px-4 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0d121d] dark:text-slate-100"
            />
            <button
              type="submit"
              disabled={isSearching}
              className="min-h-[42px] whitespace-nowrap rounded-xl bg-indigo-600 px-5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-60 dark:bg-indigo-500"
            >
              {isSearching ? 'جارٍ البحث...' : 'بحث داخل المقاطع'}
            </button>
          </form>

          {scopedAsset && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3.5 py-2 text-xs text-indigo-800 dark:border-indigo-400/25 dark:bg-indigo-500/10 dark:text-indigo-200">
              <span>
                نطاق البحث مقيد بالملف: <strong className="font-semibold">{scopedAsset.filename}</strong>
              </span>
              <button
                type="button"
                onClick={() => setScopedAsset(null)}
                className="font-semibold underline underline-offset-2"
              >
                البحث في جميع الملفات
              </button>
            </div>
          )}

          {!hasSearchedChunks ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white/70 p-8 text-center text-xs leading-6 text-slate-500 dark:border-white/10 dark:bg-white/[0.02] dark:text-slate-400">
              يعتمد هذا البحث على محرك BM25 الحقيقي المبني في الخادم (`/api/engine/library/search`) ضمن نطاقك الحالي ({scope === 'developer' ? 'المطور' : 'المستخدم'}).
            </div>
          ) : chunkResults.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white/70 p-8 text-center text-xs text-slate-500 dark:border-white/10 dark:bg-white/[0.02] dark:text-slate-400">
              لا توجد مقاطع مطابقة لعبارة "{searchQuery.trim()}" ضمن هذا النطاق.
            </div>
          ) : (
            <ul className="space-y-3">
              {chunkResults.map((hit) => (
                <li
                  key={hit.chunkId}
                  className="rounded-2xl border border-slate-200 bg-white/90 p-4 dark:border-white/[0.08] dark:bg-[#0d121d]/85"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {hit.filename}
                    </span>
                    <span className="font-mono tabular-nums">
                      مقطع #{hit.chunkIndex + 1} · الدرجة {hit.score.toFixed(2)}
                    </span>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-xs leading-6 text-slate-700 dark:text-slate-300">
                    {hit.text}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => onSearchQueryChange(e.target.value)}
              placeholder="تصفية سريعة بالاسم أو الملخص..."
              className="min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0d121d] dark:text-slate-100 sm:max-w-sm"
            />
            <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
              <span>
                العناصر:{' '}
                <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {filteredAssets.length}
                </strong>
              </span>
              <button
                type="button"
                onClick={() => {
                  void loadAssets();
                }}
                className="font-medium text-indigo-600 hover:underline dark:text-indigo-300"
              >
                تحديث
              </button>
            </div>
          </div>

          {isLoading ? (
            <div className="space-y-2">
              <div className="h-14 animate-pulse rounded-xl bg-slate-200/70 dark:bg-white/[0.05]" />
              <div className="h-14 animate-pulse rounded-xl bg-slate-200/70 dark:bg-white/[0.05]" />
            </div>
          ) : filteredAssets.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white/70 p-8 text-center dark:border-white/10 dark:bg-white/[0.02]">
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                لا توجد ملفات في هذا التصنيف ضمن نطاق ({scope === 'developer' ? 'المطور' : 'المستخدم'}) حالياً.
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                يمكنك رفع ملف PDF أو Word أو Excel أو CSV أو TXT أو MD أو JSON أو صورة لفهرستها فعلياً عبر مخزن المكتبة.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white/90 dark:border-white/[0.08] dark:bg-[#0d121d]/85">
              <table className="w-full min-w-[600px] text-right text-xs">
                <thead className="border-b border-slate-200 text-slate-500 dark:border-white/[0.08] dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-3 font-semibold">اسم الملف</th>
                    <th className="px-4 py-3 font-semibold">النوع</th>
                    <th className="px-4 py-3 font-semibold">الحجم</th>
                    <th className="px-4 py-3 font-semibold">المقاطع</th>
                    <th className="px-4 py-3 font-semibold">آخر تحديث</th>
                    <th className="px-4 py-3 font-semibold">إجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70 dark:divide-white/[0.06]">
                  {filteredAssets.map((asset) => {
                    const isDetailOpen = expandedAssetId === asset.id;
                    return (
                      <tr
                        key={asset.id}
                        className="hover:bg-slate-50/80 dark:hover:bg-white/[0.03]"
                      >
                        <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedAssetId((prev) =>
                                prev === asset.id ? null : asset.id
                              )
                            }
                            className="text-right hover:text-indigo-600 dark:hover:text-indigo-300"
                          >
                            <p className="truncate">{asset.filename}</p>
                          </button>
                          {asset.extractedSummary && (
                            <p
                              className={`mt-0.5 text-[11px] font-normal text-slate-500 dark:text-slate-400 ${
                                isDetailOpen
                                  ? 'max-w-lg whitespace-pre-wrap leading-5'
                                  : 'max-w-xs truncate'
                              }`}
                            >
                              {asset.extractedSummary}
                            </p>
                          )}
                          {isDetailOpen && (
                            <p className="mt-1 font-mono text-[10px] text-slate-400 dark:text-slate-500">
                              ID: {asset.id} · {asset.mimeType}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                          {asset.fileType}
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          {formatBytes(asset.sizeBytes)}
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          {asset.chunksCount}
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {formatDate(asset.updatedAt)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-2.5">
                            <button
                              type="button"
                              onClick={() => {
                                setScopedAsset({ id: asset.id, filename: asset.filename });
                                setHasSearchedChunks(false);
                                setChunkResults([]);
                                onSelectSubpage('search');
                              }}
                              className="font-medium text-indigo-600 hover:underline dark:text-indigo-300"
                            >
                              بحث داخله
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                void handleDeleteAsset(asset.id, asset.filename);
                              }}
                              className="font-medium text-rose-600 hover:underline dark:text-rose-300"
                            >
                              حذف
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </PageShell>
  );
}
