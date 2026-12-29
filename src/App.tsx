import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AmbientBackdrop } from './components/AmbientBackdrop';
import { ConversationView } from './components/ConversationView';
import {
  MessageComposer,
  type MessageComposerHandle,
} from './components/MessageComposer';
import type { SettingsFocusSection, SettingsTab } from './components/SettingsSheet';
import { TopBar, type EngineUiConnectionStatus } from './components/TopBar';
import { WelcomeView } from './components/WelcomeView';
import { UI_COPY } from './constants/copy';
import {
  ATTACHMENT_LIMITS,
  buildAttachmentItemId,
  buildEngineAttachmentContext,
  classifyAndValidateAttachmentFile,
  type AttachmentCategory,
  type ComposerAttachmentItem,
} from './core/attachments/attachmentHelpers';
import type {
  EngineHealthPayload,
  MediaCapabilityStatusPayload,
  VerifiedWebSearchSource,
} from './core/engine/AIEnginePort';
import { DevControlClient } from './core/dev/devControlClient';
import { EngineClientError, HttpEngineAdapter } from './core/engine/HttpEngineAdapter';
import { speakTextAloud, stopSpeakingText } from './core/media/voiceMediaService';
import {
  advanceCreatorStudioStage,
  createCreatorStudioDraft,
} from './core/studio/creatorStudioService';
import { useContinuity } from './hooks/useContinuity';
import { useConversations } from './hooks/useConversations';
import { useDroeNavigation } from './hooks/useDroeNavigation';
import { useLongTermMemory } from './hooks/useLongTermMemory';
import { useTheme } from './hooks/useTheme';
import {
  buildRouteUrl,
  type AgentsSubpage,
  type CommandSubpage,
  type FilesSubpage,
  type NavigationSubpage,
  type PrimarySectionId,
  type ProjectsSubpage,
  type ResearchSubpage,
  type StudioSubpage,
} from './core/navigation/navigationEngine';
import { initializeAndroidBridge } from './platform/androidBridge';
import type { BackupImportValidationResult } from './storage/backupService';
import {
  loadCreatorStudioItems,
  saveCreatorStudioItems,
} from './storage/studioStorage';
import type {
  CreatorStudioItem,
  StudioContentFormat,
  StudioDraftStage,
} from './types/studio';

const ConversationsDrawer = lazy(() =>
  import('./components/ConversationsDrawer').then((m) => ({
    default: m.ConversationsDrawer,
  }))
);

const SettingsSheet = lazy(() =>
  import('./components/SettingsSheet').then((m) => ({
    default: m.SettingsSheet,
  }))
);

const ProjectsHubPage = lazy(() =>
  import('./components/pages/ProjectsHubPage').then((m) => ({
    default: m.ProjectsHubPage,
  }))
);

const FilesKnowledgePage = lazy(() =>
  import('./components/pages/FilesKnowledgePage').then((m) => ({
    default: m.FilesKnowledgePage,
  }))
);

const CreativeStudioPage = lazy(() =>
  import('./components/pages/CreativeStudioPage').then((m) => ({
    default: m.CreativeStudioPage,
  }))
);

const AgentsHubPage = lazy(() =>
  import('./components/pages/AgentsHubPage').then((m) => ({
    default: m.AgentsHubPage,
  }))
);

const ResearchHubPage = lazy(() =>
  import('./components/pages/ResearchHubPage').then((m) => ({
    default: m.ResearchHubPage,
  }))
);

const CommandControlPage = lazy(() =>
  import('./components/pages/CommandControlPage').then((m) => ({
    default: m.CommandControlPage,
  }))
);

const InstagramContentPage = lazy(() =>
  import('./components/pages/InstagramContentPage').then((m) => ({
    default: m.InstagramContentPage,
  }))
);

const SelfDevelopmentPage = lazy(() =>
  import('./components/pages/SelfDevelopmentPage').then((m) => ({
    default: m.SelfDevelopmentPage,
  }))
);

export default function App() {
  const { theme, setTheme } = useTheme();
  const engineAdapter = useMemo(() => new HttpEngineAdapter(), []);
  const devClient = useMemo(() => new DevControlClient(), []);

  const continuity = useContinuity();
  const memory = useLongTermMemory('local-user');

  const [studioItems, setStudioItems] = useState<CreatorStudioItem[]>(() =>
    loadCreatorStudioItems()
  );
  const [attachments, setAttachments] = useState<ComposerAttachmentItem[]>([]);
  const attachmentsRef = useRef<ComposerAttachmentItem[]>([]);
  attachmentsRef.current = attachments;
  const [webSources, setWebSources] = useState<VerifiedWebSearchSource[]>([]);

  const [engineHealth, setEngineHealth] = useState<EngineHealthPayload | null>(null);
  const [engineStatus, setEngineStatus] =
    useState<EngineUiConnectionStatus>('connecting');
  const [selectedProviderId, setSelectedProviderId] = useState<string | undefined>(
    undefined
  );
  const [selectedModelId, setSelectedModelId] = useState<string | undefined>(undefined);

  const composerRef = useRef<MessageComposerHandle | null>(null);
  const lastRuntimeOverrideRef = useRef<string | null>(null);
  const {
    route: navRoute,
    navigate: navigateRoute,
    navigateToSection,
    setSearchQuery: setNavSearchQuery,
    toggleDeveloperScope,
  } = useDroeNavigation();
  const [isInstagramPageOpen, setIsInstagramPageOpen] = useState<boolean>(
    () => typeof window !== 'undefined' && window.location.pathname === '/instagram'
  );
  const [isSelfDevPageOpen, setIsSelfDevPageOpen] = useState<boolean>(
    () => typeof window !== 'undefined' && window.location.pathname === '/self-dev'
  );
  const initialInstagramMountRef = useRef<boolean>(isInstagramPageOpen);
  const initialSelfDevMountRef = useRef<boolean>(isSelfDevPageOpen);
  const isDeveloperScope = navRoute.scope === 'developer';
  const isChatSurface =
    !isInstagramPageOpen && !isSelfDevPageOpen && navRoute.section === 'chats';
  const [isConversationsOpen, setIsConversationsOpen] = useState(false);
  const [hasOpenedConversations, setHasOpenedConversations] = useState(false);
  const [isDeveloperChatsOpen, setIsDeveloperChatsOpen] = useState(false);
  const [hasOpenedDeveloperChats, setHasOpenedDeveloperChats] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  useEffect(() => {
    if (isConversationsOpen && !hasOpenedConversations) {
      setHasOpenedConversations(true);
    }
  }, [isConversationsOpen, hasOpenedConversations]);

  useEffect(() => {
    if (isDeveloperChatsOpen && !hasOpenedDeveloperChats) {
      setHasOpenedDeveloperChats(true);
    }
  }, [isDeveloperChatsOpen, hasOpenedDeveloperChats]);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general');
  const [settingsFocusSection, setSettingsFocusSection] =
    useState<SettingsFocusSection | null>(null);
  const [isListeningVoice, setIsListeningVoice] = useState(false);
  const [isSpeakingTts, setIsSpeakingTts] = useState(false);
  const [mediaCapabilities, setMediaCapabilities] = useState<
    MediaCapabilityStatusPayload[]
  >([]);

  const refreshEngineHealth = useCallback(
    async (options?: { forceSyncSelection?: boolean }) => {
      setEngineStatus('connecting');
      try {
        const health = await engineAdapter.fetchEngineHealth();
        setEngineHealth(health);
        setEngineStatus(health.connected ? 'connected' : 'disconnected');

        const configuredProviders = health.providers.filter(
          (p) => p.id !== 'unconfigured' && p.available
        );
        const configuredModels = health.models.filter((m) => m.isConfigured);
        const overrideSignature = JSON.stringify(
          health.runtimeOverrides ?? { providerId: null, modelId: null }
        );
        const overrideChanged =
          lastRuntimeOverrideRef.current !== null &&
          lastRuntimeOverrideRef.current !== overrideSignature;
        lastRuntimeOverrideRef.current = overrideSignature;

        const serverProvider =
          health.activeProvider &&
          health.activeProvider !== 'unconfigured' &&
          configuredProviders.some((p) => p.id === health.activeProvider)
            ? health.activeProvider
            : configuredProviders[0]?.id;
        const serverModel =
          health.activeModel &&
          configuredModels.some((m) => m.id === health.activeModel)
            ? health.activeModel
            : serverProvider
              ? configuredModels.find((m) => m.providerId === serverProvider)?.id
              : undefined;

        if (options?.forceSyncSelection || overrideChanged) {
          setSelectedProviderId(serverProvider);
          setSelectedModelId(serverModel);
        } else {
          setSelectedProviderId((prev) =>
            prev && configuredProviders.some((p) => p.id === prev)
              ? prev
              : serverProvider
          );
          setSelectedModelId((prev) =>
            prev && configuredModels.some((m) => m.id === prev)
              ? prev
              : serverModel
          );
        }

        return health;
      } catch {
        setEngineStatus('error');
        return null;
      }
    },
    [engineAdapter]
  );

  useEffect(() => {
    void refreshEngineHealth();
    void engineAdapter
      .fetchMediaStatus()
      .then((res) => setMediaCapabilities(res.capabilities))
      .catch(() => {});
  }, [engineAdapter, refreshEngineHealth]);

  useEffect(() => {
    const handleDevShortcut = (event: KeyboardEvent) => {
      const isCtrlShiftD =
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === 'd';
      const isAltShiftD =
        event.altKey && event.shiftKey && event.key.toLowerCase() === 'd';
      if (!isCtrlShiftD && !isAltShiftD) return;
      event.preventDefault();
      setIsInstagramPageOpen(false);
      setIsSelfDevPageOpen(false);
      toggleDeveloperScope();
    };

    window.addEventListener('keydown', handleDevShortcut);
    return () => {
      window.removeEventListener('keydown', handleDevShortcut);
      stopSpeakingText();
    };
  }, [toggleDeveloperScope]);

  useEffect(() => {
    return () => {
      for (const item of attachmentsRef.current) {
        if (item.previewUrl) {
          URL.revokeObjectURL(item.previewUrl);
        }
      }
    };
  }, []);

  const handleClearPendingAfterSend = useCallback(() => {
    setAttachments((prev) => {
      for (const item of prev) {
        if (item.previewUrl) {
          URL.revokeObjectURL(item.previewUrl);
        }
      }
      return [];
    });
    setWebSources([]);
  }, []);

  const getRelevantMemoriesForPrompt = useCallback(
    (prompt: string, projectId?: string | null) =>
      memory.getRelevantForChat(prompt, projectId).map((m) => ({
        id: m.id,
        category: m.category,
        content: m.content,
      })),
    [memory]
  );

  const {
    allConversations,
    conversations,
    developerConversations,
    activeRegularConversationId,
    activeDeveloperConversationId,
    messages,
    input,
    setInput,
    isGenerating,
    storageError: chatStorageError,
    sendMessage,
    stopGeneration,
    startNewChat,
    startNewDeveloperChat,
    selectConversation,
    selectDeveloperConversation,
    deleteConversation,
    togglePinConversation,
    replaceAllConversations,
  } = useConversations(engineAdapter, {
    userId: 'local-user',
    activeScope: isDeveloperScope ? 'developer' : 'chat',
    providerId: selectedProviderId,
    modelId: selectedModelId,
    linkedProject: continuity.linkedChatProject,
    developerProject: continuity.developerProject,
    getRelevantMemories: getRelevantMemoriesForPrompt,
    onQueueMemoryFromPrompt: memory.queueFromPromptIfDetected,
    onStageContinuityProposals: continuity.stageProposalsBatch,
    pendingAttachments: attachments.map(buildEngineAttachmentContext),
    pendingWebSources: webSources.map((s) => ({
      title: s.title,
      url: s.url,
      snippet: s.snippet,
      date: s.date,
    })),
    onClearPendingContextAfterSend: handleClearPendingAfterSend,
  });

  // Keep continuity active project synchronized when navigating directly to /projects/:id
  useEffect(() => {
    if (navRoute.section === 'projects' && navRoute.subpage === 'detail' && navRoute.projectId) {
      if (continuity.activeProject?.id !== navRoute.projectId) {
        const exists = continuity.projects.some((p) => p.id === navRoute.projectId);
        if (exists) {
          continuity.openProject(navRoute.projectId);
        }
      }
    }
  }, [navRoute.section, navRoute.subpage, navRoute.projectId, continuity]);

  useEffect(() => {
    if (isDeveloperScope && !continuity.developerProject) {
      continuity.ensureDeveloperProject();
    }
  }, [isDeveloperScope, continuity]);

  // Preserve /instagram and /self-dev URLs on direct refresh and sync Back/Forward without modifying navigationEngine
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (initialInstagramMountRef.current) {
      initialInstagramMountRef.current = false;
      if (window.location.pathname !== '/instagram') {
        window.history.replaceState({ droeSection: 'instagram' }, '', '/instagram');
      }
    }
    if (initialSelfDevMountRef.current) {
      initialSelfDevMountRef.current = false;
      if (window.location.pathname !== '/self-dev') {
        window.history.replaceState({ droeSection: 'self-dev' }, '', '/self-dev');
      }
    }
    const handlePopState = () => {
      setIsInstagramPageOpen(window.location.pathname === '/instagram');
      setIsSelfDevPageOpen(window.location.pathname === '/self-dev');
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const openInstagramPage = useCallback(() => {
    setIsSelfDevPageOpen(false);
    setIsInstagramPageOpen(true);
    if (typeof window !== 'undefined' && window.location.pathname !== '/instagram') {
      window.history.pushState({ droeSection: 'instagram' }, '', '/instagram');
    }
  }, []);

  const openSelfDevPage = useCallback(() => {
    setIsInstagramPageOpen(false);
    setIsSelfDevPageOpen(true);
    if (typeof window !== 'undefined' && window.location.pathname !== '/self-dev') {
      window.history.pushState({ droeSection: 'self-dev' }, '', '/self-dev');
    }
  }, []);

  const exitInstagramToRoute = useCallback(
    (section: PrimarySectionId, subpage?: NavigationSubpage, scopeOverride?: 'default' | 'developer') => {
      setIsInstagramPageOpen(false);
      setIsSelfDevPageOpen(false);
      if (section === 'command') {
        continuity.ensureDeveloperProject();
      }
      const nextScope = scopeOverride ?? navRoute.scope;
      const isSameRoute =
        navRoute.section === section &&
        (subpage === undefined || navRoute.subpage === subpage) &&
        navRoute.scope === nextScope;
      if (
        isSameRoute &&
        typeof window !== 'undefined' &&
        (window.location.pathname === '/instagram' ||
          window.location.pathname === '/self-dev')
      ) {
        window.history.pushState(navRoute, '', buildRouteUrl(navRoute));
        return;
      }
      navigateToSection(section, subpage, scopeOverride ? { scope: scopeOverride } : undefined);
    },
    [continuity, navRoute, navigateToSection]
  );

  const handleNavigateFromDrawer = useCallback(
    (section: PrimarySectionId, subpage?: NavigationSubpage) => {
      exitInstagramToRoute(section, subpage);
    },
    [exitInstagramToRoute]
  );

  useEffect(() => {
    void initializeAndroidBridge(theme);
    // Run once on native Android startup
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const readVideoMetadata = useCallback(
    (previewUrl: string): Promise<{ durationSec?: number; width?: number; height?: number }> =>
      new Promise((resolve) => {
        if (typeof document === 'undefined') {
          resolve({});
          return;
        }
        const video = document.createElement('video');
        video.preload = 'metadata';
        video.muted = true;
        let done = false;
        const finish = (meta: { durationSec?: number; width?: number; height?: number }) => {
          if (done) return;
          done = true;
          video.onloadedmetadata = null;
          video.onerror = null;
          video.removeAttribute('src');
          resolve(meta);
        };
        const timer = window.setTimeout(() => finish({}), 2500);
        video.onloadedmetadata = () => {
          window.clearTimeout(timer);
          finish({
            durationSec: Number.isFinite(video.duration) ? video.duration : undefined,
            width: video.videoWidth || undefined,
            height: video.videoHeight || undefined,
          });
        };
        video.onerror = () => {
          window.clearTimeout(timer);
          finish({});
        };
        video.src = previewUrl;
      }),
    []
  );

  const handleAttachFiles = useCallback(
    async (
      files: File[],
      expectedCategory?: AttachmentCategory
    ): Promise<{ ok: boolean; addedCount: number; errorMessages: string[] }> => {
      const errorMessages: string[] = [];
      const newItems: ComposerAttachmentItem[] = [];
      const existingIds = new Set(attachmentsRef.current.map((item) => item.id));
      let remainingSlots = Math.max(
        0,
        ATTACHMENT_LIMITS.maxCount - attachmentsRef.current.length
      );

      if (remainingSlots <= 0) {
        return {
          ok: false,
          addedCount: 0,
          errorMessages: [
            `تم الوصول إلى الحد الأقصى للمرفقات (${ATTACHMENT_LIMITS.maxCount} ملفات لكل رسالة). أزل ملفاً لإضافة غيره.`,
          ],
        };
      }

      for (const file of files) {
        const validation = classifyAndValidateAttachmentFile(file, expectedCategory);
        if (!validation.ok) {
          errorMessages.push(validation.errorAr);
          continue;
        }

        const id = buildAttachmentItemId(file);
        if (existingIds.has(id) || newItems.some((item) => item.id === id)) {
          errorMessages.push(`الملف "${file.name}" مرفق بالفعل.`);
          continue;
        }
        if (remainingSlots <= 0) {
          errorMessages.push(
            `تجاوزت الحد الأقصى (${ATTACHMENT_LIMITS.maxCount} ملفات لكل رسالة). لم يُضف "${file.name}".`
          );
          break;
        }

        if (validation.category === 'video') {
          const previewUrl = URL.createObjectURL(file);
          const meta = await readVideoMetadata(previewUrl);
          newItems.push({
            id,
            category: 'video',
            filename: file.name,
            mimeType: file.type || 'video/mp4',
            byteLength: file.size,
            previewUrl,
            durationSec: meta.durationSec,
            width: meta.width,
            height: meta.height,
            status: 'local_preview_only',
            statusNoteAr:
              'معاينة محلية فقط — محرك DROE الحالي لا يدعم رفع أو تحليل الفيديو بدون خدمة معالجة وسائط خلفية.',
          });
          remainingSlots -= 1;
          continue;
        }

        try {
          const extracted = await engineAdapter.extractAttachment(file);
          const previewUrl =
            validation.category === 'image' ? URL.createObjectURL(file) : undefined;
          if (validation.category === 'image') {
            newItems.push({
              id,
              category: 'image',
              filename: extracted.filename,
              mimeType: extracted.mimeType,
              byteLength: extracted.byteLength,
              previewUrl,
              extracted,
              status: 'metadata_only',
              statusNoteAr:
                'تم التحقق من الصورة على الخادم — تحليل الرؤية/OCR غير مفعّل حالياً بدون مزود رؤية متصل.',
            });
          } else {
            const noteAr =
              extracted.warnings.length > 0
                ? extracted.warnings[0]!
                : 'تم التحقق واستخراج النص بنجاح وهو جاهز للإرسال مع رسالتك.';
            newItems.push({
              id,
              category: validation.category,
              filename: extracted.filename,
              mimeType: extracted.mimeType,
              byteLength: extracted.byteLength,
              extracted,
              status: 'extracted',
              statusNoteAr: noteAr,
            });
          }
          remainingSlots -= 1;
        } catch (error) {
          const msg =
            error instanceof EngineClientError
              ? error.messageAr
              : error instanceof Error
                ? error.message
                : `تعذر تحليل الملف "${file.name}".`;
          errorMessages.push(msg);
        }
      }

      if (newItems.length > 0) {
        setAttachments((prev) => {
          const prevIds = new Set(prev.map((item) => item.id));
          const unique = newItems.filter((item) => {
            if (prevIds.has(item.id)) {
              if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
              return false;
            }
            return true;
          });
          return [...prev, ...unique].slice(0, ATTACHMENT_LIMITS.maxCount);
        });
      }

      return {
        ok: newItems.length > 0,
        addedCount: newItems.length,
        errorMessages,
      };
    },
    [engineAdapter, readVideoMetadata]
  );

  const handleRemoveAttachment = useCallback((id: string) => {
    setAttachments((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.previewUrl) {
        URL.revokeObjectURL(target.previewUrl);
      }
      return prev.filter((item) => item.id !== id);
    });
  }, []);

  const handleSearchWeb = useCallback(
    async (
      query: string
    ): Promise<{ ok: boolean; errorMessage?: string; count?: number }> => {
      try {
        const result = await engineAdapter.searchWeb(query, 4);
        setWebSources(result.sources);
        return { ok: true, count: result.sources.length };
      } catch (error) {
        const msg =
          error instanceof EngineClientError
            ? error.messageAr
            : error instanceof Error
              ? error.message
              : 'تعذر البحث على الويب.';
        return { ok: false, errorMessage: msg };
      }
    },
    [engineAdapter]
  );

  const handleRemoveWebSource = useCallback((url: string) => {
    setWebSources((prev) => prev.filter((item) => item.url !== url));
  }, []);

  const handleAddStudioItem = useCallback(
    (payload: {
      title: string;
      format: StudioContentFormat;
      body?: string;
      projectId?: string;
    }) => {
      try {
        const created = createCreatorStudioDraft(payload);
        const next = [created, ...studioItems];
        const saved = saveCreatorStudioItems(next);
        if (!saved.ok) {
          return { ok: false, errorMessage: saved.errorMessage ?? 'فشل الحفظ.' };
        }
        setStudioItems(next);
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          errorMessage:
            error instanceof Error ? error.message : 'تعذر إضافة المسودة.',
        };
      }
    },
    [studioItems]
  );

  const handleAdvanceStudioStage = useCallback(
    (id: string, stage: StudioDraftStage, body?: string) => {
      const next = studioItems.map((item) =>
        item.id === id ? advanceCreatorStudioStage(item, stage, body) : item
      );
      const saved = saveCreatorStudioItems(next);
      if (!saved.ok) {
        return { ok: false, errorMessage: saved.errorMessage ?? 'فشل الحفظ.' };
      }
      setStudioItems(next);
      return { ok: true };
    },
    [studioItems]
  );

  const handleDeleteStudioItem = useCallback((id: string) => {
    setStudioItems((prev) => {
      const next = prev.filter((item) => item.id !== id);
      const saved = saveCreatorStudioItems(next);
      return saved.ok ? next : prev;
    });
  }, []);

  const applyAgentActions = useCallback(
    (appliedActions: Array<
      | {
          kind: 'continuity_task';
          projectId: string;
          title: string;
          notes: string;
          priority: 'low' | 'medium' | 'high';
        }
      | {
          kind: 'continuity_reference';
          projectId: string;
          label: string;
          url: string;
          note: string;
        }
      | {
          kind: 'studio_draft';
          projectId?: string;
          title: string;
          format: 'article' | 'post' | 'script';
          body: string;
        }
    >) => {
      if (appliedActions.length === 0) return;
      const studioCreates: CreatorStudioItem[] = [];
      const byProject = new Map<
        string,
        {
          tasks: Array<{ title: string; notes?: string; priority?: 'low' | 'medium' | 'high' }>;
          references: Array<{
            label: string;
            type: 'link';
            target: string;
            note?: string;
          }>;
        }
      >();

      for (const action of appliedActions) {
        if (action.kind === 'studio_draft') {
          studioCreates.push(
            createCreatorStudioDraft({
              title: action.title,
              format: action.format,
              body: action.body,
              projectId: action.projectId,
            })
          );
        } else if (action.kind === 'continuity_task') {
          const bucket = byProject.get(action.projectId) ?? {
            tasks: [],
            references: [],
          };
          bucket.tasks.push({
            title: action.title,
            notes: action.notes,
            priority: action.priority,
          });
          byProject.set(action.projectId, bucket);
        } else if (action.kind === 'continuity_reference') {
          const bucket = byProject.get(action.projectId) ?? {
            tasks: [],
            references: [],
          };
          bucket.references.push({
            label: action.label,
            type: 'link',
            target: action.url,
            note: action.note,
          });
          byProject.set(action.projectId, bucket);
        }
      }

      if (studioCreates.length > 0) {
        setStudioItems((prev) => {
          const next = [...studioCreates, ...prev];
          const saved = saveCreatorStudioItems(next);
          return saved.ok ? next : prev;
        });
      }

      for (const [projectId, batch] of byProject.entries()) {
        continuity.applyAgentActionsToProject(projectId, batch);
      }
    },
    [continuity]
  );

  const agentScopeMode: 'default' | 'developer' = isDeveloperScope
    ? 'developer'
    : 'default';
  const agentScopeConversationId = isDeveloperScope
    ? activeDeveloperConversationId ?? 'developer_workspace'
    : activeRegularConversationId ?? 'regular_workspace';

  const handleExecuteAgentStep = useCallback(
    async (input: {
      planId: string;
      stepId: string;
      approvalToken?: string;
      approved?: boolean;
      extraConfirmed?: boolean;
    }) => {
      const result = await engineAdapter.executeAgentStep({
        ...input,
        mode: agentScopeMode,
        conversationId: agentScopeConversationId,
      });
      if (result.step.status === 'executed') {
        applyAgentActions(result.appliedActions);
      }
      return result;
    },
    [agentScopeConversationId, agentScopeMode, applyAgentActions, engineAdapter]
  );

  const handleRejectAgentStep = useCallback(
    async (planId: string, stepId: string, reason?: string) =>
      engineAdapter.rejectAgentStep(
        planId,
        stepId,
        { mode: agentScopeMode, conversationId: agentScopeConversationId },
        reason
      ),
    [agentScopeConversationId, agentScopeMode, engineAdapter]
  );

  const handleReissueAgentStepToken = useCallback(
    async (planId: string, stepId: string) =>
      engineAdapter.reissueAgentStepToken(planId, stepId, {
        mode: agentScopeMode,
        conversationId: agentScopeConversationId,
      }),
    [agentScopeConversationId, agentScopeMode, engineAdapter]
  );

  const handleCancelAgentPlan = useCallback(
    async (planId: string, reason?: string) =>
      engineAdapter.cancelAgentPlan(
        planId,
        { mode: agentScopeMode, conversationId: agentScopeConversationId },
        reason
      ),
    [agentScopeConversationId, agentScopeMode, engineAdapter]
  );

  const handleRestoreBackup = useCallback(
    (envelope: NonNullable<BackupImportValidationResult['envelope']>) => {
      const projectsOk = continuity.replaceAllProjects(
        envelope.data.continuityProjects
      );
      if (!projectsOk.ok) {
        return { ok: false, errorMessage: projectsOk.errorMessage };
      }
      const chatsOk = replaceAllConversations(envelope.data.conversations);
      if (!chatsOk) {
        return { ok: false, errorMessage: 'تعذر حفظ المحادثات المستوردة.' };
      }
      const memOk = memory.replaceAllMemories(envelope.data.longTermMemories);
      if (!memOk.ok) {
        return { ok: false, errorMessage: memOk.errorMessage };
      }
      const studioSaved = saveCreatorStudioItems(envelope.data.creatorStudioItems);
      if (studioSaved.ok) {
        setStudioItems(envelope.data.creatorStudioItems);
      }
      return { ok: true };
    },
    [continuity, memory, replaceAllConversations]
  );

  const hasMessages = messages.length > 0;
  const lastAssistantMessage = useMemo(
    () =>
      [...messages]
        .reverse()
        .find((m) => m.role === 'assistant' && m.content.trim().length > 0) ?? null,
    [messages]
  );
  const activeStorageWarning =
    chatStorageError || memory.storageError || continuity.storageError;
  const activeModelLabel = selectedModelId ?? engineHealth?.activeModel ?? null;

  const openSettingsSection = useCallback(
    (tab: SettingsTab, focusSection?: SettingsFocusSection) => {
      setSettingsTab(tab);
      setSettingsFocusSection(focusSection ?? null);
      setIsSettingsOpen(true);
    },
    []
  );

  const handleToggleSpeakLastReply = useCallback(() => {
    if (isSpeakingTts) {
      stopSpeakingText();
      setIsSpeakingTts(false);
      return;
    }
    if (!lastAssistantMessage) {
      openSettingsSection('general', 'media');
      return;
    }
    setIsSpeakingTts(true);
    const res = speakTextAloud(lastAssistantMessage.content, {
      onEnd: () => setIsSpeakingTts(false),
      onError: () => setIsSpeakingTts(false),
    });
    if (!res.ok) {
      setIsSpeakingTts(false);
      if (res.errorAr) {
        composerRef.current?.showNotice('info', res.errorAr);
      }
    }
  }, [isSpeakingTts, lastAssistantMessage, openSettingsSection]);

  const handleToggleVoiceFromHub = useCallback(() => {
    if (!isChatSurface) {
      exitInstagramToRoute('chats', 'active');
      setTimeout(() => {
        composerRef.current?.toggleVoiceDictation();
      }, 0);
      return;
    }
    composerRef.current?.toggleVoiceDictation();
  }, [exitInstagramToRoute, isChatSurface]);

  const handleOpenWebSearchFromHub = useCallback(() => {
    if (!isChatSurface) {
      exitInstagramToRoute('chats', 'active');
      setTimeout(() => {
        composerRef.current?.openWebSearch();
      }, 0);
      return;
    }
    composerRef.current?.openWebSearch();
  }, [exitInstagramToRoute, isChatSurface]);

  const handleAttachFileViaComposer = useCallback(() => {
    if (isChatSurface && composerRef.current) {
      composerRef.current.openFilePicker();
      return true;
    }
    return false;
  }, [isChatSurface]);

  const handleAttachFileFromHub = useCallback(
    async (file: File) => {
      exitInstagramToRoute('chats', 'active');
      const res = await handleAttachFiles([file]);
      setTimeout(() => {
        if (res.errorMessages.length > 0) {
          composerRef.current?.showNotice(
            res.addedCount > 0 ? 'info' : 'error',
            res.errorMessages.join(' · ')
          );
        } else if (res.addedCount > 0) {
          composerRef.current?.showNotice(
            'info',
            `تمت إضافة "${file.name}" إلى المرفقات الجاهزة للإرسال.`
          );
        }
      }, 0);
    },
    [exitInstagramToRoute, handleAttachFiles]
  );

  return (
    <div className="relative flex h-dvh flex-col overflow-hidden bg-[#f8fafc] text-slate-900 dark:bg-[#07090f] dark:text-slate-100">
      <AmbientBackdrop />

      <TopBar
        theme={theme}
        onChangeTheme={setTheme}
        hasMessages={hasMessages}
        engineStatus={engineStatus}
        activeModelLabel={activeModelLabel}
        attachmentsCount={attachments.length}
        webSourcesCount={webSources.length}
        isListeningVoice={isListeningVoice}
        isSpeakingTts={isSpeakingTts}
        hasAssistantReply={Boolean(lastAssistantMessage)}
        pendingMemoriesCount={memory.pendingCandidates.length}
        onStartNewChat={() => {
          if (isDeveloperScope) {
            startNewDeveloperChat();
            exitInstagramToRoute('chats', 'active', 'developer');
          } else {
            startNewChat();
            exitInstagramToRoute('chats', 'active', 'default');
          }
        }}
        onOpenConversations={() =>
          isDeveloperScope
            ? setIsDeveloperChatsOpen(true)
            : setIsConversationsOpen(true)
        }
        onOpenSettings={openSettingsSection}
        onAttachFileViaComposer={handleAttachFileViaComposer}
        onAttachFileFromHub={handleAttachFileFromHub}
        onToggleVoice={handleToggleVoiceFromHub}
        onToggleSpeakLastReply={handleToggleSpeakLastReply}
        onOpenWebSearch={handleOpenWebSearchFromHub}
      />

      <main className="droe-scroll relative z-10 flex flex-1 flex-col overflow-y-auto overscroll-contain">
        {isChatSurface &&
          !isDeveloperScope &&
          (activeStorageWarning || memory.pendingCandidates.length > 0) && (
            <div className="mx-auto mt-3 w-full max-w-3xl space-y-2 px-4 sm:px-6">
              {activeStorageWarning && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-300 bg-rose-50/90 px-3.5 py-2 text-xs text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-200"
                >
                  {activeStorageWarning}
                </div>
              )}

              {memory.pendingCandidates.length > 0 && (
                <div
                  role="status"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/90 px-3.5 py-2 text-xs text-indigo-900 dark:border-indigo-400/30 dark:bg-[#151e32] dark:text-indigo-100"
                >
                  <span>
                    لديك {memory.pendingCandidates.length} عنصر مرشح للذاكرة طويلة المدى بانتظار موافقتك.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setSettingsTab('memory');
                      setIsSettingsOpen(true);
                    }}
                    className="font-semibold underline underline-offset-2"
                  >
                    مراجعة وموافقة
                  </button>
                </div>
              )}
            </div>
          )}

        {isSelfDevPageOpen ? (
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-500">
                جارٍ تحميل مساحة تطوير ذاتي...
              </div>
            }
          >
            <SelfDevelopmentPage
              onBackToChat={() => exitInstagramToRoute('chats', 'active')}
            />
          </Suspense>
        ) : isInstagramPageOpen ? (
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-500">
                جارٍ تحميل إدارة محتوى إنستغرام...
              </div>
            }
          >
            <InstagramContentPage
              scope={navRoute.scope}
              studioItems={studioItems}
              engineAdapter={engineAdapter}
              mediaCapabilities={mediaCapabilities}
              selectedProviderId={selectedProviderId}
              selectedModelId={selectedModelId}
              onGenerateContent={(topic, format, tone) =>
                engineAdapter.generateStudioDraft(topic, format, tone)
              }
              onBackToChat={() => exitInstagramToRoute('chats', 'active')}
              onOpenStudioDesigns={() => exitInstagramToRoute('studio', 'designs')}
              onSwitchScope={() =>
                exitInstagramToRoute('chats', 'active', 'default')
              }
            />
          </Suspense>
        ) : isChatSurface && isDeveloperScope ? (
          <div className="flex flex-1 flex-col">
            <div className="border-b border-indigo-200/70 bg-indigo-50/70 px-4 py-2.5 backdrop-blur-sm dark:border-indigo-400/20 dark:bg-[#0d1426]/85">
              <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-indigo-700 dark:text-indigo-200">
                    {UI_COPY.developerSpaceBadge}
                  </span>
                  {continuity.developerProject && (
                    <button
                      type="button"
                      onClick={() => {
                        continuity.openProject(continuity.developerProject!.id);
                        navigateToSection('projects', 'detail', {
                          scope: 'developer',
                          projectId: continuity.developerProject!.id,
                        });
                      }}
                      className="truncate text-[11px] font-medium text-indigo-800 underline-offset-2 hover:underline dark:text-indigo-200/90"
                    >
                      · سياق المشروع: {continuity.developerProject.name}
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    id="droe-dev-tab-control"
                    onClick={() =>
                      navigateToSection('command', 'engines', { scope: 'developer' })
                    }
                    className="min-h-[34px] whitespace-nowrap rounded-lg bg-indigo-600 px-3 text-xs font-medium text-white transition-colors hover:bg-indigo-500 dark:bg-indigo-500"
                  >
                    القيادة والتحكم
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsDeveloperChatsOpen(true)}
                    className="min-h-[34px] whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.08]"
                  >
                    {UI_COPY.developerChatsLabel} ({developerConversations.length})
                  </button>
                  <button
                    type="button"
                    onClick={startNewDeveloperChat}
                    className="min-h-[34px] whitespace-nowrap rounded-lg border border-indigo-200 bg-white px-2.5 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-50 dark:border-indigo-400/25 dark:bg-indigo-500/10 dark:text-indigo-200 dark:hover:bg-indigo-500/20"
                  >
                    {UI_COPY.developerNewChat}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      navigateToSection('chats', 'active', { scope: 'default' })
                    }
                    className="min-h-[34px] whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.08]"
                  >
                    {UI_COPY.developerBackToChat}
                  </button>
                </div>
              </div>
            </div>

            {hasMessages ? (
              <ConversationView messages={messages} isGenerating={isGenerating} />
            ) : (
              <WelcomeView
                badge={UI_COPY.developerSpaceBadge}
                hint={UI_COPY.developerWelcomeHint}
              />
            )}
          </div>
        ) : navRoute.section === 'projects' ? (
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-500">
                جارٍ تحميل المشاريع والبناء...
              </div>
            }
          >
            <ProjectsHubPage
              scope={navRoute.scope}
              subpage={navRoute.subpage as ProjectsSubpage}
              projects={continuity.projects}
              activeProject={continuity.activeProject}
              hasCompletedWelcome={continuity.hasCompletedWelcome}
              storageError={continuity.storageError}
              noticeMessage={continuity.noticeMessage}
              onSelectSubpage={(sub) => navigateToSection('projects', sub)}
              onBackToChat={() => navigateToSection('chats', 'active')}
              onSwitchScope={() =>
                navigateToSection('chats', 'active', { scope: 'default' })
              }
              onOpenBackupSettings={() => openSettingsSection('backup')}
              onClearNotice={continuity.clearNotice}
              onCompleteWelcome={continuity.completeWelcome}
              onCreateProject={continuity.createProject}
              onOpenProject={(projectId) => {
                continuity.openProject(projectId);
                navigateRoute({
                  section: 'projects',
                  subpage: 'detail',
                  projectId,
                });
              }}
              onCloseProject={() => {
                continuity.closeProject();
                navigateRoute({
                  section: 'projects',
                  subpage: 'all',
                  projectId: null,
                });
              }}
              onUpdateMetadata={continuity.updateProjectMetadata}
              onArchiveProject={continuity.archiveProject}
              onRestoreProject={continuity.restoreProject}
              onAddDecision={continuity.addDecision}
              onReviseDecision={continuity.reviseDecision}
              onSupersedeDecision={continuity.supersedeDecision}
              onAddIssue={continuity.addIssue}
              onResolveIssue={continuity.resolveIssue}
              onAddTask={continuity.addTask}
              onSetTaskStatus={continuity.setTaskStatus}
              onCompleteTaskWithEvidence={continuity.completeTaskWithEvidence}
              onAddAchievement={continuity.addAchievement}
              onAddReference={continuity.addReference}
              onRemoveReference={continuity.removeReference}
              onStageProposal={continuity.stageProposal}
              onApproveProposal={continuity.approveProposal}
              onRejectProposal={continuity.rejectProposal}
            />
          </Suspense>
        ) : navRoute.section === 'files' ? (
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-500">
                جارٍ تحميل الملفات والمعرفة...
              </div>
            }
          >
            <FilesKnowledgePage
              scope={navRoute.scope}
              subpage={navRoute.subpage as FilesSubpage}
              projectId={navRoute.projectId}
              searchQuery={navRoute.searchQuery}
              engineAdapter={engineAdapter}
              onSelectSubpage={(sub) => navigateToSection('files', sub)}
              onSearchQueryChange={setNavSearchQuery}
              onBackToChat={() => navigateToSection('chats', 'active')}
              onSwitchScope={() =>
                navigateToSection('chats', 'active', { scope: 'default' })
              }
            />
          </Suspense>
        ) : navRoute.section === 'studio' ? (
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-500">
                جارٍ تحميل استوديو الإبداع...
              </div>
            }
          >
            <CreativeStudioPage
              scope={navRoute.scope}
              subpage={navRoute.subpage as StudioSubpage}
              projectId={navRoute.projectId}
              studioItems={studioItems}
              mediaCapabilities={mediaCapabilities}
              engineAdapter={engineAdapter}
              onSelectSubpage={(sub) => navigateToSection('studio', sub)}
              onBackToChat={() => navigateToSection('chats', 'active')}
              onSwitchScope={() =>
                navigateToSection('chats', 'active', { scope: 'default' })
              }
              onOpenMediaSettings={() => openSettingsSection('general', 'media')}
              onAddStudioItem={handleAddStudioItem}
              onGenerateStudioDraft={(topic, format, tone) =>
                engineAdapter.generateStudioDraft(topic, format, tone)
              }
              onAdvanceStudioStage={handleAdvanceStudioStage}
              onDeleteStudioItem={handleDeleteStudioItem}
            />
          </Suspense>
        ) : navRoute.section === 'agents' ? (
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-500">
                جارٍ تحميل مركز الوكلاء...
              </div>
            }
          >
            <AgentsHubPage
              scope={agentScopeMode}
              subpage={navRoute.subpage as AgentsSubpage}
              conversationId={agentScopeConversationId}
              projects={continuity.projects}
              linkedProjectId={
                isDeveloperScope
                  ? continuity.developerProject?.id ?? null
                  : continuity.linkedChatProject?.id ?? null
              }
              engineAdapter={engineAdapter}
              onSelectSubpage={(sub) => navigateToSection('agents', sub)}
              onBackToChat={() => navigateToSection('chats', 'active')}
              onSwitchScope={() =>
                navigateToSection('chats', 'active', { scope: 'default' })
              }
              onExecuteStep={handleExecuteAgentStep}
              onRejectStep={handleRejectAgentStep}
              onReissueStepToken={handleReissueAgentStepToken}
              onCancelPlan={handleCancelAgentPlan}
            />
          </Suspense>
        ) : navRoute.section === 'research' ? (
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-500">
                جارٍ تحميل البحث والتحليل...
              </div>
            }
          >
            <ResearchHubPage
              scope={navRoute.scope}
              subpage={navRoute.subpage as ResearchSubpage}
              searchQuery={navRoute.searchQuery}
              webSources={webSources}
              engineAdapter={engineAdapter}
              onSelectSubpage={(sub) => navigateToSection('research', sub)}
              onSearchQueryChange={setNavSearchQuery}
              onSearchWeb={handleSearchWeb}
              onGenerateStudioDraft={(topic, format, tone) =>
                engineAdapter.generateStudioDraft(topic, format, tone)
              }
              onSaveReportToStudio={handleAddStudioItem}
              onOpenFilesLibrary={() => navigateToSection('files', 'all')}
              onOpenStudioDesigns={() => navigateToSection('studio', 'designs')}
              onBackToChat={() => navigateToSection('chats', 'active')}
              onSwitchScope={() =>
                navigateToSection('chats', 'active', { scope: 'default' })
              }
            />
          </Suspense>
        ) : navRoute.section === 'command' ? (
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-500">
                جارٍ تحميل القيادة والتحكم...
              </div>
            }
          >
            <CommandControlPage
              subpage={navRoute.subpage as CommandSubpage}
              devClient={devClient}
              localSnapshot={{
                theme,
                conversationsCount: allConversations.length,
                projects: continuity.projects,
                linkedProjectName:
                  continuity.developerProject?.name ??
                  continuity.linkedChatProject?.name ??
                  null,
                memories: memory.memories,
                pendingMemories: memory.pendingCandidates,
                studioItems,
              }}
              onSelectSubpage={(sub) =>
                navigateToSection('command', sub, { scope: 'developer' })
              }
              onOpenDeveloperChat={() =>
                navigateToSection('chats', 'active', { scope: 'developer' })
              }
              onOpenMemorySettings={() => openSettingsSection('memory')}
              onOpenBackupTab={() => openSettingsSection('backup')}
              onBackToChat={() =>
                navigateToSection('chats', 'active', { scope: 'default' })
              }
              onRefreshEngineHealth={() =>
                refreshEngineHealth({ forceSyncSelection: true })
              }
            />
          </Suspense>
        ) : hasMessages ? (
          <ConversationView messages={messages} isGenerating={isGenerating} />
        ) : (
          <WelcomeView />
        )}
      </main>

      {isChatSurface && (
        <MessageComposer
          ref={composerRef}
          value={input}
          onChange={setInput}
          onSubmit={() => {
            void sendMessage();
          }}
          onStop={stopGeneration}
          isGenerating={isGenerating}
          projects={continuity.projects}
          linkedProject={
            isDeveloperScope
              ? continuity.developerProject ?? continuity.linkedChatProject
              : continuity.linkedChatProject
          }
          onLinkProject={
            isDeveloperScope
              ? continuity.linkProjectToDeveloper
              : continuity.linkProjectToChat
          }
          onReviewProjectProposals={(projectId) => {
            continuity.openProject(projectId);
            navigateRoute({
              section: 'projects',
              subpage: 'detail',
              projectId,
            });
          }}
          attachments={attachments}
          onAttachFiles={handleAttachFiles}
          onRemoveAttachment={handleRemoveAttachment}
          webSources={webSources}
          onSearchWeb={handleSearchWeb}
          onRemoveWebSource={handleRemoveWebSource}
          pendingMemoriesCount={memory.pendingCandidates.length}
          onOpenSettingsTab={(tab) => openSettingsSection(tab)}
          onOpenWorkspace={() => navigateToSection('projects', 'all')}
          onVoiceStateChange={setIsListeningVoice}
        />
      )}

      {(isConversationsOpen || hasOpenedConversations) && (
        <Suspense fallback={null}>
          <ConversationsDrawer
            isOpen={isConversationsOpen}
            scope="default"
            activeRoute={navRoute}
            conversations={conversations}
            activeConversationId={activeRegularConversationId}
            theme={theme}
            projectsCount={continuity.projects.length}
            studioItemsCount={studioItems.length}
            pendingMemoriesCount={memory.pendingCandidates.length}
            onClose={() => setIsConversationsOpen(false)}
            onNavigate={handleNavigateFromDrawer}
            onOpenInstagram={openInstagramPage}
            isInstagramActive={isInstagramPageOpen}
            onOpenSelfDev={openSelfDevPage}
            isSelfDevActive={isSelfDevPageOpen}
            onSelectConversation={(id) => {
              selectConversation(id);
              exitInstagramToRoute('chats', 'active', 'default');
            }}
            onDeleteConversation={deleteConversation}
            onTogglePinConversation={togglePinConversation}
            onStartNewChat={() => {
              startNewChat();
              exitInstagramToRoute('chats', 'active', 'default');
            }}
            onChangeTheme={setTheme}
          />
        </Suspense>
      )}

      {(isDeveloperChatsOpen || hasOpenedDeveloperChats) && (
        <Suspense fallback={null}>
          <ConversationsDrawer
            isOpen={isDeveloperChatsOpen}
            scope="developer"
            activeRoute={navRoute}
            conversations={developerConversations}
            activeConversationId={activeDeveloperConversationId}
            title={UI_COPY.developerChatsLabel}
            newChatLabel={UI_COPY.developerNewChat}
            emptyLabel={UI_COPY.developerNoSavedChats}
            theme={theme}
            projectsCount={continuity.projects.length}
            studioItemsCount={studioItems.length}
            pendingMemoriesCount={memory.pendingCandidates.length}
            onClose={() => setIsDeveloperChatsOpen(false)}
            onNavigate={handleNavigateFromDrawer}
            onOpenInstagram={openInstagramPage}
            isInstagramActive={isInstagramPageOpen}
            onOpenSelfDev={openSelfDevPage}
            isSelfDevActive={isSelfDevPageOpen}
            onSelectConversation={(id) => {
              selectDeveloperConversation(id);
              exitInstagramToRoute('chats', 'active', 'developer');
            }}
            onDeleteConversation={deleteConversation}
            onTogglePinConversation={togglePinConversation}
            onStartNewChat={() => {
              startNewDeveloperChat();
              exitInstagramToRoute('chats', 'active', 'developer');
            }}
            onChangeTheme={setTheme}
          />
        </Suspense>
      )}

      {isSettingsOpen && (
        <Suspense fallback={null}>
          <SettingsSheet
            isOpen={isSettingsOpen}
            initialTab={settingsTab}
            focusSection={settingsFocusSection}
            theme={theme}
            onChangeTheme={setTheme}
            onClose={() => {
              setIsSettingsOpen(false);
              setSettingsFocusSection(null);
            }}
            engineHealth={engineHealth}
            engineStatus={engineStatus}
            selectedProviderId={selectedProviderId}
            selectedModelId={selectedModelId}
            onSelectModel={(providerId, modelId) => {
              setSelectedProviderId(providerId || undefined);
              setSelectedModelId(modelId || undefined);
            }}
            onRefreshEngineHealth={() =>
              refreshEngineHealth({ forceSyncSelection: true })
            }
            onFetchMediaStatus={() => engineAdapter.fetchMediaStatus()}
            onGenerateMediaAsset={(kind, prompt) =>
              engineAdapter.generateMediaAsset(kind, prompt)
            }
            onFetchSyncStatus={() => engineAdapter.fetchSyncStatus()}
            memories={memory.memories}
            pendingMemories={memory.pendingCandidates}
            projects={continuity.projects}
            onAddMemory={memory.addApprovedMemory}
            onUpdateMemory={memory.updateMemory}
            onDeleteMemory={memory.deleteMemory}
            onApproveMemory={memory.approveCandidate}
            onRejectMemory={memory.rejectCandidate}
            agentScope={{
              mode: agentScopeMode,
              conversationId: agentScopeConversationId,
            }}
            onPlanAgentTask={(goal, projectId) =>
              engineAdapter.planAgentTask(
                goal,
                { mode: agentScopeMode, conversationId: agentScopeConversationId },
                projectId
              )
            }
            onExecuteAgentStep={handleExecuteAgentStep}
            onRejectAgentStep={handleRejectAgentStep}
            onReissueAgentStepToken={handleReissueAgentStepToken}
            onCancelAgentPlan={handleCancelAgentPlan}
            onFetchAgentPlans={() =>
              engineAdapter.getAgentPlans({
                mode: agentScopeMode,
                conversationId: agentScopeConversationId,
              })
            }
            onFetchAgentLogs={() =>
              engineAdapter.getAgentLogs({
                mode: agentScopeMode,
                conversationId: agentScopeConversationId,
              })
            }
            studioItems={studioItems}
            onAddStudioItem={handleAddStudioItem}
            onGenerateStudioDraft={(topic, format, tone) =>
              engineAdapter.generateStudioDraft(topic, format, tone)
            }
            onAdvanceStudioStage={handleAdvanceStudioStage}
            onDeleteStudioItem={handleDeleteStudioItem}
            conversations={allConversations}
            onRestoreBackup={handleRestoreBackup}
          />
        </Suspense>
      )}
    </div>
  );
}
