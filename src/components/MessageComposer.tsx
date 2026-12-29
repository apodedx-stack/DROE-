import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent, KeyboardEvent } from 'react';
import { UI_COPY } from '../constants/copy';
import {
  ATTACHMENT_LIMITS,
  type AttachmentCategory,
  type ComposerAttachmentItem,
  formatDuration,
  formatFileSize,
} from '../core/attachments/attachmentHelpers';
import type { VerifiedWebSearchSource } from '../core/engine/AIEnginePort';
import {
  type AudioRecordingSession,
  mergeTranscriptIntoDraft,
  startAudioRecordingSession,
} from '../core/media/voiceMediaService';
import type { ContinuityProject } from '../types/continuity';
import { detectTextDirection } from '../utils/textDirection';
import type { SettingsTab } from './SettingsSheet';

interface MessageComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  isGenerating: boolean;
  projects: ContinuityProject[];
  linkedProject: ContinuityProject | null;
  onLinkProject: (projectId: string | null) => void;
  onReviewProjectProposals: (projectId: string) => void;
  attachments: ComposerAttachmentItem[];
  onAttachFiles: (
    files: File[],
    expectedCategory?: AttachmentCategory
  ) => Promise<{ ok: boolean; addedCount: number; errorMessages: string[] }>;
  onRemoveAttachment: (id: string) => void;
  webSources: VerifiedWebSearchSource[];
  onSearchWeb: (
    query: string
  ) => Promise<{ ok: boolean; errorMessage?: string; count?: number }>;
  onRemoveWebSource: (url: string) => void;
  pendingMemoriesCount?: number;
  onOpenSettingsTab?: (tab: SettingsTab) => void;
  onOpenWorkspace?: () => void;
  onVoiceStateChange?: (isListening: boolean) => void;
}

export interface MessageComposerHandle {
  openFilePicker: () => void;
  toggleVoiceDictation: () => void;
  openWebSearch: () => void;
  showNotice: (kind: 'info' | 'error', text: string) => void;
}

export const MessageComposer = forwardRef<MessageComposerHandle, MessageComposerProps>(
  function MessageComposer(
    {
      value,
      onChange,
      onSubmit,
      onStop,
      isGenerating,
      projects,
      linkedProject,
      onLinkProject,
      onReviewProjectProposals,
      attachments,
      onAttachFiles,
      onRemoveAttachment,
      webSources,
      onSearchWeb,
      onRemoveWebSource,
      onVoiceStateChange,
    },
    ref
  ) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const webInputRef = useRef<HTMLInputElement | null>(null);
  const toolsMenuRef = useRef<HTMLDivElement | null>(null);
  const recordingSessionRef = useRef<AudioRecordingSession | null>(null);
  const recordedClipUrlRef = useRef<string | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;

  const [isToolsMenuOpen, setIsToolsMenuOpen] = useState(false);
  const [isExtractingFile, setIsExtractingFile] = useState(false);
  const [isWebSearchOpen, setIsWebSearchOpen] = useState(false);
  const [webQuery, setWebQuery] = useState('');
  const [isSearchingWeb, setIsSearchingWeb] = useState(false);
  const [isListeningVoice, setIsListeningVoice] = useState(false);
  const [isStoppingVoice, setIsStoppingVoice] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [liveSpeechPreview, setLiveSpeechPreview] = useState<{
    finalText: string;
    interimText: string;
  }>({ finalText: '', interimText: '' });
  const [recordedClip, setRecordedClip] = useState<{
    url: string;
    mimeType: string;
    durationSec: number;
    size: number;
    noteAr: string;
  } | null>(null);
  const [toolNotice, setToolNotice] = useState<{
    kind: 'info' | 'error';
    text: string;
  } | null>(null);

  const inputDirection = value.trim() ? detectTextDirection(value) : 'rtl';
  const canSend = value.trim().length > 0 && !isGenerating;
  const activeProjects = projects.filter((p) => p.status !== 'archived');

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }, [value]);

  useEffect(() => {
    onVoiceStateChange?.(isListeningVoice);
  }, [isListeningVoice, onVoiceStateChange]);

  useEffect(() => {
    if (!isListeningVoice) {
      setRecordingSeconds(0);
      return;
    }
    const timer = window.setInterval(() => {
      setRecordingSeconds((prev) => prev + 1);
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [isListeningVoice]);

  useEffect(() => {
    return () => {
      recordingSessionRef.current?.cancel();
      recordingSessionRef.current = null;
      if (recordedClipUrlRef.current) {
        URL.revokeObjectURL(recordedClipUrlRef.current);
        recordedClipUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isToolsMenuOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (toolsMenuRef.current && target && !toolsMenuRef.current.contains(target)) {
        setIsToolsMenuOpen(false);
      }
    };

    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsToolsMenuOpen(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isToolsMenuOpen]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isGenerating) {
      onStop();
      return;
    }
    if (canSend) {
      onSubmit();
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (canSend) {
        onSubmit();
      }
    }
  };

  const handleFilesSelected = async (
    event: ChangeEvent<HTMLInputElement>,
    expectedCategory?: AttachmentCategory
  ) => {
    const fileList = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    if (fileList.length === 0) return;

    setToolNotice(null);
    setIsExtractingFile(true);
    const res = await onAttachFiles(fileList, expectedCategory);
    setIsExtractingFile(false);

    if (res.errorMessages.length > 0) {
      setToolNotice({
        kind: res.addedCount > 0 ? 'info' : 'error',
        text: res.errorMessages.join(' · '),
      });
    } else if (res.addedCount > 0) {
      setToolNotice({
        kind: 'info',
        text:
          res.addedCount === 1
            ? 'تمت إضافة المرفق بنجاح.'
            : `تمت إضافة ${res.addedCount} مرفقات بنجاح.`,
      });
    }
  };

  const handleRunWebSearch = async () => {
    const trimmed = webQuery.trim();
    if (!trimmed || isSearchingWeb) return;

    setToolNotice(null);
    setIsSearchingWeb(true);
    const res = await onSearchWeb(trimmed);
    setIsSearchingWeb(false);

    if (!res.ok) {
      setToolNotice({
        kind: 'error',
        text: res.errorMessage ?? 'تعذر إتمام البحث على الويب.',
      });
      return;
    }

    if ((res.count ?? 0) === 0) {
      setToolNotice({
        kind: 'info',
        text: 'لم يُعثر على نتائج مطابقة في المصادر الموثقة لهذه العبارة.',
      });
    } else {
      setWebQuery('');
      setIsWebSearchOpen(false);
      setToolNotice({
        kind: 'info',
        text: `تم إرفاق ${res.count} مصدر موثق بتاريخ التحديث.`,
      });
    }
  };

  const clearRecordedClip = () => {
    if (recordedClipUrlRef.current) {
      URL.revokeObjectURL(recordedClipUrlRef.current);
      recordedClipUrlRef.current = null;
    }
    setRecordedClip(null);
  };

  const applyRecordingResult = (
    result: Awaited<ReturnType<AudioRecordingSession['stop']>>
  ) => {
    setLiveSpeechPreview({ finalText: '', interimText: '' });
    if (!result) return;
    if (result.transcript) {
      const next = mergeTranscriptIntoDraft(valueRef.current, result.transcript);
      onChange(next);
      clearRecordedClip();
      setToolNotice({ kind: 'info', text: result.noteAr });
      textareaRef.current?.focus();
      return;
    }

    clearRecordedClip();
    const url = URL.createObjectURL(result.blob);
    recordedClipUrlRef.current = url;
    setRecordedClip({
      url,
      mimeType: result.mimeType,
      durationSec: result.durationSec,
      size: result.blob.size,
      noteAr: result.noteAr,
    });
    setToolNotice({ kind: 'info', text: result.noteAr });
  };

  const handleStopVoice = async () => {
    const session = recordingSessionRef.current;
    if (!session || isStoppingVoice) return;
    recordingSessionRef.current = null;
    setIsStoppingVoice(true);
    try {
      const result = await session.stop();
      setIsListeningVoice(false);
      applyRecordingResult(result);
    } finally {
      setIsStoppingVoice(false);
    }
  };

  const handleCancelVoice = () => {
    const session = recordingSessionRef.current;
    recordingSessionRef.current = null;
    session?.cancel();
    setIsListeningVoice(false);
    setIsStoppingVoice(false);
    setLiveSpeechPreview({ finalText: '', interimText: '' });
    setToolNotice({
      kind: 'info',
      text: 'تم إلغاء التسجيل الصوتي وتجاهله دون تعديل نص الرسالة.',
    });
  };

  const handleToggleVoice = () => {
    if (isListeningVoice) {
      void handleStopVoice();
      return;
    }
    if (isStoppingVoice) return;

    setToolNotice(null);
    setLiveSpeechPreview({ finalText: '', interimText: '' });
    void startAudioRecordingSession({
      language: 'ar-SA',
      maxDurationSec: 120,
      onInterimTranscript: (preview) => {
        setLiveSpeechPreview(preview);
      },
      onMaxDurationReached: (result) => {
        recordingSessionRef.current = null;
        setIsListeningVoice(false);
        applyRecordingResult(result);
      },
      onError: (messageAr) => {
        recordingSessionRef.current = null;
        setIsListeningVoice(false);
        setLiveSpeechPreview({ finalText: '', interimText: '' });
        setToolNotice({ kind: 'error', text: messageAr });
      },
    }).then((started) => {
      if (!started.ok) {
        setIsListeningVoice(false);
        setToolNotice({ kind: 'error', text: started.errorAr });
        return;
      }
      clearRecordedClip();
      recordingSessionRef.current = started.session;
      setIsListeningVoice(true);
    });
  };

  const handlePickCategory = (category: AttachmentCategory) => {
    setIsToolsMenuOpen(false);
    if (isExtractingFile || isGenerating) return;
    if (category === 'image') {
      imageInputRef.current?.click();
    } else if (category === 'video') {
      videoInputRef.current?.click();
    } else if (category === 'pdf') {
      pdfInputRef.current?.click();
    } else {
      fileInputRef.current?.click();
    }
  };

  useImperativeHandle(ref, () => ({
    openFilePicker: () => {
      if (!isExtractingFile && !isGenerating) {
        fileInputRef.current?.click();
      }
    },
    toggleVoiceDictation: () => {
      handleToggleVoice();
    },
    openWebSearch: () => {
      setIsWebSearchOpen(true);
      setTimeout(() => {
        webInputRef.current?.focus();
      }, 0);
    },
    showNotice: (kind, text) => {
      setToolNotice({ kind, text });
    },
  }));

  return (
    <footer className="relative z-10 w-full shrink-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1.5 sm:px-6 sm:pb-4">
      <div className="mx-auto w-full max-w-3xl space-y-2">
        {/* Hidden real file pickers (multi-file enabled) */}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".pdf,.docx,.xlsx,.xls,.csv,.txt,.md,.json,.png,.jpg,.jpeg,.webp,.mp4,.webm,.mov"
          className="hidden"
          onChange={(e) => {
            void handleFilesSelected(e);
          }}
        />
        <input
          ref={imageInputRef}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
          className="hidden"
          onChange={(e) => {
            void handleFilesSelected(e, 'image');
          }}
        />
        <input
          ref={videoInputRef}
          type="file"
          multiple
          accept="video/mp4,video/webm,video/quicktime,video/*,.mp4,.webm,.mov,.mkv,.ogv"
          className="hidden"
          onChange={(e) => {
            void handleFilesSelected(e, 'video');
          }}
        />
        <input
          ref={pdfInputRef}
          type="file"
          multiple
          accept="application/pdf,.pdf"
          className="hidden"
          onChange={(e) => {
            void handleFilesSelected(e, 'pdf');
          }}
        />

        {/* Project Continuity Context Bar (shown only when active projects exist) */}
        {activeProjects.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <label htmlFor="droe-link-project-select" className="sr-only">
              ربط مشروع بالمحادثة
            </label>
            <select
              id="droe-link-project-select"
              value={linkedProject?.id ?? ''}
              onChange={(e) => onLinkProject(e.target.value || null)}
              className="min-h-[34px] max-w-[195px] rounded-lg border border-slate-200 bg-white/90 px-2.5 py-1 text-xs font-medium text-slate-700 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0e1422]/90 dark:text-slate-200"
            >
              <option value="">المحادثة: بدون مشروع مرتبط</option>
              {activeProjects.map((proj) => (
                <option key={proj.id} value={proj.id}>
                  مشروع: {proj.name}
                </option>
              ))}
            </select>

            {linkedProject && linkedProject.pendingProposals.length > 0 && (
              <button
                type="button"
                onClick={() => onReviewProjectProposals(linkedProject.id)}
                className="min-h-[34px] rounded-lg border border-indigo-400/40 bg-indigo-500/15 px-2.5 py-1 text-[11px] font-medium text-indigo-700 transition-colors hover:bg-indigo-500/25 dark:text-indigo-200"
              >
                مراجعة {linkedProject.pendingProposals.length} مقترح
              </button>
            )}
          </div>
        )}

        {/* Active Audio Recording Bar with Live Indicator, RTL Preview, Stop & Cancel */}
        {(isListeningVoice || isStoppingVoice) && (
          <div
            role="status"
            aria-live="polite"
            className="space-y-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-800 dark:border-rose-400/35 dark:bg-rose-500/15 dark:text-rose-200"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-500 opacity-75" />
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-rose-600 dark:bg-rose-400" />
                </span>
                <span className="font-medium">
                  {isStoppingVoice
                    ? 'جارٍ إيقاف التسجيل وتثبيت النص النهائي...'
                    : 'جارٍ تسجيل الصوت...'}
                </span>
                <span
                  dir="ltr"
                  className="rounded-md bg-rose-500/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums"
                >
                  {formatDuration(recordingSeconds)}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  id="droe-voice-stop-trigger"
                  disabled={isStoppingVoice}
                  onClick={() => {
                    void handleStopVoice();
                  }}
                  className="min-h-[32px] rounded-lg bg-rose-600 px-3 py-1 font-medium text-white transition-colors hover:bg-rose-500 disabled:opacity-50"
                >
                  إيقاف
                </button>
                <button
                  type="button"
                  id="droe-voice-cancel-trigger"
                  disabled={isStoppingVoice}
                  onClick={handleCancelVoice}
                  className="min-h-[32px] rounded-lg border border-rose-500/30 bg-white/85 px-3 py-1 font-medium text-rose-700 transition-colors hover:bg-white disabled:opacity-50 dark:border-rose-400/30 dark:bg-[#0e1422] dark:text-rose-200"
                >
                  إلغاء
                </button>
              </div>
            </div>

            {(liveSpeechPreview.finalText || liveSpeechPreview.interimText) && (
              <p
                dir="rtl"
                className="rounded-lg bg-white/65 px-2.5 py-1.5 text-right text-xs leading-5 text-slate-800 dark:bg-[#0e1422]/60 dark:text-slate-100"
              >
                {liveSpeechPreview.finalText}
                {liveSpeechPreview.finalText && liveSpeechPreview.interimText ? ' ' : ''}
                {liveSpeechPreview.interimText && (
                  <span className="italic opacity-70">{liveSpeechPreview.interimText}</span>
                )}
              </p>
            )}
          </div>
        )}

        {/* Local Audio Recording Preview (shown only when STT backend/browser transcript was unavailable) */}
        {recordedClip && !isListeningVoice && (
          <div className="space-y-2 rounded-xl border border-amber-300/80 bg-amber-50/90 p-2.5 text-xs text-amber-950 dark:border-amber-400/30 dark:bg-amber-500/10 dark:text-amber-100">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="font-semibold">تسجيل صوتي محلي</span>
                <span dir="ltr" className="text-[11px] opacity-80">
                  {formatDuration(recordedClip.durationSec)} · {formatFileSize(recordedClip.size)}
                </span>
              </div>
              <button
                type="button"
                onClick={clearRecordedClip}
                className="shrink-0 font-medium text-rose-700 hover:underline dark:text-rose-300"
              >
                حذف التسجيل
              </button>
            </div>
            <audio
              controls
              preload="metadata"
              src={recordedClip.url}
              className="h-9 w-full"
            />
            <p className="text-[11px] leading-5 opacity-90">{recordedClip.noteAr}</p>
          </div>
        )}

        {/* Inline Web Search Input Bar */}
        {isWebSearchOpen && (
          <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white/95 p-2 dark:border-white/10 dark:bg-[#0e1422]/95">
            <label htmlFor="droe-web-search-input" className="sr-only">
              عبارة البحث في الويب
            </label>
            <input
              ref={webInputRef}
              id="droe-web-search-input"
              type="text"
              dir="auto"
              value={webQuery}
              onChange={(e) => setWebQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleRunWebSearch();
                }
              }}
              placeholder="ابحث في الويب لإرفاق مصادر موثقة..."
              className="min-h-[36px] flex-1 bg-transparent px-2 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100"
            />
            <button
              type="button"
              disabled={isSearchingWeb || webQuery.trim().length < 2}
              onClick={() => {
                void handleRunWebSearch();
              }}
              className="min-h-[36px] rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50 dark:bg-indigo-500"
            >
              {isSearchingWeb ? 'يبحث...' : 'بحث'}
            </button>
            <button
              type="button"
              onClick={() => setIsWebSearchOpen(false)}
              className="min-h-[36px] rounded-lg px-2 py-1.5 text-xs text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
            >
              إغلاق
            </button>
          </div>
        )}

        {/* Tool Feedback Notice */}
        {toolNotice && (
          <div
            role={toolNotice.kind === 'error' ? 'alert' : 'status'}
            className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
              toolNotice.kind === 'error'
                ? 'border-rose-300 bg-rose-50/90 text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-200'
                : 'border-indigo-200 bg-indigo-50/90 text-indigo-900 dark:border-indigo-400/30 dark:bg-[#151e32] dark:text-indigo-100'
            }`}
          >
            <span>{toolNotice.text}</span>
            <button
              type="button"
              onClick={() => setToolNotice(null)}
              className="shrink-0 font-medium underline-offset-2 hover:underline"
            >
              إغلاق
            </button>
          </div>
        )}

        {/* Processing Indicator while validating/extracting files */}
        {isExtractingFile && (
          <div
            role="status"
            className="rounded-xl border border-indigo-200 bg-indigo-50/90 px-3 py-2 text-xs text-indigo-900 dark:border-indigo-400/30 dark:bg-[#151e32] dark:text-indigo-100"
          >
            جارٍ فحص وتجهيز المرفقات...
          </div>
        )}

        {/* Attached Files (Images, Videos, PDFs, Documents) & Verified Web Sources */}
        {(attachments.length > 0 || webSources.length > 0) && (
          <div className="space-y-2 rounded-xl border border-slate-200/80 bg-white/90 p-2.5 text-xs backdrop-blur-sm dark:border-white/[0.08] dark:bg-[#0d121d]/90">
            {attachments.length > 0 && (
              <div className="flex items-center justify-between px-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                <span>المرفقات الجاهزة للإرسال</span>
                <span dir="ltr">
                  {attachments.length}/{ATTACHMENT_LIMITS.maxCount}
                </span>
              </div>
            )}

            {attachments.map((att) => (
              <div
                key={att.id}
                className="flex items-start justify-between gap-2.5 rounded-xl border border-slate-200 bg-slate-50/90 p-2 dark:border-white/10 dark:bg-white/[0.04]"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  {att.category === 'image' && att.previewUrl ? (
                    <img
                      src={att.previewUrl}
                      alt={att.filename}
                      className="h-12 w-12 shrink-0 rounded-lg border border-slate-200 object-cover dark:border-white/10"
                    />
                  ) : att.category === 'video' ? (
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-indigo-200/80 bg-indigo-50 text-indigo-600 dark:border-indigo-400/25 dark:bg-indigo-500/15 dark:text-indigo-300">
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={1.8}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                        className="h-5 w-5"
                      >
                        <rect x="2" y="6" width="14" height="12" rx="2" />
                        <path d="m22 8-6 4 6 4V8Z" />
                      </svg>
                    </div>
                  ) : att.category === 'pdf' ? (
                    <div className="flex h-12 w-12 shrink-0 flex-col items-center justify-center rounded-lg border border-rose-200/80 bg-rose-50 text-rose-600 dark:border-rose-400/25 dark:bg-rose-500/15 dark:text-rose-300">
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={1.8}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                        className="h-4 w-4"
                      >
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
                        <path d="M14 2v6h6" />
                      </svg>
                      <span className="text-[9px] font-bold tracking-tight">PDF</span>
                    </div>
                  ) : (
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300">
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={1.8}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                        className="h-5 w-5"
                      >
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
                        <path d="M14 2v6h6" />
                        <line x1="8" y1="13" x2="16" y2="13" />
                        <line x1="8" y1="17" x2="13" y2="17" />
                      </svg>
                    </div>
                  )}

                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="truncate font-medium text-slate-900 dark:text-slate-100">
                      {att.filename}
                    </p>
                    <p className="flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                      <span dir="ltr">{formatFileSize(att.byteLength)}</span>
                      {att.category === 'video' &&
                        typeof att.durationSec === 'number' && (
                          <span dir="ltr">· {formatDuration(att.durationSec)}</span>
                        )}
                      {att.category === 'video' && att.width && att.height && (
                        <span dir="ltr">
                          · {att.width}×{att.height}
                        </span>
                      )}
                      {att.status === 'extracted' && att.extracted && (
                        <span>· {att.extracted.extractedText.length} حرف مستخرج</span>
                      )}
                    </p>
                    <p
                      className={`text-[11px] leading-4 ${
                        att.status === 'extracted'
                          ? 'text-emerald-700 dark:text-emerald-300'
                          : 'text-amber-700 dark:text-amber-300'
                      }`}
                    >
                      {att.statusNoteAr}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  aria-label={`إزالة ${att.filename}`}
                  onClick={() => onRemoveAttachment(att.id)}
                  className="shrink-0 rounded-lg px-2 py-1 text-[11px] font-medium text-rose-600 transition-colors hover:bg-rose-500/10 dark:text-rose-300"
                >
                  إزالة
                </button>
              </div>
            ))}

            {webSources.map((src) => (
              <div
                key={src.url}
                className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 dark:border-white/10 dark:bg-white/[0.04]"
              >
                <div className="min-w-0 flex-1">
                  <a
                    href={src.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block truncate font-medium text-indigo-700 hover:underline dark:text-indigo-300"
                  >
                    مصدر: {src.title} ({src.date})
                  </a>
                </div>
                <button
                  type="button"
                  onClick={() => onRemoveWebSource(src.url)}
                  className="shrink-0 text-rose-600 hover:underline dark:text-rose-300"
                >
                  إزالة
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Composer Form: strict left-to-right order [Send, Mic, Input, (+)] */}
        <form
          dir="ltr"
          onSubmit={handleSubmit}
          className="relative flex items-end gap-1.5 rounded-2xl border border-slate-200 bg-white/95 p-1.5 backdrop-blur-md transition-colors duration-150 focus-within:border-indigo-500/50 dark:border-white/[0.1] dark:bg-[#0e1422]/90 dark:focus-within:border-indigo-400/40 sm:gap-2 sm:p-2"
        >
          {/* Far left: Send button (white upward arrow in circle) / Stop */}
          {isGenerating ? (
            <button
              type="submit"
              className="my-0.5 min-h-[36px] shrink-0 whitespace-nowrap rounded-xl border border-rose-500/30 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-700 transition-colors duration-150 hover:bg-rose-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 dark:border-rose-400/30 dark:bg-rose-500/20 dark:text-rose-200 dark:hover:bg-rose-500/30 sm:min-h-[40px] sm:px-4 sm:text-sm"
            >
              {UI_COPY.stop}
            </button>
          ) : (
            <button
              type="submit"
              id="droe-composer-send-trigger"
              disabled={!canSend}
              aria-label={UI_COPY.send}
              title={UI_COPY.send}
              className="my-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-white transition-all duration-150 ease-out hover:bg-indigo-500 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400 disabled:active:scale-100 dark:bg-indigo-500 dark:hover:bg-indigo-400 dark:disabled:bg-white/[0.06] dark:disabled:text-slate-500 sm:h-10 sm:w-10"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.9}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-[18px] w-[18px]"
              >
                <path d="M12 19V5" />
                <path d="M6 11l6-6 6 6" />
              </svg>
            </button>
          )}

          {/* Beside Send (left side): Microphone button */}
          <button
            type="button"
            id="droe-composer-mic-trigger"
            aria-pressed={isListeningVoice}
            aria-label={
              isListeningVoice ? 'إيقاف الإدخال الصوتي' : 'الإدخال الصوتي'
            }
            title={
              isListeningVoice ? 'إيقاف الإدخال الصوتي' : 'الإدخال الصوتي'
            }
            onClick={handleToggleVoice}
            className={`my-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 sm:h-10 sm:w-10 ${
              isListeningVoice
                ? 'border-rose-500/60 bg-rose-500/15 text-rose-600 animate-pulse dark:border-rose-400/50 dark:bg-rose-500/20 dark:text-rose-300'
                : 'border-slate-200 bg-slate-100/90 text-slate-700 hover:bg-slate-200/80 hover:text-slate-900 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200 dark:hover:bg-white/[0.12] dark:hover:text-white'
            }`}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.9}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="h-[18px] w-[18px]"
            >
              <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
              <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
              <line x1="12" x2="12" y1="19" y2="22" />
            </svg>
          </button>

          {/* Center: Message textarea */}
          <label htmlFor="droe-composer-input" className="sr-only">
            {UI_COPY.inputAriaLabel}
          </label>
          <textarea
            ref={textareaRef}
            id="droe-composer-input"
            rows={1}
            dir={inputDirection}
            enterKeyHint="send"
            inputMode="text"
            autoCapitalize="sentences"
            autoCorrect="on"
            spellCheck
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={UI_COPY.inputPlaceholder}
            className={`max-h-[168px] min-h-[40px] min-w-0 flex-1 resize-none bg-transparent px-2 py-2 text-base leading-6 text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500 sm:min-h-[44px] sm:py-2.5 ${
              inputDirection === 'ltr' ? 'text-left' : 'text-right'
            }`}
          />

          {/* Far right: (+) Add button & right-anchored RTL menu */}
          <div ref={toolsMenuRef} className="relative shrink-0">
            {isToolsMenuOpen && (
              <div
                id="droe-composer-tools-menu"
                dir="rtl"
                role="menu"
                aria-label="إضافة مرفقات"
                className="absolute bottom-full right-0 z-30 mb-3 w-[min(16.5rem,calc(100vw-1.5rem))] rounded-2xl border border-slate-200 bg-white/98 p-1.5 shadow-xl shadow-slate-900/15 backdrop-blur-md dark:border-white/10 dark:bg-[#0e1422]/98 dark:shadow-black/50"
              >
                <button
                  type="button"
                  id="droe-attach-images-trigger"
                  role="menuitem"
                  disabled={isExtractingFile || isGenerating}
                  onClick={() => handlePickCategory('image')}
                  className="flex min-h-[44px] w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-start text-xs transition-colors hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-white/[0.06]"
                >
                  <span className="flex items-center gap-2.5 font-medium text-slate-800 dark:text-slate-100">
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.8}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                      className="h-4.5 w-4.5 shrink-0 text-indigo-600 dark:text-indigo-400"
                    >
                      <rect x="3" y="3" width="18" height="18" rx="2" />
                      <circle cx="9" cy="9" r="2" />
                      <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
                    </svg>
                    <span>الصور</span>
                  </span>
                  <span dir="ltr" className="text-[11px] text-slate-500 dark:text-slate-400">
                    PNG / JPG / WEBP
                  </span>
                </button>

                <button
                  type="button"
                  id="droe-attach-videos-trigger"
                  role="menuitem"
                  disabled={isExtractingFile || isGenerating}
                  onClick={() => handlePickCategory('video')}
                  className="flex min-h-[44px] w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-start text-xs transition-colors hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-white/[0.06]"
                >
                  <span className="flex items-center gap-2.5 font-medium text-slate-800 dark:text-slate-100">
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.8}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                      className="h-4.5 w-4.5 shrink-0 text-indigo-600 dark:text-indigo-400"
                    >
                      <rect x="2" y="6" width="14" height="12" rx="2" />
                      <path d="m22 8-6 4 6 4V8Z" />
                    </svg>
                    <span>الفيديوهات</span>
                  </span>
                  <span dir="ltr" className="text-[11px] text-slate-500 dark:text-slate-400">
                    MP4 / WEBM / MOV
                  </span>
                </button>

                <button
                  type="button"
                  id="droe-attach-pdf-trigger"
                  role="menuitem"
                  disabled={isExtractingFile || isGenerating}
                  onClick={() => handlePickCategory('pdf')}
                  className="flex min-h-[44px] w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-start text-xs transition-colors hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-white/[0.06]"
                >
                  <span className="flex items-center gap-2.5 font-medium text-slate-800 dark:text-slate-100">
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.8}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                      className="h-4.5 w-4.5 shrink-0 text-rose-600 dark:text-rose-400"
                    >
                      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
                      <path d="M14 2v6h6" />
                      <path d="M8 15h8" />
                      <path d="M8 18h5" />
                    </svg>
                    <span>إرفاق ملف PDF</span>
                  </span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    حتى 5 MB
                  </span>
                </button>
              </div>
            )}

            <button
              type="button"
              id="droe-composer-add-trigger"
              aria-haspopup="menu"
              aria-expanded={isToolsMenuOpen}
              aria-controls="droe-composer-tools-menu"
              aria-label="إضافة أدوات ومرفقات"
              title="إضافة أدوات ومرفقات"
              onClick={() => setIsToolsMenuOpen((prev) => !prev)}
              className={`my-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 sm:h-10 sm:w-10 ${
                isToolsMenuOpen
                  ? 'border-indigo-500 bg-indigo-600 text-white dark:border-indigo-400/60 dark:bg-indigo-500'
                  : 'border-slate-200 bg-slate-100/90 text-slate-700 hover:bg-slate-200/80 hover:text-slate-900 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200 dark:hover:bg-white/[0.12] dark:hover:text-white'
              }`}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className={`h-[18px] w-[18px] transition-transform duration-150 ${
                  isToolsMenuOpen ? 'rotate-45' : ''
                }`}
              >
                <path d="M12 5v14" />
                <path d="M5 12h14" />
              </svg>
            </button>
          </div>
        </form>

        <p className="hidden text-center text-xs text-slate-500 dark:text-slate-500 sm:block">
          {UI_COPY.keyboardHint}
        </p>
      </div>
    </footer>
  );
});
