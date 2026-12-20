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
import type {
  EngineHealthPayload,
  ExtractedAttachmentPayload,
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
import { useLongTermMemory } from './hooks/useLongTermMemory';
import { useTheme } from './hooks/useTheme';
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

const WorkspaceView = lazy(() =>
  import('./components/continuity/WorkspaceView').then((m) => ({
    default: m.WorkspaceView,
  }))
);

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

const DeveloperControlCenter = lazy(() =>
  import('./components/dev/DeveloperControlCenter').then((m) => ({
    default: m.DeveloperControlCenter,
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
  const [attachments, setAttachments] = useState<ExtractedAttachmentPayload[]>([]);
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
  const [activeSurface, setActiveSurface] = useState<
    'chat' | 'workspace' | 'developer'
  >('chat');
  const [isConversationsOpen, setIsConversationsOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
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

  const clearDeveloperUrlHint = useCallback(() => {
    const url = new URL(window.location.href);
    let changed = false;
    if (url.pathname === '/developer') {
      url.pathname = '/';
      changed = true;
    }
    if (url.searchParams.has('dev')) {
      url.searchParams.delete('dev');
      changed = true;
    }
    if (url.hash === '#developer') {
      url.hash = '';
      changed = true;
    }
    if (changed) {
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (
      params.get('dev') === '1' ||
      window.location.hash === '#developer' ||
      window.location.pathname === '/developer'
    ) {
      setActiveSurface('developer');
      clearDeveloperUrlHint();
    }

    const handleDevShortcut = (event: KeyboardEvent) => {
      const isCtrlShiftD =
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === 'd';
      const isAltShiftD =
        event.altKey && event.shiftKey && event.key.toLowerCase() === 'd';
      if (!isCtrlShiftD && !isAltShiftD) return;
      event.preventDefault();
      setActiveSurface((prev) => (prev === 'developer' ? 'chat' : 'developer'));
    };

    window.addEventListener('keydown', handleDevShortcut);
    return () => {
      window.removeEventListener('keydown', handleDevShortcut);
      stopSpeakingText();
    };
  }, [clearDeveloperUrlHint]);

  const handleClearPendingAfterSend = useCallback(() => {
    setAttachments([]);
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
    conversations,
    activeConversationId,
    messages,
    input,
    setInput,
    isGenerating,
    storageError: chatStorageError,
    sendMessage,
    stopGeneration,
    startNewChat,
    selectConversation,
    deleteConversation,
    replaceAllConversations,
  } = useConversations(engineAdapter, {
    userId: 'local-user',
    providerId: selectedProviderId,
    modelId: selectedModelId,
    linkedProject: continuity.linkedChatProject,
    getRelevantMemories: getRelevantMemoriesForPrompt,
    onQueueMemoryFromPrompt: memory.queueFromPromptIfDetected,
    onStageContinuityProposals: continuity.stageProposalsBatch,
    pendingAttachments: attachments.map((a) => ({
      filename: a.filename,
      fileType: a.fileType,
      extractedText: a.extractedText,
    })),
    pendingWebSources: webSources.map((s) => ({
      title: s.title,
      url: s.url,
      snippet: s.snippet,
      date: s.date,
    })),
    onClearPendingContextAfterSend: handleClearPendingAfterSend,
  });

  useEffect(() => {
    void initializeAndroidBridge(theme);
    // Run once on native Android startup
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleAttachFile = useCallback(
    async (file: File): Promise<{ ok: boolean; errorMessage?: string }> => {
      try {
        const extracted = await engineAdapter.extractAttachment(file);
        setAttachments((prev) => {
          const filtered = prev.filter((item) => item.filename !== extracted.filename);
          return [extracted, ...filtered].slice(0, 4);
        });
        return { ok: true };
      } catch (error) {
        const msg =
          error instanceof EngineClientError
            ? error.messageAr
            : error instanceof Error
              ? error.message
              : 'تعذر تحليل الملف.';
        return { ok: false, errorMessage: msg };
      }
    },
    [engineAdapter]
  );

  const handleRemoveAttachment = useCallback((filename: string) => {
    setAttachments((prev) => prev.filter((item) => item.filename !== filename));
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

  const handleExecuteAgentPlan = useCallback(
    async (planId: string, approvalToken: string, approved: boolean) => {
      const result = await engineAdapter.executeAgentPlan(planId, approvalToken, approved);

      if (result.plan.status === 'executed' && result.appliedActions.length > 0) {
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

        for (const action of result.appliedActions) {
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
      }

      return result;
    },
    [continuity, engineAdapter]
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
    if (activeSurface !== 'chat') {
      setActiveSurface('chat');
      setTimeout(() => {
        composerRef.current?.toggleVoiceDictation();
      }, 0);
      return;
    }
    composerRef.current?.toggleVoiceDictation();
  }, [activeSurface]);

  const handleOpenWebSearchFromHub = useCallback(() => {
    if (activeSurface !== 'chat') {
      setActiveSurface('chat');
      setTimeout(() => {
        composerRef.current?.openWebSearch();
      }, 0);
      return;
    }
    composerRef.current?.openWebSearch();
  }, [activeSurface]);

  const handleAttachFileViaComposer = useCallback(() => {
    if (activeSurface === 'chat' && composerRef.current) {
      composerRef.current.openFilePicker();
      return true;
    }
    return false;
  }, [activeSurface]);

  const handleAttachFileFromHub = useCallback(
    async (file: File) => {
      setActiveSurface('chat');
      const res = await handleAttachFile(file);
      setTimeout(() => {
        if (res.ok) {
          composerRef.current?.showNotice(
            'info',
            `تم استخراج محتوى "${file.name}" وإلحاقه بالرسالة القادمة (داخل الذاكرة فقط).`
          );
        } else {
          composerRef.current?.showNotice(
            'error',
            res.errorMessage ?? 'تعذر تحليل الملف المرفق.'
          );
        }
      }, 0);
    },
    [handleAttachFile]
  );

  return (
    <div className="relative flex h-dvh flex-col overflow-hidden bg-[#f8fafc] text-slate-900 dark:bg-[#07090f] dark:text-slate-100">
      <AmbientBackdrop />

      <TopBar
        theme={theme}
        onChangeTheme={setTheme}
        hasMessages={hasMessages}
        activeSurface={activeSurface}
        engineStatus={engineStatus}
        activeModelLabel={activeModelLabel}
        conversationsCount={conversations.length}
        studioItemsCount={studioItems.length}
        pendingMemoriesCount={memory.pendingCandidates.length}
        attachmentsCount={attachments.length}
        webSourcesCount={webSources.length}
        isListeningVoice={isListeningVoice}
        isSpeakingTts={isSpeakingTts}
        hasAssistantReply={Boolean(lastAssistantMessage)}
        mediaCapabilities={mediaCapabilities}
        linkedProjectName={continuity.linkedChatProject?.name ?? null}
        onToggleWorkspace={() =>
          setActiveSurface((prev) => (prev === 'workspace' ? 'chat' : 'workspace'))
        }
        onStartNewChat={() => {
          startNewChat();
          setActiveSurface('chat');
        }}
        onOpenConversations={() => setIsConversationsOpen(true)}
        onOpenSettings={openSettingsSection}
        onOpenDeveloperCenter={() => setActiveSurface('developer')}
        onAttachFileViaComposer={handleAttachFileViaComposer}
        onAttachFileFromHub={handleAttachFileFromHub}
        onToggleVoice={handleToggleVoiceFromHub}
        onToggleSpeakLastReply={handleToggleSpeakLastReply}
        onOpenWebSearch={handleOpenWebSearchFromHub}
      />

      <main className="droe-scroll relative z-10 flex flex-1 flex-col overflow-y-auto overscroll-contain">
        {activeSurface === 'chat' &&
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

        {activeSurface === 'developer' ? (
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-500">
                جارٍ تحميل لوحة المطور...
              </div>
            }
          >
            <DeveloperControlCenter
              client={devClient}
              localSnapshot={{
                theme,
                conversationsCount: conversations.length,
                projects: continuity.projects,
                linkedProjectName: continuity.linkedChatProject?.name ?? null,
                memories: memory.memories,
                pendingMemories: memory.pendingCandidates,
                studioItems,
              }}
              onCloseToChat={() => setActiveSurface('chat')}
              onOpenBackupTab={() => {
                setActiveSurface('chat');
                openSettingsSection('backup');
              }}
              onRefreshEngineHealth={() =>
                refreshEngineHealth({ forceSyncSelection: true })
              }
            />
          </Suspense>
        ) : activeSurface === 'workspace' ? (
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-500">
                جارٍ تحميل مساحة العمل...
              </div>
            }
          >
            <WorkspaceView
              projects={continuity.projects}
              activeProject={continuity.activeProject}
              hasCompletedWelcome={continuity.hasCompletedWelcome}
              storageError={continuity.storageError}
              noticeMessage={continuity.noticeMessage}
              onClearNotice={continuity.clearNotice}
              onCompleteWelcome={continuity.completeWelcome}
              onBackToChat={() => setActiveSurface('chat')}
              onCreateProject={continuity.createProject}
              onOpenProject={continuity.openProject}
              onCloseProject={continuity.closeProject}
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
        ) : hasMessages ? (
          <ConversationView messages={messages} isGenerating={isGenerating} />
        ) : (
          <WelcomeView />
        )}
      </main>

      {activeSurface === 'chat' && (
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
          linkedProject={continuity.linkedChatProject}
          onLinkProject={continuity.linkProjectToChat}
          onReviewProjectProposals={(projectId) => {
            continuity.openProject(projectId);
            setActiveSurface('workspace');
          }}
          attachments={attachments}
          onAttachFile={handleAttachFile}
          onRemoveAttachment={handleRemoveAttachment}
          webSources={webSources}
          onSearchWeb={handleSearchWeb}
          onRemoveWebSource={handleRemoveWebSource}
          pendingMemoriesCount={memory.pendingCandidates.length}
          onOpenSettingsTab={(tab) => openSettingsSection(tab)}
          onOpenWorkspace={() => setActiveSurface('workspace')}
          onVoiceStateChange={setIsListeningVoice}
        />
      )}

      {isConversationsOpen && (
        <Suspense fallback={null}>
          <ConversationsDrawer
            isOpen={isConversationsOpen}
            conversations={conversations}
            activeConversationId={activeConversationId}
            onClose={() => setIsConversationsOpen(false)}
            onSelectConversation={(id) => {
              selectConversation(id);
              setActiveSurface('chat');
            }}
            onDeleteConversation={deleteConversation}
            onStartNewChat={() => {
              startNewChat();
              setActiveSurface('chat');
            }}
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
            onPlanAgentTask={(goal, projectId) =>
              engineAdapter.planAgentTask(goal, projectId)
            }
            onExecuteAgentPlan={handleExecuteAgentPlan}
            onFetchAgentLogs={() => engineAdapter.getAgentLogs()}
            studioItems={studioItems}
            onAddStudioItem={handleAddStudioItem}
            onGenerateStudioDraft={(topic, format, tone) =>
              engineAdapter.generateStudioDraft(topic, format, tone)
            }
            onAdvanceStudioStage={handleAdvanceStudioStage}
            onDeleteStudioItem={handleDeleteStudioItem}
            conversations={conversations}
            onRestoreBackup={handleRestoreBackup}
          />
        </Suspense>
      )}
    </div>
  );
}
