import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  LibraryAssetMetadataPayload,
  MediaAssetKindPayload,
  MediaCapabilityStatusPayload,
  MediaGenerationOutputPayload,
  StudioGenerateOutputPayload,
} from '../../core/engine/AIEnginePort';
import { EngineClientError, type HttpEngineAdapter } from '../../core/engine/HttpEngineAdapter';
import type {
  NavigationScope,
  StudioSubpage,
} from '../../core/navigation/navigationEngine';
import type {
  CreatorStudioItem,
  StudioContentFormat,
  StudioDraftStage,
} from '../../types/studio';
import { PageShell } from './PageShell';

interface CreativeStudioPageProps {
  scope: NavigationScope;
  subpage: StudioSubpage;
  projectId: string | null;
  studioItems: CreatorStudioItem[];
  mediaCapabilities: MediaCapabilityStatusPayload[];
  engineAdapter: HttpEngineAdapter;
  onSelectSubpage: (subpage: StudioSubpage) => void;
  onBackToChat: () => void;
  onSwitchScope: () => void;
  onOpenMediaSettings: () => void;
  onAddStudioItem: (payload: {
    title: string;
    format: StudioContentFormat;
    body?: string;
    projectId?: string;
  }) => { ok: boolean; errorMessage?: string };
  onGenerateStudioDraft: (
    topic: string,
    format: StudioContentFormat,
    tone?: string
  ) => Promise<StudioGenerateOutputPayload>;
  onAdvanceStudioStage: (
    id: string,
    stage: StudioDraftStage,
    body?: string
  ) => { ok: boolean; errorMessage?: string };
  onDeleteStudioItem: (id: string) => void;
}

const FORMAT_LABELS: Record<StudioContentFormat, string> = {
  article: 'مقال',
  post: 'منشور',
  script: 'نص / سيناريو',
};

const STAGE_LABELS: Record<StudioDraftStage, string> = {
  idea: 'فكرة',
  draft: 'مسودة',
  review: 'مراجعة',
  approved: 'معتمد',
};

const STAGE_ORDER: StudioDraftStage[] = ['idea', 'draft', 'review', 'approved'];

export function CreativeStudioPage({
  scope,
  subpage,
  projectId,
  studioItems,
  mediaCapabilities,
  engineAdapter,
  onSelectSubpage,
  onBackToChat,
  onSwitchScope,
  onOpenMediaSettings,
  onAddStudioItem,
  onGenerateStudioDraft,
  onAdvanceStudioStage,
  onDeleteStudioItem,
}: CreativeStudioPageProps) {
  const [libraryAssets, setLibraryAssets] = useState<LibraryAssetMetadataPayload[]>([]);
  const [mediaPrompt, setMediaPrompt] = useState('');
  const [mediaKind, setMediaKind] = useState<MediaAssetKindPayload>('image');
  const [mediaBusy, setMediaBusy] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [sessionMediaOutput, setSessionMediaOutput] =
    useState<MediaGenerationOutputPayload | null>(null);

  const [draftTitle, setDraftTitle] = useState('');
  const [draftFormat, setDraftFormat] = useState<StudioContentFormat>('article');
  const [draftBody, setDraftBody] = useState('');
  const [draftTone, setDraftTone] = useState('');
  const [draftBusy, setDraftBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState('');
  const [designsNotice, setDesignsNotice] = useState<string | null>(null);

  const loadLibraryAssets = useCallback(async () => {
    try {
      const res = await engineAdapter.listLibraryAssets({
        userId: 'local-user',
        mode: scope,
        ...(projectId ? { projectId } : {}),
      });
      setLibraryAssets(res.assets);
    } catch {
      // Non-blocking: studio drafts remain available offline
    }
  }, [engineAdapter, projectId, scope]);

  useEffect(() => {
    void loadLibraryAssets();
  }, [loadLibraryAssets]);

  useEffect(() => {
    if (subpage === 'images' || subpage === 'videos' || subpage === 'audio') {
      setMediaKind(subpage === 'images' ? 'image' : subpage === 'videos' ? 'video' : 'audio');
    }
  }, [subpage]);

  const handleGenerateMedia = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const prompt = mediaPrompt.trim();
    if (prompt.length < 3) {
      setMediaError('أدخل وصفاً من 3 أحرف على الأقل.');
      return;
    }
    setMediaError(null);
    setSessionMediaOutput(null);
    setMediaBusy(true);
    try {
      const output = await engineAdapter.generateMediaAsset(mediaKind, prompt);
      setSessionMediaOutput(output);
    } catch (error) {
      setMediaError(
        error instanceof EngineClientError
          ? error.messageAr
          : error instanceof Error
            ? error.message
            : 'تعذر توليد الوسائط.'
      );
    } finally {
      setMediaBusy(false);
    }
  };

  const handleCreateDraft = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setNotice(null);
    const res = onAddStudioItem({
      title: draftTitle,
      format: draftFormat,
      body: draftBody,
      projectId: projectId ?? undefined,
    });
    if (!res.ok) {
      setNotice(res.errorMessage ?? 'تعذر حفظ المسودة.');
      return;
    }
    setDraftTitle('');
    setDraftBody('');
    setNotice('تم حفظ المسودة محلياً بنجاح.');
  };

  const handleAiGenerateDraft = async () => {
    const topic = draftTitle.trim();
    if (topic.length < 3) {
      setNotice('أدخل عنواناً أو موضوعاً من 3 أحرف على الأقل للتوليد بالذكاء الاصطناعي.');
      return;
    }
    setNotice(null);
    setDraftBusy(true);
    try {
      const generated = await onGenerateStudioDraft(
        topic,
        draftFormat,
        draftTone.trim() || undefined
      );
      setDraftTitle(generated.title);
      setDraftBody(generated.body);
      setNotice('تم توليد المسودة النصية. راجعها ثم احفظها (النشر التلقائي معطّل).');
    } catch (error) {
      setNotice(
        error instanceof EngineClientError
          ? error.messageAr
          : error instanceof Error
            ? error.message
            : 'تعذر توليد المسودة.'
      );
    } finally {
      setDraftBusy(false);
    }
  };

  const renderMediaSection = (kind: MediaAssetKindPayload, label: string) => {
    const cap = mediaCapabilities.find((item) => item.kind === kind);
    const matchingAssets = libraryAssets.filter(
      (asset) => asset.kind === kind || (kind === 'image' && asset.fileType === 'image')
    );

    return (
      <div className="space-y-5">
        {/* Capability status banner */}
        <div className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-slate-200 bg-white/90 p-4 dark:border-white/[0.08] dark:bg-[#0d121d]/85">
          <div className="min-w-0 max-w-2xl">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              حالة مزود {label}: {cap?.configured ? `مهيأ (${cap.providerLabel})` : 'غير مضبوط على الخادم'}
            </h2>
            <p className="mt-1 text-xs leading-6 text-slate-600 dark:text-slate-400">
              {cap?.noteAr ??
                'لا يعرض DROE وسائط وهمية. يتم عرض الأصول الفعلية المخزّنة في المكتبة فقط.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenMediaSettings}
            className="min-h-[38px] whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.08]"
          >
            إعدادات الوسائط
          </button>
        </div>

        {/* Honest persistence notice */}
        <div className="rounded-2xl border border-amber-200/80 bg-amber-50/70 p-4 text-xs leading-6 text-amber-900 dark:border-amber-400/25 dark:bg-amber-500/[0.08] dark:text-amber-100/90">
          تنبيه معماري صريح: معرض الوسائط المولّدة الدائم (`MediaJob` والحفظ التلقائي للمخرجات داخل `AssetStorePort`) غير منفَّذ في هذه المرحلة. أي ناتج توليد فوري يُعرض مؤقتاً في الجلسة فقط حتى تنفيذ مرحلة معرض الوسائط الدائم.
        </div>

        {/* Actual stored assets of this kind */}
        <section className="space-y-3">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            الملفات الفعلية المحفوظة في المكتبة ({matchingAssets.length})
          </h3>
          {matchingAssets.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white/70 p-8 text-center dark:border-white/10 dark:bg-white/[0.02]">
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                لا توجد ملفات {label} محفوظة فعلياً بعد.
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                عند رفع ملفات حقيقية من قسم «الملفات والمعرفة» أو تفعيل الحفظ الدائم للمخرجات ستظهر هنا.
              </p>
            </div>
          ) : (
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {matchingAssets.map((asset) => (
                <li
                  key={asset.id}
                  className="rounded-2xl border border-slate-200 bg-white/90 p-4 dark:border-white/[0.08] dark:bg-[#0d121d]/85"
                >
                  <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                    {asset.filename}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    {asset.mimeType} · {(asset.sizeBytes / 1024).toFixed(1)} KB
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Session output preview if just generated */}
        {sessionMediaOutput && sessionMediaOutput.kind === kind && (
          <section className="rounded-2xl border border-indigo-200 bg-white/95 p-4 dark:border-indigo-400/30 dark:bg-[#0d121d]">
            <p className="text-xs font-semibold text-indigo-700 dark:text-indigo-300">
              معاينة جلسة مؤقتة ({sessionMediaOutput.providerLabel}) — غير محفوظة بعد في القرص
            </p>
            {sessionMediaOutput.kind === 'image' &&
              (sessionMediaOutput.dataUrl || sessionMediaOutput.url) && (
                <img
                  src={sessionMediaOutput.dataUrl ?? sessionMediaOutput.url}
                  alt="صورة مولدة مؤقتاً في الجلسة"
                  referrerPolicy="no-referrer"
                  className="mt-3 max-h-96 w-full rounded-xl object-contain"
                />
              )}
            {sessionMediaOutput.kind === 'audio' &&
              (sessionMediaOutput.dataUrl || sessionMediaOutput.url) && (
                <audio
                  controls
                  src={sessionMediaOutput.dataUrl ?? sessionMediaOutput.url}
                  className="mt-3 w-full"
                />
              )}
            {sessionMediaOutput.kind === 'video' && sessionMediaOutput.url && (
              <a
                href={sessionMediaOutput.url}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 inline-block text-xs font-medium text-indigo-600 underline dark:text-indigo-300"
              >
                فتح رابط الفيديو المؤقت
              </a>
            )}
          </section>
        )}
      </div>
    );
  };

  const handleCopyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setDesignsNotice('تم نسخ النص إلى الحافظة.');
    } catch {
      setDesignsNotice('تعذر النسخ التلقائي إلى الحافظة.');
    }
  };

  const handleDownloadText = (title: string, body: string) => {
    const safeName = title.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 60) || 'droe_draft';
    const blob = new Blob([`# ${title}\n\n${body}\n`], {
      type: 'text/markdown;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${safeName}.md`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const renderDesignsList = () => (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          مسودات المحتوى والتصاميم النصية ({studioItems.length})
        </h2>
        <button
          type="button"
          onClick={() => onSelectSubpage('create')}
          className="min-h-[36px] whitespace-nowrap rounded-lg bg-indigo-600 px-3.5 text-xs font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500"
        >
          إنشاء مسودة جديدة
        </button>
      </div>

      {designsNotice && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/90 px-3.5 py-2 text-xs text-indigo-900 dark:border-indigo-400/30 dark:bg-[#151e32] dark:text-indigo-100"
        >
          <span>{designsNotice}</span>
          <button
            type="button"
            onClick={() => setDesignsNotice(null)}
            className="font-semibold underline underline-offset-2"
          >
            إخفاء
          </button>
        </div>
      )}

      {studioItems.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white/70 p-8 text-center dark:border-white/10 dark:bg-white/[0.02]">
          <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
            لا توجد مسودات محتوى محفوظة بعد.
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            يمكنك إنشاء مقال أو منشور أو سيناريو من تبويب «إنشاء جديد».
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {studioItems.map((item) => {
            const idx = STAGE_ORDER.indexOf(item.stage);
            const nextStage = idx < STAGE_ORDER.length - 1 ? STAGE_ORDER[idx + 1] : null;
            const isEditing = editingItemId === item.id;
            return (
              <li
                key={item.id}
                className="rounded-2xl border border-slate-200 bg-white/90 p-4 dark:border-white/[0.08] dark:bg-[#0d121d]/85"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {item.title}
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      {FORMAT_LABELS[item.format]} · المرحلة: {STAGE_LABELS[item.stage]} · النشر التلقائي معطّل
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {nextStage && (
                      <button
                        type="button"
                        onClick={() => {
                          const res = onAdvanceStudioStage(item.id, nextStage);
                          setDesignsNotice(
                            res.ok
                              ? `تم نقل «${item.title}» إلى مرحلة ${STAGE_LABELS[nextStage]}.`
                              : res.errorMessage ?? 'تعذر تحديث المرحلة.'
                          );
                        }}
                        className="min-h-[34px] whitespace-nowrap rounded-lg border border-indigo-200 bg-indigo-50 px-3 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-400/25 dark:bg-indigo-500/15 dark:text-indigo-200"
                      >
                        نقل إلى «{STAGE_LABELS[nextStage]}»
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        if (isEditing) {
                          setEditingItemId(null);
                          setEditingBody('');
                        } else {
                          setEditingItemId(item.id);
                          setEditingBody(item.body);
                        }
                      }}
                      className="min-h-[34px] whitespace-nowrap rounded-lg px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.06]"
                    >
                      {isEditing ? 'إلغاء' : 'تحرير'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void handleCopyText(`${item.title}\n\n${item.body}`.trim());
                      }}
                      className="min-h-[34px] whitespace-nowrap rounded-lg px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.06]"
                    >
                      نسخ
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadText(item.title, item.body)}
                      className="min-h-[34px] whitespace-nowrap rounded-lg px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.06]"
                    >
                      تنزيل
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteStudioItem(item.id)}
                      className="min-h-[34px] whitespace-nowrap rounded-lg px-2.5 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-500/15"
                    >
                      حذف
                    </button>
                  </div>
                </div>
                {isEditing ? (
                  <div className="mt-3 space-y-2 border-t border-slate-200/70 pt-3 dark:border-white/[0.06]">
                    <textarea
                      rows={6}
                      value={editingBody}
                      onChange={(e) => setEditingBody(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white p-3 text-xs leading-6 text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
                    />
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const res = onAdvanceStudioStage(item.id, item.stage, editingBody);
                          if (res.ok) {
                            setEditingItemId(null);
                            setEditingBody('');
                            setDesignsNotice('تم حفظ تعديلات المسودة.');
                          } else {
                            setDesignsNotice(res.errorMessage ?? 'تعذر حفظ التعديلات.');
                          }
                        }}
                        className="min-h-[34px] rounded-lg bg-indigo-600 px-3.5 text-xs font-semibold text-white hover:bg-indigo-500 dark:bg-indigo-500"
                      >
                        حفظ التعديلات
                      </button>
                    </div>
                  </div>
                ) : (
                  item.body && (
                    <p className="mt-3 whitespace-pre-wrap border-t border-slate-200/70 pt-3 text-xs leading-6 text-slate-700 dark:border-white/[0.06] dark:text-slate-300">
                      {item.body}
                    </p>
                  )
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );

  const renderContent = () => {
    switch (subpage) {
      case 'images':
        return renderMediaSection('image', 'الصور');
      case 'videos':
        return renderMediaSection('video', 'الفيديوهات');
      case 'audio':
        return renderMediaSection('audio', 'الصوت');
      case 'designs':
        return renderDesignsList();
      case 'create':
        return (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* Creator Studio text draft creation */}
            <form
              onSubmit={handleCreateDraft}
              className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white/90 p-5 dark:border-white/[0.08] dark:bg-[#0d121d]/85"
            >
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                إنشاء مسودة محتوى (Creator Studio)
              </h2>
              {notice && (
                <p className="rounded-lg bg-indigo-50 px-3 py-2 text-xs text-indigo-800 dark:bg-indigo-500/15 dark:text-indigo-200">
                  {notice}
                </p>
              )}
              <input
                type="text"
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder="العنوان أو الموضوع"
                className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
              />
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <select
                  value={draftFormat}
                  onChange={(e) => setDraftFormat(e.target.value as StudioContentFormat)}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900 dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
                >
                  <option value="article">مقال</option>
                  <option value="post">منشور</option>
                  <option value="script">نص / سيناريو</option>
                </select>
                <input
                  type="text"
                  value={draftTone}
                  onChange={(e) => setDraftTone(e.target.value)}
                  placeholder="النبرة (اختياري)"
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
                />
              </div>
              <textarea
                rows={5}
                value={draftBody}
                onChange={(e) => setDraftBody(e.target.value)}
                placeholder="محتوى المسودة..."
                className="rounded-xl border border-slate-200 bg-white p-3.5 text-xs leading-6 text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  className="min-h-[40px] rounded-xl bg-indigo-600 px-4 text-xs font-semibold text-white hover:bg-indigo-500 dark:bg-indigo-500"
                >
                  حفظ المسودة
                </button>
                <button
                  type="button"
                  disabled={draftBusy}
                  onClick={() => {
                    void handleAiGenerateDraft();
                  }}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200"
                >
                  {draftBusy ? 'جارٍ التوليد...' : 'توليد مسودة بالذكاء'}
                </button>
              </div>
            </form>

            {/* Quick media generation trigger */}
            <form
              onSubmit={(e) => {
                void handleGenerateMedia(e);
              }}
              className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white/90 p-5 dark:border-white/[0.08] dark:bg-[#0d121d]/85"
            >
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                تجربة توليد الوسائط (جلسة مؤقتة)
              </h2>
              <p className="text-xs leading-6 text-slate-600 dark:text-slate-400">
                يعتمد على المزود المضبوط فعلياً على الخادم. لن تُحفظ النتيجة تلقائياً قبل تنفيذ مرحلة معرض الوسائط الدائم.
              </p>
              <select
                value={mediaKind}
                onChange={(e) => setMediaKind(e.target.value as MediaAssetKindPayload)}
                className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900 dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
              >
                <option value="image">صورة</option>
                <option value="video">فيديو</option>
                <option value="audio">صوت</option>
              </select>
              <textarea
                rows={4}
                value={mediaPrompt}
                onChange={(e) => setMediaPrompt(e.target.value)}
                placeholder="صف الصورة أو الفيديو أو الصوت المطلوب..."
                className="rounded-xl border border-slate-200 bg-white p-3.5 text-xs leading-6 text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
              />
              {mediaError && (
                <p className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:bg-rose-500/15 dark:text-rose-200">
                  {mediaError}
                </p>
              )}
              <button
                type="submit"
                disabled={mediaBusy}
                className="min-h-[40px] rounded-xl bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 dark:bg-white dark:text-slate-900"
              >
                {mediaBusy ? 'جارٍ الطلب...' : 'إرسال طلب التوليد'}
              </button>
              {sessionMediaOutput && (
                <div className="space-y-2 rounded-xl border border-indigo-200 bg-indigo-50/40 p-3 dark:border-indigo-400/25 dark:bg-indigo-500/10">
                  <p className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
                    تم استلام ناتج عبر ({sessionMediaOutput.providerLabel}) — معاينة جلسة مؤقتة.
                  </p>
                  {sessionMediaOutput.kind === 'image' &&
                    (sessionMediaOutput.dataUrl || sessionMediaOutput.url) && (
                      <img
                        src={sessionMediaOutput.dataUrl ?? sessionMediaOutput.url}
                        alt="صورة مولدة مؤقتاً"
                        referrerPolicy="no-referrer"
                        className="max-h-72 w-full rounded-lg object-contain"
                      />
                    )}
                  {sessionMediaOutput.kind === 'audio' &&
                    (sessionMediaOutput.dataUrl || sessionMediaOutput.url) && (
                      <audio
                        controls
                        src={sessionMediaOutput.dataUrl ?? sessionMediaOutput.url}
                        className="w-full"
                      />
                    )}
                  {sessionMediaOutput.kind === 'video' && sessionMediaOutput.url && (
                    <a
                      href={sessionMediaOutput.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-block text-xs font-medium text-indigo-600 underline dark:text-indigo-300"
                    >
                      فتح رابط الفيديو المؤقت
                    </a>
                  )}
                </div>
              )}
            </form>
          </div>
        );
      case 'gallery':
        return (
          <div className="space-y-6">
            {renderDesignsList()}
            <section className="space-y-3 border-t border-slate-200 pt-5 dark:border-white/[0.08]">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                أصول المكتبة الفعلية المرتبطة ({libraryAssets.length})
              </h2>
              {libraryAssets.length === 0 ? (
                <p className="rounded-2xl border border-dashed border-slate-300 bg-white/70 p-6 text-center text-xs text-slate-500 dark:border-white/10 dark:bg-white/[0.02] dark:text-slate-400">
                  لا توجد ملفات أو وسائط مفهرسة في المكتبة ضمن هذا النطاق بعد.
                </p>
              ) : (
                <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {libraryAssets.map((asset) => (
                    <li
                      key={asset.id}
                      className="rounded-2xl border border-slate-200 bg-white/90 p-4 dark:border-white/[0.08] dark:bg-[#0d121d]/85"
                    >
                      <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                        {asset.filename}
                      </p>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        {asset.kind} · {asset.fileType} · {(asset.sizeBytes / 1024).toFixed(1)} KB
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        );
    }
  };

  return (
    <PageShell
      section="studio"
      subpage={subpage}
      scope={scope}
      onSelectSubpage={onSelectSubpage}
      onBackToChat={onBackToChat}
      onSwitchScope={onSwitchScope}
    >
      {renderContent()}
    </PageShell>
  );
}
