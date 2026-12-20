import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent, KeyboardEvent } from 'react';
import { UI_COPY } from '../constants/copy';
import type {
  ExtractedAttachmentPayload,
  VerifiedWebSearchSource,
} from '../core/engine/AIEnginePort';
import {
  detectVoiceCapabilities,
  startVoiceDictation,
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
  attachments: ExtractedAttachmentPayload[];
  onAttachFile: (file: File) => Promise<{ ok: boolean; errorMessage?: string }>;
  onRemoveAttachment: (filename: string) => void;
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
      onAttachFile,
      onRemoveAttachment,
      webSources,
      onSearchWeb,
      onRemoveWebSource,
      pendingMemoriesCount = 0,
      onOpenSettingsTab,
      onOpenWorkspace,
      onVoiceStateChange,
    },
    ref
  ) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const webInputRef = useRef<HTMLInputElement | null>(null);
  const toolsMenuRef = useRef<HTMLDivElement | null>(null);
  const stopVoiceRef = useRef<(() => void) | null>(null);

  const [isToolsMenuOpen, setIsToolsMenuOpen] = useState(false);
  const [isExtractingFile, setIsExtractingFile] = useState(false);
  const [isWebSearchOpen, setIsWebSearchOpen] = useState(false);
  const [webQuery, setWebQuery] = useState('');
  const [isSearchingWeb, setIsSearchingWeb] = useState(false);
  const [isListeningVoice, setIsListeningVoice] = useState(false);
  const [toolNotice, setToolNotice] = useState<{
    kind: 'info' | 'error';
    text: string;
  } | null>(null);

  const inputDirection = value.trim() ? detectTextDirection(value) : 'rtl';
  const canSend = value.trim().length > 0 && !isGenerating;
  const activeProjects = projects.filter((p) => p.status !== 'archived');
  const voiceCaps = detectVoiceCapabilities();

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
    return () => {
      stopVoiceRef.current?.();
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

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setToolNotice(null);
    setIsExtractingFile(true);
    const res = await onAttachFile(file);
    setIsExtractingFile(false);

    if (!res.ok) {
      setToolNotice({
        kind: 'error',
        text: res.errorMessage ?? 'تعذر تحليل الملف المرفق.',
      });
    } else {
      setToolNotice({
        kind: 'info',
        text: `تم استخراج محتوى "${file.name}" وإلحاقه بالرسالة القادمة (داخل الذاكرة فقط).`,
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

  const handleToggleVoice = () => {
    if (isListeningVoice) {
      stopVoiceRef.current?.();
      stopVoiceRef.current = null;
      setIsListeningVoice(false);
      return;
    }

    const caps = detectVoiceCapabilities();
    if (!caps.supportsSpeechToText) {
      setToolNotice({
        kind: 'info',
        text: 'الإملاء الصوتي عبر المتصفح غير مدعوم في هذه البيئة أو WebView الحالي.',
      });
      return;
    }

    setToolNotice(null);
    setIsListeningVoice(true);
    const stopFn = startVoiceDictation({
      language: inputDirection === 'ltr' ? 'en-US' : 'ar-SA',
      onTranscript: (transcript) => {
        onChange(value.trim() ? `${value.trim()} ${transcript}` : transcript);
      },
      onError: (messageAr) => {
        setIsListeningVoice(false);
        setToolNotice({ kind: 'error', text: messageAr });
      },
      onEnd: () => {
        setIsListeningVoice(false);
      },
    });
    if (!stopFn) {
      setIsListeningVoice(false);
    } else {
      stopVoiceRef.current = stopFn;
    }
  };

  const handleSelectAttachFile = () => {
    setIsToolsMenuOpen(false);
    if (!isExtractingFile && !isGenerating) {
      fileInputRef.current?.click();
    }
  };

  const handleSelectVoice = () => {
    setIsToolsMenuOpen(false);
    handleToggleVoice();
  };

  const handleSelectWebSearch = () => {
    setIsToolsMenuOpen(false);
    setIsWebSearchOpen((prev) => {
      const next = !prev;
      if (next) {
        setTimeout(() => {
          webInputRef.current?.focus();
        }, 0);
      }
      return next;
    });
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
        {/* Hidden real file input linked to the (+) menu option */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.docx,.xlsx,.xls,.csv,.txt,.md,.json,.png,.jpg,.jpeg,.webp"
          className="hidden"
          onChange={(e) => {
            void handleFileChange(e);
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

        {/* Active Listening Indicator */}
        {isListeningVoice && (
          <div
            role="status"
            className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-200"
          >
            <span>جارٍ الاستماع للإدخال الصوتي...</span>
            <button
              type="button"
              onClick={handleToggleVoice}
              className="rounded-lg border border-rose-500/30 bg-white/80 px-2.5 py-1 font-medium text-rose-700 hover:bg-white dark:border-rose-400/30 dark:bg-[#0e1422] dark:text-rose-200"
            >
              إيقاف الصوت
            </button>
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

        {/* Attached Files & Verified Web Sources Chips */}
        {(attachments.length > 0 || webSources.length > 0) && (
          <div className="space-y-1.5 rounded-xl border border-slate-200/80 bg-white/85 p-2.5 text-xs dark:border-white/[0.08] dark:bg-[#0d121d]/85">
            {attachments.map((att) => (
              <div
                key={att.filename}
                className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 dark:border-white/10 dark:bg-white/[0.04]"
              >
                <span className="truncate text-slate-800 dark:text-slate-200">
                  مرفق: {att.filename} ({att.fileType.toUpperCase()}) ·{' '}
                  {att.extractedText.length} حرف
                </span>
                <button
                  type="button"
                  onClick={() => onRemoveAttachment(att.filename)}
                  className="shrink-0 text-rose-600 hover:underline dark:text-rose-300"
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

        {/* Composer Form with (+) Tools Button & Preserved DROE Circular Send Button */}
        <form
          onSubmit={handleSubmit}
          className="relative flex items-end gap-2 rounded-2xl border border-slate-200 bg-white/95 p-2 backdrop-blur-md transition-colors duration-150 focus-within:border-indigo-500/50 dark:border-white/[0.1] dark:bg-[#0e1422]/90 dark:focus-within:border-indigo-400/40 sm:gap-2.5 sm:p-2.5"
        >
          {/* (+) Tools Trigger & Compact Menu */}
          <div ref={toolsMenuRef} className="relative shrink-0">
            {isToolsMenuOpen && (
              <div
                id="droe-composer-tools-menu"
                role="menu"
                aria-label="أدوات المحادثة"
                className="absolute bottom-full start-0 z-30 mb-3 w-[min(18rem,calc(100vw-1.5rem))] rounded-2xl border border-slate-200 bg-white/98 p-1.5 shadow-xl shadow-slate-900/15 backdrop-blur-md dark:border-white/10 dark:bg-[#0e1422]/98 dark:shadow-black/50"
              >
                <button
                  type="button"
                  role="menuitem"
                  disabled={isExtractingFile || isGenerating}
                  onClick={handleSelectAttachFile}
                  className="flex min-h-[42px] w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-start text-xs transition-colors hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-white/[0.06]"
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
                      className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400"
                    >
                      <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                    </svg>
                    <span>{isExtractingFile ? 'جارٍ تحليل الملف...' : 'إرفاق ملف'}</span>
                  </span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    PDF / مستند / صورة
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={handleSelectVoice}
                  className="flex min-h-[42px] w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-start text-xs transition-colors hover:bg-slate-100 dark:hover:bg-white/[0.06]"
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
                      className={`h-4 w-4 shrink-0 ${
                        isListeningVoice
                          ? 'text-rose-500'
                          : 'text-indigo-600 dark:text-indigo-400'
                      }`}
                    >
                      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                      <line x1="12" x2="12" y1="19" y2="22" />
                    </svg>
                    <span>
                      {isListeningVoice ? 'إيقاف الإدخال الصوتي' : 'الإدخال الصوتي'}
                    </span>
                  </span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    {voiceCaps.supportsSpeechToText ? 'متاح' : 'غير مدعوم'}
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={handleSelectWebSearch}
                  className="flex min-h-[42px] w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-start text-xs transition-colors hover:bg-slate-100 dark:hover:bg-white/[0.06]"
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
                      className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400"
                    >
                      <circle cx="12" cy="12" r="10" />
                      <line x1="2" x2="22" y1="12" y2="12" />
                      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                    </svg>
                    <span>البحث على الويب</span>
                  </span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    {webSources.length > 0 ? `${webSources.length} مرفق` : 'مصادر موثقة'}
                  </span>
                </button>

                {(onOpenSettingsTab || onOpenWorkspace) && (
                  <>
                    <div className="my-1 border-t border-slate-200/80 dark:border-white/[0.08]" />
                    <p className="px-3 py-1 text-start text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      الأدوات الإضافية المتاحة
                    </p>

                    {onOpenSettingsTab && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setIsToolsMenuOpen(false);
                          onOpenSettingsTab('studio-agent');
                        }}
                        className="flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-start text-xs text-slate-800 transition-colors hover:bg-slate-100 dark:text-slate-100 dark:hover:bg-white/[0.06]"
                      >
                        <span className="font-medium">وكيل المهام والأستوديو</span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          خطة ومحتوى
                        </span>
                      </button>
                    )}

                    {onOpenSettingsTab && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setIsToolsMenuOpen(false);
                          onOpenSettingsTab('memory');
                        }}
                        className="flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-start text-xs text-slate-800 transition-colors hover:bg-slate-100 dark:text-slate-100 dark:hover:bg-white/[0.06]"
                      >
                        <span className="font-medium">الذاكرة طويلة المدى</span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          {pendingMemoriesCount > 0
                            ? `${pendingMemoriesCount} بانتظارك`
                            : 'تفضيلاتك'}
                        </span>
                      </button>
                    )}

                    {onOpenWorkspace && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setIsToolsMenuOpen(false);
                          onOpenWorkspace();
                        }}
                        className="flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-start text-xs text-slate-800 transition-colors hover:bg-slate-100 dark:text-slate-100 dark:hover:bg-white/[0.06]"
                      >
                        <span className="font-medium">مساحة عملي (Continuity)</span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          المشاريع
                        </span>
                      </button>
                    )}
                  </>
                )}
              </div>
            )}

            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={isToolsMenuOpen}
              aria-controls="droe-composer-tools-menu"
              aria-label="إضافة أدوات ومرفقات"
              title="إضافة أدوات ومرفقات"
              onClick={() => setIsToolsMenuOpen((prev) => !prev)}
              className={`my-0.5 inline-flex h-10 w-10 items-center justify-center rounded-full border transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 ${
                isToolsMenuOpen
                  ? 'border-indigo-500 bg-indigo-600 text-white dark:border-indigo-400/60 dark:bg-indigo-500'
                  : isListeningVoice
                    ? 'border-rose-500/50 bg-rose-500/15 text-rose-600 dark:text-rose-300'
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
            className={`max-h-[168px] min-h-[44px] flex-1 resize-none bg-transparent px-2.5 py-2.5 text-base leading-6 text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500 ${
              inputDirection === 'ltr' ? 'text-left' : 'text-right'
            }`}
          />

          {isGenerating ? (
            <button
              type="submit"
              className="min-h-[44px] shrink-0 whitespace-nowrap rounded-xl border border-rose-500/30 bg-rose-500/15 px-5 py-2.5 text-sm font-medium text-rose-700 transition-colors duration-150 hover:bg-rose-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 dark:border-rose-400/30 dark:bg-rose-500/20 dark:text-rose-200 dark:hover:bg-rose-500/30"
            >
              {UI_COPY.stop}
            </button>
          ) : (
            <button
              type="submit"
              disabled={!canSend}
              aria-label={UI_COPY.send}
              title={UI_COPY.send}
              className="my-0.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-white transition-all duration-150 ease-out hover:bg-indigo-500 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400 disabled:active:scale-100 dark:bg-indigo-500 dark:hover:bg-indigo-400 dark:disabled:bg-white/[0.06] dark:disabled:text-slate-500"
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
        </form>

        <p className="hidden text-center text-xs text-slate-500 dark:text-slate-500 sm:block">
          {UI_COPY.keyboardHint}
        </p>
      </div>
    </footer>
  );
});
