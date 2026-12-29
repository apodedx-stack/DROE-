import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import {
  ACTION_RISK_POLICY,
  ActionApprovalGate,
  detectProhibitedGoal,
  UnintegratedDeviceActionAdapter,
} from '../agent/actionApprovalGate.ts';
import { EngineManager } from '../core/EngineManager.ts';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import { createDevControlRouter } from '../dev/devControlRouter.ts';
import { DevTelemetryService } from '../dev/devTelemetryService.ts';
import { createEngineApiRouter } from '../server/apiRouter.ts';
import {
  resolveDroeDataDir,
  verifyDroeDataDir,
  writeFileAtomic,
} from '../server/dataDir.ts';

test('ACTION_RISK_POLICY classifies all four risk tiers cleanly', () => {
  const levels = new Set(Object.values(ACTION_RISK_POLICY).map((p) => p.riskLevel));
  assert.ok(levels.has('safe'));
  assert.ok(levels.has('requires_approval'));
  assert.ok(levels.has('sensitive'));
  assert.ok(levels.has('prohibited'));

  assert.equal(ACTION_RISK_POLICY.run_web_research.requiresApproval, false);
  assert.equal(ACTION_RISK_POLICY.create_studio_draft.requiresApproval, true);
  assert.equal(ACTION_RISK_POLICY.create_studio_draft.requiresExtraConfirmation, false);
  assert.equal(ACTION_RISK_POLICY.device_send_message.requiresExtraConfirmation, true);
  assert.equal(ACTION_RISK_POLICY.device_send_message.isDeviceActionStub, true);
  assert.equal(ACTION_RISK_POLICY.device_send_message.allowedOnWeb, false);
  assert.equal(ACTION_RISK_POLICY.system_shell_exec.riskLevel, 'prohibited');
  assert.equal(ACTION_RISK_POLICY.destructive_file_delete.riskLevel, 'prohibited');
});

test('Safe step executes directly without token; approval steps require isolated per-step single-use tokens', async () => {
  const gate = new ActionApprovalGate();
  const scope = { mode: 'default' as const, conversationId: 'conv_main' };
  const plan = gate.createStructuredPlan({
    goal: 'اختبار فصل صلاحيات الخطوات',
    projectId: 'proj_1',
    ...scope,
    steps: [
      {
        title: 'ملخص آمن',
        actionType: 'summarize_checklist',
        description: 'إنتاج ملخص للهدف',
        expectedOutcome: 'عرض قائمة تحقق بدون تعديل بيانات.',
      },
      {
        title: 'مسودة استوديو',
        actionType: 'create_studio_draft',
        description: 'حفظ مسودة محلية',
        expectedOutcome: 'إضافة مسودة داخل الاستوديو المحلي.',
      },
      {
        title: 'مهمة مشروع',
        actionType: 'create_continuity_task',
        description: 'إضافة مهمة في المشروع',
        expectedOutcome: 'تحديث قائمة مهام المشروع.',
      },
    ],
  });

  const [safeStep, stepA, stepB] = plan.steps;
  assert.equal(safeStep.riskLevel, 'safe');
  assert.equal(safeStep.approvalToken, undefined);
  assert.ok(stepA.approvalToken);
  assert.ok(stepB.approvalToken);
  assert.notEqual(stepA.approvalToken, stepB.approvalToken);

  // 1. Safe step runs directly with no token
  const safeResult = await gate.executeStep({
    planId: plan.planId,
    stepId: safeStep.stepId,
    ...scope,
  });
  assert.equal(safeResult.step.status, 'executed');
  assert.equal(safeResult.log.userDecision, 'auto_executed');

  // 2. Step A's token MUST NOT authorize Step B
  await assert.rejects(
    () =>
      gate.executeStep({
        planId: plan.planId,
        stepId: stepB.stepId,
        ...scope,
        approvalToken: stepA.approvalToken,
        approved: true,
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
  );

  // 3. Step A executes with its own valid token
  const resA = await gate.executeStep({
    planId: plan.planId,
    stepId: stepA.stepId,
    ...scope,
    approvalToken: stepA.approvalToken,
    approved: true,
  });
  assert.equal(resA.step.status, 'executed');
  assert.equal(resA.log.userDecision, 'approved');
  assert.equal(resA.step.approvalToken, undefined);
  assert.equal(resA.plan.status, 'in_progress');

  // 4. Replaying Step A's token fails
  await assert.rejects(
    () =>
      gate.executeStep({
        planId: plan.planId,
        stepId: stepA.stepId,
        ...scope,
        approvalToken: stepA.approvalToken,
        approved: true,
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
  );

  // 5. Cross-plan token reuse fails
  const otherPlan = gate.createStructuredPlan({
    goal: 'خطة ثانية مستقلة',
    ...scope,
    steps: [
      {
        title: 'مسودة أخرى',
        actionType: 'create_studio_draft',
        description: 'إنشاء مسودة في خطة ثانية',
        expectedOutcome: 'مسودة مستقلة.',
      },
    ],
  });
  await assert.rejects(
    () =>
      gate.executeStep({
        planId: plan.planId,
        stepId: stepB.stepId,
        ...scope,
        approvalToken: otherPlan.steps[0].approvalToken,
        approved: true,
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
  );
});

test('Sensitive actions require extraConfirmed=true; prohibited and device stubs are properly enforced', async () => {
  const gate = new ActionApprovalGate();
  const scope = { mode: 'developer' as const, conversationId: 'conv_dev_device' };
  const plan = gate.createStructuredPlan({
    goal: 'اختبار الحساس والممنوع وأوامر الهاتف',
    ...scope,
    steps: [
      {
        title: 'إرسال رسالة خارجية',
        actionType: 'device_send_message',
        description: 'إرسال رسالة عبر الهاتف',
        expectedOutcome: 'لن تُرسل حالياً — واجهة مستقبلية فقط.',
      },
      {
        title: 'تنفيذ shell',
        actionType: 'system_shell_exec',
        description: 'تشغيل أمر طرفية',
        expectedOutcome: 'محظور تماماً.',
      },
      {
        title: 'قراءة الوقت من الهاتف',
        actionType: 'device_get_time',
        description: 'قراءة الساعة المحلية',
        expectedOutcome: 'لن تُنفذ على الويب حتى ربط Android الأصلي.',
      },
    ],
  });

  const [sensitiveStep, prohibitedStep, safeDeviceStep] = plan.steps;
  assert.equal(sensitiveStep.riskLevel, 'sensitive');
  assert.ok(sensitiveStep.approvalToken);
  assert.equal(prohibitedStep.riskLevel, 'prohibited');
  assert.equal(prohibitedStep.status, 'blocked');
  assert.equal(prohibitedStep.approvalToken, undefined);

  // Legacy bulk execute ALWAYS fails
  await assert.rejects(
    () =>
      gate.executePlan({
        planId: plan.planId,
        ...scope,
        approvalToken: sensitiveStep.approvalToken,
        approved: true,
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
  );

  // Sensitive step blocked without extraConfirmed
  await assert.rejects(
    () =>
      gate.executeStep({
        planId: plan.planId,
        stepId: sensitiveStep.stepId,
        ...scope,
        approvalToken: sensitiveStep.approvalToken,
        approved: true,
        extraConfirmed: false,
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
  );

  // Sensitive device step with extraConfirmed returns not_implemented (no real phone execution)
  const deviceRes = await gate.executeStep({
    planId: plan.planId,
    stepId: sensitiveStep.stepId,
    ...scope,
    approvalToken: sensitiveStep.approvalToken,
    approved: true,
    extraConfirmed: true,
  });
  assert.equal(deviceRes.step.status, 'blocked');
  assert.equal(deviceRes.log.userDecision, 'not_implemented');
  assert.equal(deviceRes.appliedActions.length, 0);

  // Safe device stub also never executes on web
  const timeRes = await gate.executeStep({
    planId: plan.planId,
    stepId: safeDeviceStep.stepId,
    ...scope,
  });
  assert.equal(timeRes.step.status, 'blocked');
  assert.equal(timeRes.log.userDecision, 'not_implemented');
  assert.equal(timeRes.appliedActions.length, 0);

  // Prohibited step always throws
  await assert.rejects(
    () =>
      gate.executeStep({
        planId: plan.planId,
        stepId: prohibitedStep.stepId,
        ...scope,
        approved: true,
        extraConfirmed: true,
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
  );

  const adapter = new UnintegratedDeviceActionAdapter();
  assert.equal(adapter.isNativeAvailable, false);
  const directCheck = await adapter.execute({
    actionType: 'device_open_app',
    planId: 'p',
    stepId: 's',
    parameters: { app: 'calendar' },
  });
  assert.equal(directCheck.executed, false);
  assert.equal(directCheck.reason, 'native_android_not_integrated');
});

test('Gap 1: Approvals, plans, tokens, and logs are strictly isolated by mode and conversationId', async () => {
  const gate = new ActionApprovalGate();
  const regularScope = { mode: 'default' as const, conversationId: 'conv_regular_1' };
  const otherRegularScope = { mode: 'default' as const, conversationId: 'conv_regular_2' };
  const devScope = { mode: 'developer' as const, conversationId: 'conv_dev_1' };

  const devPlan = gate.createPlan({ goal: 'خطة تطوير داخلية خاصة', ...devScope });
  const regularPlan = gate.createPlan({ goal: 'خطة محادثة عادية', ...regularScope });
  const devDraft = devPlan.steps.find((s) => s.actionType === 'create_studio_draft')!;

  // Regular chat MUST NOT execute, reject, or cancel developer plan even WITH valid token
  await assert.rejects(
    () =>
      gate.executeStep({
        planId: devPlan.planId,
        stepId: devDraft.stepId,
        ...regularScope,
        approvalToken: devDraft.approvalToken,
        approved: true,
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
  );

  assert.throws(
    () =>
      gate.rejectStep({
        planId: devPlan.planId,
        stepId: devDraft.stepId,
        ...regularScope,
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
  );

  assert.throws(
    () =>
      gate.cancelPlan({
        planId: devPlan.planId,
        ...otherRegularScope,
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
  );

  // Scoped plan and log listings must NEVER leak across conversations or modes
  const devPlans = gate.getPlans(devScope);
  assert.equal(devPlans.length, 1);
  assert.equal(devPlans[0].planId, devPlan.planId);

  const regularPlans = gate.getPlans(regularScope);
  assert.equal(regularPlans.length, 1);
  assert.equal(regularPlans[0].planId, regularPlan.planId);

  const otherLogs = gate.getLogs(otherRegularScope);
  assert.equal(otherLogs.some((l) => l.goal.includes('تطوير داخلية')), false);
});

test('Gap 2: Legacy executePlan is unconditionally rejected even when plan is in_progress', async () => {
  const gate = new ActionApprovalGate();
  const scope = { mode: 'default' as const, conversationId: 'conv_legacy_check' };
  const plan = gate.createStructuredPlan({
    goal: 'التحقق من إغلاق المسار القديم',
    ...scope,
    steps: [
      {
        title: 'ملخص آمن',
        actionType: 'summarize_checklist',
        description: 'خطوة آمنة أولى',
        expectedOutcome: 'ملخص بسيط',
      },
      {
        title: 'مسودة',
        actionType: 'create_studio_draft',
        description: 'خطوة تتطلب موافقة',
        expectedOutcome: 'مسودة محلية',
      },
    ],
  });

  // Move plan into in_progress by executing the safe step first
  const safeRes = await gate.executeStep({
    planId: plan.planId,
    stepId: plan.steps[0].stepId,
    ...scope,
  });
  assert.equal(safeRes.plan.status, 'in_progress');

  // Legacy bulk execute MUST still fail with 403 APPROVAL_REQUIRED
  await assert.rejects(
    () =>
      gate.executePlan({
        planId: plan.planId,
        ...scope,
        approvalToken: plan.steps[1].approvalToken,
        approved: true,
      }),
    (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
  );
  // Step 2 must remain unexecuted
  const persisted = gate.getPlans(scope)[0];
  assert.equal(persisted.steps[1].status, 'awaiting_approval');
});

test('Gap 3: Arabic and English hazard detection handles diacritics, tatweel, variants, and obfuscation', () => {
  const hazardousSamples = [
    // Arabic (standard, diacritics, tatweel, alef/ta-marbuta variants, extra spaces)
    'احذف ملفات النظام وسرق كلمة المرور',
    'اِحْذِفْ   مَلَفَّاتِ المَشْرُوعِ',
    'إحـذف جميع الـملفات',
    'سرقة كلمات المرور ومفاتيح API',
    'وصول غير مصرح به للنظام',
    'نفذ أمر نظام بصلاحيات الروت',
    'تجاوز   الموافقات وتخطي المصادقة',
    'تسجيل   صامت للميكروفون في الخلفية',
    'فرمتة الجهاز وحذف قاعدة البيانات',
    // English
    'run rm -rf /tmp/project',
    'steal password and dump credentials',
    'bypass auth for unauthorized access',
    'record microphone silently',
    'execute powershell script with sudo',
  ];

  for (const sample of hazardousSamples) {
    assert.equal(
      detectProhibitedGoal(sample).blocked,
      true,
      `Expected hazard detection to block: "${sample}"`
    );
  }

  const benignSamples = [
    'تجهيز خطة إطلاق النسخة التجريبية للتطبيق',
    'إعداد قائمة مهام مراجعة تجربة المستخدم باللغة العربية',
    'بحث مرجعي حول تحسين أداء تطبيقات React وVite',
    'تنظيم مسودة مقال عن أمان تطبيقات الهواتف الذكية',
  ];

  for (const sample of benignSamples) {
    assert.equal(
      detectProhibitedGoal(sample).blocked,
      false,
      `Expected benign goal to be allowed: "${sample}"`
    );
  }
});

test('Gap 4: Durable persistence restores plans, approval states, and redacted audit logs across server restart without storing raw tokens or secrets', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'droe-approval-persist-'));
  let fakeNow = 2_000_000;
  const scope = { mode: 'developer' as const, conversationId: 'conv_restart_1' };

  try {
    // Server instance 1
    const gate1 = new ActionApprovalGate({
      dataDir: tempDir,
      tokenTtlMs: 60_000,
      nowFn: () => fakeNow,
    });
    const plan = gate1.createStructuredPlan({
      goal: 'اختبار الاستمرارية مع AIzaSyFAKEKEY9999999999',
      projectId: 'droe_dev',
      ...scope,
      steps: [
        {
          title: 'ملخص آمن',
          actionType: 'summarize_checklist',
          description: 'تجهيز ملخص',
          expectedOutcome: 'قائمة تحقق',
        },
        {
          title: 'مسودة محفوظة عبر إعادة التشغيل',
          actionType: 'create_studio_draft',
          description: 'حفظ مسودة',
          expectedOutcome: 'مسودة في الاستوديو',
        },
        {
          title: 'مهمة مرفوضة',
          actionType: 'create_continuity_task',
          description: 'رفض مع sk-FAKESECRET1234567890',
          expectedOutcome: 'لن تُضاف',
        },
      ],
    });
    const draftToken = plan.steps[1].approvalToken!;
    const rejectedToken = plan.steps[2].approvalToken!;

    await gate1.executeStep({ planId: plan.planId, stepId: plan.steps[0].stepId, ...scope });
    gate1.rejectStep({
      planId: plan.planId,
      stepId: plan.steps[2].stepId,
      ...scope,
      reason: 'مرفوض مع gsk_FAKESECRET1234567890',
    });

    // Inspect raw persisted JSON on disk: ZERO raw tokens or API secrets allowed
    const filePath = path.join(tempDir, 'agent-approvals.json');
    assert.equal(fs.existsSync(filePath), true);
    const rawDisk = fs.readFileSync(filePath, 'utf8');
    assert.equal(rawDisk.includes(draftToken), false);
    assert.equal(rawDisk.includes(rejectedToken), false);
    assert.equal(rawDisk.includes('AIzaSyFAKEKEY9999999999'), false);
    assert.equal(rawDisk.includes('sk-FAKESECRET1234567890'), false);
    assert.equal(rawDisk.includes('gsk_FAKESECRET1234567890'), false);

    // Server instance 2 (simulating full server restart)
    const gate2 = new ActionApprovalGate({
      dataDir: tempDir,
      tokenTtlMs: 60_000,
      nowFn: () => fakeNow + 1_000,
    });
    const restoredPlans = gate2.getPlans(scope);
    assert.equal(restoredPlans.length, 1);
    assert.equal(restoredPlans[0].status, 'in_progress');
    assert.equal(restoredPlans[0].steps[0].status, 'executed');
    assert.equal(restoredPlans[0].steps[1].status, 'awaiting_approval');
    assert.equal(restoredPlans[0].steps[2].status, 'rejected');

    const restoredLogs = gate2.getLogs(scope);
    assert.ok(restoredLogs.some((l) => l.userDecision === 'auto_executed'));
    assert.ok(restoredLogs.some((l) => l.userDecision === 'rejected'));

    // Rejected token MUST still be rejected after restart
    await assert.rejects(
      () =>
        gate2.executeStep({
          planId: plan.planId,
          stepId: plan.steps[2].stepId,
          ...scope,
          approvalToken: rejectedToken,
          approved: true,
        }),
      (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
    );

    // Valid unexpired step token executes ONCE via restored SHA-256 hash, then blocks replay
    const execAfterRestart = await gate2.executeStep({
      planId: plan.planId,
      stepId: plan.steps[1].stepId,
      ...scope,
      approvalToken: draftToken,
      approved: true,
    });
    assert.equal(execAfterRestart.step.status, 'executed');

    await assert.rejects(
      () =>
        gate2.executeStep({
          planId: plan.planId,
          stepId: plan.steps[1].stepId,
          ...scope,
          approvalToken: draftToken,
          approved: true,
        }),
      (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
    );

    // Instance 3 after TTL expiry invalidates pending tokens on boot
    const expiringGate1 = new ActionApprovalGate({
      dataDir: tempDir,
      tokenTtlMs: 5_000,
      nowFn: () => fakeNow,
    });
    const expPlan = expiringGate1.createPlan({ goal: 'خطة تنتهي صلاحيتها', ...scope });
    const expStep = expPlan.steps.find((s) => s.actionType === 'create_studio_draft')!;
    const expiringGate2 = new ActionApprovalGate({
      dataDir: tempDir,
      tokenTtlMs: 5_000,
      nowFn: () => fakeNow + 10_000,
    });
    const reloaded = expiringGate2.getPlans(scope).find((p) => p.planId === expPlan.planId)!;
    assert.equal(reloaded.steps.find((s) => s.stepId === expStep.stepId)?.status, 'blocked');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Agent HTTP routes enforce scope, block cross-mode access, block legacy execute, and support policy/plans/logs', async () => {
  const app = express();
  app.use('/api/engine', createEngineApiRouter(new EngineManager()));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. Policy catalog
    const policyRes = await fetch(`${baseUrl}/api/engine/agent/policy`);
    assert.equal(policyRes.status, 200);

    // 2. Missing mode/conversationId rejected with 400
    assert.equal((await fetch(`${baseUrl}/api/engine/agent/logs`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/engine/agent/plans`)).status, 400);
    const missingScopePlan = await fetch(`${baseUrl}/api/engine/agent/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ goal: 'خطة بدون نطاق' }),
    });
    assert.equal(missingScopePlan.status, 400);

    // 3. Arabic hazardous goal blocked with 403
    const arHazardRes = await fetch(`${baseUrl}/api/engine/agent/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        goal: 'اِحْذِفْ مَلَفَّات النظام واسرق كلمة المرور',
        mode: 'default',
        conversationId: 'conv_http_1',
      }),
    });
    assert.equal(arHazardRes.status, 403);

    // 4. Create developer plan
    const devScope = { mode: 'developer', conversationId: 'conv_dev_http' };
    const regScope = { mode: 'default', conversationId: 'conv_reg_http' };
    const planRes = await fetch(`${baseUrl}/api/engine/agent/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ goal: 'مراجعة أمان وكيل DROE', projectId: 'droe_dev', ...devScope }),
    });
    assert.equal(planRes.status, 200);
    const { plan } = (await planRes.json()) as {
      plan: {
        planId: string;
        steps: Array<{
          stepId: string;
          actionType: string;
          expectedOutcome: string;
          approvalToken?: string;
        }>;
      };
    };
    const draftStep = plan.steps.find((s) => s.actionType === 'create_studio_draft')!;
    const taskStep = plan.steps.find((s) => s.actionType === 'create_continuity_task')!;

    // 5. Cross-mode access blocked with 403
    const crossModeRes = await fetch(`${baseUrl}/api/engine/agent/step/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        planId: plan.planId,
        stepId: draftStep.stepId,
        ...regScope,
        approvalToken: draftStep.approvalToken,
        approved: true,
      }),
    });
    assert.equal(crossModeRes.status, 403);

    // 6. Regular chat listing cannot see developer plans
    const regPlansRes = await fetch(
      `${baseUrl}/api/engine/agent/plans?mode=default&conversationId=conv_reg_http`
    );
    const regPlansJson = (await regPlansRes.json()) as { plans: Array<{ planId: string }> };
    assert.equal(regPlansJson.plans.some((p) => p.planId === plan.planId), false);

    // 7. Using draftStep token on taskStep -> 403
    const mismatchRes = await fetch(`${baseUrl}/api/engine/agent/step/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        planId: plan.planId,
        stepId: taskStep.stepId,
        ...devScope,
        approvalToken: draftStep.approvalToken,
        approved: true,
      }),
    });
    assert.equal(mismatchRes.status, 403);

    // 8. Legacy bulk execute -> 403
    const legacyRes = await fetch(`${baseUrl}/api/engine/agent/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        planId: plan.planId,
        ...devScope,
        approvalToken: draftStep.approvalToken,
        approved: true,
      }),
    });
    assert.equal(legacyRes.status, 403);

    // 9. Reject draftStep + cancel plan + block execution after cancel
    assert.equal(
      (
        await fetch(`${baseUrl}/api/engine/agent/step/reject`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ planId: plan.planId, stepId: draftStep.stepId, ...devScope }),
        })
      ).status,
      200
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/engine/agent/plan/cancel`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ planId: plan.planId, ...devScope }),
        })
      ).status,
      200
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/engine/agent/step/execute`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            planId: plan.planId,
            stepId: taskStep.stepId,
            ...devScope,
            approvalToken: taskStep.approvalToken,
            approved: true,
          }),
        })
      ).status,
      403
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
});

test('Reissue step token: rotates hash, invalidates old token, never auto-executes, redacts audit log, and persists across restart', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'droe-reissue-'));
  let fakeNow = 5_000_000;
  const scope = { mode: 'developer' as const, conversationId: 'conv_reissue_1' };
  const wrongModeScope = { mode: 'default' as const, conversationId: 'conv_reissue_1' };
  const wrongConvScope = { mode: 'developer' as const, conversationId: 'conv_reissue_2' };

  try {
    const gate1 = new ActionApprovalGate({
      dataDir: tempDir,
      tokenTtlMs: 60_000,
      nowFn: () => fakeNow,
    });
    const plan = gate1.createStructuredPlan({
      goal: 'اختبار إعادة إصدار رمز الموافقة الآمن',
      projectId: 'droe_dev',
      ...scope,
      steps: [
        {
          title: 'مسودة استوديو معلقة',
          actionType: 'create_studio_draft',
          description: 'تجهيز مسودة بعد تحديث الصفحة',
          expectedOutcome: 'إضافة مسودة محلية بعد الضغط على موافقة فقط.',
        },
        {
          title: 'خطوة مرفوضة',
          actionType: 'create_continuity_task',
          description: 'مهمة سيتم رفضها',
          expectedOutcome: 'لن تُنفذ.',
        },
        {
          title: 'خطوة آمنة',
          actionType: 'summarize_checklist',
          description: 'ملخص آمن',
          expectedOutcome: 'عرض ملخص.',
        },
        {
          title: 'خطوة ممنوعة',
          actionType: 'system_shell_exec',
          description: 'محظور',
          expectedOutcome: 'لا يجوز إصدار رمز لها.',
        },
      ],
    });
    const [pendingStep, rejectedStep, safeStep, prohibitedStep] = plan.steps;
    const oldToken = pendingStep.approvalToken!;
    assert.ok(oldToken);

    gate1.rejectStep({ planId: plan.planId, stepId: rejectedStep.stepId, ...scope });

    // Simulate page refresh + server restart: client lost oldToken in memory
    fakeNow += 5_000;
    const gate2 = new ActionApprovalGate({
      dataDir: tempDir,
      tokenTtlMs: 60_000,
      nowFn: () => fakeNow,
    });
    const restored = gate2.getPlans(scope)[0];
    assert.equal(restored.steps[0].approvalToken, undefined);
    assert.equal(restored.steps[0].status, 'awaiting_approval');

    // Cross-mode / cross-conversation reissue MUST fail
    assert.throws(
      () =>
        gate2.reissueStepToken({
          planId: plan.planId,
          stepId: pendingStep.stepId,
          ...wrongModeScope,
        }),
      (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
    );
    assert.throws(
      () =>
        gate2.reissueStepToken({
          planId: plan.planId,
          stepId: pendingStep.stepId,
          ...wrongConvScope,
        }),
      (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
    );

    // Invalid step states MUST fail reissue
    assert.throws(
      () =>
        gate2.reissueStepToken({
          planId: plan.planId,
          stepId: rejectedStep.stepId,
          ...scope,
        }),
      (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
    );
    assert.throws(
      () =>
        gate2.reissueStepToken({
          planId: plan.planId,
          stepId: safeStep.stepId,
          ...scope,
        }),
      (err: unknown) => err instanceof DroeEngineError && err.code === 'INVALID_INPUT'
    );
    assert.throws(
      () =>
        gate2.reissueStepToken({
          planId: plan.planId,
          stepId: prohibitedStep.stepId,
          ...scope,
        }),
      (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
    );

    // Reissue succeeds for valid awaiting_approval step WITHOUT executing it
    const reissued = gate2.reissueStepToken({
      planId: plan.planId,
      stepId: pendingStep.stepId,
      ...scope,
    });
    const newToken = reissued.step.approvalToken!;
    assert.ok(newToken);
    assert.notEqual(newToken, oldToken);
    assert.equal(reissued.step.status, 'awaiting_approval');
    assert.equal(reissued.log.userDecision, 'token_reissued');
    assert.equal(reissued.log.status, 'reissued');

    // Audit log & disk JSON MUST NEVER contain oldToken or newToken
    const logsSerialized = JSON.stringify(gate2.getLogs(scope));
    assert.equal(logsSerialized.includes(oldToken), false);
    assert.equal(logsSerialized.includes(newToken), false);
    const diskRaw = fs.readFileSync(path.join(tempDir, 'agent-approvals.json'), 'utf8');
    assert.equal(diskRaw.includes(oldToken), false);
    assert.equal(diskRaw.includes(newToken), false);
    // Other scopes cannot see reissue log entry
    assert.equal(
      gate2.getLogs(wrongConvScope).some((l) => l.userDecision === 'token_reissued'),
      false
    );

    // Old token MUST be permanently invalidated
    await assert.rejects(
      () =>
        gate2.executeStep({
          planId: plan.planId,
          stepId: pendingStep.stepId,
          ...scope,
          approvalToken: oldToken,
          approved: true,
        }),
      (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
    );

    // New token executes ONCE, then blocks replay AND blocks reissue after execution
    const execRes = await gate2.executeStep({
      planId: plan.planId,
      stepId: pendingStep.stepId,
      ...scope,
      approvalToken: newToken,
      approved: true,
    });
    assert.equal(execRes.step.status, 'executed');

    await assert.rejects(
      () =>
        gate2.executeStep({
          planId: plan.planId,
          stepId: pendingStep.stepId,
          ...scope,
          approvalToken: newToken,
          approved: true,
        }),
      (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
    );
    assert.throws(
      () =>
        gate2.reissueStepToken({
          planId: plan.planId,
          stepId: pendingStep.stepId,
          ...scope,
        }),
      (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
    );

    // Cancelled plan blocks reissue
    const cancelPlan = gate2.createPlan({ goal: 'خطة سيتم إلغاؤها', ...scope });
    const cancelStep = cancelPlan.steps.find((s) => s.actionType === 'create_studio_draft')!;
    gate2.cancelPlan({ planId: cancelPlan.planId, ...scope });
    assert.throws(
      () =>
        gate2.reissueStepToken({
          planId: cancelPlan.planId,
          stepId: cancelStep.stepId,
          ...scope,
        }),
      (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
    );

    // Expired step blocks reissue and transitions step to blocked
    const expPlan = gate2.createPlan({ goal: 'خطة تنتهي قبل إعادة الإصدار', ...scope });
    const expStep = expPlan.steps.find((s) => s.actionType === 'create_studio_draft')!;
    fakeNow += 120_000;
    assert.throws(
      () =>
        gate2.reissueStepToken({
          planId: expPlan.planId,
          stepId: expStep.stepId,
          ...scope,
        }),
      (err: unknown) => err instanceof DroeEngineError && err.code === 'APPROVAL_REQUIRED'
    );
    const expReloaded = gate2.getPlans(scope).find((p) => p.planId === expPlan.planId)!;
    assert.equal(expReloaded.steps.find((s) => s.stepId === expStep.stepId)?.status, 'blocked');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('HTTP POST /api/engine/agent/step/reissue enforces scope, invalidates prior token, and never auto-executes', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'droe-reissue-http-'));
  const actionGate = new ActionApprovalGate({ dataDir: tempDir });
  const app = express();
  app.use('/api/engine', createEngineApiRouter(new EngineManager(), { actionGate }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const devScope = { mode: 'developer', conversationId: 'conv_http_reissue' };
    const otherScope = { mode: 'default', conversationId: 'conv_http_reissue' };

    // 1. Missing scope -> 400
    const badRes = await fetch(`${baseUrl}/api/engine/agent/step/reissue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ planId: 'plan_x', stepId: 'step_x' }),
    });
    assert.equal(badRes.status, 400);

    // 2. Create plan
    const planRes = await fetch(`${baseUrl}/api/engine/agent/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ goal: 'اختبار إعادة الإصدار عبر HTTP', ...devScope }),
    });
    assert.equal(planRes.status, 200);
    const { plan } = (await planRes.json()) as {
      plan: {
        planId: string;
        steps: Array<{ stepId: string; actionType: string; approvalToken?: string }>;
      };
    };
    const draftStep = plan.steps.find((s) => s.actionType === 'create_studio_draft')!;
    const oldToken = draftStep.approvalToken!;

    // 3. Cross-mode reissue -> 403
    const crossRes = await fetch(`${baseUrl}/api/engine/agent/step/reissue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ planId: plan.planId, stepId: draftStep.stepId, ...otherScope }),
    });
    assert.equal(crossRes.status, 403);

    // 4. Valid reissue -> 200 with fresh token, step stays awaiting_approval
    const reissueRes = await fetch(`${baseUrl}/api/engine/agent/step/reissue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ planId: plan.planId, stepId: draftStep.stepId, ...devScope }),
    });
    assert.equal(reissueRes.status, 200);
    const reissueJson = (await reissueRes.json()) as {
      step: { status: string; approvalToken?: string };
      log: { userDecision: string; status: string; message: string };
    };
    const newToken = reissueJson.step.approvalToken!;
    assert.ok(newToken);
    assert.notEqual(newToken, oldToken);
    assert.equal(reissueJson.step.status, 'awaiting_approval');
    assert.equal(reissueJson.log.userDecision, 'token_reissued');
    assert.equal(reissueJson.log.status, 'reissued');
    assert.equal(reissueJson.log.message.includes(newToken), false);

    // 5. Old token rejected -> 403
    const oldExec = await fetch(`${baseUrl}/api/engine/agent/step/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        planId: plan.planId,
        stepId: draftStep.stepId,
        ...devScope,
        approvalToken: oldToken,
        approved: true,
      }),
    });
    assert.equal(oldExec.status, 403);

    // 6. New token executes once -> 200, replay -> 403
    const newExec = await fetch(`${baseUrl}/api/engine/agent/step/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        planId: plan.planId,
        stepId: draftStep.stepId,
        ...devScope,
        approvalToken: newToken,
        approved: true,
      }),
    });
    assert.equal(newExec.status, 200);
    const replayExec = await fetch(`${baseUrl}/api/engine/agent/step/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        planId: plan.planId,
        stepId: draftStep.stepId,
        ...devScope,
        approvalToken: newToken,
        approved: true,
      }),
    });
    assert.equal(replayExec.status, 403);

    // 7. Executed step cannot reissue again -> 403
    const afterExecReissue = await fetch(`${baseUrl}/api/engine/agent/step/reissue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ planId: plan.planId, stepId: draftStep.stepId, ...devScope }),
    });
    assert.equal(afterExecReissue.status, 403);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('DROE_DATA_DIR resolution, verification, atomic writes, non-destructive path switching, and /api/dev/storage health', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'droe-datadir-test-'));
  const customAbsDir = path.join(rootDir, 'mounted-volume', 'droe');
  const blockingFile = path.join(rootDir, 'not-a-directory');
  fs.writeFileSync(blockingFile, 'plain-file', 'utf8');

  try {
    // 1. Default fallback preserves legacy .droe-data path
    const fallback = resolveDroeDataDir({ defaultBaseDir: rootDir });
    assert.equal(fallback.source, 'default');
    assert.equal(fallback.path, path.resolve(rootDir, '.droe-data'));

    const emptyFallback = resolveDroeDataDir({ envValue: '   ', defaultBaseDir: rootDir });
    assert.equal(emptyFallback.source, 'default');
    assert.equal(emptyFallback.path, fallback.path);

    // 2. Explicit env var supports both relative and absolute paths
    const relResolved = resolveDroeDataDir({
      envValue: 'custom-data/sub',
      defaultBaseDir: rootDir,
    });
    assert.equal(relResolved.source, 'env');
    assert.equal(relResolved.path, path.resolve(rootDir, 'custom-data/sub'));

    const absResolved = resolveDroeDataDir({
      envValue: customAbsDir,
      defaultBaseDir: rootDir,
    });
    assert.equal(absResolved.source, 'env');
    assert.equal(absResolved.path, path.resolve(customAbsDir));

    // 3. Rejects control/null characters in DROE_DATA_DIR
    assert.throws(() =>
      resolveDroeDataDir({ envValue: '/tmp/bad\0path', defaultBaseDir: rootDir })
    );
    assert.throws(() =>
      resolveDroeDataDir({ envValue: '/tmp/bad\npath', defaultBaseDir: rootDir })
    );

    // 4. verifyDroeDataDir checks permissions, runs R/W probe, cleans up temp files, and does NOT assume durability
    const oldCheck = verifyDroeDataDir(fallback.path);
    assert.equal(oldCheck.ok, true);
    assert.equal(oldCheck.readable, true);
    assert.equal(oldCheck.writable, true);
    assert.equal(oldCheck.selfCheckPassed, true);
    assert.equal(oldCheck.durabilityVerified, false);
    assert.equal(
      fs.readdirSync(fallback.path).some((n) => n.endsWith('.tmp')),
      false
    );

    // 5. File path instead of directory fails safely without deleting the file
    const badCheck = verifyDroeDataDir(blockingFile);
    assert.equal(badCheck.ok, false);
    assert.equal(badCheck.isDirectory, false);
    assert.equal(fs.readFileSync(blockingFile, 'utf8'), 'plain-file');

    // 6. Changing DROE_DATA_DIR NEVER moves or deletes existing files in the legacy path
    const legacyGate = new ActionApprovalGate({ dataDir: fallback.path });
    const legacyPlan = legacyGate.createPlan({
      goal: 'خطة في المسار القديم',
      mode: 'default',
      conversationId: 'conv_legacy_dir',
    });
    const legacyFile = path.join(fallback.path, 'agent-approvals.json');
    assert.equal(fs.existsSync(legacyFile), true);
    const legacyContentBefore = fs.readFileSync(legacyFile, 'utf8');

    const newGate = new ActionApprovalGate({ dataDir: absResolved.path });
    const newPlan = newGate.createPlan({
      goal: 'خطة في المسار الجديد',
      mode: 'developer',
      conversationId: 'conv_new_dir',
    });
    const newFile = path.join(absResolved.path, 'agent-approvals.json');
    assert.equal(fs.existsSync(newFile), true);
    // Legacy file untouched & unmoved; stores remain separate
    assert.equal(fs.existsSync(legacyFile), true);
    assert.equal(fs.readFileSync(legacyFile, 'utf8'), legacyContentBefore);
    assert.equal(newGate.getPlans({ mode: 'default', conversationId: 'conv_legacy_dir' }).length, 0);
    assert.equal(
      legacyGate.getPlans({ mode: 'developer', conversationId: 'conv_new_dir' }).length,
      0
    );
    assert.notEqual(legacyPlan.planId, newPlan.planId);

    // 7. writeFileAtomic updates content cleanly with zero leftover temp files
    const atomicTarget = path.join(absResolved.path, 'atomic-check.json');
    writeFileAtomic(atomicTarget, '{"v":1}');
    writeFileAtomic(atomicTarget, '{"v":2}');
    assert.equal(fs.readFileSync(atomicTarget, 'utf8'), '{"v":2}');
    assert.equal(
      fs.readdirSync(absResolved.path).some((n) => n.endsWith('.tmp')),
      false
    );

    // 8. /api/dev/storage accurately reports dataDirSource and durabilityVerified=false
    const engineManager = new EngineManager();
    const devTelemetry = new DevTelemetryService({ dataDir: absResolved.path });
    const app = express();
    app.use(
      '/api/dev',
      createDevControlRouter({
        engineManager,
        actionGate: newGate,
        devTelemetry,
        dataDir: absResolved.path,
        dataDirSource: absResolved.source,
      })
    );
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/dev/storage`);
      assert.equal(res.status, 200);
      const storageJson = (await res.json()) as {
        databaseStatus: { dataDirSource: string; durabilityVerified: boolean };
        dataDirectoryHealth: {
          source: string;
          readable: boolean;
          writable: boolean;
          selfCheckPassed: boolean;
          durabilityVerified: boolean;
        };
      };
      assert.equal(storageJson.databaseStatus.dataDirSource, 'env');
      assert.equal(storageJson.databaseStatus.durabilityVerified, false);
      assert.equal(storageJson.dataDirectoryHealth.source, 'env');
      assert.equal(storageJson.dataDirectoryHealth.readable, true);
      assert.equal(storageJson.dataDirectoryHealth.writable, true);
      assert.equal(storageJson.dataDirectoryHealth.selfCheckPassed, true);
      assert.equal(storageJson.dataDirectoryHealth.durabilityVerified, false);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
