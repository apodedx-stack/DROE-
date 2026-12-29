import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import type {
  MediaCapabilityStatusPayload,
  StudioGenerateOutputPayload,
} from '../../core/engine/AIEnginePort';
import {
  EngineClientError,
  type HttpEngineAdapter,
} from '../../core/engine/HttpEngineAdapter';
import {
  buildIcsReminderContent,
  buildInstagramEngineContext,
  buildPartVideoPrompt,
  buildProjectExportText,
  createAssistantThread,
  createEmptyProject,
  detectTextDirection,
  formatClockLabel,
  formatScheduleHumanAr,
  parseNaturalPublishSchedule,
  parseScriptIntoParts,
  type InstagramAssistantProject,
  type InstagramAssistantThread,
  type InstagramChatMessage,
  type InstagramPublishScheduleItem,
  type InstagramReferenceAttachment,
  type InstagramVideoPart,
} from '../../core/instagram/instagramAssistantService';
import {
  disconnectInstagramAccount,
  fetchInstagramOAuthStatus,
  isTrustedInstagramOAuthOrigin,
  publishInstagramMedia,
  requestInstagramOAuthUrl,
  switchInstagramAccount,
  type InstagramOAuthStatusPayload,
} from '../../core/instagram/instagramOAuthClient';
import type { NavigationScope } from '../../core/navigation/navigationEngine';
import {
  loadInstagramAssistantThreads,
  saveInstagramAssistantThreads,
} from '../../storage/instagramAssistantStorage';
import { loadInstagramItems } from '../../storage/instagramStudioStorage';
import type { InstagramContentItem } from '../../types/instagram';
import type { CreatorStudioItem, StudioContentFormat } from '../../types/studio';
import { VideoProductionStudio } from '../media/VideoProductionStudio';

interface InstagramContentPageProps {
  scope: NavigationScope;
  studioItems: CreatorStudioItem[];
  engineAdapter?: HttpEngineAdapter;
  mediaCapabilities?: MediaCapabilityStatusPayload[];
  selectedProviderId?: string;
  selectedModelId?: string;
  onGenerateContent: (
    topic: string,
    format: StudioContentFormat,
    tone?: string
  ) => Promise<StudioGenerateOutputPayload>;
  onBackToChat: () => void;
  onOpenStudioDesigns: () => void;
  onSwitchScope?: () => void;
}

const STARTER_PROMPTS = [
  'اقترح لي 3 أفكار مبتكرة لسلسلة ريلز متعددة الأجزاء مع زاوية جذابة لكل فكرة.',
  'ساعدني أخطط محتوى الأسبوع لقناتي على إنستغرام (منشور + ريلز + قصص تفاعلية).',
  'أريد تحويل فكرة إلى سيناريو ريلز جاهز للتصوير والإنتاج.',
  'انشر الجزء الأول غداً الساعة السادسة مساءً، والجزء الثاني بعد يومين.',
];

const STAGE_LABELS_AR: Record<InstagramAssistantProject['stage'], string> = {
  idea_discussion: 'مناقشة الفكرة',
  spec_gathering: 'تحديد مواصفات الفيديو',
  scripting: 'إعداد السيناريو والأجزاء',
  producing: 'إنتاج الأجزاء',
  review: 'مراجعة واعتماد',
  schedule_pending_approval: 'بانتظار موافقة جدول النشر',
  published: 'منشور',
  manual_ready: 'جاهز للنشر اليدوي',
};

function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function InstagramGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className ?? 'h-5 w-5 shrink-0'}
    >
      <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
      <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
    </svg>
  );
}

function toDatetimeLocalValue(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function InstagramContentPage({
  scope,
  engineAdapter,
  mediaCapabilities = [],
  selectedProviderId,
  selectedModelId,
  onGenerateContent,
  onBackToChat,
  onOpenStudioDesigns,
  onSwitchScope,
}: InstagramContentPageProps) {
  const [threads, setThreads] = useState<InstagramAssistantThread[]>(() => {
    const loaded = loadInstagramAssistantThreads();
    return loaded.length > 0 ? loaded : [createAssistantThread('محادثة إنستغرام جديدة')];
  });
  const [activeThreadId, setActiveThreadId] = useState<string>(() => threads[0]!.id);
  const [legacyDrafts] = useState<InstagramContentItem[]>(() => loadInstagramItems());

  const [oauthStatus, setOauthStatus] = useState<InstagramOAuthStatusPayload | null>(null);
  const [oauthLoading, setOauthLoading] = useState(true);
  const [connectingOAuth, setConnectingOAuth] = useState(false);
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
  const [showProjectPanel, setShowProjectPanel] = useState(false);
  const [showVideoStudio, setShowVideoStudio] = useState(false);

  const [input, setInput] = useState('');
  const [pendingRefs, setPendingRefs] = useState<InstagramReferenceAttachment[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [producingAll, setProducingAll] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const popupRef = useRef<Window | null>(null);
  const pollRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) ?? threads[0]!,
    [threads, activeThreadId]
  );

  const videoCapability = useMemo(
    () => mediaCapabilities.find((c) => c.kind === 'video'),
    [mediaCapabilities]
  );

  // Persist Instagram conversations & projects safely (no passwords/tokens)
  useEffect(() => {
    const res = saveInstagramAssistantThreads(threads);
    if (!res.ok && res.errorMessage) {
      setNotice({ kind: 'error', text: res.errorMessage });
    }
  }, [threads]);

  // Auto-scroll conversation bottom
  const lastMsgContent =
    activeThread.messages[activeThread.messages.length - 1]?.content ?? '';
  useEffect(() => {
    bottomRef.current?.scrollIntoView({
      behavior: isGenerating ? 'auto' : 'smooth',
      block: 'end',
    });
  }, [activeThread.messages.length, lastMsgContent, isGenerating]);

  const stopOAuthPolling = useCallback(() => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const refreshOAuthStatus = useCallback(async () => {
    setOauthLoading(true);
    try {
      const status = await fetchInstagramOAuthStatus();
      setOauthStatus(status);
    } catch {
      setOauthStatus(null);
    } finally {
      setOauthLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshOAuthStatus();
  }, [refreshOAuthStatus]);

  // Official OAuth popup postMessage listener with strict same-origin validation
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedInstagramOAuthOrigin(event.origin)) return;
      if (popupRef.current && event.source !== popupRef.current) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopOAuthPolling();
        popupRef.current = null;
        setConnectingOAuth(false);
        setNotice({ kind: 'info', text: 'تم ربط حساب إنستغرام الرسمي بنجاح عبر OAuth.' });
        void refreshOAuthStatus();
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopOAuthPolling();
        popupRef.current = null;
        setConnectingOAuth(false);
        setNotice({
          kind: 'error',
          text:
            typeof event.data?.error === 'string'
              ? event.data.error
              : 'تعذر إتمام ربط حساب إنستغرام.',
        });
      }
    };
    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopOAuthPolling();
      abortRef.current?.abort();
    };
  }, [refreshOAuthStatus, stopOAuthPolling]);

  const updateThread = useCallback(
    (threadId: string, updater: (t: InstagramAssistantThread) => InstagramAssistantThread) => {
      setThreads((prev) =>
        prev.map((t) => (t.id === threadId ? updater(t) : t))
      );
    },
    []
  );

  const ensureActiveProject = useCallback(
    (baseTitle?: string): InstagramAssistantProject => {
      if (activeThread.project) return activeThread.project;
      const created = createEmptyProject(baseTitle || activeThread.title || 'مشروع إنستغرام');
      updateThread(activeThread.id, (t) => ({
        ...t,
        project: created,
        updatedAt: Date.now(),
      }));
      return created;
    },
    [activeThread, updateThread]
  );

  const handleStartOAuthConnect = async (switchAccount = false) => {
    setNotice(null);
    setConnectingOAuth(true);
    try {
      const result = await requestInstagramOAuthUrl({ switchAccount });
      if (!result.ok) {
        setConnectingOAuth(false);
        setNotice({ kind: 'error', text: result.messageAr });
        return;
      }
      const popup = window.open(
        result.url,
        'ig_oauth_popup',
        'width=600,height=720,resizable=yes,scrollbars=yes'
      );
      if (!popup) {
        setConnectingOAuth(false);
        setNotice({
          kind: 'error',
          text: 'يرجى السماح بالنوافذ المنبثقة (Popups) لهذا الموقع لإتمام تسجيل الدخول الرسمي عبر Instagram.',
        });
        return;
      }
      popupRef.current = popup;
      stopOAuthPolling();
      pollRef.current = window.setInterval(() => {
        if (!popup.closed) return;
        stopOAuthPolling();
        popupRef.current = null;
        setConnectingOAuth(false);
        void refreshOAuthStatus();
      }, 600);
    } catch {
      setConnectingOAuth(false);
      setNotice({ kind: 'error', text: 'تعذر بدء عملية الربط الرسمي مع Instagram.' });
    }
  };

  const handleSwitchConnectedAccount = async (accountId: string) => {
    const res = await switchInstagramAccount(accountId);
    if (res.ok) {
      await refreshOAuthStatus();
      setNotice({
        kind: 'info',
        text: `تم التبديل إلى الحساب @${res.activeAccount?.username ?? ''}.`,
      });
    } else {
      setNotice({ kind: 'error', text: res.messageAr || 'تعذر تبديل الحساب.' });
    }
  };

  const handleDisconnectAccount = async (accountId?: string) => {
    const res = await disconnectInstagramAccount(accountId);
    if (res.ok) {
      await refreshOAuthStatus();
      setShowAccountMenu(false);
      setNotice({
        kind: 'info',
        text: accountId ? 'تم فصل الحساب المحدد بنجاح.' : 'تم فصل جميع حسابات إنستغرام.',
      });
    } else {
      setNotice({ kind: 'error', text: 'تعذر فصل الحساب حالياً.' });
    }
  };

  const handleNewThread = () => {
    abortRef.current?.abort();
    const fresh = createAssistantThread('محادثة إنستغرام جديدة');
    setThreads((prev) => [fresh, ...prev]);
    setActiveThreadId(fresh.id);
    setShowHistoryDrawer(false);
    setInput('');
    setPendingRefs([]);
  };

  const handleDeleteThread = (id: string) => {
    setThreads((prev) => {
      const next = prev.filter((t) => t.id !== id);
      if (next.length === 0) {
        const fresh = createAssistantThread('محادثة إنستغرام جديدة');
        setActiveThreadId(fresh.id);
        return [fresh];
      }
      if (activeThreadId === id) {
        setActiveThreadId(next[0]!.id);
      }
      return next;
    });
  };

  const handleAttachReferenceFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const added: InstagramReferenceAttachment[] = [];
    for (const file of Array.from(files)) {
      const lower = file.name.toLowerCase();
      const kind: InstagramReferenceAttachment['kind'] = file.type.startsWith('image/')
        ? 'image'
        : file.type.startsWith('video/')
          ? 'video'
          : /\.(txt|md|srt|vtt|json)$/i.test(lower)
            ? 'script'
            : 'file';
      added.push({
        id: `ref_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        filename: file.name,
        kind,
        mimeType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        summary:
          kind === 'video'
            ? 'مرجع فيديو محلي (تم توثيق الاسم والحجم؛ التحليل التلقائي للمقاطع غير مفعّل بعد).'
            : kind === 'image'
              ? 'مرجع بصري (صورة محلية).'
              : 'ملف نصي / سيناريو مرجعي.',
      });
    }
    setPendingRefs((prev) => [...prev, ...added]);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleSendMessage = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || isGenerating) return;

    const currentThread = activeThread;
    const refsToAttach = [...pendingRefs];
    setInput('');
    setPendingRefs([]);
    setNotice(null);

    const userMsg: InstagramChatMessage = {
      id: `m_u_${Date.now()}`,
      role: 'user',
      content: text,
      timestamp: formatClockLabel(),
      direction: detectTextDirection(text),
    };

    const isFirstUserMsg = currentThread.messages.every((m) => m.role !== 'user');
    const updatedTitle = isFirstUserMsg ? text.slice(0, 42) : currentThread.title;

    // Detect natural Arabic/English publishing schedule request inside chat!
    const parsedSchedule = parseNaturalPublishSchedule(text, {
      parts: currentThread.project?.parts,
      account: oauthStatus?.activeAccount ?? null,
      defaultCaption: currentThread.project?.caption || currentThread.project?.ideaSummary || '',
    });

    const mergedProject: InstagramAssistantProject | null = (() => {
      if (!currentThread.project && refsToAttach.length === 0 && parsedSchedule.length === 0) {
        return null;
      }
      const base =
        currentThread.project ??
        createEmptyProject(updatedTitle, text.slice(0, 240));
      return {
        ...base,
        references: refsToAttach.length > 0 ? [...base.references, ...refsToAttach] : base.references,
        spec:
          refsToAttach.length > 0
            ? {
                ...base.spec,
                referenceSummary: [
                  base.spec.referenceSummary,
                  ...refsToAttach.map((r) => `${r.filename} (${r.kind})`),
                ]
                  .filter(Boolean)
                  .join(' · '),
              }
            : base.spec,
        schedule: parsedSchedule.length > 0 ? parsedSchedule : base.schedule,
        stage:
          parsedSchedule.length > 0
            ? 'schedule_pending_approval'
            : base.stage,
        updatedAt: Date.now(),
      };
    })();

    const assistantMsgId = `m_a_${Date.now() + 1}`;
    const placeholderAssistant: InstagramChatMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      timestamp: formatClockLabel(),
      direction: 'rtl',
    };

    const nextMessagesBeforeCall = [...currentThread.messages, userMsg];
    updateThread(currentThread.id, (t) => ({
      ...t,
      title: updatedTitle,
      project: mergedProject ?? t.project,
      messages: [...t.messages, userMsg, placeholderAssistant],
      updatedAt: Date.now(),
    }));

    // If user typed a concrete publish schedule request, confirm right inside the chat with approval table!
    if (parsedSchedule.length > 0) {
      const accountNote = oauthStatus?.activeAccount
        ? `الحساب المستهدف: @${oauthStatus.activeAccount.username} (${oauthStatus.activeAccount.canPublish ? 'يمتلك صلاحية النشر الرسمي' : 'بدون صلاحية النشر المباشر حالياً'}).`
        : 'لا يوجد حساب إنستغرام متصل عبر OAuth حالياً — يمكنك الربط الرسمي أو تصدير تذكير تقويم (.ics) للنشر اليدوي.';
      updateThread(currentThread.id, (t) => ({
        ...t,
        messages: t.messages.map((m) =>
          m.id === assistantMsgId
            ? {
                ...m,
                content: `فهمت جدول النشر المطلوب وجهّزت لك المواعيد للمراجعة والاعتماد الصريح قبل أي تنفيذ:\n${accountNote}\nراجع الجدول أدناه وعدّل أي موعد إذا لزم قبل الضغط على الموافقة.`,
                card: { kind: 'schedule_approval', items: parsedSchedule },
              }
            : m
        ),
      }));
      return;
    }

    setIsGenerating(true);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const promptWithRefs =
        refsToAttach.length > 0
          ? `${text}\n\n[مراجع مرفقة من المستخدم]: ${refsToAttach.map((r) => `${r.filename} (${r.summary})`).join(' | ')}`
          : text;

      if (engineAdapter) {
        const { projectContext, memoryContext } = buildInstagramEngineContext({
          thread: {
            ...currentThread,
            title: updatedTitle,
            project: mergedProject ?? currentThread.project,
          },
          activeAccount: oauthStatus?.activeAccount ?? null,
          videoCapability,
        });

        const safeConvId = `instagram_${currentThread.id}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);

        const result = await engineAdapter.generateReply({
          conversationId: safeConvId,
          userId: 'local-user',
          prompt: promptWithRefs,
          history: nextMessagesBeforeCall.slice(-14).map((m) => ({
            role: m.role,
            content: m.content,
          })),
          mode: scope === 'developer' ? 'developer' : 'default',
          providerId: selectedProviderId,
          modelId: selectedModelId,
          projectContext,
          memoryContext,
          signal: controller.signal,
          onDelta: (delta) => {
            updateThread(currentThread.id, (t) => ({
              ...t,
              messages: t.messages.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      content: m.content + delta,
                      direction: detectTextDirection(m.content + delta),
                    }
                  : m
              ),
            }));
          },
        });

        const finalText = result.content.trim();
        const looksLikeIdeaProposal =
          !(mergedProject ?? currentThread.project)?.ideaApproved &&
          /(?:فكرة|مقترح|سلسلة|الجزء\s*1|الجزء\s*الأول|ريلز|منشور|قصة)/i.test(finalText);
        const looksLikeScriptParts =
          /(?:الجزء|الحلقة|المشهد|Part)\s*(?:الأول|1|١)/i.test(finalText) &&
          /(?:الجزء|الحلقة|المشهد|Part)\s*(?:الثاني|2|٢)/i.test(finalText);

        updateThread(currentThread.id, (t) => {
          let nextProject = t.project;
          if (looksLikeScriptParts) {
            const base =
              nextProject ??
              createEmptyProject(updatedTitle, finalText.slice(0, 220));
            const parts = parseScriptIntoParts(
              finalText,
              base.spec.partsCount,
              base.spec.partDurationSec
            );
            if (parts.length > 0) {
              nextProject = {
                ...base,
                parts,
                stage: base.ideaApproved ? 'scripting' : base.stage,
                updatedAt: Date.now(),
              };
            }
          }
          return {
            ...t,
            project: nextProject,
            messages: t.messages.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    content: finalText || 'لم يصل رد نصي من المحرك.',
                    direction: detectTextDirection(finalText || ''),
                    card:
                      looksLikeScriptParts && nextProject?.ideaApproved
                        ? { kind: 'video_plan' }
                        : looksLikeIdeaProposal
                          ? {
                              kind: 'idea_approval',
                              title: updatedTitle,
                              summary: finalText.slice(0, 260),
                            }
                          : undefined,
                  }
                : m
            ),
            updatedAt: Date.now(),
          };
        });
      } else {
        const fallback = await onGenerateContent(
          promptWithRefs.slice(0, 390),
          'script',
          'مساعد إنستغرام احترافي وعفوي'
        );
        updateThread(currentThread.id, (t) => ({
          ...t,
          messages: t.messages.map((m) =>
            m.id === assistantMsgId
              ? {
                  ...m,
                  content: fallback.body,
                  direction: detectTextDirection(fallback.body),
                }
              : m
          ),
        }));
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        updateThread(currentThread.id, (t) => ({
          ...t,
          messages: t.messages.map((m) =>
            m.id === assistantMsgId && !m.content.trim()
              ? { ...m, content: 'تم إيقاف التوليد بناءً على طلبك.' }
              : m
          ),
        }));
      } else {
        const msg =
          error instanceof EngineClientError
            ? error.messageAr
            : error instanceof Error
              ? error.message
              : 'تعذر الاتصال بمحرك DROE.';
        updateThread(currentThread.id, (t) => ({
          ...t,
          messages: t.messages.map((m) =>
            m.id === assistantMsgId
              ? { ...m, content: msg, isError: true, direction: 'rtl' }
              : m
          ),
        }));
      }
    } finally {
      abortRef.current = null;
      setIsGenerating(false);
    }
  };

  const handleApproveIdea = (title: string, summary: string) => {
    const base = activeThread.project ?? createEmptyProject(title, summary);
    const updated: InstagramAssistantProject = {
      ...base,
      title: base.title || title,
      ideaSummary: summary || base.ideaSummary,
      ideaApproved: true,
      stage: base.parts.length > 0 ? 'scripting' : 'spec_gathering',
      updatedAt: Date.now(),
    };
    const promptMsg: InstagramChatMessage = {
      id: `m_sys_${Date.now()}`,
      role: 'assistant',
      content:
        'ممتاز! تم اعتماد الفكرة رسمياً. قبل أن نبدأ بكتابة السيناريو وإنتاج الفيديو، حدّد لي من فضلك (هنا بالمحادثة أو عبر بطاقة المواصفات):\n• المدة الكلية وعدد الأجزاء ومدة كل جزء\n• أسلوب الفيديو (تصوير واقعي، أنيميشن، موشن جرافيك...)\n• الصوت / التعليق الصوتي / الموسيقى واللغة\n• أي مرجع (صورة، فيديو، أو وصف للشخصية والبيئة للحفاظ على الاتساق بين الأجزاء)',
      timestamp: formatClockLabel(),
      direction: 'rtl',
      card: { kind: 'video_plan' },
    };
    updateThread(activeThread.id, (t) => ({
      ...t,
      project: updated,
      messages: [...t.messages, promptMsg],
      updatedAt: Date.now(),
    }));
    setShowProjectPanel(true);
  };

  const handleSplitLastAssistantScript = () => {
    const lastAssistant = [...activeThread.messages]
      .reverse()
      .find((m) => m.role === 'assistant' && !m.isError && m.content.trim().length > 20);
    if (!lastAssistant) {
      setNotice({ kind: 'error', text: 'لا يوجد سيناريو في المحادثة بعد لتقسيمه إلى أجزاء.' });
      return;
    }
    const base = ensureActiveProject(activeThread.title);
    const parts = parseScriptIntoParts(
      lastAssistant.content,
      base.spec.partsCount,
      base.spec.partDurationSec
    );
    updateThread(activeThread.id, (t) => ({
      ...t,
      project: {
        ...(t.project ?? base),
        parts,
        stage: 'scripting',
        updatedAt: Date.now(),
      },
      updatedAt: Date.now(),
    }));
    setNotice({
      kind: 'info',
      text: `تم تقسيم السيناريو إلى ${parts.length} جزء/أجزاء قابلة للتعديل والإنتاج.`,
    });
  };

  const handleProduceSinglePart = async (partId: string) => {
    const project = activeThread.project;
    if (!project) return;
    if (!project.ideaApproved) {
      setNotice({ kind: 'error', text: 'يجب اعتماد الفكرة أولاً قبل بدء إنتاج الفيديو.' });
      return;
    }
    if (!engineAdapter) {
      setNotice({ kind: 'error', text: 'محول محرك DROE غير متاح حالياً.' });
      return;
    }
    const target = project.parts.find((p) => p.id === partId);
    if (!target) return;

    updateThread(activeThread.id, (t) => ({
      ...t,
      project: t.project
        ? {
            ...t.project,
            stage: 'producing',
            parts: t.project.parts.map((p) =>
              p.id === partId ? { ...p, status: 'generating', errorAr: undefined } : p
            ),
            updatedAt: Date.now(),
          }
        : null,
    }));

    try {
      const prompt = buildPartVideoPrompt(project, target);
      const output = await engineAdapter.generateMediaAsset('video', prompt);
      updateThread(activeThread.id, (t) => ({
        ...t,
        project: t.project
          ? {
              ...t.project,
              stage: 'review',
              parts: t.project.parts.map((p) =>
                p.id === partId
                  ? {
                      ...p,
                      status: 'generated',
                      videoUrl: output.url,
                      dataUrl: output.dataUrl,
                      mimeType: output.mimeType,
                      providerLabel: output.providerLabel,
                      errorAr: undefined,
                    }
                  : p
              ),
              updatedAt: Date.now(),
            }
          : null,
      }));
      setNotice({ kind: 'info', text: `تم إنتاج الجزء ${target.partNumber} بنجاح.` });
    } catch (error) {
      const errMsg =
        error instanceof EngineClientError
          ? error.messageAr
          : error instanceof Error
            ? error.message
            : 'تعذر إنتاج الفيديو لهذا الجزء.';
      updateThread(activeThread.id, (t) => ({
        ...t,
        project: t.project
          ? {
              ...t.project,
              stage: 'review',
              parts: t.project.parts.map((p) =>
                p.id === partId
                  ? { ...p, status: 'failed', errorAr: errMsg }
                  : p
              ),
              updatedAt: Date.now(),
            }
          : null,
      }));
      setNotice({ kind: 'error', text: errMsg });
    }
  };

  const handleProduceAllParts = async () => {
    const project = activeThread.project;
    if (!project || project.parts.length === 0) return;
    setProducingAll(true);
    try {
      for (const part of project.parts) {
        await handleProduceSinglePart(part.id);
      }
    } finally {
      setProducingAll(false);
    }
  };

  const handlePublishScheduleItem = async (item: InstagramPublishScheduleItem) => {
    if (!oauthStatus?.activeAccount) {
      setNotice({
        kind: 'error',
        text: 'اربط حساب Instagram عبر OAuth أولاً أو صدّر تذكير التقويم (.ics) للنشر اليدوي.',
      });
      return;
    }
    const matchedPart = activeThread.project?.parts.find(
      (p) => p.partNumber === item.partNumber
    );
    const mediaUrl = item.mediaUrl || matchedPart?.videoUrl || '';
    if (!mediaUrl || !mediaUrl.startsWith('https://')) {
      setNotice({
        kind: 'error',
        text: 'النشر المباشر عبر Instagram API يتطلب رابط وسائط HTTPS عاماً للجزء. يمكنك تصدير تذكير تقويم (.ics) وحزمة المشروع للنشر اليدوي.',
      });
      return;
    }

    updateThread(activeThread.id, (t) => ({
      ...t,
      project: t.project
        ? {
            ...t.project,
            schedule: t.project.schedule.map((s) =>
              s.id === item.id ? { ...s, status: 'publishing', errorAr: undefined } : s
            ),
          }
        : null,
      messages: t.messages.map((m) =>
        m.card?.kind === 'schedule_approval'
          ? {
              ...m,
              card: {
                kind: 'schedule_approval',
                items: m.card.items.map((s) =>
                  s.id === item.id ? { ...s, status: 'publishing', errorAr: undefined } : s
                ),
              },
            }
          : m
      ),
    }));

    const result = await publishInstagramMedia({
      approved: true,
      accountId: item.targetAccountId || oauthStatus.activeAccount.id,
      mediaType: 'reel',
      mediaUrl,
      caption: item.caption || activeThread.project?.ideaSummary || '',
    });

    updateThread(activeThread.id, (t) => ({
      ...t,
      project: t.project
        ? {
            ...t.project,
            stage: result.ok ? 'published' : t.project.stage,
            schedule: t.project.schedule.map((s) =>
              s.id === item.id
                ? {
                    ...s,
                    status: result.ok ? 'published' : 'failed',
                    publishedMediaId: result.publishedMediaId,
                    errorAr: result.ok ? undefined : result.messageAr,
                  }
                : s
            ),
          }
        : null,
      messages: t.messages.map((m) =>
        m.card?.kind === 'schedule_approval'
          ? {
              ...m,
              card: {
                kind: 'schedule_approval',
                items: m.card.items.map((s) =>
                  s.id === item.id
                    ? {
                        ...s,
                        status: result.ok ? 'published' : 'failed',
                        publishedMediaId: result.publishedMediaId,
                        errorAr: result.ok ? undefined : result.messageAr,
                      }
                    : s
                ),
              },
            }
          : m
      ),
    }));

    setNotice({ kind: result.ok ? 'info' : 'error', text: result.messageAr });
  };

  const handleUpdateScheduleDate = (itemId: string, localValue: string) => {
    const d = new Date(localValue);
    if (Number.isNaN(d.getTime())) return;
    const iso = d.toISOString();
    const label = formatScheduleHumanAr(d);
    updateThread(activeThread.id, (t) => ({
      ...t,
      project: t.project
        ? {
            ...t.project,
            schedule: t.project.schedule.map((s) =>
              s.id === itemId ? { ...s, scheduledIso: iso, humanLabelAr: label } : s
            ),
          }
        : null,
      messages: t.messages.map((m) =>
        m.card?.kind === 'schedule_approval'
          ? {
              ...m,
              card: {
                kind: 'schedule_approval',
                items: m.card.items.map((s) =>
                  s.id === itemId ? { ...s, scheduledIso: iso, humanLabelAr: label } : s
                ),
              },
            }
          : m
      ),
    }));
  };

  const handleExportScheduleIcs = (items: InstagramPublishScheduleItem[]) => {
    const title = activeThread.project?.title || activeThread.title || 'محتوى إنستغرام';
    downloadTextFile(
      `droe_instagram_schedule_${new Date().toISOString().slice(0, 10)}.ics`,
      buildIcsReminderContent(items, title),
      'text/calendar;charset=utf-8'
    );
    updateThread(activeThread.id, (t) => ({
      ...t,
      project: t.project
        ? {
            ...t.project,
            stage: 'manual_ready',
            schedule: t.project.schedule.map((s) =>
              items.some((x) => x.id === s.id) && s.status === 'pending_approval'
                ? { ...s, status: 'approved_manual_ready' }
                : s
            ),
          }
        : null,
    }));
    setNotice({
      kind: 'info',
      text: 'تم تنزيل تذكير التقويم (.ics) بنجاح للنشر اليدوي في الموعد المعتمد.',
    });
  };

  const handleImportLegacyDraft = (draft: InstagramContentItem) => {
    const fresh = createAssistantThread(`متابعة: ${draft.title}`);
    fresh.project = {
      ...createEmptyProject(draft.title, draft.caption || draft.scenesOrSlides || draft.hook),
      contentType: draft.type === 'idea' ? 'series' : draft.type,
      caption: draft.caption,
      hashtags: [...draft.hashtags],
      ideaApproved: draft.stage === 'ready' || draft.stage === 'review',
    };
    fresh.messages = [
      {
        id: `m_imp_${Date.now()}`,
        role: 'assistant',
        content: `استعدت المسودة «${draft.title}» من سجل الاستوديو السابق.\n${draft.hook ? `\nالخطاف: ${draft.hook}` : ''}${draft.caption ? `\n\nالوصف:\n${draft.caption}` : ''}${draft.scenesOrSlides ? `\n\nالسيناريو:\n${draft.scenesOrSlides}` : ''}\n\nكيف تود تعديلها أو تحويلها إلى فيديو وجدول نشر؟`,
        timestamp: formatClockLabel(),
        direction: 'rtl',
        card: {
          kind: 'idea_approval',
          title: draft.title,
          summary: (draft.caption || draft.scenesOrSlides || draft.title).slice(0, 240),
        },
      },
    ];
    setThreads((prev) => [fresh, ...prev]);
    setActiveThreadId(fresh.id);
    setShowHistoryDrawer(false);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleSendMessage();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void handleSendMessage();
    }
  };

  const updateProjectSpec = (patch: Partial<InstagramAssistantProject['spec']>) => {
    const base = ensureActiveProject(activeThread.title);
    updateThread(activeThread.id, (t) => ({
      ...t,
      project: {
        ...(t.project ?? base),
        spec: { ...(t.project ?? base).spec, ...patch },
        updatedAt: Date.now(),
      },
      updatedAt: Date.now(),
    }));
  };

  const updatePart = (partId: string, patch: Partial<InstagramVideoPart>) => {
    if (!activeThread.project) return;
    updateThread(activeThread.id, (t) => ({
      ...t,
      project: t.project
        ? {
            ...t.project,
            parts: t.project.parts.map((p) => (p.id === partId ? { ...p, ...patch } : p)),
            updatedAt: Date.now(),
          }
        : null,
    }));
  };

  const addBlankPart = () => {
    const base = ensureActiveProject(activeThread.title);
    const nextNum = base.parts.length + 1;
    const newPart: InstagramVideoPart = {
      id: `part_${Date.now()}_${nextNum}`,
      partNumber: nextNum,
      title: `الجزء ${nextNum}`,
      script: '',
      visualPrompt: '',
      durationSec: base.spec.partDurationSec,
      status: 'draft',
      approved: false,
    };
    updateThread(activeThread.id, (t) => ({
      ...t,
      project: {
        ...(t.project ?? base),
        parts: [...(t.project ?? base).parts, newPart],
        updatedAt: Date.now(),
      },
    }));
  };

  const activeAccount = oauthStatus?.activeAccount ?? null;

  if (showVideoStudio) {
    return (
      <VideoProductionStudio
        scope={scope}
        onClose={() => setShowVideoStudio(false)}
      />
    );
  }

  return (
    <div dir="rtl" className="relative flex min-h-0 flex-1 flex-col">
      {/* Compact Conversational Header */}
      <header className="relative z-20 border-b border-slate-200/80 bg-white/80 px-3 py-2.5 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#090d16]/85 sm:px-5">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <InstagramGlyph className="h-5 w-5 text-indigo-600 dark:text-indigo-300" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                  مساعد محتوى إنستغرام
                </h1>
                {scope === 'developer' && (
                  <span className="shrink-0 text-[11px] font-medium text-indigo-600 dark:text-indigo-300">
                    · نطاق المطور
                  </span>
                )}
              </div>
              <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                {activeThread.project
                  ? `${activeThread.project.title} — ${STAGE_LABELS_AR[activeThread.project.stage]}`
                  : 'محادثة متخصصة للأفكار والسيناريو وإنتاج الفيديو وجدولة النشر'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Connected Account OAuth Control */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  if (activeAccount || (oauthStatus?.accounts.length ?? 0) > 0) {
                    setShowAccountMenu((v) => !v);
                  } else {
                    void handleStartOAuthConnect(false);
                  }
                }}
                disabled={connectingOAuth}
                className={`min-h-[34px] whitespace-nowrap rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                  activeAccount
                    ? 'border-emerald-300/80 bg-emerald-50/90 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-200'
                    : 'border-indigo-200 bg-indigo-50/90 text-indigo-700 hover:bg-indigo-100 dark:border-indigo-400/30 dark:bg-indigo-500/15 dark:text-indigo-200'
                }`}
              >
                {connectingOAuth
                  ? 'جارٍ الربط...'
                  : activeAccount
                    ? `@${activeAccount.username} ▾`
                    : oauthLoading
                      ? 'جارٍ التحقق...'
                      : 'ربط حساب Instagram'}
              </button>

              {showAccountMenu && oauthStatus && (
                <div className="absolute left-0 top-[calc(100%+6px)] z-30 w-72 rounded-xl border border-slate-200 bg-white p-3 shadow-lg dark:border-white/10 dark:bg-[#0d121d]">
                  <p className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                    الحسابات المتصلة (OAuth الرسمي)
                  </p>
                  <ul className="mt-2 space-y-1.5">
                    {oauthStatus.accounts.map((acc) => {
                      const isCurrent = acc.id === activeAccount?.id;
                      return (
                        <li
                          key={acc.id}
                          className={`rounded-lg border p-2 text-xs ${
                            isCurrent
                              ? 'border-indigo-300 bg-indigo-50/70 dark:border-indigo-400/30 dark:bg-indigo-500/15'
                              : 'border-slate-200/80 dark:border-white/10'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900 dark:text-slate-100">
                              @{acc.username}
                            </span>
                            <span className="text-[10px] text-slate-500 dark:text-slate-400">
                              {acc.accountType}
                            </span>
                          </div>
                          <p className="mt-1 text-[10px] leading-4 text-slate-600 dark:text-slate-300">
                            الصلاحيات: {acc.grantedScopes.join('، ')}
                          </p>
                          <div className="mt-2 flex items-center gap-2 text-[11px]">
                            {!isCurrent && (
                              <button
                                type="button"
                                onClick={() => {
                                  void handleSwitchConnectedAccount(acc.id);
                                }}
                                className="font-medium text-indigo-600 hover:underline dark:text-indigo-300"
                              >
                                تبديل لهذا الحساب
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                void handleDisconnectAccount(acc.id);
                              }}
                              className="mr-auto text-rose-600 hover:underline dark:text-rose-300"
                            >
                              فصل
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-slate-200/80 pt-2.5 dark:border-white/10">
                    <button
                      type="button"
                      onClick={() => {
                        setShowAccountMenu(false);
                        void handleStartOAuthConnect(true);
                      }}
                      className="flex-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-indigo-500"
                    >
                      + ربط حساب آخر
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void handleDisconnectAccount();
                      }}
                      className="rounded-lg border border-rose-200 px-2.5 py-1.5 text-[11px] text-rose-700 hover:bg-rose-50 dark:border-rose-400/25 dark:text-rose-300 dark:hover:bg-rose-500/10"
                    >
                      فصل الكل
                    </button>
                  </div>
                </div>
              )}
            </div>

            {activeThread.project && (
              <button
                type="button"
                onClick={() => setShowProjectPanel((v) => !v)}
                className="min-h-[34px] whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200"
              >
                المشروع ({activeThread.project.parts.length})
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowVideoStudio(true)}
              className="min-h-[34px] whitespace-nowrap rounded-lg border border-indigo-300/80 bg-indigo-50/90 px-2.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-400/30 dark:bg-indigo-500/15 dark:text-indigo-200"
            >
              استوديو الفيديو الطويل
            </button>

            <button
              type="button"
              onClick={() => setShowHistoryDrawer((v) => !v)}
              className="min-h-[34px] whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200"
            >
              السجل ({threads.length})
            </button>

            <button
              type="button"
              onClick={handleNewThread}
              className="min-h-[34px] whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200"
            >
              جديدة
            </button>

            {scope === 'developer' && onSwitchScope && (
              <button
                type="button"
                onClick={onSwitchScope}
                className="min-h-[34px] whitespace-nowrap rounded-lg border border-indigo-200 bg-indigo-50/80 px-2.5 text-xs font-medium text-indigo-700 dark:border-indigo-400/25 dark:bg-indigo-500/15 dark:text-indigo-200"
              >
                نطاق عادي
              </button>
            )}

            <button
              type="button"
              onClick={onBackToChat}
              className="min-h-[34px] whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200"
            >
              العودة
            </button>
          </div>
        </div>
      </header>

      {/* Inline History & Drafts Drawer */}
      {showHistoryDrawer && (
        <aside className="absolute bottom-0 right-0 top-[57px] z-30 flex w-80 max-w-[90vw] flex-col border-l border-slate-200 bg-white/95 shadow-xl backdrop-blur-md dark:border-white/10 dark:bg-[#0b101b]/95">
          <div className="flex items-center justify-between border-b border-slate-200/80 px-4 py-3 dark:border-white/10">
            <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              سجل محادثات ومشاريع إنستغرام
            </h2>
            <button
              type="button"
              onClick={() => setShowHistoryDrawer(false)}
              className="text-xs text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            >
              إغلاق
            </button>
          </div>
          <div className="droe-scroll flex-1 space-y-4 overflow-y-auto p-3">
            <ul className="space-y-1.5">
              {threads.map((t) => {
                const isActive = t.id === activeThread.id;
                return (
                  <li
                    key={t.id}
                    className={`group flex items-start justify-between gap-2 rounded-xl border p-2.5 text-xs transition-colors ${
                      isActive
                        ? 'border-indigo-300 bg-indigo-50/90 dark:border-indigo-400/35 dark:bg-indigo-500/15'
                        : 'border-slate-200/80 hover:bg-slate-50 dark:border-white/[0.08] dark:hover:bg-white/[0.04]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveThreadId(t.id);
                        setShowHistoryDrawer(false);
                      }}
                      className="min-w-0 flex-1 text-right"
                    >
                      <p className="truncate font-medium text-slate-900 dark:text-slate-100">
                        {t.title}
                      </p>
                      <p className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                        {t.messages.length} رسالة
                        {t.project ? ` · ${STAGE_LABELS_AR[t.project.stage]}` : ''}
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteThread(t.id)}
                      className="shrink-0 text-[10px] text-rose-600 opacity-75 hover:opacity-100 dark:text-rose-300"
                    >
                      حذف
                    </button>
                  </li>
                );
              })}
            </ul>

            {legacyDrafts.length > 0 && (
              <div className="border-t border-slate-200/80 pt-3 dark:border-white/10">
                <p className="mb-2 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  مسودات الاستوديو السابقة ({legacyDrafts.length})
                </p>
                <ul className="space-y-1.5">
                  {legacyDrafts.map((d) => (
                    <li key={d.id}>
                      <button
                        type="button"
                        onClick={() => handleImportLegacyDraft(d)}
                        className="w-full rounded-lg border border-slate-200/80 bg-slate-50/70 px-3 py-2 text-right text-xs text-slate-700 hover:border-indigo-300 hover:bg-indigo-50 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-200"
                      >
                        + استكمال في المحادثة: {d.title}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <button
              type="button"
              onClick={onOpenStudioDesigns}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.05]"
            >
              فتح استوديو الإبداع
            </button>
          </div>
        </aside>
      )}

      {/* Optional Slide-Down Video Production Project Specs Panel */}
      {showProjectPanel && activeThread.project && (
        <section className="border-b border-slate-200/80 bg-slate-50/90 px-4 py-3.5 dark:border-white/[0.08] dark:bg-[#0b111f]/90">
          <div className="mx-auto max-w-3xl space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                مواصفات مشروع الفيديو والاتساق البصري
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleSplitLastAssistantScript}
                  className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-400/25 dark:bg-indigo-500/15 dark:text-indigo-200"
                >
                  تقسيم آخر سيناريو لأجزاء
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadTextFile(
                      `droe_ig_project_${activeThread.project!.id}.txt`,
                      buildProjectExportText(activeThread.project!)
                    )
                  }
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200"
                >
                  تصدير الحزمة
                </button>
                <button
                  type="button"
                  onClick={() => setShowProjectPanel(false)}
                  className="text-[11px] text-slate-500 hover:text-slate-900 dark:text-slate-400"
                >
                  إخفاء
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <input
                type="number"
                min={1}
                placeholder="المدة الكلية (ثانية)"
                value={activeThread.project.spec.totalDurationSec ?? ''}
                onChange={(e) =>
                  updateProjectSpec({
                    totalDurationSec: e.target.value ? Number(e.target.value) : undefined,
                  })
                }
                className="min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
              />
              <input
                type="number"
                min={1}
                placeholder="عدد الأجزاء"
                value={activeThread.project.spec.partsCount ?? ''}
                onChange={(e) =>
                  updateProjectSpec({
                    partsCount: e.target.value ? Number(e.target.value) : undefined,
                  })
                }
                className="min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
              />
              <input
                type="number"
                min={1}
                placeholder="مدة الجزء (ثانية)"
                value={activeThread.project.spec.partDurationSec ?? ''}
                onChange={(e) =>
                  updateProjectSpec({
                    partDurationSec: e.target.value ? Number(e.target.value) : undefined,
                  })
                }
                className="min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
              />
              <input
                type="text"
                placeholder="اللغة (العربية...)"
                value={activeThread.project.spec.language ?? ''}
                onChange={(e) => updateProjectSpec({ language: e.target.value })}
                className="min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
              />
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <input
                type="text"
                placeholder="أسلوب الفيديو (سينمائي، واقعي، أنيميشن...)"
                value={activeThread.project.spec.style ?? ''}
                onChange={(e) => updateProjectSpec({ style: e.target.value })}
                className="min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
              />
              <input
                type="text"
                placeholder="الصوت / التعليق / الموسيقى"
                value={activeThread.project.spec.voiceAudioMusic ?? ''}
                onChange={(e) => updateProjectSpec({ voiceAudioMusic: e.target.value })}
                className="min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
              />
              <input
                type="text"
                placeholder="دليل اتساق الشخصية والمكان والألوان"
                value={activeThread.project.spec.consistencyBible ?? ''}
                onChange={(e) => updateProjectSpec({ consistencyBible: e.target.value })}
                className="min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
              />
            </div>

            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {videoCapability?.configured
                ? `مزود توليد الفيديو مهيأ: ${videoCapability.providerLabel} (${videoCapability.modelId ?? ''}) — بدون قيود استخدام داخلية.`
                : 'ملاحظة صادقة: مزود توليد الفيديو الخلفي (DROE_MEDIA_VIDEO_ENDPOINT / DROE_MEDIA_VIDEO_MODEL) غير مضبوط حالياً، لذا لن يتم إنتاج فيديو وهمي عند الطلب.'}
            </p>
          </div>
        </section>
      )}

      {/* Main Notice Toast */}
      {notice && (
        <div className="mx-auto mt-2.5 w-full max-w-3xl px-4">
          <div
            role={notice.kind === 'error' ? 'alert' : 'status'}
            className={`flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-xs ${
              notice.kind === 'error'
                ? 'border-rose-300 bg-rose-50/90 text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-200'
                : 'border-indigo-200 bg-indigo-50/90 text-indigo-900 dark:border-indigo-400/30 dark:bg-[#151e32] dark:text-indigo-100'
            }`}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="shrink-0 font-semibold underline underline-offset-2"
            >
              إخفاء
            </button>
          </div>
        </div>
      )}

      {/* Chat Stream */}
      <div className="droe-scroll flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-5 sm:gap-5 sm:px-6 sm:py-8">
          {activeThread.messages.length === 0 ? (
            <section className="flex flex-1 flex-col items-center justify-center py-6 text-center sm:py-10">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-indigo-200/80 bg-indigo-50/90 text-indigo-600 dark:border-indigo-400/25 dark:bg-indigo-500/15 dark:text-indigo-300">
                <InstagramGlyph className="h-6 w-6" />
              </div>
              <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-50 sm:text-2xl">
                مساعدك الذكي لصناعة محتوى إنستغرام
              </h2>
              <p className="mt-2 max-w-lg text-sm leading-6 text-slate-600 dark:text-slate-400">
                تحدث معي بحرية لابتكار أفكار المنشورات والقصص والريلز وسلاسل الفيديو، وتعديل السيناريو، وإنتاج الأجزاء، وجدولة النشر بموافقتك الصريحة.
              </p>

              {/* First-Entry Official OAuth Card */}
              {!activeAccount && (
                <div className="mt-5 w-full max-w-md rounded-2xl border border-slate-200/90 bg-white/90 p-4 text-right dark:border-white/[0.08] dark:bg-[#0d121d]/85">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        ربط حساب Instagram عبر OAuth الرسمي
                      </p>
                      <p className="mt-1 text-[11px] leading-5 text-slate-600 dark:text-slate-400">
                        لا نطلب كلمة مرور إنستغرام أبداً ولا نخزنها. يمكنك المتابعة الآن لإعداد الأفكار والسيناريوهات محلياً أو ربط حسابك الرسمي عندما تتوفر صلاحيات OAuth.
                      </p>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={connectingOAuth}
                      onClick={() => {
                        void handleStartOAuthConnect(false);
                      }}
                      className="min-h-[38px] rounded-xl bg-indigo-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-indigo-500 disabled:opacity-60 dark:bg-indigo-500 dark:hover:bg-indigo-400"
                    >
                      {connectingOAuth ? 'جارٍ فتح نافذة Instagram...' : 'ربط حساب Instagram الرسمي'}
                    </button>
                  </div>
                  {oauthStatus && !oauthStatus.configured && (
                    <p className="mt-2.5 text-[11px] leading-5 text-amber-800 dark:text-amber-200/90">
                      مفاتيح تطبيق Instagram OAuth (`INSTAGRAM_CLIENT_ID` و `INSTAGRAM_CLIENT_SECRET`) غير مضبوطة بعد على الخادم؛ يمكنك متابعة المحادثة والتخطيط مباشرة الآن.
                    </p>
                  )}
                </div>
              )}

              {/* Starter Conversational Prompts */}
              <div className="mt-6 grid w-full max-w-2xl grid-cols-1 gap-2 sm:grid-cols-2">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => {
                      void handleSendMessage(prompt);
                    }}
                    className="rounded-xl border border-slate-200/90 bg-white/85 px-3.5 py-2.5 text-right text-xs leading-5 text-slate-700 transition-colors hover:border-indigo-300 hover:bg-indigo-50/70 dark:border-white/[0.08] dark:bg-[#0d121d]/80 dark:text-slate-200 dark:hover:border-indigo-400/35 dark:hover:bg-indigo-500/10"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </section>
          ) : (
            activeThread.messages.map((message) => {
              const isUser = message.role === 'user';
              return (
                <article
                  key={message.id}
                  className={`flex w-full flex-col gap-2.5 ${isUser ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`w-full max-w-[92%] rounded-2xl border px-4 py-3.5 sm:max-w-[82%] sm:px-5 sm:py-4 ${
                      isUser
                        ? 'border-indigo-200 bg-indigo-50/90 text-slate-900 dark:border-indigo-400/20 dark:bg-[#151e32]/85 dark:text-slate-100'
                        : message.isError
                          ? 'border-rose-300 bg-rose-50/90 text-rose-900 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-100'
                          : 'border-slate-200/90 bg-white/90 text-slate-800 dark:border-white/[0.08] dark:bg-[#0d121d]/85 dark:text-slate-200'
                    }`}
                  >
                    <div className="mb-1.5 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        {isUser ? 'أنت' : 'مساعد إنستغرام'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <time className="font-mono tabular-nums">{message.timestamp}</time>
                    </div>
                    <p
                      dir={message.direction}
                      className={`whitespace-pre-wrap break-words text-[15px] leading-7 sm:text-base ${
                        message.direction === 'ltr' ? 'text-left' : 'text-right'
                      }`}
                    >
                      {message.content || (isGenerating ? '...' : '')}
                    </p>

                    {/* Inline Idea Approval Action */}
                    {message.card?.kind === 'idea_approval' &&
                      !activeThread.project?.ideaApproved && (() => {
                        const ideaTitle = message.card.title;
                        return (
                        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-200/70 pt-3 dark:border-white/[0.08]">
                          <button
                            type="button"
                            onClick={() =>
                              handleApproveIdea(ideaTitle, message.content.slice(0, 260))
                            }
                            className="min-h-[36px] rounded-xl bg-indigo-600 px-3.5 text-xs font-semibold text-white hover:bg-indigo-500 dark:bg-indigo-500"
                          >
                            اعتماد الفكرة والبدء بمواصفات الفيديو
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setInput('أريد تعديل الفكرة لتكون ');
                              textareaRef.current?.focus();
                            }}
                            className="min-h-[36px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200"
                          >
                            تعديل الفكرة
                          </button>
                        </div>
                        );
                      })()}
                  </div>

                  {/* Inline Video Parts Production Card */}
                  {message.card?.kind === 'video_plan' && activeThread.project && (
                    <div className="w-full max-w-[96%] rounded-2xl border border-slate-200/90 bg-white/95 p-4 dark:border-white/[0.08] dark:bg-[#0d121d]/90">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          خطة إنتاج الأجزاء ({activeThread.project.parts.length})
                        </h3>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => setShowProjectPanel(true)}
                            className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:text-slate-200"
                          >
                            تعديل المواصفات
                          </button>
                          <button
                            type="button"
                            onClick={addBlankPart}
                            className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:text-slate-200"
                          >
                            + جزء
                          </button>
                          {activeThread.project.parts.length > 0 && (
                            <button
                              type="button"
                              disabled={producingAll}
                              onClick={() => {
                                void handleProduceAllParts();
                              }}
                              className="rounded-lg bg-indigo-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-60"
                            >
                              {producingAll ? 'جارٍ إنتاج الأجزاء...' : 'إنتاج جميع الأجزاء'}
                            </button>
                          )}
                        </div>
                      </div>

                      {activeThread.project.parts.length === 0 ? (
                        <p className="mt-2.5 text-xs text-slate-500 dark:text-slate-400">
                          أرسل لي المواصفات المطلوبة في المحادثة لأكتب السيناريو المقسّم إلى أجزاء، أو أضف جزءاً يدوياً.
                        </p>
                      ) : (
                        <ul className="mt-3 space-y-2.5">
                          {activeThread.project.parts.map((part) => (
                            <li
                              key={part.id}
                              className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 dark:border-white/[0.08] dark:bg-[#07090f]/70"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <input
                                  type="text"
                                  value={part.title}
                                  onChange={(e) =>
                                    updatePart(part.id, { title: e.target.value })
                                  }
                                  className="min-w-[160px] flex-1 bg-transparent text-xs font-semibold text-slate-900 focus:outline-none dark:text-slate-100"
                                />
                                <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                                  <input
                                    type="checkbox"
                                    checked={part.approved}
                                    onChange={(e) =>
                                      updatePart(part.id, { approved: e.target.checked })
                                    }
                                  />
                                  معتمد
                                </label>
                              </div>
                              <textarea
                                rows={3}
                                value={part.script}
                                onChange={(e) =>
                                  updatePart(part.id, { script: e.target.value })
                                }
                                className="mt-2 w-full rounded-lg border border-slate-200 bg-white p-2 text-xs leading-5 text-slate-800 dark:border-white/10 dark:bg-[#0d121d] dark:text-slate-200"
                              />
                              {part.errorAr && (
                                <p className="mt-1.5 text-[11px] text-rose-700 dark:text-rose-300">
                                  {part.errorAr}
                                </p>
                              )}
                              {part.videoUrl && (
                                <video
                                  src={part.videoUrl}
                                  controls
                                  className="mt-2 max-h-64 w-full rounded-lg border border-slate-200 dark:border-white/10"
                                />
                              )}
                              <div className="mt-2 flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  disabled={part.status === 'generating'}
                                  onClick={() => {
                                    void handleProduceSinglePart(part.id);
                                  }}
                                  className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-60 dark:border-indigo-400/25 dark:bg-indigo-500/15 dark:text-indigo-200"
                                >
                                  {part.status === 'generating'
                                    ? 'جارٍ الإنتاج...'
                                    : part.status === 'generated'
                                      ? 'إعادة إنتاج هذا الجزء'
                                      : 'إنتاج هذا الجزء'}
                                </button>
                                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                  {part.status === 'generated'
                                    ? 'تم الإنتاج'
                                    : part.status === 'failed'
                                      ? 'تعذر الإنتاج'
                                      : part.status === 'generating'
                                        ? 'قيد التوليد'
                                        : 'مسودة'}
                                </span>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {/* Inline Publish Schedule Approval Table */}
                  {message.card?.kind === 'schedule_approval' && (() => {
                    const scheduleItems = message.card.items;
                    return (
                    <div className="w-full max-w-[96%] overflow-hidden rounded-2xl border border-indigo-200/90 bg-white/95 p-4 dark:border-indigo-400/25 dark:bg-[#0d121d]/90">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          جدول النشر المقترح — بانتظار موافقتك الصريحة
                        </h3>
                        <button
                          type="button"
                          onClick={() => handleExportScheduleIcs(scheduleItems)}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200"
                        >
                          تصدير تذكير تقويم (.ics)
                        </button>
                      </div>

                      <div className="mt-3 overflow-x-auto">
                        <table className="w-full min-w-[500px] border-collapse text-right text-xs">
                          <thead>
                            <tr className="border-b border-slate-200 text-[11px] text-slate-500 dark:border-white/10 dark:text-slate-400">
                              <th className="py-2 pl-2 font-medium">الجزء</th>
                              <th className="py-2 pl-2 font-medium">الموعد (قابل للتعديل)</th>
                              <th className="py-2 pl-2 font-medium">الحساب</th>
                              <th className="py-2 font-medium">الإجراء / الحالة</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200/70 dark:divide-white/[0.06]">
                            {message.card.items.map((item) => (
                              <tr key={item.id}>
                                <td className="py-2.5 pl-2 font-medium text-slate-900 dark:text-slate-100">
                                  {item.partTitle}
                                </td>
                                <td className="py-2.5 pl-2">
                                  <input
                                    type="datetime-local"
                                    value={toDatetimeLocalValue(item.scheduledIso)}
                                    onChange={(e) =>
                                      handleUpdateScheduleDate(item.id, e.target.value)
                                    }
                                    className="rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] tabular-nums dark:border-white/10 dark:bg-[#07090f] dark:text-slate-100"
                                  />
                                  <div className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                                    {item.humanLabelAr}
                                  </div>
                                </td>
                                <td className="py-2.5 pl-2 text-[11px] text-slate-600 dark:text-slate-300">
                                  {activeAccount
                                    ? `@${activeAccount.username}`
                                    : 'غير متصل'}
                                </td>
                                <td className="py-2.5">
                                  {item.status === 'published' ? (
                                    <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                                      تم النشر ({item.publishedMediaId})
                                    </span>
                                  ) : (
                                    <div className="flex flex-col items-start gap-1">
                                      <button
                                        type="button"
                                        disabled={item.status === 'publishing'}
                                        onClick={() => {
                                          void handlePublishScheduleItem(item);
                                        }}
                                        className="rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-60"
                                      >
                                        {item.status === 'publishing'
                                          ? 'جارٍ النشر...'
                                          : 'موافقة ونشر رسمي الآن'}
                                      </button>
                                      {item.errorAr && (
                                        <span className="text-[10px] leading-4 text-rose-700 dark:text-rose-300">
                                          {item.errorAr}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <p className="mt-2.5 text-[11px] leading-5 text-slate-500 dark:text-slate-400">
                        ملاحظة صادقة: لا يدعم هذا الإصدار جدولة نشر خلفية تلقائية دون خادم مهام مجدولة. يمكنك الموافقة على النشر المباشر الفوري عند توفر رابط فيديو HTTPS عام وصلاحية النشر الرسمية، أو تصدير تذكير تقويم (.ics) للنشر اليدوي في الموعد المحدد.
                      </p>
                    </div>
                    );
                  })()}
                </article>
              );
            })
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* Chat Composer matching DROE MessageComposer */}
      <div className="relative z-10 border-t border-slate-200/80 bg-white/85 px-3 py-3 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#090d16]/90 sm:px-6">
        <form onSubmit={handleSubmit} className="mx-auto max-w-3xl space-y-2">
          {pendingRefs.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {pendingRefs.map((ref) => (
                <button
                  key={ref.id}
                  type="button"
                  onClick={() =>
                    setPendingRefs((prev) => prev.filter((item) => item.id !== ref.id))
                  }
                  className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] text-indigo-800 dark:border-indigo-400/25 dark:bg-indigo-500/15 dark:text-indigo-200"
                >
                  {ref.filename} ×
                </button>
              ))}
            </div>
          )}

          <div className="flex items-end gap-2 rounded-2xl border border-slate-200/90 bg-white p-2 shadow-sm dark:border-white/10 dark:bg-[#0d121d]">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,video/*,.txt,.md,.srt,.vtt,.json"
              onChange={(e) => handleAttachReferenceFiles(e.target.files)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="إرفاق مرجع (صورة، فيديو، أو نص/سيناريو)"
              aria-label="إرفاق مرجع"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/[0.08] dark:hover:text-white"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-5 w-5"
              >
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
              </svg>
            </button>

            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="اكتب فكرة أو اطلب تعديل سيناريو أو حدّد موعد نشر..."
              className="max-h-40 min-h-[40px] flex-1 resize-none bg-transparent py-2 text-sm leading-6 text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
            />

            {isGenerating ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="h-10 shrink-0 rounded-xl bg-rose-600 px-4 text-xs font-semibold text-white hover:bg-rose-500"
              >
                إيقاف
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                className="h-10 shrink-0 rounded-xl bg-indigo-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-indigo-500 disabled:opacity-45 dark:bg-indigo-500 dark:hover:bg-indigo-400"
              >
                إرسال
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
