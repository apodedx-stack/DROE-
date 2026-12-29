import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NavigationScope } from '../../core/navigation/navigationEngine';
import {
  addProjectClip,
  autoPlanProjectClips,
  buildMediaExportUrl,
  buildMediaFileUrl,
  buildMediaSrtUrl,
  createProductionProject,
  deleteProductionProject,
  deleteProjectClip,
  fetchMediaProviders,
  generateClipNarrationTts,
  generateProjectReference,
  generateStoryBibleWithAi,
  getProductionProject,
  listProductionProjects,
  patchProductionProject,
  patchProjectClip,
  reorderProjectClips,
  saveStoryBible,
  subscribeProjectEvents,
  triggerAssembleProject,
  triggerCancelProject,
  triggerGenerateAllClips,
  triggerGenerateClip,
  uploadProjectReference,
  type ClipContinuityMode,
  type ClipStatus,
  type MediaClip,
  type MediaStudioProvidersResponse,
  type ProductionProject,
  type StoryCharacter,
  type StoryLocation,
  type VideoAspectRatio,
  type VideoResolutionTier,
  type VideoTransitionType,
} from '../../core/media/mediaStudioClient';

interface VideoProductionStudioProps {
  scope: NavigationScope;
  onClose?: () => void;
}

type StudioTab = 'bible' | 'clips' | 'audio' | 'assemble';

const CLIP_STATUS_META: Record<ClipStatus, { label: string; cls: string }> = {
  planned: { label: 'مخطط', cls: 'bg-slate-200/80 text-slate-700 dark:bg-white/10 dark:text-slate-300' },
  queued: { label: 'بالانتظار', cls: 'bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-200' },
  generating: { label: 'جارٍ التوليد', cls: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-500/20 dark:text-indigo-200' },
  downloading: { label: 'جارٍ التنزيل', cls: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-500/20 dark:text-indigo-200' },
  verifying: { label: 'جارٍ التحقق', cls: 'bg-cyan-100 text-cyan-800 dark:bg-cyan-500/20 dark:text-cyan-200' },
  ready: { label: 'جاهز ومتحقق', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200' },
  stale: { label: 'يحتاج تحديث', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200' },
  interrupted: { label: 'متوقف — قابل للاستكمال', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200' },
  failed: { label: 'فشل', cls: 'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-200' },
};

const CONTINUITY_LABELS: Record<ClipContinuityMode, string> = {
  none: 'مستقل',
  ref_images: 'صور مرجعية',
  start_frame: 'من آخر إطار سابق',
  start_end_frames: 'إطار بداية ونهاية',
  extend: 'تمديد متسلسل',
};

const TRANSITION_LABELS: Record<VideoTransitionType, string> = {
  cut: 'قطع مباشر (Cut)',
  fade: 'تلاشي ناعم (Fade)',
  dissolve: 'ذوبان (Dissolve)',
  fadewhite: 'ومضة بيضاء (Fade White)',
  slideleft: 'انزلاق لليسار (Slide)',
};

const PROJECT_STATUS_LABELS: Record<ProductionProject['status'], string> = {
  draft: 'مسودة',
  planning: 'تخطيط',
  generating: 'جارٍ توليد المقاطع',
  ready_to_assemble: 'جاهز للتجميع النهائي',
  assembling: 'جارٍ التجميع (FFmpeg)',
  verifying: 'جارٍ التحقق (ffprobe)',
  completed: 'مكتمل ومتحقق ✓',
  verification_failed: 'فشل التحقق النهائي',
  failed: 'فشل',
  interrupted: 'متوقف — قابل للاستكمال',
};

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('تعذر قراءة الملف.'));
    reader.readAsDataURL(file);
  });
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}د ${rem}ث` : `${rem}ث`;
}

export function VideoProductionStudio({ scope, onClose }: VideoProductionStudioProps) {
  const [providersInfo, setProvidersInfo] = useState<MediaStudioProvidersResponse | null>(null);
  const [projects, setProjects] = useState<ProductionProject[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeProject, setActiveProject] = useState<ProductionProject | null>(null);
  const [tab, setTab] = useState<StudioTab>('clips');
  const [loading, setLoading] = useState(true);
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);

  // Create form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newPrompt, setNewPrompt] = useState('');
  const [newDurationSec, setNewDurationSec] = useState(120);
  const [newAspect, setNewAspect] = useState<VideoAspectRatio>('9:16');
  const [newResolution, setNewResolution] = useState<VideoResolutionTier>('1080p');
  const [newProviderId, setNewProviderId] = useState('auto');

  // Local editable drafts for Story Bible & music gen
  const [bibleDraft, setBibleDraft] = useState<ProductionProject['storyBible'] | null>(null);
  const [musicGenPrompt, setMusicGenPrompt] = useState('');
  const [styleRefPrompt, setStyleRefPrompt] = useState('');
  const [expandedClipId, setExpandedClipId] = useState<string | null>(null);

  const fileUploadRef = useRef<HTMLInputElement | null>(null);
  const uploadMetaRef = useRef<{
    kind: 'character' | 'location' | 'style' | 'music' | 'narration';
    targetId?: string;
    label: string;
  } | null>(null);

  const showError = useCallback((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    setNotice({ kind: 'error', text: msg });
  }, []);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      const [prov, list] = await Promise.all([
        fetchMediaProviders(scope),
        listProductionProjects(scope),
      ]);
      setProvidersInfo(prov);
      setProjects(list.projects);
      if (list.projects.length > 0 && !activeId) {
        setActiveId(list.projects[0]!.id);
        setActiveProject(list.projects[0]!);
        setBibleDraft(list.projects[0]!.storyBible);
      } else if (activeId) {
        const fresh = list.projects.find((p) => p.id === activeId) ?? list.projects[0] ?? null;
        setActiveProject(fresh);
        setActiveId(fresh?.id ?? null);
        setBibleDraft(fresh?.storyBible ?? null);
      } else {
        setShowCreateForm(true);
      }
    } catch (err) {
      showError(err);
    } finally {
      setLoading(false);
    }
  }, [scope, activeId, showError]);

  useEffect(() => {
    void refreshAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);

  // Subscribe to SSE live progress for active project
  useEffect(() => {
    if (!activeId) return;
    const unsubscribe = subscribeProjectEvents(scope, activeId, (event) => {
      setActiveProject(event.project);
      setProjects((prev) =>
        prev.map((p) => (p.id === event.project.id ? event.project : p))
      );
      if (event.type === 'error' && event.messageAr) {
        setNotice({ kind: 'error', text: event.messageAr });
      } else if (event.type === 'completed' && event.project.job.stageLabelAr) {
        setNotice({ kind: 'info', text: event.project.job.stageLabelAr });
      }
    });
    return unsubscribe;
  }, [scope, activeId]);

  const syncProject = useCallback((project: ProductionProject) => {
    setActiveProject(project);
    setBibleDraft(project.storyBible);
    setProjects((prev) => {
      const exists = prev.some((p) => p.id === project.id);
      return exists ? prev.map((p) => (p.id === project.id ? project : p)) : [project, ...prev];
    });
  }, []);

  const handleSelectProject = async (id: string) => {
    setActiveId(id);
    setShowCreateForm(false);
    try {
      const res = await getProductionProject(scope, id);
      syncProject(res.project);
    } catch (err) {
      showError(err);
    }
  };

  const handleCreateProject = async () => {
    if (!newTitle.trim()) {
      setNotice({ kind: 'error', text: 'أدخل عنوان المشروع أولاً.' });
      return;
    }
    setBusyMsg('جارٍ إنشاء مشروع الإنتاج...');
    try {
      const res = await createProductionProject(scope, {
        title: newTitle.trim(),
        storyPrompt: newPrompt.trim(),
        targetDurationSec: Math.max(3, Number(newDurationSec) || 60),
        providerId: newProviderId,
        aspectRatio: newAspect,
        resolutionTier: newResolution,
      });
      // Immediately run duration-based auto-segmentation
      const planned = await autoPlanProjectClips(scope, res.project.id, {
        targetDurationSec: Math.max(3, Number(newDurationSec) || 60),
        storyPrompt: newPrompt.trim(),
        providerId: newProviderId,
      });
      setActiveId(planned.project.id);
      syncProject(planned.project);
      setShowCreateForm(false);
      setNewTitle('');
      setNewPrompt('');
      setTab('clips');
      setNotice({
        kind: 'info',
        text: `تم إنشاء المشروع وتقسيمه تلقائياً إلى ${planned.planSummary.clipCount} مقطع متوافق مع حد المزود (${planned.planSummary.clipLimitSec}ث/مقطع).`,
      });
    } catch (err) {
      showError(err);
    } finally {
      setBusyMsg(null);
    }
  };

  const handleDeleteProject = async (id: string) => {
    setBusyMsg('جارٍ حذف المشروع...');
    try {
      await deleteProductionProject(scope, id);
      const next = projects.filter((p) => p.id !== id);
      setProjects(next);
      if (activeId === id) {
        const fallback = next[0] ?? null;
        setActiveId(fallback?.id ?? null);
        setActiveProject(fallback);
        setBibleDraft(fallback?.storyBible ?? null);
        if (!fallback) setShowCreateForm(true);
      }
      setNotice({ kind: 'info', text: 'تم حذف المشروع وملفاته من القرص.' });
    } catch (err) {
      showError(err);
    } finally {
      setBusyMsg(null);
    }
  };

  const handleSaveBible = async () => {
    if (!activeProject || !bibleDraft) return;
    setBusyMsg('جارٍ حفظ Story Bible وإعادة بناء الأوصاف...');
    try {
      const res = await saveStoryBible(scope, activeProject.id, bibleDraft);
      syncProject(res.project);
      setNotice({ kind: 'info', text: 'تم حفظ Story Bible وتحديث أوامر التوليد لكل المقاطع.' });
    } catch (err) {
      showError(err);
    } finally {
      setBusyMsg(null);
    }
  };

  const handleDraftBibleWithAi = async () => {
    if (!activeProject) return;
    setBusyMsg('جارٍ صياغة Story Bible والمشاهد عبر محرك النصوص...');
    try {
      const res = await generateStoryBibleWithAi(scope, activeProject.id, activeProject.storyPrompt);
      syncProject(res.project);
      setNotice({
        kind: 'info',
        text: `تم توليد Story Bible و${res.planSummary.clipCount} مقطع عبر (${res.providerLabel}).`,
      });
      setTab('clips');
    } catch (err) {
      showError(err);
    } finally {
      setBusyMsg(null);
    }
  };

  const handleAutoSegment = async () => {
    if (!activeProject) return;
    setBusyMsg('جارٍ إعادة تقسيم الفيديو الطويل إلى مقاطع متوافقة...');
    try {
      const res = await autoPlanProjectClips(scope, activeProject.id, {
        targetDurationSec: activeProject.targetDurationSec,
        storyPrompt: activeProject.storyPrompt,
        providerId: activeProject.providerId,
      });
      syncProject(res.project);
      setNotice({
        kind: 'info',
        text: `تم التقسيم إلى ${res.planSummary.clipCount} مقطع (المدة التقديرية بعد الانتقالات: ${formatDuration(res.planSummary.estimatedAssembledSec)}).`,
      });
    } catch (err) {
      showError(err);
    } finally {
      setBusyMsg(null);
    }
  };

  const triggerFileUpload = (
    kind: 'character' | 'location' | 'style' | 'music' | 'narration',
    label: string,
    targetId?: string,
    accept = 'image/*'
  ) => {
    uploadMetaRef.current = { kind, label, targetId };
    if (fileUploadRef.current) {
      fileUploadRef.current.accept = accept;
      fileUploadRef.current.value = '';
      fileUploadRef.current.click();
    }
  };

  const handleFileChosen = async (file: File | null) => {
    if (!file || !activeProject || !uploadMetaRef.current) return;
    setBusyMsg(`جارٍ رفع «${file.name}»...`);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const meta = uploadMetaRef.current;
      const res = await uploadProjectReference(scope, activeProject.id, {
        kind: meta.kind,
        label: meta.label || file.name,
        dataUrl,
        targetId: meta.targetId,
      });
      syncProject(res.project);
      setNotice({ kind: 'info', text: `تم رفع «${file.name}» وحفظه ضمن المشروع.` });
    } catch (err) {
      showError(err);
    } finally {
      setBusyMsg(null);
      uploadMetaRef.current = null;
    }
  };

  const handleGenerateReference = async (
    kind: 'character' | 'location' | 'style' | 'music',
    prompt: string,
    label: string,
    targetId?: string
  ) => {
    if (!activeProject || !prompt.trim()) {
      setNotice({ kind: 'error', text: 'اكتب وصفاً أولاً.' });
      return;
    }
    setBusyMsg(kind === 'music' ? 'جارٍ توليد موسيقى خلفية...' : 'جارٍ توليد صورة مرجعية...');
    try {
      const res = await generateProjectReference(scope, activeProject.id, {
        kind,
        label,
        prompt: prompt.trim(),
        targetId,
        aspectRatio: kind === 'location' ? activeProject.assembly.aspectRatio : '1:1',
      });
      syncProject(res.project);
      if (kind === 'music') setMusicGenPrompt('');
      if (kind === 'style') setStyleRefPrompt('');
      setNotice({ kind: 'info', text: 'تم التوليد والحفظ ضمن المشروع.' });
    } catch (err) {
      showError(err);
    } finally {
      setBusyMsg(null);
    }
  };

  const handlePatchClip = async (clipId: string, patch: Partial<MediaClip>) => {
    if (!activeProject) return;
    try {
      const res = await patchProjectClip(scope, activeProject.id, clipId, patch);
      syncProject(res.project);
    } catch (err) {
      showError(err);
    }
  };

  const handleMoveClip = async (clipId: string, dir: -1 | 1) => {
    if (!activeProject) return;
    const ordered = [...activeProject.clips].sort((a, b) => a.clipIndex - b.clipIndex);
    const idx = ordered.findIndex((c) => c.id === clipId);
    const target = idx + dir;
    if (idx === -1 || target < 0 || target >= ordered.length) return;
    const next = [...ordered];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item!);
    try {
      const res = await reorderProjectClips(
        scope,
        activeProject.id,
        next.map((c) => c.id)
      );
      syncProject(res.project);
    } catch (err) {
      showError(err);
    }
  };

  const handleAddClip = async () => {
    if (!activeProject) return;
    try {
      const res = await addProjectClip(scope, activeProject.id, {
        title: `مشهد ${activeProject.clips.length + 1}`,
        visualDescription: activeProject.storyPrompt || 'مشهد جديد متصل بالقصة',
      });
      syncProject(res.project);
      setExpandedClipId(res.clip.id);
    } catch (err) {
      showError(err);
    }
  };

  const handleDeleteClip = async (clipId: string) => {
    if (!activeProject) return;
    try {
      const res = await deleteProjectClip(scope, activeProject.id, clipId);
      syncProject(res.project);
    } catch (err) {
      showError(err);
    }
  };

  const handleGenerateClip = async (clipId: string) => {
    if (!activeProject) return;
    try {
      await triggerGenerateClip(scope, activeProject.id, clipId);
      setNotice({ kind: 'info', text: 'بدأ توليد المقطع في الخلفية...' });
    } catch (err) {
      showError(err);
    }
  };

  const handleGenerateClipNarration = async (clipId: string) => {
    if (!activeProject) return;
    setBusyMsg('جارٍ توليد التعليق الصوتي للمقطع...');
    try {
      const res = await generateClipNarrationTts(scope, activeProject.id, clipId);
      syncProject(res.project);
      setNotice({ kind: 'info', text: 'تم توليد التعليق الصوتي وحفظه.' });
    } catch (err) {
      showError(err);
    } finally {
      setBusyMsg(null);
    }
  };

  const handleGenerateAll = async () => {
    if (!activeProject) return;
    try {
      await triggerGenerateAllClips(scope, activeProject.id, true);
      setNotice({ kind: 'info', text: 'بدأ الإنتاج التسلسلي القابل للاستكمال...' });
    } catch (err) {
      showError(err);
    }
  };

  const handleCancel = async () => {
    if (!activeProject) return;
    try {
      await triggerCancelProject(scope, activeProject.id);
      setNotice({ kind: 'info', text: 'تم إرسال طلب الإيقاف.' });
    } catch (err) {
      showError(err);
    }
  };

  const handleAssemble = async () => {
    if (!activeProject) return;
    try {
      await triggerAssembleProject(scope, activeProject.id);
      setTab('assemble');
      setNotice({ kind: 'info', text: 'بدأ التجميع الفعلي عبر FFmpeg والتحقق عبر ffprobe...' });
    } catch (err) {
      showError(err);
    }
  };

  const handlePatchAssembly = async (patch: Partial<ProductionProject['assembly']>) => {
    if (!activeProject) return;
    try {
      const res = await patchProductionProject(scope, activeProject.id, { assembly: patch });
      syncProject(res.project);
    } catch (err) {
      showError(err);
    }
  };

  const orderedClips = useMemo(
    () =>
      activeProject
        ? [...activeProject.clips].sort((a, b) => a.clipIndex - b.clipIndex)
        : [],
    [activeProject]
  );

  const readyCount = orderedClips.filter((c) => c.status === 'ready').length;
  const totalPlannedDuration = orderedClips.reduce((s, c) => s + c.plannedDurationSec, 0);
  const configuredVideoProviders =
    providersInfo?.videoProviders.filter((p) => p.configured) ?? [];
  const hasAnyVideoProvider = configuredVideoProviders.length > 0;
  const musicAssets =
    activeProject?.references.filter((r) => r.kind === 'music') ?? [];

  return (
    <div
      dir="rtl"
      className="flex h-full min-h-0 flex-1 flex-col bg-slate-50 text-slate-900 dark:bg-[#070b14] dark:text-slate-100"
    >
      <input
        ref={fileUploadRef}
        type="file"
        className="hidden"
        onChange={(e) => void handleFileChosen(e.target.files?.[0] ?? null)}
      />

      {/* Top Studio Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-white/90 px-4 py-3 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#0b101d]/90">
        <div className="flex min-w-0 items-center gap-3">
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/5 dark:text-slate-200 dark:hover:bg-white/10"
            >
              العودة للمحادثة
            </button>
          )}
          <div className="min-w-0">
            <h2 className="truncate text-sm font-bold sm:text-base">
              استوديو إنتاج الفيديو الطويل — DROE Media Engine
            </h2>
            <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
              {providersInfo?.runtime.ffmpegAvailable
                ? `FFmpeg جاهز · ffprobe: ${providersInfo.runtime.ffprobeAvailable ? 'متاح' : 'غير متاح'} · الخطوط العربية: ${providersInfo.runtime.arabicFontsAvailable ? providersInfo.runtime.availableArabicFonts.slice(0, 2).join(', ') : 'غير متاحة'}`
                : 'جارٍ فحص FFmpeg/ffprobe...'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={activeId ?? ''}
            onChange={(e) => void handleSelectProject(e.target.value)}
            className="max-w-[210px] rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-white/10 dark:bg-[#11182a] dark:text-slate-100"
          >
            {projects.length === 0 && <option value="">لا توجد مشاريع بعد</option>}
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title} ({formatDuration(p.targetDurationSec)})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setShowCreateForm((v) => !v)}
            className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            + مشروع فيديو جديد
          </button>
          {activeProject && (
            <button
              type="button"
              onClick={() => void handleDeleteProject(activeProject.id)}
              className="rounded-lg border border-rose-300/60 px-2.5 py-1.5 text-xs text-rose-700 hover:bg-rose-50 dark:border-rose-500/30 dark:text-rose-300 dark:hover:bg-rose-500/10"
            >
              حذف
            </button>
          )}
        </div>
      </div>

      {/* Honest Provider Status Banner */}
      {providersInfo && !hasAnyVideoProvider && (
        <div className="border-b border-amber-300/60 bg-amber-50/90 px-4 py-2 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/40 dark:text-amber-200">
          لا يوجد مزود توليد فيديو خارجي مضبوط حالياً على الخادم. يمكنك إعداد القصة وStory Bible وتقسيم المشاهد ورفع المراجع والملفات وتجميعها عبر FFmpeg فعلياً الآن. لتفعيل توليد المقاطع تلقائياً، أضف مفتاح Gemini مدفوعاً (<code className="font-mono">GEMINI_API_KEY</code>) أو اضبط <code className="font-mono">DROE_MEDIA_VIDEO_ENDPOINT</code> في أسرار الخادم.
        </div>
      )}

      {/* Notices & Active Progress */}
      {(notice || busyMsg || activeProject?.job.active) && (
        <div className="space-y-2 border-b border-slate-200/70 bg-white/70 px-4 py-2 dark:border-white/[0.06] dark:bg-[#0d1424]/70">
          {busyMsg && (
            <div className="text-xs font-medium text-indigo-700 dark:text-indigo-300">
              {busyMsg}
            </div>
          )}
          {activeProject?.job.active && (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-indigo-700 dark:text-indigo-300">
                  {activeProject.job.stageLabelAr} ({activeProject.job.progressPct}%)
                </span>
                <button
                  type="button"
                  onClick={() => void handleCancel()}
                  className="rounded border border-rose-300 px-2 py-0.5 text-[11px] font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-500/40 dark:text-rose-300"
                >
                  إيقاف آمن
                </button>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                <div
                  className="h-full bg-indigo-600 transition-all duration-300"
                  style={{ width: `${Math.max(3, activeProject.job.progressPct)}%` }}
                />
              </div>
            </div>
          )}
          {notice && (
            <div
              className={`flex items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-xs ${
                notice.kind === 'error'
                  ? 'bg-rose-50 text-rose-800 dark:bg-rose-500/15 dark:text-rose-200'
                  : 'bg-emerald-50 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-200'
              }`}
            >
              <span>{notice.text}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="text-[11px] underline opacity-80"
              >
                إغلاق
              </button>
            </div>
          )}
        </div>
      )}

      {/* Create New Project Form */}
      {showCreateForm && (
        <div className="border-b border-slate-200 bg-white px-4 py-4 dark:border-white/[0.08] dark:bg-[#0e1526]">
          <div className="mx-auto max-w-4xl space-y-3">
            <h3 className="text-sm font-bold">إنشاء مشروع فيديو طويل متعدد الأجزاء</h3>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="space-y-1 text-xs sm:col-span-2">
                <span className="font-medium text-slate-600 dark:text-slate-300">عنوان المشروع</span>
                <input
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="مثال: رحلة في التاريخ العربي — 3 دقائق"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs dark:border-white/15 dark:bg-[#11192c]"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-600 dark:text-slate-300">
                  المدة المستهدفة (بالثواني — بدون حد تجاري)
                </span>
                <input
                  type="number"
                  min={3}
                  step={5}
                  value={newDurationSec}
                  onChange={(e) => setNewDurationSec(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs dark:border-white/15 dark:bg-[#11192c]"
                />
                <span className="block text-[10px] text-slate-500">
                  = {formatDuration(newDurationSec)}
                </span>
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-600 dark:text-slate-300">نسبة العرض والدقة</span>
                <div className="flex gap-1.5">
                  <select
                    value={newAspect}
                    onChange={(e) => setNewAspect(e.target.value as VideoAspectRatio)}
                    className="w-1/2 rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs dark:border-white/15 dark:bg-[#11192c]"
                  >
                    <option value="9:16">9:16 ريلز</option>
                    <option value="4:5">4:5 منشور</option>
                    <option value="1:1">1:1 مربع</option>
                    <option value="16:9">16:9 أفقي</option>
                  </select>
                  <select
                    value={newResolution}
                    onChange={(e) => setNewResolution(e.target.value as VideoResolutionTier)}
                    className="w-1/2 rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs dark:border-white/15 dark:bg-[#11192c]"
                  >
                    <option value="1080p">1080p</option>
                    <option value="720p">720p</option>
                  </select>
                </div>
              </label>
            </div>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-600 dark:text-slate-300">فكرة القصة / السيناريو العام</span>
              <textarea
                rows={3}
                value={newPrompt}
                onChange={(e) => setNewPrompt(e.target.value)}
                placeholder="اشرح القصة، الشخصيات، الأجواء، والمشاهد الرئيسية..."
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs dark:border-white/15 dark:bg-[#11192c]"
              />
            </label>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-xs">
                <span className="text-slate-600 dark:text-slate-300">مزود التوليد:</span>
                <select
                  value={newProviderId}
                  onChange={(e) => setNewProviderId(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-white/15 dark:bg-[#11192c]"
                >
                  <option value="auto">اختيار تلقائي للمزود المهيأ</option>
                  {providersInfo?.videoProviders.map((vp) => (
                    <option key={vp.id} value={vp.id}>
                      {vp.displayName} {vp.configured ? '✓' : '(غير مضبوط)'}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex gap-2">
                {projects.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowCreateForm(false)}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs dark:border-white/15"
                  >
                    إلغاء
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleCreateProject()}
                  className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                >
                  إنشاء وتقسيم المقاطع تلقائياً
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Workspace */}
      {loading ? (
        <div className="flex flex-1 items-center justify-center text-sm text-slate-500">
          جارٍ تحميل الاستوديو...
        </div>
      ) : !activeProject ? (
        <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-slate-500">
          أنشئ مشروع فيديو جديداً لبدء إعداد Story Bible وتقسيم المشاهد الطويلة.
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Project Summary & Tabs */}
          <div className="border-b border-slate-200/80 bg-white px-4 pt-3 dark:border-white/[0.08] dark:bg-[#0b101d]">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-slate-800 dark:text-slate-100">
                  {activeProject.title}
                </span>
                <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium dark:bg-white/10">
                  {PROJECT_STATUS_LABELS[activeProject.status]}
                </span>
                <span className="text-slate-500 dark:text-slate-400">
                  الهدف: {formatDuration(activeProject.targetDurationSec)} · المقاطع: {readyCount}/{orderedClips.length} جاهزة ({formatDuration(totalPlannedDuration)} خام) · {activeProject.assembly.aspectRatio} {activeProject.assembly.resolutionTier}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={activeProject.job.active || orderedClips.length === 0}
                  onClick={() => void handleGenerateAll()}
                  className="rounded-lg bg-indigo-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
                >
                  توليد / استكمال الكل
                </button>
                <button
                  type="button"
                  disabled={activeProject.job.active || readyCount < orderedClips.length || orderedClips.length === 0}
                  onClick={() => void handleAssemble()}
                  className="rounded-lg bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
                >
                  تجميع نهائي (FFmpeg)
                </button>
              </div>
            </div>

            <div className="flex gap-1 overflow-x-auto">
              {(
                [
                  { id: 'bible', label: '1. Story Bible' },
                  { id: 'clips', label: `2. المشاهد والأجزاء (${orderedClips.length})` },
                  { id: 'audio', label: '3. الصوت والترجمة والانتقالات' },
                  { id: 'assemble', label: '4. التجميع والتحقق النهائي' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`whitespace-nowrap border-b-2 px-3 py-2 text-xs font-semibold transition-colors ${
                    tab === item.id
                      ? 'border-indigo-600 text-indigo-700 dark:border-indigo-400 dark:text-indigo-300'
                      : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {/* Tab Body */}
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {/* TAB 1: STORY BIBLE */}
            {tab === 'bible' && bibleDraft && (
              <div className="mx-auto max-w-5xl space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold">هوية المشروع والاستمرارية (Story Bible)</h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      تُدمج هذه التفاصيل تلقائياً في أمر توليد كل مقطع للحفاظ على ثبات الشخصيات والملابس والإضاءة والألوان.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void handleDraftBibleWithAi()}
                      className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-200"
                    >
                      توليد مسودة بالذكاء (DROE Engine)
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSaveBible()}
                      className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                    >
                      حفظ Story Bible
                    </button>
                  </div>
                </div>

                <div className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-[#0d1424] sm:grid-cols-2">
                  <label className="space-y-1 text-xs sm:col-span-2">
                    <span className="font-semibold">ملخص القصة الكامل</span>
                    <textarea
                      rows={3}
                      value={bibleDraft.synopsis}
                      onChange={(e) => setBibleDraft({ ...bibleDraft, synopsis: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 bg-transparent px-3 py-2 text-xs dark:border-white/15"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-semibold">أسلوب التصوير والمظهر</span>
                    <input
                      value={bibleDraft.visualStyle}
                      onChange={(e) => setBibleDraft({ ...bibleDraft, visualStyle: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 bg-transparent px-3 py-2 text-xs dark:border-white/15"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-semibold">لوحة الألوان</span>
                    <input
                      value={bibleDraft.colorPalette}
                      onChange={(e) => setBibleDraft({ ...bibleDraft, colorPalette: e.target.value })}
                      placeholder="مثال: كهرماني دافئ، أزرق ليلي عميق، ذهبي خافت"
                      className="w-full rounded-lg border border-slate-300 bg-transparent px-3 py-2 text-xs dark:border-white/15"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-semibold">الإخراج والكاميرا</span>
                    <input
                      value={bibleDraft.cinematography}
                      onChange={(e) => setBibleDraft({ ...bibleDraft, cinematography: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 bg-transparent px-3 py-2 text-xs dark:border-white/15"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-semibold">الإضاءة</span>
                    <input
                      value={bibleDraft.lightingStyle}
                      onChange={(e) => setBibleDraft({ ...bibleDraft, lightingStyle: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 bg-transparent px-3 py-2 text-xs dark:border-white/15"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-semibold">توجيه الصوت والتعليق</span>
                    <input
                      value={bibleDraft.audioDirection}
                      onChange={(e) => setBibleDraft({ ...bibleDraft, audioDirection: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 bg-transparent px-3 py-2 text-xs dark:border-white/15"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-semibold">صوت التعليق (TTS Voice)</span>
                    <input
                      value={bibleDraft.narrationVoice}
                      onChange={(e) => setBibleDraft({ ...bibleDraft, narrationVoice: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 bg-transparent px-3 py-2 text-xs dark:border-white/15"
                    />
                  </label>
                  <label className="space-y-1 text-xs sm:col-span-2">
                    <span className="font-semibold">تسلسل الأحداث وملاحظات الاستمرارية</span>
                    <textarea
                      rows={2}
                      value={bibleDraft.timelineNotes}
                      onChange={(e) => setBibleDraft({ ...bibleDraft, timelineNotes: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 bg-transparent px-3 py-2 text-xs dark:border-white/15"
                    />
                  </label>
                </div>

                {/* Characters */}
                <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-[#0d1424]">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold">الشخصيات ({bibleDraft.characters.length})</h4>
                    <button
                      type="button"
                      onClick={() => {
                        const c: StoryCharacter = {
                          id: `char_${Date.now().toString(36)}`,
                          name: 'شخصية جديدة',
                          role: '',
                          appearance: '',
                          wardrobe: '',
                          colorNotes: '',
                          referenceAssetIds: [],
                        };
                        setBibleDraft({ ...bibleDraft, characters: [...bibleDraft.characters, c] });
                      }}
                      className="rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-medium dark:border-white/15"
                    >
                      + إضافة شخصية
                    </button>
                  </div>
                  {bibleDraft.characters.map((ch, idx) => (
                    <div
                      key={ch.id}
                      className="grid gap-2 rounded-lg border border-slate-200/80 p-3 dark:border-white/10 sm:grid-cols-2"
                    >
                      <input
                        value={ch.name}
                        placeholder="الاسم"
                        onChange={(e) => {
                          const next = [...bibleDraft.characters];
                          next[idx] = { ...ch, name: e.target.value };
                          setBibleDraft({ ...bibleDraft, characters: next });
                        }}
                        className="rounded border border-slate-300 bg-transparent px-2.5 py-1.5 text-xs dark:border-white/15"
                      />
                      <input
                        value={ch.role}
                        placeholder="الدور"
                        onChange={(e) => {
                          const next = [...bibleDraft.characters];
                          next[idx] = { ...ch, role: e.target.value };
                          setBibleDraft({ ...bibleDraft, characters: next });
                        }}
                        className="rounded border border-slate-300 bg-transparent px-2.5 py-1.5 text-xs dark:border-white/15"
                      />
                      <input
                        value={ch.appearance}
                        placeholder="الملامح والمظهر الثابت"
                        onChange={(e) => {
                          const next = [...bibleDraft.characters];
                          next[idx] = { ...ch, appearance: e.target.value };
                          setBibleDraft({ ...bibleDraft, characters: next });
                        }}
                        className="rounded border border-slate-300 bg-transparent px-2.5 py-1.5 text-xs dark:border-white/15"
                      />
                      <input
                        value={ch.wardrobe}
                        placeholder="الملابس والألوان"
                        onChange={(e) => {
                          const next = [...bibleDraft.characters];
                          next[idx] = { ...ch, wardrobe: e.target.value };
                          setBibleDraft({ ...bibleDraft, characters: next });
                        }}
                        className="rounded border border-slate-300 bg-transparent px-2.5 py-1.5 text-xs dark:border-white/15"
                      />
                      <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                        <button
                          type="button"
                          onClick={() => triggerFileUpload('character', ch.name, ch.id, 'image/*')}
                          className="rounded border border-slate-300 px-2.5 py-1 text-[11px] dark:border-white/15"
                        >
                          رفع صورة مرجعية
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleGenerateReference(
                              'character',
                              `Character reference portrait: ${ch.name}, ${ch.appearance}, wearing ${ch.wardrobe}, ${ch.colorNotes}, consistent neutral studio lighting`,
                              ch.name,
                              ch.id
                            )
                          }
                          className="rounded border border-indigo-300 px-2.5 py-1 text-[11px] text-indigo-700 dark:border-indigo-500/40 dark:text-indigo-300"
                        >
                          توليد صورة مرجعية
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setBibleDraft({
                              ...bibleDraft,
                              characters: bibleDraft.characters.filter((x) => x.id !== ch.id),
                            })
                          }
                          className="text-[11px] text-rose-600 dark:text-rose-400"
                        >
                          حذف
                        </button>
                        {ch.referenceAssetIds.length > 0 && (
                          <div className="flex gap-1.5">
                            {ch.referenceAssetIds.map((rid) => {
                              const asset = activeProject.references.find((r) => r.id === rid);
                              return asset ? (
                                <img
                                  key={rid}
                                  src={buildMediaFileUrl(activeProject.id, asset.relPath, scope)}
                                  alt={asset.label}
                                  className="h-9 w-9 rounded object-cover ring-1 ring-slate-300 dark:ring-white/20"
                                />
                              ) : null;
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Locations */}
                <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-[#0d1424]">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold">الأماكن والبيئات ({bibleDraft.locations.length})</h4>
                    <button
                      type="button"
                      onClick={() => {
                        const loc: StoryLocation = {
                          id: `loc_${Date.now().toString(36)}`,
                          name: 'مكان جديد',
                          description: '',
                          lightingMood: '',
                          props: '',
                          timeOfDay: '',
                          referenceAssetIds: [],
                        };
                        setBibleDraft({ ...bibleDraft, locations: [...bibleDraft.locations, loc] });
                      }}
                      className="rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-medium dark:border-white/15"
                    >
                      + إضافة مكان
                    </button>
                  </div>
                  {bibleDraft.locations.map((loc, idx) => (
                    <div
                      key={loc.id}
                      className="grid gap-2 rounded-lg border border-slate-200/80 p-3 dark:border-white/10 sm:grid-cols-2"
                    >
                      <input
                        value={loc.name}
                        placeholder="اسم المكان"
                        onChange={(e) => {
                          const next = [...bibleDraft.locations];
                          next[idx] = { ...loc, name: e.target.value };
                          setBibleDraft({ ...bibleDraft, locations: next });
                        }}
                        className="rounded border border-slate-300 bg-transparent px-2.5 py-1.5 text-xs dark:border-white/15"
                      />
                      <input
                        value={loc.timeOfDay}
                        placeholder="الوقت (نهار/غروب/ليل)"
                        onChange={(e) => {
                          const next = [...bibleDraft.locations];
                          next[idx] = { ...loc, timeOfDay: e.target.value };
                          setBibleDraft({ ...bibleDraft, locations: next });
                        }}
                        className="rounded border border-slate-300 bg-transparent px-2.5 py-1.5 text-xs dark:border-white/15"
                      />
                      <input
                        value={loc.description}
                        placeholder="وصف البيئة"
                        onChange={(e) => {
                          const next = [...bibleDraft.locations];
                          next[idx] = { ...loc, description: e.target.value };
                          setBibleDraft({ ...bibleDraft, locations: next });
                        }}
                        className="rounded border border-slate-300 bg-transparent px-2.5 py-1.5 text-xs dark:border-white/15"
                      />
                      <input
                        value={loc.props}
                        placeholder="العناصر والأدوات الثابتة"
                        onChange={(e) => {
                          const next = [...bibleDraft.locations];
                          next[idx] = { ...loc, props: e.target.value };
                          setBibleDraft({ ...bibleDraft, locations: next });
                        }}
                        className="rounded border border-slate-300 bg-transparent px-2.5 py-1.5 text-xs dark:border-white/15"
                      />
                      <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                        <button
                          type="button"
                          onClick={() => triggerFileUpload('location', loc.name, loc.id, 'image/*')}
                          className="rounded border border-slate-300 px-2.5 py-1 text-[11px] dark:border-white/15"
                        >
                          رفع صورة للمكان
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setBibleDraft({
                              ...bibleDraft,
                              locations: bibleDraft.locations.filter((x) => x.id !== loc.id),
                            })
                          }
                          className="text-[11px] text-rose-600 dark:text-rose-400"
                        >
                          حذف
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Global style refs */}
                <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-[#0d1424]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-bold">مراجع الأسلوب البصري العامة</h4>
                    <button
                      type="button"
                      onClick={() => triggerFileUpload('style', 'مرجع أسلوب', undefined, 'image/*')}
                      className="rounded border border-slate-300 px-2.5 py-1 text-[11px] dark:border-white/15"
                    >
                      رفع صورة مرجعية عامة
                    </button>
                  </div>
                  <div className="flex gap-2">
                    <input
                      value={styleRefPrompt}
                      onChange={(e) => setStyleRefPrompt(e.target.value)}
                      placeholder="أو اكتب وصفاً لتوليد مرجع أسلوب بصري..."
                      className="flex-1 rounded border border-slate-300 bg-transparent px-2.5 py-1.5 text-xs dark:border-white/15"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        void handleGenerateReference('style', styleRefPrompt, 'مرجع أسلوب')
                      }
                      className="rounded bg-indigo-600 px-3 py-1.5 text-xs text-white"
                    >
                      توليد
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {activeProject.references
                      .filter((r) => r.kind === 'style')
                      .map((r) => (
                        <img
                          key={r.id}
                          src={buildMediaFileUrl(activeProject.id, r.relPath, scope)}
                          alt={r.label}
                          className="h-16 w-16 rounded-lg object-cover ring-1 ring-slate-300 dark:ring-white/20"
                        />
                      ))}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2: CLIPS & SCENES */}
            {tab === 'clips' && (
              <div className="mx-auto max-w-5xl space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-[#0d1424]">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <label className="flex items-center gap-1.5">
                      <span>المدة المستهدفة (ث):</span>
                      <input
                        type="number"
                        min={3}
                        value={activeProject.targetDurationSec}
                        onChange={(e) => {
                          const val = Math.max(3, Number(e.target.value) || 60);
                          setActiveProject({ ...activeProject, targetDurationSec: val });
                        }}
                        onBlur={() =>
                          void patchProductionProject(scope, activeProject.id, {
                            targetDurationSec: activeProject.targetDurationSec,
                          })
                        }
                        className="w-20 rounded border border-slate-300 bg-transparent px-2 py-1 text-xs dark:border-white/15"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => void handleAutoSegment()}
                      className="rounded-lg border border-indigo-300 px-3 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-50 dark:border-indigo-500/40 dark:text-indigo-300"
                    >
                      إعادة تقسيم تلقائي
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleAddClip()}
                    className="rounded-lg border border-slate-300 px-3 py-1 text-[11px] font-medium dark:border-white/15"
                  >
                    + إضافة مشهد / مقطع
                  </button>
                </div>

                <div className="space-y-2.5">
                  {orderedClips.map((clip, idx) => {
                    const statusMeta = CLIP_STATUS_META[clip.status];
                    const expanded = expandedClipId === clip.id;
                    return (
                      <div
                        key={clip.id}
                        className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-[#0d1424]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 p-3">
                          <div className="flex min-w-0 items-center gap-3">
                            {clip.firstFrameRelPath ? (
                              <img
                                src={buildMediaFileUrl(activeProject.id, clip.firstFrameRelPath, scope)}
                                alt={clip.title}
                                className="h-12 w-12 shrink-0 rounded-lg object-cover ring-1 ring-slate-300 dark:ring-white/20"
                              />
                            ) : (
                              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-xs font-bold text-slate-500 dark:bg-white/5">
                                #{clip.sceneNumber}
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-xs font-bold">
                                  {clip.sceneNumber}. {clip.title}
                                </span>
                                <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${statusMeta.cls}`}>
                                  {statusMeta.label}
                                </span>
                                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-white/5 dark:text-slate-300">
                                  {clip.plannedDurationSec}ث · {CONTINUITY_LABELS[clip.continuityMode]}
                                </span>
                                {clip.locked && (
                                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-white">
                                    مقفل
                                  </span>
                                )}
                              </div>
                              {clip.errorAr && (
                                <p className="mt-0.5 text-[11px] text-rose-600 dark:text-rose-300">
                                  {clip.errorAr}
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => void handleMoveClip(clip.id, -1)}
                              className="rounded border border-slate-200 px-2 py-1 text-[11px] disabled:opacity-30 dark:border-white/10"
                              title="تحريك للأعلى"
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              disabled={idx === orderedClips.length - 1}
                              onClick={() => void handleMoveClip(clip.id, 1)}
                              className="rounded border border-slate-200 px-2 py-1 text-[11px] disabled:opacity-30 dark:border-white/10"
                              title="تحريك للأسفل"
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              onClick={() => void handlePatchClip(clip.id, { locked: !clip.locked })}
                              className="rounded border border-slate-200 px-2 py-1 text-[11px] dark:border-white/10"
                            >
                              {clip.locked ? 'فك القفل' : 'قفل'}
                            </button>
                            <button
                              type="button"
                              disabled={activeProject.job.active}
                              onClick={() => void handleGenerateClip(clip.id)}
                              className="rounded bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
                            >
                              {clip.status === 'ready'
                                ? 'إعادة توليد'
                                : clip.status === 'failed' || clip.status === 'interrupted'
                                  ? 'إعادة محاولة'
                                  : 'توليد'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setExpandedClipId(expanded ? null : clip.id)}
                              className="rounded border border-slate-200 px-2 py-1 text-[11px] dark:border-white/10"
                            >
                              {expanded ? 'إخفاء' : 'تحرير'}
                            </button>
                          </div>
                        </div>

                        {expanded && (
                          <div className="space-y-3 border-t border-slate-200/70 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-black/20">
                            <div className="grid gap-2 sm:grid-cols-3">
                              <input
                                value={clip.title}
                                onChange={(e) => {
                                  const next = activeProject.clips.map((c) =>
                                    c.id === clip.id ? { ...c, title: e.target.value } : c
                                  );
                                  setActiveProject({ ...activeProject, clips: next });
                                }}
                                onBlur={() => void handlePatchClip(clip.id, { title: clip.title })}
                                placeholder="عنوان المشهد"
                                className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-white/15 dark:bg-[#101829]"
                              />
                              <select
                                value={clip.continuityMode}
                                onChange={(e) =>
                                  void handlePatchClip(clip.id, {
                                    continuityMode: e.target.value as ClipContinuityMode,
                                  })
                                }
                                className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-white/15 dark:bg-[#101829]"
                              >
                                {Object.entries(CONTINUITY_LABELS).map(([k, lbl]) => (
                                  <option key={k} value={k}>
                                    الاستمرارية: {lbl}
                                  </option>
                                ))}
                              </select>
                              <div className="flex gap-2">
                                <input
                                  type="number"
                                  min={1}
                                  max={120}
                                  value={clip.plannedDurationSec}
                                  onChange={(e) => {
                                    const next = activeProject.clips.map((c) =>
                                      c.id === clip.id
                                        ? { ...c, plannedDurationSec: Number(e.target.value) || 5 }
                                        : c
                                    );
                                    setActiveProject({ ...activeProject, clips: next });
                                  }}
                                  onBlur={() =>
                                    void handlePatchClip(clip.id, {
                                      plannedDurationSec: clip.plannedDurationSec,
                                    })
                                  }
                                  className="w-20 rounded border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-white/15 dark:bg-[#101829]"
                                />
                                <select
                                  value={clip.transitionAfter}
                                  onChange={(e) =>
                                    void handlePatchClip(clip.id, {
                                      transitionAfter: e.target.value as VideoTransitionType,
                                    })
                                  }
                                  className="flex-1 rounded border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-white/15 dark:bg-[#101829]"
                                >
                                  {Object.entries(TRANSITION_LABELS).map(([k, lbl]) => (
                                    <option key={k} value={k}>
                                      {lbl}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>

                            <label className="block space-y-1 text-xs">
                              <span className="font-medium">الوصف البصري للمشهد</span>
                              <textarea
                                rows={2}
                                value={clip.visualDescription}
                                onChange={(e) => {
                                  const next = activeProject.clips.map((c) =>
                                    c.id === clip.id ? { ...c, visualDescription: e.target.value } : c
                                  );
                                  setActiveProject({ ...activeProject, clips: next });
                                }}
                                onBlur={() =>
                                  void handlePatchClip(clip.id, {
                                    visualDescription: clip.visualDescription,
                                  })
                                }
                                className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-white/15 dark:bg-[#101829]"
                              />
                            </label>

                            <div className="grid gap-2 sm:grid-cols-2">
                              <label className="block space-y-1 text-xs">
                                <span className="font-medium">نص التعليق الصوتي (TTS)</span>
                                <textarea
                                  rows={2}
                                  value={clip.narrationText}
                                  onChange={(e) => {
                                    const next = activeProject.clips.map((c) =>
                                      c.id === clip.id
                                        ? {
                                            ...c,
                                            narrationText: e.target.value,
                                            subtitleText: e.target.value,
                                          }
                                        : c
                                    );
                                    setActiveProject({ ...activeProject, clips: next });
                                  }}
                                  onBlur={() =>
                                    void handlePatchClip(clip.id, {
                                      narrationText: clip.narrationText,
                                      subtitleText: clip.subtitleText,
                                    })
                                  }
                                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-white/15 dark:bg-[#101829]"
                                />
                              </label>
                              <label className="block space-y-1 text-xs">
                                <span className="font-medium">ملاحظة الاستمرارية</span>
                                <textarea
                                  rows={2}
                                  value={clip.continuityNote}
                                  onChange={(e) => {
                                    const next = activeProject.clips.map((c) =>
                                      c.id === clip.id ? { ...c, continuityNote: e.target.value } : c
                                    );
                                    setActiveProject({ ...activeProject, clips: next });
                                  }}
                                  onBlur={() =>
                                    void handlePatchClip(clip.id, {
                                      continuityNote: clip.continuityNote,
                                    })
                                  }
                                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-white/15 dark:bg-[#101829]"
                                />
                              </label>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => void handleGenerateClipNarration(clip.id)}
                                  className="rounded border border-indigo-300 px-2.5 py-1 text-[11px] text-indigo-700 dark:border-indigo-500/40 dark:text-indigo-300"
                                >
                                  توليد تعليق صوتي (TTS)
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    triggerFileUpload('narration', `تعليق مشهد ${clip.sceneNumber}`, clip.id, 'audio/*')
                                  }
                                  className="rounded border border-slate-300 px-2.5 py-1 text-[11px] dark:border-white/15"
                                >
                                  رفع ملف صوتي للمشهد
                                </button>
                                {clip.narrationAudioRelPath && (
                                  <audio
                                    controls
                                    src={buildMediaFileUrl(activeProject.id, clip.narrationAudioRelPath, scope)}
                                    className="h-8 max-w-[200px]"
                                  />
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => void handleDeleteClip(clip.id)}
                                className="text-[11px] text-rose-600 dark:text-rose-400"
                              >
                                حذف المقطع
                              </button>
                            </div>

                            {clip.videoRelPath && (
                              <div className="flex flex-wrap items-start gap-3 pt-1">
                                <video
                                  controls
                                  preload="metadata"
                                  src={buildMediaFileUrl(activeProject.id, clip.videoRelPath, scope)}
                                  className="max-h-56 rounded-lg bg-black"
                                />
                                {clip.lastFrameRelPath && (
                                  <div className="space-y-1 text-[10px] text-slate-500">
                                    <span>آخر إطار (للاستمرارية)</span>
                                    <img
                                      src={buildMediaFileUrl(activeProject.id, clip.lastFrameRelPath, scope)}
                                      alt="last frame"
                                      className="max-h-28 rounded border border-slate-300 dark:border-white/20"
                                    />
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* TAB 3: AUDIO, SUBTITLES & TRANSITIONS */}
            {tab === 'audio' && (
              <div className="mx-auto max-w-4xl space-y-4">
                <div className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-[#0d1424] sm:grid-cols-2 lg:grid-cols-3">
                  <label className="space-y-1 text-xs">
                    <span className="font-semibold">نسبة العرض (إنستغرام)</span>
                    <select
                      value={activeProject.assembly.aspectRatio}
                      onChange={(e) =>
                        void handlePatchAssembly({ aspectRatio: e.target.value as VideoAspectRatio })
                      }
                      className="w-full rounded border border-slate-300 bg-transparent px-2.5 py-2 text-xs dark:border-white/15"
                    >
                      <option value="9:16">9:16 — ريلز وقصص (عمودي)</option>
                      <option value="4:5">4:5 — منشور طولي</option>
                      <option value="1:1">1:1 — مربع</option>
                      <option value="16:9">16:9 — أفقي</option>
                    </select>
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-semibold">الدقة النهائية</span>
                    <select
                      value={activeProject.assembly.resolutionTier}
                      onChange={(e) =>
                        void handlePatchAssembly({ resolutionTier: e.target.value as VideoResolutionTier })
                      }
                      className="w-full rounded border border-slate-300 bg-transparent px-2.5 py-2 text-xs dark:border-white/15"
                    >
                      <option value="1080p">1080p (عالية)</option>
                      <option value="720p">720p (سريعة)</option>
                    </select>
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-semibold">ملاءمة الإطار</span>
                    <select
                      value={activeProject.assembly.fitMode}
                      onChange={(e) =>
                        void handlePatchAssembly({ fitMode: e.target.value as 'cover' | 'contain' })
                      }
                      className="w-full rounded border border-slate-300 bg-transparent px-2.5 py-2 text-xs dark:border-white/15"
                    >
                      <option value="cover">ملء الإطار (Crop/Cover)</option>
                      <option value="contain">إظهار كامل الإطار (Pad/Contain)</option>
                    </select>
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-semibold">الانتقال الافتراضي</span>
                    <select
                      value={activeProject.assembly.defaultTransition}
                      onChange={(e) =>
                        void handlePatchAssembly({
                          defaultTransition: e.target.value as VideoTransitionType,
                        })
                      }
                      className="w-full rounded border border-slate-300 bg-transparent px-2.5 py-2 text-xs dark:border-white/15"
                    >
                      {Object.entries(TRANSITION_LABELS).map(([k, lbl]) => (
                        <option key={k} value={k}>
                          {lbl}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-semibold">مدة الانتقال (ث)</span>
                    <input
                      type="number"
                      step={0.1}
                      min={0}
                      max={1.5}
                      value={activeProject.assembly.transitionDurationSec}
                      onChange={(e) =>
                        void handlePatchAssembly({
                          transitionDurationSec: Number(e.target.value),
                        })
                      }
                      className="w-full rounded border border-slate-300 bg-transparent px-2.5 py-2 text-xs dark:border-white/15"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-semibold">معدل الإطارات (FPS)</span>
                    <select
                      value={activeProject.assembly.fps}
                      onChange={(e) =>
                        void handlePatchAssembly({ fps: Number(e.target.value) === 24 ? 24 : 30 })
                      }
                      className="w-full rounded border border-slate-300 bg-transparent px-2.5 py-2 text-xs dark:border-white/15"
                    >
                      <option value={30}>30 FPS (إنستغرام قياسي)</option>
                      <option value={24}>24 FPS (سينمائي)</option>
                    </select>
                  </label>
                </div>

                {/* Audio Mixing */}
                <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-[#0d1424]">
                  <h4 className="text-xs font-bold">مكساج الصوت والموسيقى</h4>
                  <div className="grid gap-3 sm:grid-cols-3 text-xs">
                    <label className="space-y-1">
                      <span>صوت المقاطع ({Math.round(activeProject.assembly.clipAudioVolume * 100)}%)</span>
                      <input
                        type="range"
                        min={0}
                        max={1.5}
                        step={0.05}
                        value={activeProject.assembly.clipAudioVolume}
                        onChange={(e) =>
                          void handlePatchAssembly({ clipAudioVolume: Number(e.target.value) })
                        }
                        className="w-full"
                      />
                    </label>
                    <label className="space-y-1">
                      <span>صوت التعليق ({Math.round(activeProject.assembly.narrationVolume * 100)}%)</span>
                      <input
                        type="range"
                        min={0}
                        max={2}
                        step={0.05}
                        value={activeProject.assembly.narrationVolume}
                        onChange={(e) =>
                          void handlePatchAssembly({ narrationVolume: Number(e.target.value) })
                        }
                        className="w-full"
                      />
                    </label>
                    <label className="space-y-1">
                      <span>صوت الموسيقى ({Math.round(activeProject.assembly.musicVolume * 100)}%)</span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={activeProject.assembly.musicVolume}
                        onChange={(e) =>
                          void handlePatchAssembly({ musicVolume: Number(e.target.value) })
                        }
                        className="w-full"
                      />
                    </label>
                  </div>
                  <div className="flex flex-wrap gap-4 text-xs">
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={activeProject.assembly.enableDucking}
                        onChange={(e) =>
                          void handlePatchAssembly({ enableDucking: e.target.checked })
                        }
                      />
                      خفض الموسيقى تلقائياً أثناء التعليق (Ducking)
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={activeProject.assembly.normalizeLoudness}
                        onChange={(e) =>
                          void handlePatchAssembly({ normalizeLoudness: e.target.checked })
                        }
                      />
                      موازنة مستوى الصوت (loudnorm -16 LUFS)
                    </label>
                  </div>

                  <div className="space-y-2 border-t border-slate-200/70 pt-3 dark:border-white/10">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold">الموسيقى الخلفية</span>
                      <button
                        type="button"
                        onClick={() => triggerFileUpload('music', 'موسيقى خلفية', undefined, 'audio/*')}
                        className="rounded border border-slate-300 px-2.5 py-1 text-[11px] dark:border-white/15"
                      >
                        رفع ملف MP3 / WAV
                      </button>
                    </div>
                    <div className="flex gap-2">
                      <input
                        value={musicGenPrompt}
                        onChange={(e) => setMusicGenPrompt(e.target.value)}
                        placeholder="أو صف موسيقى أصلية لتوليدها عبر Lyria 4..."
                        className="flex-1 rounded border border-slate-300 bg-transparent px-2.5 py-1.5 text-xs dark:border-white/15"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          void handleGenerateReference('music', musicGenPrompt, 'موسيقى Lyria')
                        }
                        className="rounded bg-indigo-600 px-3 py-1.5 text-xs text-white"
                      >
                        توليد
                      </button>
                    </div>
                    {musicAssets.length > 0 && (
                      <select
                        value={activeProject.assembly.musicAssetId ?? ''}
                        onChange={(e) =>
                          void handlePatchAssembly({ musicAssetId: e.target.value || undefined })
                        }
                        className="w-full rounded border border-slate-300 bg-transparent px-2.5 py-1.5 text-xs dark:border-white/15"
                      >
                        <option value="">بدون موسيقى خلفية</option>
                        {musicAssets.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>

                {/* Arabic Subtitles */}
                <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-[#0d1424]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-bold">الترجمة العربية المدمجة (RTL .ass / .srt)</h4>
                    <label className="flex items-center gap-1.5 text-xs">
                      <input
                        type="checkbox"
                        checked={activeProject.assembly.burnSubtitles}
                        onChange={(e) =>
                          void handlePatchAssembly({ burnSubtitles: e.target.checked })
                        }
                      />
                      حرق الترجمة داخل الفيديو النهائي
                    </label>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2 text-xs">
                    <label className="space-y-1">
                      <span>حجم الخط ({activeProject.assembly.subtitleFontSize})</span>
                      <input
                        type="range"
                        min={26}
                        max={72}
                        value={activeProject.assembly.subtitleFontSize}
                        onChange={(e) =>
                          void handlePatchAssembly({ subtitleFontSize: Number(e.target.value) })
                        }
                        className="w-full"
                      />
                    </label>
                    <label className="space-y-1">
                      <span>الهامش الآمن من الأسفل ({activeProject.assembly.subtitleMarginBottomPct}%)</span>
                      <input
                        type="range"
                        min={8}
                        max={35}
                        value={activeProject.assembly.subtitleMarginBottomPct}
                        onChange={(e) =>
                          void handlePatchAssembly({
                            subtitleMarginBottomPct: Number(e.target.value),
                          })
                        }
                        className="w-full"
                      />
                    </label>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 4: ASSEMBLY & VERIFICATION */}
            {tab === 'assemble' && (
              <div className="mx-auto max-w-4xl space-y-4">
                <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-[#0d1424]">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold">التجميع والتحقق الإلزامي (FFmpeg + ffprobe)</h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        لا يُعلن الفيديو «مكتملاً» إلا بعد تجميع جميع المقاطع واجتياز كل فحوص ffprobe الفعلية.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={
                        activeProject.job.active ||
                        orderedClips.length === 0 ||
                        readyCount < orderedClips.length
                      }
                      onClick={() => void handleAssemble()}
                      className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
                    >
                      بدء التجميع والتحقق النهائي
                    </button>
                  </div>
                  {readyCount < orderedClips.length && (
                    <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
                      المقاطع الجاهزة حالياً: {readyCount} من {orderedClips.length}. يجب اكتمال جميع المقاطع قبل التجميع النهائي.
                    </p>
                  )}
                </div>

                {activeProject.finalOutput && (
                  <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-[#0d1424]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        className={`rounded-md px-2.5 py-1 text-xs font-bold ${
                          activeProject.finalOutput.verified
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200'
                            : 'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-200'
                        }`}
                      >
                        {activeProject.finalOutput.verified
                          ? 'تم التحقق عبر ffprobe بنجاح — جاهز للتنزيل'
                          : 'فشل أحد فحوص التحقق النهائي'}
                      </span>
                      <div className="flex flex-wrap gap-2 text-xs">
                        <a
                          href={buildMediaFileUrl(
                            activeProject.id,
                            activeProject.finalOutput.relPath,
                            scope,
                            true
                          )}
                          className="rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-500"
                        >
                          تنزيل MP4
                        </a>
                        <a
                          href={buildMediaSrtUrl(activeProject.id, scope)}
                          className="rounded-lg border border-slate-300 px-3 py-1.5 dark:border-white/15"
                        >
                          تنزيل SRT
                        </a>
                        <a
                          href={buildMediaExportUrl(activeProject.id, scope)}
                          className="rounded-lg border border-slate-300 px-3 py-1.5 dark:border-white/15"
                        >
                          تصدير JSON
                        </a>
                      </div>
                    </div>

                    <div className="grid gap-4 md:grid-cols-2">
                      <video
                        controls
                        preload="metadata"
                        src={buildMediaFileUrl(
                          activeProject.id,
                          activeProject.finalOutput.relPath,
                          scope
                        )}
                        className="max-h-[420px] w-full rounded-xl bg-black"
                      />
                      <div className="space-y-2">
                        <h4 className="text-xs font-bold">نتائج فحص ffprobe الإلزامية</h4>
                        {activeProject.finalOutput.checks.map((chk) => (
                          <div
                            key={chk.name}
                            className={`flex items-start gap-2 rounded-lg p-2 text-xs ${
                              chk.ok
                                ? 'bg-emerald-50 text-emerald-900 dark:bg-emerald-500/10 dark:text-emerald-200'
                                : 'bg-rose-50 text-rose-900 dark:bg-rose-500/10 dark:text-rose-200'
                            }`}
                          >
                            <span className="font-bold">{chk.ok ? '✓' : '✗'}</span>
                            <span>{chk.detailAr}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
