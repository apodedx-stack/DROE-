import { useCallback, useEffect, useMemo, useState } from 'react';
import { APP_CONFIG } from '../config/appConfig';
import {
  addProjectDecision,
  addProjectIssue,
  addProjectReference,
  addProjectTask,
  addVerifiedAchievement,
  approveContinuityProposal,
  archiveContinuityProject,
  completeTaskAsVerifiedAchievement,
  createContinuityProject,
  rejectContinuityProposal,
  removeProjectReference,
  resolveProjectIssue,
  restoreContinuityProject,
  reviseProjectDecision,
  stageContinuityProposal,
  supersedeProjectDecision,
  updateContinuityProjectMetadata,
  updateProjectTaskStatus,
  type CreateProjectInput,
  type StageProposalInput,
  type UpdateProjectMetadataInput,
} from '../core/continuity/continuityService';
import {
  loadActiveContinuityProjectId,
  loadContinuityProjects,
  loadContinuityWelcomeCompleted,
  saveActiveContinuityProjectId,
  saveContinuityProjects,
  saveContinuityWelcomeCompleted,
} from '../storage/continuityStorage';
import type {
  ContinuityProject,
  IssueSeverity,
  ReferenceType,
  TaskPriority,
  TaskStatus,
} from '../types/continuity';

export interface ContinuityActionResult {
  ok: boolean;
  errorMessage?: string;
}

function loadLinkedChatProjectId(projects: ContinuityProject[]): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(
      APP_CONFIG.storageKeys.linkedContinuityProjectId
    );
    if (!raw) return null;
    return projects.some((p) => p.id === raw && p.status !== 'archived') ? raw : null;
  } catch {
    return null;
  }
}

function loadDeveloperProjectId(projects: ContinuityProject[]): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(
      APP_CONFIG.storageKeys.developerContinuityProjectId
    );
    if (raw && projects.some((p) => p.id === raw && p.status !== 'archived')) {
      return raw;
    }
  } catch {
    // Ignore storage restriction gracefully
  }
  const existingDroe = projects.find(
    (p) => p.status !== 'archived' && /\bdroe\b/i.test(p.name)
  );
  return existingDroe?.id ?? null;
}

export function useContinuity() {
  const initialLoad = useMemo(() => loadContinuityProjects(), []);
  const [projects, setProjects] = useState<ContinuityProject[]>(initialLoad.projects);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(() => {
    const storedId = loadActiveContinuityProjectId();
    if (!storedId) return null;
    return initialLoad.projects.some((p) => p.id === storedId) ? storedId : null;
  });
  const [linkedChatProjectId, setLinkedChatProjectId] = useState<string | null>(() =>
    loadLinkedChatProjectId(initialLoad.projects)
  );
  const [developerProjectId, setDeveloperProjectId] = useState<string | null>(() =>
    loadDeveloperProjectId(initialLoad.projects)
  );
  const [hasCompletedWelcome, setHasCompletedWelcome] = useState<boolean>(() =>
    loadContinuityWelcomeCompleted()
  );
  const [storageError, setStorageError] = useState<string | null>(initialLoad.errorMessage);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);

  useEffect(() => {
    saveActiveContinuityProjectId(activeProjectId);
  }, [activeProjectId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      if (linkedChatProjectId) {
        window.localStorage.setItem(
          APP_CONFIG.storageKeys.linkedContinuityProjectId,
          linkedChatProjectId
        );
      } else {
        window.localStorage.removeItem(APP_CONFIG.storageKeys.linkedContinuityProjectId);
      }
    } catch {
      // Ignore private-mode storage limitations cleanly
    }
  }, [linkedChatProjectId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      if (developerProjectId) {
        window.localStorage.setItem(
          APP_CONFIG.storageKeys.developerContinuityProjectId,
          developerProjectId
        );
      } else {
        window.localStorage.removeItem(
          APP_CONFIG.storageKeys.developerContinuityProjectId
        );
      }
    } catch {
      // Ignore private-mode storage limitations cleanly
    }
  }, [developerProjectId]);

  const activeProject = useMemo(
    () => projects.find((project) => project.id === activeProjectId) ?? null,
    [projects, activeProjectId]
  );

  const linkedChatProject = useMemo(
    () => projects.find((project) => project.id === linkedChatProjectId) ?? null,
    [projects, linkedChatProjectId]
  );

  const developerProject = useMemo(
    () =>
      projects.find(
        (project) => project.id === developerProjectId && project.status !== 'archived'
      ) ?? null,
    [projects, developerProjectId]
  );

  const ensureDeveloperProject = useCallback((): ContinuityProject | null => {
    const existing = projects.find(
      (p) =>
        p.status !== 'archived' &&
        (p.id === developerProjectId || /\bdroe\b/i.test(p.name))
    );
    if (existing) {
      if (existing.id !== developerProjectId) {
        setDeveloperProjectId(existing.id);
      }
      return existing;
    }

    try {
      const created = createContinuityProject({
        name: 'تطوير DROE',
        mainGoal:
          'تطوير DROE كمساعد شخصي للمطور قابل للتوسع لاحقاً إلى تطبيق Android أصلي مستقل مع الحفاظ على محرك Gemini وقابلية استبداله.',
        lastDocumentedStage:
          'تفعيل شخصية دروي، ربط محرك Gemini عبر الخادم السحابي، وتأسيس مساحة المطور المستقلة.',
        nextStep: 'مراجعة ميزات مساحة المطور ثم التخطيط للمرحلة التالية.',
      });
      const nextProjects = [created, ...projects];
      const saved = saveContinuityProjects(nextProjects);
      if (!saved.ok) {
        setStorageError(saved.errorMessage);
        return null;
      }
      setStorageError(null);
      setProjects(nextProjects);
      setDeveloperProjectId(created.id);
      return created;
    } catch {
      return null;
    }
  }, [projects, developerProjectId]);

  const linkProjectToDeveloper = useCallback((projectId: string | null) => {
    setDeveloperProjectId(projectId);
  }, []);

  const mutateProject = useCallback(
    (
      projectId: string,
      updater: (project: ContinuityProject) => ContinuityProject,
      successNotice?: string
    ): ContinuityActionResult => {
      try {
        const target = projects.find((p) => p.id === projectId);
        if (!target) {
          return { ok: false, errorMessage: 'المشروع غير موجود.' };
        }
        const updated = updater(target);
        const nextProjects = projects.map((p) => (p.id === projectId ? updated : p));
        // Persist BEFORE committing React state to prevent desynchronization on storage failure
        const saved = saveContinuityProjects(nextProjects);
        if (!saved.ok) {
          setStorageError(saved.errorMessage);
          return {
            ok: false,
            errorMessage: saved.errorMessage ?? 'تعذر حفظ التعديل في التخزين المحلي.',
          };
        }
        setStorageError(null);
        setProjects(nextProjects);
        if (successNotice) {
          setNoticeMessage(successNotice);
        }
        return { ok: true };
      } catch (error) {
        const message =
          error instanceof Error && error.message.trim()
            ? error.message
            : 'تعذر تنفيذ التعديل المطلوب.';
        return { ok: false, errorMessage: message };
      }
    },
    [projects]
  );

  const createProject = useCallback(
    (input: CreateProjectInput): ContinuityActionResult & { projectId?: string } => {
      try {
        const created = createContinuityProject(input);
        const nextProjects = [created, ...projects];
        const saved = saveContinuityProjects(nextProjects);
        if (!saved.ok) {
          setStorageError(saved.errorMessage);
          return {
            ok: false,
            errorMessage: saved.errorMessage ?? 'تعذر حفظ المشروع محلياً.',
          };
        }
        setStorageError(null);
        setProjects(nextProjects);
        setActiveProjectId(created.id);
        setNoticeMessage(`تم إنشاء مشروع "${created.name}" وحفظه محلياً.`);
        return { ok: true, projectId: created.id };
      } catch (error) {
        const message =
          error instanceof Error && error.message.trim()
            ? error.message
            : 'تعذر إنشاء المشروع.';
        return { ok: false, errorMessage: message };
      }
    },
    [projects]
  );

  const replaceAllProjects = useCallback(
    (importedProjects: ContinuityProject[]): ContinuityActionResult => {
      const saved = saveContinuityProjects(importedProjects);
      if (!saved.ok) {
        setStorageError(saved.errorMessage);
        return {
          ok: false,
          errorMessage: saved.errorMessage ?? 'تعذر حفظ المشاريع المستوردة.',
        };
      }
      setStorageError(null);
      setProjects(importedProjects);
      setActiveProjectId(null);
      setLinkedChatProjectId((prev) =>
        prev && importedProjects.some((p) => p.id === prev) ? prev : null
      );
      return { ok: true };
    },
    []
  );

  const openProject = useCallback((projectId: string) => {
    setActiveProjectId(projectId);
    setNoticeMessage(null);
  }, []);

  const closeProject = useCallback(() => {
    setActiveProjectId(null);
    setNoticeMessage(null);
  }, []);

  const linkProjectToChat = useCallback((projectId: string | null) => {
    setLinkedChatProjectId(projectId);
  }, []);

  const updateProjectMetadata = useCallback(
    (projectId: string, patch: UpdateProjectMetadataInput) =>
      mutateProject(
        projectId,
        (project) => updateContinuityProjectMetadata(project, patch),
        'تم حفظ تحديثات بيانات المشروع.'
      ),
    [mutateProject]
  );

  const archiveProject = useCallback(
    (projectId: string) => {
      const result = mutateProject(
        projectId,
        (project) => archiveContinuityProject(project),
        'تمت أرشفة المشروع مع الاحتفاظ بجميع بياناته.'
      );
      if (result.ok && linkedChatProjectId === projectId) {
        setLinkedChatProjectId(null);
      }
      return result;
    },
    [mutateProject, linkedChatProjectId]
  );

  const restoreProject = useCallback(
    (projectId: string) =>
      mutateProject(
        projectId,
        (project) => restoreContinuityProject(project),
        'تمت استعادة المشروع إلى المشاريع النشطة.'
      ),
    [mutateProject]
  );

  const addDecision = useCallback(
    (projectId: string, input: { title: string; rationale: string }) =>
      mutateProject(
        projectId,
        (project) => addProjectDecision(project, input),
        'تم توثيق القرار في سجل المشروع.'
      ),
    [mutateProject]
  );

  const reviseDecision = useCallback(
    (
      projectId: string,
      decisionId: string,
      input: { title: string; rationale: string; reason?: string }
    ) =>
      mutateProject(
        projectId,
        (project) => reviseProjectDecision(project, decisionId, input),
        'تم تعديل القرار مع حفظ نسخته السابقة في السجل.'
      ),
    [mutateProject]
  );

  const supersedeDecision = useCallback(
    (projectId: string, decisionId: string, reason: string) =>
      mutateProject(
        projectId,
        (project) => supersedeProjectDecision(project, decisionId, reason),
        'تم إيقاف العمل بالقرار مع حفظه في التاريخ.'
      ),
    [mutateProject]
  );

  const addIssue = useCallback(
    (
      projectId: string,
      input: { title: string; details?: string; severity?: IssueSeverity }
    ) =>
      mutateProject(
        projectId,
        (project) => addProjectIssue(project, input),
        'تمت إضافة المشكلة المفتوحة.'
      ),
    [mutateProject]
  );

  const resolveIssue = useCallback(
    (projectId: string, issueId: string, resolutionNote: string) =>
      mutateProject(
        projectId,
        (project) => resolveProjectIssue(project, issueId, resolutionNote),
        'تم توثيق حل المشكلة.'
      ),
    [mutateProject]
  );

  const addTask = useCallback(
    (
      projectId: string,
      input: { title: string; notes?: string; priority?: TaskPriority }
    ) =>
      mutateProject(
        projectId,
        (project) => addProjectTask(project, input),
        'تمت إضافة المهمة القادمة.'
      ),
    [mutateProject]
  );

  const setTaskStatus = useCallback(
    (projectId: string, taskId: string, status: TaskStatus) =>
      mutateProject(projectId, (project) =>
        updateProjectTaskStatus(project, taskId, status)
      ),
    [mutateProject]
  );

  const completeTaskWithEvidence = useCallback(
    (
      projectId: string,
      taskId: string,
      input: { evidence: string; confirmedByUser: boolean }
    ) =>
      mutateProject(
        projectId,
        (project) => completeTaskAsVerifiedAchievement(project, taskId, input),
        'تم تأكيد الإنجاز ونقله إلى الإنجازات التي تم التحقق منها.'
      ),
    [mutateProject]
  );

  const addAchievement = useCallback(
    (
      projectId: string,
      input: { title: string; evidence: string; confirmedByUser: boolean }
    ) =>
      mutateProject(
        projectId,
        (project) => addVerifiedAchievement(project, input),
        'تم توثيق الإنجاز المحقق.'
      ),
    [mutateProject]
  );

  const addReference = useCallback(
    (
      projectId: string,
      input: { label: string; type: ReferenceType; target: string; note?: string }
    ) =>
      mutateProject(
        projectId,
        (project) => addProjectReference(project, input),
        'تمت إضافة المرجع إلى المشروع.'
      ),
    [mutateProject]
  );

  const removeReference = useCallback(
    (projectId: string, referenceId: string) =>
      mutateProject(
        projectId,
        (project) => removeProjectReference(project, referenceId),
        'تمت إزالة المرجع مع تسجيل ذلك في السجل الزمني.'
      ),
    [mutateProject]
  );

  const stageProposal = useCallback(
    (projectId: string, input: StageProposalInput) =>
      mutateProject(
        projectId,
        (project) => stageContinuityProposal(project, input),
        'تم وضع التحديث المقترح بانتظار موافقتك دون تعديل ملف المشروع بعد.'
      ),
    [mutateProject]
  );

  const stageProposalsBatch = useCallback(
    (projectId: string, inputs: StageProposalInput[]): ContinuityActionResult => {
      if (inputs.length === 0) return { ok: true };
      return mutateProject(projectId, (project) => {
        let updated = project;
        for (const item of inputs) {
          updated = stageContinuityProposal(updated, item);
        }
        return updated;
      });
    },
    [mutateProject]
  );

  const approveProposal = useCallback(
    (projectId: string, proposalId: string) =>
      mutateProject(
        projectId,
        (project) => approveContinuityProposal(project, proposalId),
        'تم اعتماد التحديث المقترح وتطبيقه على ملف المشروع.'
      ),
    [mutateProject]
  );

  const rejectProposal = useCallback(
    (projectId: string, proposalId: string) =>
      mutateProject(
        projectId,
        (project) => rejectContinuityProposal(project, proposalId),
        'تم رفض التحديث المقترح ولم يُعتمد في ملف المشروع.'
      ),
    [mutateProject]
  );

  const applyAgentActionsToProject = useCallback(
    (
      projectId: string,
      actions: {
        tasks?: Array<{ title: string; notes?: string; priority?: TaskPriority }>;
        references?: Array<{
          label: string;
          type: ReferenceType;
          target: string;
          note?: string;
        }>;
      }
    ) =>
      mutateProject(
        projectId,
        (project) => {
          let updated = project;
          for (const ref of actions.references ?? []) {
            updated = addProjectReference(updated, ref);
          }
          for (const task of actions.tasks ?? []) {
            updated = addProjectTask(updated, task);
          }
          return updated;
        },
        'تمت إضافة مخرجات وكيل المهام إلى المشروع المرتبط.'
      ),
    [mutateProject]
  );

  const completeWelcome = useCallback(() => {
    setHasCompletedWelcome(true);
    saveContinuityWelcomeCompleted(true);
    setActiveProjectId(null);
  }, []);

  const clearNotice = useCallback(() => setNoticeMessage(null), []);

  return {
    projects,
    activeProject,
    activeProjectId,
    linkedChatProject,
    linkedChatProjectId,
    developerProject,
    developerProjectId,
    ensureDeveloperProject,
    hasCompletedWelcome,
    storageError,
    noticeMessage,
    clearNotice,
    completeWelcome,
    createProject,
    replaceAllProjects,
    openProject,
    closeProject,
    linkProjectToChat,
    linkProjectToDeveloper,
    updateProjectMetadata,
    archiveProject,
    restoreProject,
    addDecision,
    reviseDecision,
    supersedeDecision,
    addIssue,
    resolveIssue,
    addTask,
    setTaskStatus,
    completeTaskWithEvidence,
    addAchievement,
    addReference,
    removeReference,
    stageProposal,
    stageProposalsBatch,
    approveProposal,
    rejectProposal,
    applyAgentActionsToProject,
  };
}
