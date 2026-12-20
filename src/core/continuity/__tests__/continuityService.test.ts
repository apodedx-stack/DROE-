import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addProjectDecision,
  addProjectIssue,
  addProjectReference,
  addProjectTask,
  approveContinuityProposal,
  archiveContinuityProject,
  completeTaskAsVerifiedAchievement,
  createContinuityProject,
  rejectContinuityProposal,
  resolveProjectIssue,
  restoreContinuityProject,
  reviseProjectDecision,
  stageContinuityProposal,
  supersedeProjectDecision,
} from '../continuityService';
import {
  loadActiveContinuityProjectId,
  loadContinuityProjects,
  loadContinuityWelcomeCompleted,
  parseContinuityPayload,
  saveActiveContinuityProjectId,
  saveContinuityProjects,
  saveContinuityWelcomeCompleted,
} from '../../../storage/continuityStorage';
import { APP_CONFIG } from '../../../config/appConfig';

class MemoryStorage implements Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  private readonly store = new Map<string, string>();

  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

test('creates project, saves isolated from conversations, and reloads cleanly', () => {
  const storage = new MemoryStorage();
  storage.setItem(APP_CONFIG.storageKeys.conversations, JSON.stringify([{ id: 'c1', title: 'محادثة قديمة' }]));

  let project = createContinuityProject({
    name: 'نواة DROE',
    description: 'بناء ذاكرة العمل الحية',
    mainGoal: 'استكمال المشاريع دون البدء من الصفر',
    lastDocumentedStage: 'المرحلة الأولى',
    nextStep: 'اختبار مساحة العمل',
  });

  const saveResult = saveContinuityProjects([project], storage);
  assert.equal(saveResult.ok, true);
  saveActiveContinuityProjectId(project.id, storage);

  const loaded = loadContinuityProjects(storage);
  assert.equal(loaded.errorMessage, null);
  assert.equal(loaded.projects.length, 1);
  assert.equal(loaded.projects[0].name, 'نواة DROE');
  assert.equal(loaded.projects[0].mainGoal, 'استكمال المشاريع دون البدء من الصفر');
  assert.equal(loadActiveContinuityProjectId(storage), project.id);

  // Conversations storage remains untouched
  const rawConv = storage.getItem(APP_CONFIG.storageKeys.conversations);
  assert.ok(rawConv?.includes('محادثة قديمة'));

  // Revising a decision preserves prior version instead of silent deletion
  project = addProjectDecision(project, {
    title: 'استخدام التخزين المحلي أولاً',
    rationale: 'عدم توفر قاعدة بيانات خارجية في المرحلة الأولى',
  });
  const decisionId = project.decisions[0].id;
  project = reviseProjectDecision(project, decisionId, {
    title: 'استخدام التخزين المحلي مع التحقق الصارم',
    rationale: 'حماية البيانات ومنع الكتابة الخاطئة',
    reason: 'مراجعة أمان التخزين',
  });

  assert.equal(project.decisions[0].status, 'revised');
  assert.equal(project.decisions[0].revisionHistory.length, 1);
  assert.equal(
    project.decisions[0].revisionHistory[0].previousTitle,
    'استخدام التخزين المحلي أولاً'
  );
});

test('pending proposals never mutate live state unless approved, and rejection discards cleanly', () => {
  let project = createContinuityProject({
    name: 'تطبيق الهاتف',
    mainGoal: 'إطلاق النسخة المستقرة',
    lastDocumentedStage: 'واجهة المحادثة',
    nextStep: 'فحص الشاشات الصغيرة',
  });

  // Stage proposal to change mainGoal
  project = stageContinuityProposal(project, {
    targetSection: 'main_goal',
    proposedTitle: 'هدف غير معتمد يجب ألا يطبق',
  });

  assert.equal(project.pendingProposals.length, 1);
  assert.equal(project.mainGoal, 'إطلاق النسخة المستقرة');

  // Reject proposal -> live state untouched
  const proposalId = project.pendingProposals[0].id;
  project = rejectContinuityProposal(project, proposalId);
  assert.equal(project.pendingProposals.length, 0);
  assert.equal(project.mainGoal, 'إطلاق النسخة المستقرة');

  // Stage and approve next_step update
  project = stageContinuityProposal(project, {
    targetSection: 'next_step',
    proposedTitle: 'تشغيل اختبارات المتصفح',
  });
  project = approveContinuityProposal(project, project.pendingProposals[0].id);
  assert.equal(project.pendingProposals.length, 0);
  assert.equal(project.nextStep, 'تشغيل اختبارات المتصفح');
  assert.ok(project.timeline.some((entry) => entry.kind === 'proposal_approved'));
});

test('enforces explicit confirmation and evidence before verifying achievements and keeps tasks separate', () => {
  let project = createContinuityProject({ name: 'اختبار التحقق' });
  project = addProjectTask(project, {
    title: 'تأمين واجهة الإدخال',
    priority: 'high',
  });

  const taskId = project.upcomingTasks[0].id;
  assert.throws(() =>
    completeTaskAsVerifiedAchievement(project, taskId, {
      evidence: 'اختبار يدوي',
      confirmedByUser: false,
    })
  );
  assert.throws(() =>
    completeTaskAsVerifiedAchievement(project, taskId, {
      evidence: '   ',
      confirmedByUser: true,
    })
  );

  project = completeTaskAsVerifiedAchievement(project, taskId, {
    evidence: 'نجح فحص Playwright وtsc بدون أخطاء',
    confirmedByUser: true,
  });

  assert.equal(project.upcomingTasks.length, 0);
  assert.equal(project.verifiedAchievements.length, 1);
  assert.equal(
    project.verifiedAchievements[0].evidence,
    'نجح فحص Playwright وtsc بدون أخطاء'
  );
});

test('handles issues, superseding decisions, safe references, archiving, and corrupt storage gracefully', () => {
  let project = createContinuityProject({ name: 'إدارة الجلسات' });
  project = addProjectIssue(project, {
    title: 'تأخر التمرير على الهاتف',
    severity: 'high',
  });
  project = resolveProjectIssue(
    project,
    project.openIssues[0].id,
    'إضافة overscroll-contain'
  );
  assert.equal(project.openIssues[0].status, 'resolved');

  project = addProjectDecision(project, {
    title: 'قرار مؤقت',
    rationale: 'للاختبار',
  });
  assert.throws(() =>
    supersedeProjectDecision(project, project.decisions[0].id, '')
  );
  project = supersedeProjectDecision(
    project,
    project.decisions[0].id,
    'تم الانتقال إلى حل دائم'
  );
  assert.equal(project.decisions[0].status, 'superseded');

  assert.throws(() =>
    addProjectReference(project, {
      label: 'رابط غير آمن',
      type: 'link',
      target: 'javascript:alert(1)',
    })
  );
  project = addProjectReference(project, {
    label: 'التوثيق',
    type: 'link',
    target: 'https://example.com/docs',
  });
  assert.equal(project.references.length, 1);

  project = archiveContinuityProject(project);
  assert.equal(project.status, 'archived');
  project = restoreContinuityProject(project);
  assert.equal(project.status, 'active');

  const corrupt = parseContinuityPayload('{bad json');
  assert.equal(corrupt.projects.length, 0);
  assert.ok(corrupt.errorMessage);
});

test('stores welcome completion state under an independent key without affecting projects or conversations', () => {
  const storage = new MemoryStorage();
  const existingProject = createContinuityProject({ name: 'مشروع سابق' });
  saveContinuityProjects([existingProject], storage);
  storage.setItem(APP_CONFIG.storageKeys.conversations, JSON.stringify([{ id: 'conv-1' }]));
  storage.setItem(APP_CONFIG.storageKeys.theme, 'dark');

  assert.equal(loadContinuityWelcomeCompleted(storage), false);

  saveContinuityWelcomeCompleted(true, storage);
  assert.equal(loadContinuityWelcomeCompleted(storage), true);
  assert.equal(
    storage.getItem(APP_CONFIG.storageKeys.continuityWelcomeCompleted),
    '1'
  );

  // Existing projects, conversations, and theme remain completely intact
  const loaded = loadContinuityProjects(storage);
  assert.equal(loaded.projects.length, 1);
  assert.equal(loaded.projects[0].name, 'مشروع سابق');
  assert.ok(storage.getItem(APP_CONFIG.storageKeys.conversations)?.includes('conv-1'));
  assert.equal(storage.getItem(APP_CONFIG.storageKeys.theme), 'dark');
});

test('extractContinuityProposalsFromTurn stages candidate updates without auto-mutating project', async () => {
  const { extractContinuityProposalsFromTurn } = await import('../continuityAnalyzer');
  const project = createContinuityProject({
    name: 'تطوير محرك DROE',
    mainGoal: 'بناء مساعد مستقل',
    nextStep: 'تجهيز الواجهة',
  });

  const proposals = extractContinuityProposalsFromTurn({
    project,
    userPrompt: 'الخطوة القادمة: اختبار استخراج ملفات PDF',
    assistantReply:
      'قرار: اعتماد unpdf لاستخراج مستندات PDF في الذاكرة.\nمشكلة: يجب التحقق من حجم الملفات الكبيرة.',
  });

  assert.equal(proposals.length, 3);
  assert.equal(proposals[0].targetSection, 'next_step');
  assert.equal(proposals[1].targetSection, 'add_decision');
  assert.equal(proposals[2].targetSection, 'add_issue');
  // Original project remains unmutated until explicit approval
  assert.equal(project.decisions.length, 0);
  assert.equal(project.openIssues.length, 0);
  assert.equal(project.nextStep, 'تجهيز الواجهة');
});

