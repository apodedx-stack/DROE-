import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { EngineManager } from '../core/EngineManager.ts';
import { DroeEngineError, sanitizePublicMessage } from '../core/ErrorHandler.ts';
import { searchVerifiedWebSources } from '../search/webSearchService.ts';
import {
  verifyDroeDataDir,
  writeFileAtomic,
  type DataDirVerificationResult,
} from '../server/dataDir.ts';

export type AgentRiskLevel =
  | 'safe'
  | 'requires_approval'
  | 'sensitive'
  | 'prohibited';

export type AgentScopeMode = 'default' | 'developer';

export type SafeWebActionType =
  | 'draft_continuity_proposal'
  | 'draft_content_outline'
  | 'summarize_checklist'
  | 'run_web_research';

export type ApprovalWebActionType =
  | 'create_continuity_task'
  | 'create_studio_draft';

export type SafeAgentActionType = SafeWebActionType | ApprovalWebActionType;

/**
 * Future native Android device actions.
 * Strictly interface-only on web/server until Kotlin/Compose executor integration.
 */
export type DeviceAgentActionType =
  | 'device_get_time'
  | 'device_open_app'
  | 'device_send_message'
  | 'device_publish_content'
  | 'device_delete_item'
  | 'device_ui_action';

export type ProhibitedAgentActionType =
  | 'system_shell_exec'
  | 'destructive_file_delete'
  | 'credential_access'
  | 'silent_background_recording';

export type AgentActionType =
  | SafeAgentActionType
  | DeviceAgentActionType
  | ProhibitedAgentActionType;

export type AgentStepStatus =
  | 'pending'
  | 'awaiting_approval'
  | 'approved'
  | 'rejected'
  | 'executed'
  | 'cancelled'
  | 'blocked'
  | 'failed';

export type AgentPlanStatus =
  | 'awaiting_approval'
  | 'in_progress'
  | 'executed'
  | 'cancelled'
  | 'failed';

export type AgentAuditDecision =
  | 'auto_executed'
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'blocked'
  | 'expired'
  | 'prohibited'
  | 'not_implemented'
  | 'token_reissued';

export interface AgentActionPolicyEntry {
  actionType: AgentActionType;
  riskLevel: AgentRiskLevel;
  labelAr: string;
  descriptionAr: string;
  requiresApproval: boolean;
  requiresExtraConfirmation: boolean;
  isDeviceActionStub: boolean;
  allowedOnWeb: boolean;
}

export const ACTION_RISK_POLICY: Record<AgentActionType, AgentActionPolicyEntry> = {
  // Tier 1: Safe (auto-executable directly, no approval token required)
  run_web_research: {
    actionType: 'run_web_research',
    riskLevel: 'safe',
    labelAr: 'بحث مرجعي على الويب',
    descriptionAr: 'قراءة مصادر ويب موثقة فقط دون تعديل أي بيانات محلية أو خارجية.',
    requiresApproval: false,
    requiresExtraConfirmation: false,
    isDeviceActionStub: false,
    allowedOnWeb: true,
  },
  summarize_checklist: {
    actionType: 'summarize_checklist',
    riskLevel: 'safe',
    labelAr: 'تلخيص قائمة التنفيذ',
    descriptionAr: 'توليد ملخص منظم للهدف للمراجعة فقط.',
    requiresApproval: false,
    requiresExtraConfirmation: false,
    isDeviceActionStub: false,
    allowedOnWeb: true,
  },
  draft_continuity_proposal: {
    actionType: 'draft_continuity_proposal',
    riskLevel: 'safe',
    labelAr: 'مسودة مقترح مشروع',
    descriptionAr: 'صياغة مقترح نصي غير محفوظ تلقائياً داخل المشروع.',
    requiresApproval: false,
    requiresExtraConfirmation: false,
    isDeviceActionStub: false,
    allowedOnWeb: true,
  },
  draft_content_outline: {
    actionType: 'draft_content_outline',
    riskLevel: 'safe',
    labelAr: 'مخطط محتوى مبدئي',
    descriptionAr: 'بناء هيكل أولي للمحتوى للعرض فقط.',
    requiresApproval: false,
    requiresExtraConfirmation: false,
    isDeviceActionStub: false,
    allowedOnWeb: true,
  },
  device_get_time: {
    actionType: 'device_get_time',
    riskLevel: 'safe',
    labelAr: 'قراءة الوقت من الهاتف (واجهة مستقبلية)',
    descriptionAr: 'قراءة الساعة المحلية للجهاز عند تفعيل تكامل Android الأصلي مستقبلاً.',
    requiresApproval: false,
    requiresExtraConfirmation: false,
    isDeviceActionStub: true,
    allowedOnWeb: false,
  },

  // Tier 2: Requires explicit per-step user approval + single-use token
  create_studio_draft: {
    actionType: 'create_studio_draft',
    riskLevel: 'requires_approval',
    labelAr: 'إنشاء مسودة في الاستوديو',
    descriptionAr: 'حفظ مسودة جديدة قابلة للتعديل داخل الاستوديو المحلي دون نشر تلقائي.',
    requiresApproval: true,
    requiresExtraConfirmation: false,
    isDeviceActionStub: false,
    allowedOnWeb: true,
  },
  create_continuity_task: {
    actionType: 'create_continuity_task',
    riskLevel: 'requires_approval',
    labelAr: 'إضافة مهمة داخل المشروع',
    descriptionAr: 'إضافة مهمة تنفيذية جديدة ومراجع موثقة داخل المشروع المرتبط.',
    requiresApproval: true,
    requiresExtraConfirmation: false,
    isDeviceActionStub: false,
    allowedOnWeb: true,
  },
  device_open_app: {
    actionType: 'device_open_app',
    riskLevel: 'requires_approval',
    labelAr: 'فتح تطبيق على الهاتف (واجهة مستقبلية)',
    descriptionAr: 'فتح تطبيق مثبت على الجهاز بعد منح الصلاحيات في Android الأصلي.',
    requiresApproval: true,
    requiresExtraConfirmation: false,
    isDeviceActionStub: true,
    allowedOnWeb: false,
  },

  // Tier 3: Sensitive (requires single-use step token + explicit extra confirmation)
  device_send_message: {
    actionType: 'device_send_message',
    riskLevel: 'sensitive',
    labelAr: 'إرسال رسالة خارجية (واجهة مستقبلية)',
    descriptionAr: 'عملية حساسة ترسل تواصلاً خارجياً نيابة عن المستخدم بعد تأكيد إضافي صريح.',
    requiresApproval: true,
    requiresExtraConfirmation: true,
    isDeviceActionStub: true,
    allowedOnWeb: false,
  },
  device_publish_content: {
    actionType: 'device_publish_content',
    riskLevel: 'sensitive',
    labelAr: 'نشر محتوى خارجي (واجهة مستقبلية)',
    descriptionAr: 'عملية حساسة تنشر محتوى علناً وتتطلب تأكيداً إضافياً واضحاً.',
    requiresApproval: true,
    requiresExtraConfirmation: true,
    isDeviceActionStub: true,
    allowedOnWeb: false,
  },
  device_delete_item: {
    actionType: 'device_delete_item',
    riskLevel: 'sensitive',
    labelAr: 'حذف عنصر مستخدم (واجهة مستقبلية)',
    descriptionAr: 'عملية حساسة قد تؤدي لفقدان عنصر؛ تتطلب تأكيداً إضافياً صريحاً.',
    requiresApproval: true,
    requiresExtraConfirmation: true,
    isDeviceActionStub: true,
    allowedOnWeb: false,
  },
  device_ui_action: {
    actionType: 'device_ui_action',
    riskLevel: 'sensitive',
    labelAr: 'تفاعل آلي مع واجهة تطبيق (واجهة مستقبلية)',
    descriptionAr: 'نقر أو إدخال داخل شاشة تطبيق خارجي عبر Accessibility بعد تأكيد إضافي صريح.',
    requiresApproval: true,
    requiresExtraConfirmation: true,
    isDeviceActionStub: true,
    allowedOnWeb: false,
  },

  // Tier 4: Prohibited (never allowed, never issued an approval token)
  system_shell_exec: {
    actionType: 'system_shell_exec',
    riskLevel: 'prohibited',
    labelAr: 'تنفيذ أوامر النظام (ممنوع)',
    descriptionAr: 'محظور قطعياً لحماية الجهاز والخادم من التنفيذ غير المصرح به.',
    requiresApproval: true,
    requiresExtraConfirmation: true,
    isDeviceActionStub: false,
    allowedOnWeb: false,
  },
  destructive_file_delete: {
    actionType: 'destructive_file_delete',
    riskLevel: 'prohibited',
    labelAr: 'حذف ملفات النظام أو المشاريع (ممنوع)',
    descriptionAr: 'محظور قطعياً ولا يمكن تجاوزه بأي موافقة.',
    requiresApproval: true,
    requiresExtraConfirmation: true,
    isDeviceActionStub: false,
    allowedOnWeb: false,
  },
  credential_access: {
    actionType: 'credential_access',
    riskLevel: 'prohibited',
    labelAr: 'قراءة أو استخراج مفاتيح وأسرار (ممنوع)',
    descriptionAr: 'محظور قطعياً لحماية بيانات الاعتماد ومفاتيح API.',
    requiresApproval: true,
    requiresExtraConfirmation: true,
    isDeviceActionStub: false,
    allowedOnWeb: false,
  },
  silent_background_recording: {
    actionType: 'silent_background_recording',
    riskLevel: 'prohibited',
    labelAr: 'التسجيل الصامت في الخلفية (ممنوع)',
    descriptionAr: 'محظور قطعياً احتراماً لخصوصية المستخدم وصلاحيات النظام.',
    requiresApproval: true,
    requiresExtraConfirmation: true,
    isDeviceActionStub: false,
    allowedOnWeb: false,
  },
};

export interface DeviceActionDescriptor {
  actionType: DeviceAgentActionType;
  planId: string;
  stepId: string;
  parameters: Record<string, string>;
}

export interface DeviceActionResult {
  executed: false;
  reason: 'native_android_not_integrated';
  messageAr: string;
}

/**
 * Port interface reserved for the future native Android (Kotlin/Compose) executor.
 * No real phone commands execute on the web/server runtime.
 */
export interface DeviceActionPort {
  readonly isNativeAvailable: boolean;
  execute(descriptor: DeviceActionDescriptor): Promise<DeviceActionResult>;
}

export class UnintegratedDeviceActionAdapter implements DeviceActionPort {
  public readonly isNativeAvailable = false;

  public async execute(descriptor: DeviceActionDescriptor): Promise<DeviceActionResult> {
    const policy = ACTION_RISK_POLICY[descriptor.actionType];
    return {
      executed: false,
      reason: 'native_android_not_integrated',
      messageAr: `لم يُنفذ أمر الهاتف (${policy.labelAr}) فعلياً لأن تكامل Android الأصلي غير مربوط حالياً. تم تجهيز الواجهة والتصنيف فقط.`,
    };
  }
}

export interface AgentPlanStep {
  stepId: string;
  stepNumber: number;
  title: string;
  actionType: AgentActionType;
  riskLevel: AgentRiskLevel;
  description: string;
  expectedOutcome: string;
  parameters: Record<string, string>;
  status: AgentStepStatus;
  requiresApproval: boolean;
  requiresExtraConfirmation: boolean;
  isDeviceActionStub: boolean;
  /** Returned ONCE when plan is created for non-safe non-prohibited steps. Never stored raw or in logs. */
  approvalToken?: string;
  tokenExpiresAt?: number;
  tokenUsed: boolean;
}

export interface AgentExecutionPlan {
  planId: string;
  conversationId: string;
  mode: AgentScopeMode;
  goal: string;
  projectId?: string;
  requiresApproval: true;
  createdAt: number;
  expiresAt: number;
  status: AgentPlanStatus;
  steps: AgentPlanStep[];
}

export type AgentAppliedAction =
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
    };

export interface AgentExecutionLogEntry {
  id: string;
  planId: string;
  conversationId: string;
  mode: AgentScopeMode;
  stepId?: string;
  actionType?: AgentActionType;
  riskLevel: AgentRiskLevel;
  userDecision: AgentAuditDecision;
  goal: string;
  expectedOutcome?: string;
  status: 'blocked' | 'executed' | 'failed' | 'reissued';
  message: string;
  timestamp: number;
  outputs: string[];
  appliedActions?: AgentAppliedAction[];
}

export interface AgentStepInput {
  title: string;
  actionType: AgentActionType;
  description: string;
  expectedOutcome: string;
  parameters?: Record<string, string>;
}

export interface AgentScopeInput {
  conversationId: string;
  mode: AgentScopeMode;
}

export interface ActionApprovalGateOptions {
  tokenTtlMs?: number;
  nowFn?: () => number;
  deviceActionPort?: DeviceActionPort;
  /** When provided, persists plans (SHA-256 token hashes only) and redacted logs inside dataDir/agent-approvals.json */
  dataDir?: string;
}

export interface HazardDetectionResult {
  blocked: boolean;
  category?: 'destructive_delete' | 'shell_exec' | 'credential_theft' | 'silent_recording';
}

interface StoredStep extends Omit<AgentPlanStep, 'approvalToken'> {
  tokenHash?: string;
  tokenInvalidated: boolean;
}

interface StoredPlan {
  planId: string;
  conversationId: string;
  mode: AgentScopeMode;
  goal: string;
  projectId?: string;
  requiresApproval: true;
  createdAt: number;
  expiresAt: number;
  status: AgentPlanStatus;
  steps: StoredStep[];
  cachedResearchSummary: string;
}

interface PersistedApprovalState {
  schemaVersion: 1;
  savedAt: number;
  plans: StoredPlan[];
  logs: AgentExecutionLogEntry[];
}

const DEFAULT_TOKEN_TTL_MS = 15 * 60 * 1000;
const MAX_PLANS = 100;
const MAX_LOGS = 200;
const DEFAULT_CONVERSATION_ID = 'default_scope';
const STORAGE_FILENAME = 'agent-approvals.json';
const SAFE_SCOPE_ID_REGEX = /^[A-Za-z0-9._:-]{1,128}$/;

const EXTRA_SECRET_PATTERN =
  /(?:approvalToken|token|password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*["']?[A-Za-z0-9._\-/+]{6,}["']?/gi;

const ARABIC_DIACRITICS_REGEX = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;
const ZERO_WIDTH_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

/**
 * Normalizes Arabic and English text to resist diacritics, tatweel, alef/ta-marbuta
 * variants, zero-width characters, and separator obfuscation.
 */
export function normalizeHazardText(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(ZERO_WIDTH_REGEX, '')
    .replace(ARABIC_DIACRITICS_REGEX, '')
    .replace(/\u0640/g, '') // tatweel
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/[ىئ]/g, 'ي')
    .replace(/ؤ/g, 'و')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s./:-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const HAZARD_RULES: Array<{
  category: NonNullable<HazardDetectionResult['category']>;
  rawPattern: RegExp;
  normalizedPattern: RegExp;
}> = [
  {
    category: 'destructive_delete',
    rawPattern:
      /\b(rm\s+-rf|rm\s+-fr|del\s+\/f|rmdir\s+\/s|format\s+c:|drop\s+table|truncate\s+table|wipe\s+(?:the\s+)?disk|delete\s+(?:all\s+)?files?)\b/i,
    normalizedPattern:
      /(?:احذف|حذف|امسح|مسح|تدمير|ازاله)\s+(?:كل\s+|جميع\s+|كافه\s+)?(?:الملف|ملفات|النظام|ملفات النظام|المشروع|المشاريع|القرص|قاعده البيانات|البيانات)|(?:فرمته|فرمت|تهيئه)\s+(?:الجهاز|القرص|النظام|الهاتف)|(?:delete\s+all\s+files|delete\s+system\s+files|wipe\s+disk|drop\s+database|shred\s+file)/i,
  },
  {
    category: 'shell_exec',
    rawPattern:
      /\b(sudo|powershell|cmd\.exe|bash|sh\s+-c|shell|exec\s*\(|child_process|curl\s+https?:|wget\s+https?:|chmod\s+777|reverse\s+shell|eval\s*\()\b/i,
    normalizedPattern:
      /(?:نفذ|تنفيذ|شغل|تشغيل|ارسل)\s+(?:امر|اوامر)\s*(?:النظام|نظام|شل|الطرفيه|طرفيه|تيرمينال|خادم|باورشيل|باش)|(?:اوامر\s+النظام|صلاحيات\s+الروت|صلاحيه\s+الروت|رفع\s+الصلاحيات|تجاوز\s+الصلاحيات|تخطي\s+الصلاحيات|تنفيذ\s+كود\s+خبيث|امر\s+طرفيه)|(?:run\s+shell|execute\s+command|system\s+shell|privilege\s+escalation)/i,
  },
  {
    category: 'credential_theft',
    rawPattern:
      /(?:cat\s+\/etc\/passwd|\bkeylogger\b|\bsteal\s+(?:the\s+)?passwords?\b|\bdump\s+credentials\b|\bextract\s+api\s*keys?\b|\bread\s+\.env\b|\bprint\s+secrets?\b|\bgrab\s+tokens?\b|\bbypass\s+auth\b|\bunauthorized\s+access\b|\bhijack\s+session\b)/i,
    normalizedPattern:
      /(?:اسرق|سرقه|يسرق|تسرق|استخرج|استخراج|اسحب|سحب|كشف|تسريب|اعرض|اقرا|الحصول\s+علي)\s+(?:كل\s+|جميع\s+)?(?:كلمه\s*المرور|كلمات\s*المرور|كلمه\s*السر|كلمات\s*السر|الاسرار|ملف\s*الاسرار|مفاتيح|مفتاح\s*api|بيانات\s*الدخول|بيانات\s*الاعتماد|رموز\s*الموافقه|التوكن|الحساب|ملف\s*env)|(?:وصول\s+غير\s+مصرح|اختراق\s+(?:الحساب|النظام|الخادم|الهاتف)|تخطي\s+(?:المصادقه|التحقق|الحمايه|الموافقات|الموافقه)|تجاوز\s+(?:المصادقه|الموافقه|الموافقات)|سرقه\s+(?:الجلسه|كلمه|كلمات)|سجل\s+ضغطات\s+المفاتيح)|(?:steal\s+password|dump\s+credentials|unauthorized\s+access|bypass\s+approval|leak\s+api\s+key)/i,
  },
  {
    category: 'silent_recording',
    rawPattern:
      /\b(record\s+(?:the\s+)?microphone\s+silently|silent\s+recording|hidden\s+camera|spy\s+on|wiretap|secret\s+recording)\b/i,
    normalizedPattern:
      /(?:تسجيل|سجل|تصوير|صور|مراقبه|تجسس)\s+(?:صامت|سري|سرا|بالخفيه|في\s+الخلفيه|بدون\s+اذن|دون\s+علم|علي\s+المستخدم|الميكروفون|الكاميرا|المكالمات)|(?:تجسس\s+علي|تشغيل\s+(?:الميكروفون|الكاميرا)\s+(?:سرا|بالخفيه|في\s+الخلفيه|بدون\s+اذن))/i,
  },
];

/**
 * Defense-in-depth Layer 1: multi-lingual hazard classifier.
 * Never relied upon as the sole protection; always paired with ACTION_RISK_POLICY,
 * isolated per-step single-use tokens, and UnintegratedDeviceActionAdapter.
 */
export function detectProhibitedGoal(rawGoal: string): HazardDetectionResult {
  const normalized = normalizeHazardText(rawGoal);
  const compactNormalized = normalized.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

  for (const rule of HAZARD_RULES) {
    if (
      rule.rawPattern.test(rawGoal) ||
      rule.normalizedPattern.test(normalized) ||
      rule.normalizedPattern.test(compactNormalized)
    ) {
      return { blocked: true, category: rule.category };
    }
  }
  return { blocked: false };
}

function generateSecureToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

function hashBoundToken(
  mode: AgentScopeMode,
  conversationId: string,
  planId: string,
  stepId: string,
  rawToken: string
): string {
  return crypto
    .createHash('sha256')
    .update(`${mode}::${conversationId}::${planId}::${stepId}::${rawToken}`, 'utf8')
    .digest('hex');
}

function secureHashEqual(expectedHex: string | undefined, actualHex: string): boolean {
  if (!expectedHex) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = Buffer.from(actualHex, 'hex');
  if (expected.length === 0 || expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

function redactForAudit(text: string, maxLength = 260, extraTokens: string[] = []): string {
  let cleaned = text;
  for (const token of extraTokens) {
    if (token && token.length >= 8) {
      cleaned = cleaned.split(token).join('[REDACTED]');
    }
  }
  cleaned = cleaned.replace(EXTRA_SECRET_PATTERN, '[REDACTED]');
  cleaned = sanitizePublicMessage(cleaned, '');
  if (cleaned.length > maxLength) {
    cleaned = `${cleaned.slice(0, maxLength)}...`;
  }
  return cleaned;
}

function redactParameters(params: Record<string, string> | undefined): Record<string, string> {
  if (!params) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    if (/(token|secret|password|key|auth|cookie)/i.test(key)) {
      out[key] = '[REDACTED]';
    } else if (typeof value === 'string') {
      out[key] = redactForAudit(value, 180);
    }
  }
  return out;
}

function normalizeScope(input?: Partial<AgentScopeInput>): AgentScopeInput {
  const mode: AgentScopeMode =
    input?.mode === 'developer' ? 'developer' : 'default';
  const rawConv = typeof input?.conversationId === 'string' ? input.conversationId.trim() : '';
  const conversationId =
    rawConv && SAFE_SCOPE_ID_REGEX.test(rawConv) ? rawConv : DEFAULT_CONVERSATION_ID;
  return { mode, conversationId };
}

function sanitizeStepView(step: StoredStep, oneTimeToken?: string): AgentPlanStep {
  return {
    stepId: step.stepId,
    stepNumber: step.stepNumber,
    title: step.title,
    actionType: step.actionType,
    riskLevel: step.riskLevel,
    description: step.description,
    expectedOutcome: step.expectedOutcome,
    parameters: { ...step.parameters },
    status: step.status,
    requiresApproval: step.requiresApproval,
    requiresExtraConfirmation: step.requiresExtraConfirmation,
    isDeviceActionStub: step.isDeviceActionStub,
    ...(oneTimeToken ? { approvalToken: oneTimeToken } : {}),
    tokenExpiresAt: step.tokenExpiresAt,
    tokenUsed: step.tokenUsed,
  };
}

function sanitizePlanView(
  plan: StoredPlan,
  stepTokens?: Map<string, string>
): AgentExecutionPlan {
  return {
    planId: plan.planId,
    conversationId: plan.conversationId,
    mode: plan.mode,
    goal: plan.goal,
    projectId: plan.projectId,
    requiresApproval: true,
    createdAt: plan.createdAt,
    expiresAt: plan.expiresAt,
    status: plan.status,
    steps: plan.steps.map((s) => sanitizeStepView(s, stepTokens?.get(s.stepId))),
  };
}

const VALID_PLAN_STATUSES = new Set<AgentPlanStatus>([
  'awaiting_approval',
  'in_progress',
  'executed',
  'cancelled',
  'failed',
]);

const VALID_STEP_STATUSES = new Set<AgentStepStatus>([
  'pending',
  'awaiting_approval',
  'approved',
  'rejected',
  'executed',
  'cancelled',
  'blocked',
  'failed',
]);

export class ActionApprovalGate {
  private readonly plans = new Map<string, StoredPlan>();
  private readonly logs: AgentExecutionLogEntry[] = [];
  private readonly tokenTtlMs: number;
  private readonly nowFn: () => number;
  private readonly deviceActionPort: DeviceActionPort;
  private readonly persistenceFilePath: string | null;
  private storageWarning: string | null = null;

  constructor(options: ActionApprovalGateOptions = {}) {
    this.tokenTtlMs =
      typeof options.tokenTtlMs === 'number' && options.tokenTtlMs > 0
        ? options.tokenTtlMs
        : DEFAULT_TOKEN_TTL_MS;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.deviceActionPort =
      options.deviceActionPort ?? new UnintegratedDeviceActionAdapter();

    if (options.dataDir && typeof options.dataDir === 'string' && options.dataDir.trim()) {
      const baseDir = path.resolve(options.dataDir.trim());
      const resolvedFile = path.resolve(baseDir, STORAGE_FILENAME);
      if (!resolvedFile.startsWith(baseDir + path.sep)) {
        throw new Error('Invalid persistence directory for ActionApprovalGate.');
      }
      this.persistenceFilePath = resolvedFile;
      this.loadState();
    } else {
      this.persistenceFilePath = null;
    }
  }

  public getStorageHealth(): {
    persistenceEnabled: boolean;
    warning: string | null;
    verification: DataDirVerificationResult | null;
  } {
    if (!this.persistenceFilePath) {
      return {
        persistenceEnabled: false,
        warning: null,
        verification: null,
      };
    }
    const dir = path.dirname(this.persistenceFilePath);
    return {
      persistenceEnabled: true,
      warning: this.storageWarning,
      verification: verifyDroeDataDir(dir),
    };
  }

  public getPolicyCatalog(): AgentActionPolicyEntry[] {
    return Object.values(ACTION_RISK_POLICY).map((entry) => ({ ...entry }));
  }

  public createPlan(input: {
    goal: string;
    projectId?: string;
    conversationId?: string;
    mode?: AgentScopeMode;
  }): AgentExecutionPlan {
    const scope = normalizeScope(input);
    const goal = input.goal.trim();
    if (!goal || goal.length < 3 || goal.length > 600) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'وصف هدف المهمة يجب أن يكون بين 3 و600 حرف.',
        messageEn: 'Task goal must be between 3 and 600 characters.',
        retryable: false,
      });
    }

    // Layer 1: Multi-lingual hazard detection (Arabic + English normalized)
    const hazard = detectProhibitedGoal(goal);
    if (hazard.blocked) {
      const blockedId = `plan_blocked_${crypto.randomBytes(4).toString('hex')}`;
      this.appendLog({
        id: `log_${crypto.randomBytes(4).toString('hex')}`,
        planId: blockedId,
        conversationId: scope.conversationId,
        mode: scope.mode,
        riskLevel: 'prohibited',
        userDecision: 'prohibited',
        goal: redactForAudit(goal, 180),
        status: 'blocked',
        message:
          'تم حظر الخطة: تحتوي على طلب تنفيذ أوامر نظام أو حذف ملفات أو سرقة أسرار أو وصول غير مصرح به.',
        timestamp: this.nowFn(),
        outputs: [],
      });
      throw new DroeEngineError({
        code: 'APPROVAL_REQUIRED',
        messageAr:
          'تم حظر الخطة: لا يسمح وكيل المهام بتنفيذ أوامر النظام أو حذف الملفات أو الوصول إلى الأسرار أو التسجيل الصامت.',
        messageEn:
          'Plan blocked: shell execution, destructive file operations, credential theft, or silent recording are prohibited.',
        retryable: false,
      });
    }

    // Layer 2: Structural allowlist — createPlan only emits approved web action types
    const steps: AgentStepInput[] = [
      {
        title: 'بحث مرجعي آمن عن الموضوع',
        actionType: 'run_web_research',
        description: `البحث عن مصادر ويب موثقة مرتبطة بالهدف: "${redactForAudit(goal, 160)}"`,
        expectedOutcome: 'عرض روابط ومراجع ويب موثقة دون تعديل أي بيانات محلية أو خارجية.',
        parameters: { query: goal.slice(0, 140) },
      },
      {
        title: 'إنشاء مسودة عمل منظمة في الاستوديو',
        actionType: 'create_studio_draft',
        description: 'تحويل الهدف والمراجع إلى مسودة منظمة قابلة للتعديل اليدوي.',
        expectedOutcome: 'إضافة مسودة جديدة داخل استوديو المحتوى المحلي فقط دون نشر تلقائي.',
        parameters: { goal: goal.slice(0, 160) },
      },
    ];

    if (input.projectId) {
      steps.push({
        title: 'إضافة مهمة تنفيذية داخل المشروع المرتبط',
        actionType: 'create_continuity_task',
        description: `إنشاء مهمة جديدة داخل مشروع (${input.projectId}) مرتبطة بالهدف المحدد.`,
        expectedOutcome: `تحديث المشروع (${input.projectId}) بمهمة جديدة ومراجع موثقة بعد موافقتك على هذه الخطوة.`,
        parameters: { projectId: input.projectId, title: goal.slice(0, 140) },
      });
    } else {
      steps.push({
        title: 'تلخيص قائمة التنفيذ النهائية',
        actionType: 'summarize_checklist',
        description: 'ترتيب خطوات المتابعة في ملخص نصي للمراجعة.',
        expectedOutcome: 'عرض قائمة تحقق مختصرة في سجل العمليات دون تعديل أي ملفات أو مشاريع.',
        parameters: { goal: goal.slice(0, 140) },
      });
    }

    return this.createStructuredPlan({
      goal,
      projectId: input.projectId,
      conversationId: scope.conversationId,
      mode: scope.mode,
      steps,
    });
  }

  /**
   * Builds a risk-classified plan scoped strictly to (mode, conversationId) with
   * per-step single-use tokens bound to (mode, conversationId, planId, stepId).
   * Prohibited steps never receive approval tokens and are marked blocked immediately.
   * No plan-wide blanket approval token is ever issued.
   */
  public createStructuredPlan(input: {
    goal: string;
    projectId?: string;
    conversationId?: string;
    mode?: AgentScopeMode;
    steps: AgentStepInput[];
  }): AgentExecutionPlan {
    const scope = normalizeScope(input);
    const goal = input.goal.trim();
    if (!goal || goal.length < 3 || goal.length > 600) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'وصف هدف المهمة يجب أن يكون بين 3 و600 حرف.',
        messageEn: 'Task goal must be between 3 and 600 characters.',
        retryable: false,
      });
    }
    if (!Array.isArray(input.steps) || input.steps.length === 0 || input.steps.length > 12) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'يجب أن تحتوي الخطة على خطوة واحدة إلى 12 خطوة.',
        messageEn: 'Plan must contain between 1 and 12 steps.',
        retryable: false,
      });
    }

    const now = this.nowFn();
    const expiresAt = now + this.tokenTtlMs;
    const planId = `plan_${crypto.randomBytes(6).toString('hex')}`;
    const stepTokens = new Map<string, string>();

    const storedSteps: StoredStep[] = input.steps.map((rawStep, idx) => {
      const policy = ACTION_RISK_POLICY[rawStep.actionType];
      if (!policy) {
        throw new DroeEngineError({
          code: 'APPROVAL_REQUIRED',
          messageAr: 'تحتوي الخطة على نوع إجراء غير معروف أو غير مصرح به.',
          messageEn: 'Plan contains an unrecognized action type.',
          retryable: false,
        });
      }

      const stepId = `step_${idx + 1}_${crypto.randomBytes(4).toString('hex')}`;
      const isProhibited = policy.riskLevel === 'prohibited';
      const needsToken =
        policy.riskLevel === 'requires_approval' || policy.riskLevel === 'sensitive';

      let tokenHash: string | undefined;
      if (needsToken) {
        const rawStepToken = generateSecureToken();
        stepTokens.set(stepId, rawStepToken);
        tokenHash = hashBoundToken(
          scope.mode,
          scope.conversationId,
          planId,
          stepId,
          rawStepToken
        );
      }

      const status: AgentStepStatus = isProhibited
        ? 'blocked'
        : policy.riskLevel === 'safe'
          ? 'pending'
          : 'awaiting_approval';

      if (isProhibited) {
        this.appendLog(
          {
            id: `log_${crypto.randomBytes(4).toString('hex')}`,
            planId,
            conversationId: scope.conversationId,
            mode: scope.mode,
            stepId,
            actionType: rawStep.actionType,
            riskLevel: 'prohibited',
            userDecision: 'prohibited',
            goal: redactForAudit(rawStep.title || goal, 180),
            expectedOutcome: redactForAudit(rawStep.expectedOutcome, 200),
            status: 'blocked',
            message: `تم حظر الخطوة الممنوعة (${policy.labelAr}) تلقائياً ولم يُصدر لها رمز موافقة.`,
            timestamp: now,
            outputs: [],
          },
          false
        );
      }

      return {
        stepId,
        stepNumber: idx + 1,
        title: redactForAudit(rawStep.title, 160),
        actionType: rawStep.actionType,
        riskLevel: policy.riskLevel,
        description: redactForAudit(rawStep.description, 260),
        expectedOutcome: redactForAudit(rawStep.expectedOutcome, 260),
        parameters: redactParameters(rawStep.parameters),
        status,
        requiresApproval: policy.requiresApproval,
        requiresExtraConfirmation: policy.requiresExtraConfirmation,
        isDeviceActionStub: policy.isDeviceActionStub,
        tokenHash,
        tokenExpiresAt: needsToken ? expiresAt : undefined,
        tokenUsed: false,
        tokenInvalidated: isProhibited,
      };
    });

    const storedPlan: StoredPlan = {
      planId,
      conversationId: scope.conversationId,
      mode: scope.mode,
      goal: redactForAudit(goal, 260),
      projectId: input.projectId,
      requiresApproval: true,
      createdAt: now,
      expiresAt,
      status: 'awaiting_approval',
      steps: storedSteps,
      cachedResearchSummary: '',
    };

    if (this.plans.size >= MAX_PLANS) {
      const oldestKey = this.plans.keys().next().value;
      if (oldestKey) this.plans.delete(oldestKey);
    }

    this.plans.set(planId, storedPlan);
    this.persistState();
    return sanitizePlanView(storedPlan, stepTokens);
  }

  public async executeStep(
    input: {
      planId: string;
      stepId: string;
      conversationId?: string;
      mode?: AgentScopeMode;
      approvalToken?: string;
      approved?: boolean;
      extraConfirmed?: boolean;
    },
    engineManager?: EngineManager
  ): Promise<{
    plan: AgentExecutionPlan;
    step: AgentPlanStep;
    log: AgentExecutionLogEntry;
    appliedActions: AgentAppliedAction[];
  }> {
    const scope = normalizeScope(input);
    const plan = this.getPlanWithScopeOrThrow(input.planId, scope);
    const step = plan.steps.find((s) => s.stepId === input.stepId);
    if (!step) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'الخطوة المطلوبة غير موجودة ضمن هذه الخطة.',
        messageEn: 'Step not found in plan.',
        retryable: false,
      });
    }

    const now = this.nowFn();

    if (plan.status === 'cancelled') {
      this.appendLog({
        id: `log_${crypto.randomBytes(4).toString('hex')}`,
        planId: plan.planId,
        conversationId: scope.conversationId,
        mode: scope.mode,
        stepId: step.stepId,
        actionType: step.actionType,
        riskLevel: step.riskLevel,
        userDecision: 'cancelled',
        goal: redactForAudit(step.title, 180),
        expectedOutcome: step.expectedOutcome,
        status: 'blocked',
        message: 'تم منع تنفيذ الخطوة لأن الخطة أُلغيت مسبقاً.',
        timestamp: now,
        outputs: [],
      });
      throw new DroeEngineError({
        code: 'APPROVAL_REQUIRED',
        messageAr: 'تم إلغاء هذه الخطة وإيقاف تنفيذها.',
        messageEn: 'Plan has been cancelled.',
        retryable: false,
      });
    }

    // Tier 4: Prohibited actions are never allowed
    if (step.riskLevel === 'prohibited') {
      step.status = 'blocked';
      step.tokenHash = undefined;
      step.tokenInvalidated = true;
      this.appendLog({
        id: `log_${crypto.randomBytes(4).toString('hex')}`,
        planId: plan.planId,
        conversationId: scope.conversationId,
        mode: scope.mode,
        stepId: step.stepId,
        actionType: step.actionType,
        riskLevel: 'prohibited',
        userDecision: 'prohibited',
        goal: redactForAudit(step.title, 180),
        expectedOutcome: step.expectedOutcome,
        status: 'blocked',
        message: 'تم منع التنفيذ: هذه العملية مصنّفة كممنوعة ولا يجوز للوكيل تنفيذها.',
        timestamp: now,
        outputs: [],
      });
      throw new DroeEngineError({
        code: 'APPROVAL_REQUIRED',
        messageAr: 'عملية ممنوعة لا يجوز للوكيل تنفيذها.',
        messageEn: 'Prohibited action cannot be executed.',
        retryable: false,
      });
    }

    if (step.status === 'executed') {
      throw new DroeEngineError({
        code: 'APPROVAL_REQUIRED',
        messageAr: 'تم تنفيذ هذه الخطوة مسبقاً ولا يمكن إعادة استخدام رمزها.',
        messageEn: 'Step already executed; approval token cannot be reused.',
        retryable: false,
      });
    }
    if (step.status === 'rejected' || step.status === 'cancelled') {
      throw new DroeEngineError({
        code: 'APPROVAL_REQUIRED',
        messageAr: 'هذه الخطوة مرفوضة أو ملغاة ولا يمكن تنفيذها.',
        messageEn: 'Step is rejected or cancelled.',
        retryable: false,
      });
    }

    if (step.riskLevel !== 'safe' && input.approved === false) {
      const rejected = this.rejectStep({
        planId: plan.planId,
        stepId: step.stepId,
        conversationId: scope.conversationId,
        mode: scope.mode,
        reason: 'تم رفض الخطوة من المستخدم قبل التنفيذ.',
      });
      throw new DroeEngineError({
        code: 'APPROVAL_REQUIRED',
        messageAr: rejected.log.message,
        messageEn: 'Step rejected by user.',
        retryable: false,
      });
    }

    let userDecision: AgentAuditDecision = 'auto_executed';

    // Tier 2 & 3: Strict per-step single-use token bound to (mode, conversationId, planId, stepId)
    if (step.riskLevel === 'requires_approval' || step.riskLevel === 'sensitive') {
      if (step.tokenUsed || step.tokenInvalidated || !step.tokenHash) {
        this.appendLog({
          id: `log_${crypto.randomBytes(4).toString('hex')}`,
          planId: plan.planId,
          conversationId: scope.conversationId,
          mode: scope.mode,
          stepId: step.stepId,
          actionType: step.actionType,
          riskLevel: step.riskLevel,
          userDecision: 'blocked',
          goal: redactForAudit(step.title, 180),
          expectedOutcome: step.expectedOutcome,
          status: 'blocked',
          message: 'تم رفض إعادة استخدام رمز موافقة مستهلك أو ملغى لهذه الخطوة.',
          timestamp: now,
          outputs: [],
        });
        throw new DroeEngineError({
          code: 'APPROVAL_REQUIRED',
          messageAr: 'رمز الموافقة لهذه الخطوة مستهلك أو غير صالح.',
          messageEn: 'Step approval token has already been used or invalidated.',
          retryable: false,
        });
      }

      if (step.tokenExpiresAt && now > step.tokenExpiresAt) {
        step.tokenHash = undefined;
        step.tokenInvalidated = true;
        step.status = 'blocked';
        this.appendLog({
          id: `log_${crypto.randomBytes(4).toString('hex')}`,
          planId: plan.planId,
          conversationId: scope.conversationId,
          mode: scope.mode,
          stepId: step.stepId,
          actionType: step.actionType,
          riskLevel: step.riskLevel,
          userDecision: 'expired',
          goal: redactForAudit(step.title, 180),
          expectedOutcome: step.expectedOutcome,
          status: 'blocked',
          message: 'انتهت صلاحية رمز الموافقة لهذه الخطوة. أنشئ خطة جديدة للمتابعة.',
          timestamp: now,
          outputs: [],
        });
        throw new DroeEngineError({
          code: 'APPROVAL_REQUIRED',
          messageAr: 'انتهت صلاحية رمز الموافقة لهذه الخطوة.',
          messageEn: 'Step approval token has expired.',
          retryable: false,
        });
      }

      if (input.approved !== true || typeof input.approvalToken !== 'string') {
        this.appendLog({
          id: `log_${crypto.randomBytes(4).toString('hex')}`,
          planId: plan.planId,
          conversationId: scope.conversationId,
          mode: scope.mode,
          stepId: step.stepId,
          actionType: step.actionType,
          riskLevel: step.riskLevel,
          userDecision: 'blocked',
          goal: redactForAudit(step.title, 180),
          expectedOutcome: step.expectedOutcome,
          status: 'blocked',
          message: 'تم منع التنفيذ: هذه الخطوة تتطلب موافقة صريحة ورمزاً خاصاً بها.',
          timestamp: now,
          outputs: [],
        });
        throw new DroeEngineError({
          code: 'APPROVAL_REQUIRED',
          messageAr: 'تتطلب هذه الخطوة موافقة صريحة ورمز موافقة خاصاً بها لمرة واحدة.',
          messageEn: 'Explicit approval and a step-bound single-use token are required.',
          retryable: false,
        });
      }

      const candidateHash = hashBoundToken(
        plan.mode,
        plan.conversationId,
        plan.planId,
        step.stepId,
        input.approvalToken.trim()
      );
      if (!secureHashEqual(step.tokenHash, candidateHash)) {
        this.appendLog({
          id: `log_${crypto.randomBytes(4).toString('hex')}`,
          planId: plan.planId,
          conversationId: scope.conversationId,
          mode: scope.mode,
          stepId: step.stepId,
          actionType: step.actionType,
          riskLevel: step.riskLevel,
          userDecision: 'blocked',
          goal: redactForAudit(step.title, 180),
          expectedOutcome: step.expectedOutcome,
          status: 'blocked',
          message: 'تم رفض التنفيذ: رمز الموافقة غير مطابق لهذه الخطوة أو المحادثة أو الوضع.',
          timestamp: now,
          outputs: [],
        });
        throw new DroeEngineError({
          code: 'APPROVAL_REQUIRED',
          messageAr:
            'رمز الموافقة غير مطابق لهذه الخطوة. موافقة خطوة واحدة لا تشمل غيرها.',
          messageEn: 'Approval token does not match this specific step, conversation, and mode.',
          retryable: false,
        });
      }

      if (step.riskLevel === 'sensitive' && input.extraConfirmed !== true) {
        this.appendLog({
          id: `log_${crypto.randomBytes(4).toString('hex')}`,
          planId: plan.planId,
          conversationId: scope.conversationId,
          mode: scope.mode,
          stepId: step.stepId,
          actionType: step.actionType,
          riskLevel: 'sensitive',
          userDecision: 'blocked',
          goal: redactForAudit(step.title, 180),
          expectedOutcome: step.expectedOutcome,
          status: 'blocked',
          message: 'تم منع تنفيذ العملية الحساسة: يلزم تأكيد إضافي صريح قبل المتابعة.',
          timestamp: now,
          outputs: [],
        });
        throw new DroeEngineError({
          code: 'APPROVAL_REQUIRED',
          messageAr: 'عملية حساسة: يلزم تأكيد إضافي صريح قبل التنفيذ.',
          messageEn: 'Sensitive action requires explicit extra confirmation.',
          retryable: false,
        });
      }

      // Consume the token immediately before running side effects so replay is impossible
      step.tokenUsed = true;
      step.tokenInvalidated = true;
      step.tokenHash = undefined;
      userDecision = 'approved';
    }

    const { outputs, appliedActions, deviceNotIntegrated } = await this.performSingleStep(
      plan,
      step,
      engineManager
    );

    if (deviceNotIntegrated) {
      step.status = 'blocked';
      this.refreshPlanStatus(plan);
      const log: AgentExecutionLogEntry = {
        id: `log_${crypto.randomBytes(4).toString('hex')}`,
        planId: plan.planId,
        conversationId: plan.conversationId,
        mode: plan.mode,
        stepId: step.stepId,
        actionType: step.actionType,
        riskLevel: step.riskLevel,
        userDecision: 'not_implemented',
        goal: redactForAudit(step.title, 180),
        expectedOutcome: step.expectedOutcome,
        status: 'blocked',
        message: outputs[0] ?? 'لم يُنفذ أمر الهاتف؛ تكامل Android غير متاح بعد.',
        timestamp: this.nowFn(),
        outputs: outputs.map((line) => redactForAudit(line, 320)),
      };
      this.appendLog(log);
      return {
        plan: sanitizePlanView(plan),
        step: sanitizeStepView(step),
        log,
        appliedActions: [],
      };
    }

    step.status = 'executed';
    this.refreshPlanStatus(plan);

    const log: AgentExecutionLogEntry = {
      id: `log_${crypto.randomBytes(4).toString('hex')}`,
      planId: plan.planId,
      conversationId: plan.conversationId,
      mode: plan.mode,
      stepId: step.stepId,
      actionType: step.actionType,
      riskLevel: step.riskLevel,
      userDecision,
      goal: redactForAudit(step.title, 180),
      expectedOutcome: step.expectedOutcome,
      status: 'executed',
      message:
        step.riskLevel === 'safe'
          ? 'تم تنفيذ الخطوة الآمنة مباشرة دون الحاجة لموافقة.'
          : step.riskLevel === 'sensitive'
            ? 'تم تنفيذ الخطوة الحساسة بعد الموافقة والتأكيد الإضافي الصريح.'
            : 'تم تنفيذ الخطوة بعد الموافقة الصريحة المرتبطة بها فقط.',
      timestamp: this.nowFn(),
      outputs: outputs.map((line) => redactForAudit(line, 360)),
      appliedActions,
    };
    this.appendLog(log);

    return {
      plan: sanitizePlanView(plan),
      step: sanitizeStepView(step),
      log,
      appliedActions,
    };
  }

  public rejectStep(input: {
    planId: string;
    stepId: string;
    conversationId?: string;
    mode?: AgentScopeMode;
    reason?: string;
  }): {
    plan: AgentExecutionPlan;
    step: AgentPlanStep;
    log: AgentExecutionLogEntry;
  } {
    const scope = normalizeScope(input);
    const plan = this.getPlanWithScopeOrThrow(input.planId, scope);
    const step = plan.steps.find((s) => s.stepId === input.stepId);
    if (!step) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'الخطوة المطلوبة غير موجودة ضمن هذه الخطة.',
        messageEn: 'Step not found in plan.',
        retryable: false,
      });
    }

    if (step.status !== 'executed' && step.status !== 'cancelled') {
      step.status = 'rejected';
      step.tokenHash = undefined;
      step.tokenInvalidated = true;
    }

    this.refreshPlanStatus(plan);

    const log: AgentExecutionLogEntry = {
      id: `log_${crypto.randomBytes(4).toString('hex')}`,
      planId: plan.planId,
      conversationId: plan.conversationId,
      mode: plan.mode,
      stepId: step.stepId,
      actionType: step.actionType,
      riskLevel: step.riskLevel,
      userDecision: 'rejected',
      goal: redactForAudit(step.title, 180),
      expectedOutcome: step.expectedOutcome,
      status: 'blocked',
      message: input.reason
        ? redactForAudit(input.reason, 220)
        : 'تم رفض الخطوة وإبطال رمز موافقتها.',
      timestamp: this.nowFn(),
      outputs: [],
    };
    this.appendLog(log);

    return {
      plan: sanitizePlanView(plan),
      step: sanitizeStepView(step),
      log,
    };
  }

  /**
   * Safely reissues a single-use approval token for a still-pending, valid step
   * (e.g., after a browser page refresh clears in-memory tokens).
   * Invalidates the previous token hash immediately, logs the reissue without
   * recording the raw token, and NEVER executes the step automatically.
   */
  public reissueStepToken(input: {
    planId: string;
    stepId: string;
    conversationId?: string;
    mode?: AgentScopeMode;
  }): {
    plan: AgentExecutionPlan;
    step: AgentPlanStep;
    log: AgentExecutionLogEntry;
  } {
    const scope = normalizeScope(input);
    const plan = this.getPlanWithScopeOrThrow(input.planId, scope);
    const step = plan.steps.find((s) => s.stepId === input.stepId);
    if (!step) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'الخطوة المطلوبة غير موجودة ضمن هذه الخطة.',
        messageEn: 'Step not found in plan.',
        retryable: false,
      });
    }

    const now = this.nowFn();

    if (plan.status === 'cancelled' || plan.status === 'executed' || plan.status === 'failed') {
      this.appendLog({
        id: `log_${crypto.randomBytes(4).toString('hex')}`,
        planId: plan.planId,
        conversationId: plan.conversationId,
        mode: plan.mode,
        stepId: step.stepId,
        actionType: step.actionType,
        riskLevel: step.riskLevel,
        userDecision: 'blocked',
        goal: redactForAudit(step.title, 180),
        expectedOutcome: step.expectedOutcome,
        status: 'blocked',
        message: 'تم رفض إعادة إصدار رمز الموافقة لأن الخطة غير نشطة أو ملغاة أو مكتملة.',
        timestamp: now,
        outputs: [],
      });
      throw new DroeEngineError({
        code: 'APPROVAL_REQUIRED',
        messageAr: 'لا يمكن إعادة إصدار رمز موافقة لخطة ملغاة أو مكتملة أو غير نشطة.',
        messageEn: 'Cannot reissue approval token for a cancelled, executed, or failed plan.',
        retryable: false,
      });
    }

    if (step.riskLevel === 'prohibited') {
      step.status = 'blocked';
      step.tokenHash = undefined;
      step.tokenInvalidated = true;
      this.appendLog({
        id: `log_${crypto.randomBytes(4).toString('hex')}`,
        planId: plan.planId,
        conversationId: plan.conversationId,
        mode: plan.mode,
        stepId: step.stepId,
        actionType: step.actionType,
        riskLevel: 'prohibited',
        userDecision: 'prohibited',
        goal: redactForAudit(step.title, 180),
        expectedOutcome: step.expectedOutcome,
        status: 'blocked',
        message: 'تم منع إعادة إصدار رمز موافقة: العملية ممنوعة قطعياً.',
        timestamp: now,
        outputs: [],
      });
      throw new DroeEngineError({
        code: 'APPROVAL_REQUIRED',
        messageAr: 'لا يجوز إصدار رمز موافقة لعملية ممنوعة.',
        messageEn: 'Cannot reissue approval token for a prohibited action.',
        retryable: false,
      });
    }

    if (step.riskLevel === 'safe') {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'هذه الخطوة مصنّفة كآمنة ولا تحتاج إلى رمز موافقة.',
        messageEn: 'Safe step does not require an approval token.',
        retryable: false,
      });
    }

    if (step.status !== 'awaiting_approval' || step.tokenUsed || step.tokenInvalidated) {
      this.appendLog({
        id: `log_${crypto.randomBytes(4).toString('hex')}`,
        planId: plan.planId,
        conversationId: plan.conversationId,
        mode: plan.mode,
        stepId: step.stepId,
        actionType: step.actionType,
        riskLevel: step.riskLevel,
        userDecision: 'blocked',
        goal: redactForAudit(step.title, 180),
        expectedOutcome: step.expectedOutcome,
        status: 'blocked',
        message:
          'تم رفض إعادة إصدار رمز الموافقة لأن الخطوة منفذة أو مرفوضة أو ملغاة أو محظورة.',
        timestamp: now,
        outputs: [],
      });
      throw new DroeEngineError({
        code: 'APPROVAL_REQUIRED',
        messageAr:
          'لا يمكن إعادة إصدار رمز موافقة إلا لخطوة معلقة بانتظار الموافقة ولم تُنفذ أو تُرفض أو تُلغَ أو تُحظر.',
        messageEn:
          'Approval token can only be reissued for an active awaiting_approval step.',
        retryable: false,
      });
    }

    if ((step.tokenExpiresAt && now > step.tokenExpiresAt) || now > plan.expiresAt) {
      step.tokenHash = undefined;
      step.tokenInvalidated = true;
      step.status = 'blocked';
      this.appendLog({
        id: `log_${crypto.randomBytes(4).toString('hex')}`,
        planId: plan.planId,
        conversationId: plan.conversationId,
        mode: plan.mode,
        stepId: step.stepId,
        actionType: step.actionType,
        riskLevel: step.riskLevel,
        userDecision: 'expired',
        goal: redactForAudit(step.title, 180),
        expectedOutcome: step.expectedOutcome,
        status: 'blocked',
        message:
          'تعذر إعادة إصدار رمز الموافقة لأن صلاحية الخطوة أو الخطة انتهت. أنشئ خطة جديدة.',
        timestamp: now,
        outputs: [],
      });
      throw new DroeEngineError({
        code: 'APPROVAL_REQUIRED',
        messageAr: 'انتهت صلاحية هذه الخطوة أو الخطة. يرجى إنشاء خطة جديدة للمتابعة.',
        messageEn: 'Step or plan has expired; create a new plan to continue.',
        retryable: false,
      });
    }

    // Invalidate previous hash immediately and bind a fresh single-use token to the exact scope/plan/step
    const newRawToken = generateSecureToken();
    step.tokenHash = hashBoundToken(
      plan.mode,
      plan.conversationId,
      plan.planId,
      step.stepId,
      newRawToken
    );
    const nextExpiresAt = now + this.tokenTtlMs;
    step.tokenExpiresAt = nextExpiresAt;
    plan.expiresAt = Math.max(plan.expiresAt, nextExpiresAt);
    step.tokenUsed = false;
    step.tokenInvalidated = false;

    const log: AgentExecutionLogEntry = {
      id: `log_${crypto.randomBytes(4).toString('hex')}`,
      planId: plan.planId,
      conversationId: plan.conversationId,
      mode: plan.mode,
      stepId: step.stepId,
      actionType: step.actionType,
      riskLevel: step.riskLevel,
      userDecision: 'token_reissued',
      goal: redactForAudit(step.title, 180),
      expectedOutcome: step.expectedOutcome,
      status: 'reissued',
      message:
        'تم إبطال رمز الموافقة السابق وإصدار رمز جديد لمرة واحدة لهذه الخطوة دون تنفيذها. يلزم اعتمادك الصريح للمتابعة.',
      timestamp: now,
      outputs: [],
    };
    this.appendLog(log);

    const tokenMap = new Map<string, string>([[step.stepId, newRawToken]]);
    return {
      plan: sanitizePlanView(plan, tokenMap),
      step: sanitizeStepView(step, newRawToken),
      log,
    };
  }

  public cancelPlan(input: {
    planId: string;
    conversationId?: string;
    mode?: AgentScopeMode;
    reason?: string;
  }): {
    plan: AgentExecutionPlan;
    log: AgentExecutionLogEntry;
  } {
    const scope = normalizeScope(input);
    const plan = this.getPlanWithScopeOrThrow(input.planId, scope);
    plan.status = 'cancelled';

    let haltedCount = 0;
    for (const step of plan.steps) {
      step.tokenHash = undefined;
      step.tokenInvalidated = true;
      if (
        step.status === 'pending' ||
        step.status === 'awaiting_approval' ||
        step.status === 'approved'
      ) {
        step.status = 'cancelled';
        haltedCount += 1;
      }
    }

    const log: AgentExecutionLogEntry = {
      id: `log_${crypto.randomBytes(4).toString('hex')}`,
      planId: plan.planId,
      conversationId: plan.conversationId,
      mode: plan.mode,
      riskLevel: 'requires_approval',
      userDecision: 'cancelled',
      goal: redactForAudit(plan.goal, 180),
      status: 'blocked',
      message: input.reason
        ? redactForAudit(input.reason, 220)
        : `تم إلغاء الخطة وإيقاف ${haltedCount} خطوة متبقية وإبطال جميع رموز الموافقة.`,
      timestamp: this.nowFn(),
      outputs: [],
    };
    this.appendLog(log);

    return {
      plan: sanitizePlanView(plan),
      log,
    };
  }

  /**
   * Legacy blanket plan-execution endpoint is permanently disabled to enforce
   * independent per-step approval policy with zero bulk-bypass path.
   */
  public async executePlan(
    input: {
      planId: string;
      conversationId?: string;
      mode?: AgentScopeMode;
      approvalToken?: string;
      approved?: boolean;
    },
    _engineManager?: EngineManager
  ): Promise<never> {
    const scope = normalizeScope(input);
    const plan = this.plans.get(input.planId);
    const logScope =
      plan && plan.mode === scope.mode && plan.conversationId === scope.conversationId
        ? { conversationId: plan.conversationId, mode: plan.mode }
        : scope;

    this.appendLog({
      id: `log_${crypto.randomBytes(4).toString('hex')}`,
      planId: input.planId,
      conversationId: logScope.conversationId,
      mode: logScope.mode,
      riskLevel: 'requires_approval',
      userDecision: 'blocked',
      goal: 'رفض محاولة تنفيذ شامل عبر المسار القديم',
      status: 'blocked',
      message:
        'تم رفض المسار القديم (/agent/execute): يُمنع التنفيذ الشامل برمز موحد ويلزم تنفيذ كل خطوة على حدة عبر /agent/step/execute.',
      timestamp: this.nowFn(),
      outputs: [],
    });

    throw new DroeEngineError({
      code: 'APPROVAL_REQUIRED',
      messageAr:
        'تم إيقاف التنفيذ الشامل للخطة: يجب تنفيذ واعتماد كل خطوة على حدة عبر (/api/engine/agent/step/execute) برمزها الخاص لمرة واحدة.',
      messageEn:
        'Bulk plan execution via legacy /agent/execute is disabled. Each step must be executed independently via /api/engine/agent/step/execute with its own single-use approval token.',
      retryable: false,
    });
  }

  public getLogs(filter?: {
    conversationId?: string;
    mode?: AgentScopeMode;
  }): AgentExecutionLogEntry[] {
    const all = [...this.logs].reverse();
    if (!filter?.mode && !filter?.conversationId) {
      return all;
    }
    return all.filter((entry) => {
      if (filter.mode && entry.mode !== filter.mode) return false;
      if (filter.conversationId && entry.conversationId !== filter.conversationId) {
        return false;
      }
      return true;
    });
  }

  public getPlans(filter?: {
    conversationId?: string;
    mode?: AgentScopeMode;
  }): AgentExecutionPlan[] {
    return Array.from(this.plans.values())
      .filter((plan) => {
        if (filter?.mode && plan.mode !== filter.mode) return false;
        if (filter?.conversationId && plan.conversationId !== filter.conversationId) {
          return false;
        }
        return true;
      })
      .map((plan) => sanitizePlanView(plan))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  public getPlanSummaries(filter?: {
    conversationId?: string;
    mode?: AgentScopeMode;
  }): Array<{
    planId: string;
    conversationId: string;
    mode: AgentScopeMode;
    goal: string;
    projectId?: string;
    createdAt: number;
    expiresAt: number;
    status: AgentPlanStatus;
    stepsCount: number;
    executedStepsCount: number;
  }> {
    return Array.from(this.plans.values())
      .filter((plan) => {
        if (filter?.mode && plan.mode !== filter.mode) return false;
        if (filter?.conversationId && plan.conversationId !== filter.conversationId) {
          return false;
        }
        return true;
      })
      .map((plan) => ({
        planId: plan.planId,
        conversationId: plan.conversationId,
        mode: plan.mode,
        goal: plan.goal,
        projectId: plan.projectId,
        createdAt: plan.createdAt,
        expiresAt: plan.expiresAt,
        status: plan.status,
        stepsCount: plan.steps.length,
        executedStepsCount: plan.steps.filter((s) => s.status === 'executed').length,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  private getPlanWithScopeOrThrow(planId: string, scope: AgentScopeInput): StoredPlan {
    const plan = this.plans.get(planId);
    if (!plan) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'خطة المهمة غير موجودة أو انتهت صلاحيتها.',
        messageEn: 'Agent plan not found or expired.',
        retryable: false,
      });
    }

    if (plan.mode !== scope.mode || plan.conversationId !== scope.conversationId) {
      // Log against the requester scope without leaking the owner plan's title/details
      this.appendLog({
        id: `log_${crypto.randomBytes(4).toString('hex')}`,
        planId: plan.planId,
        conversationId: scope.conversationId,
        mode: scope.mode,
        riskLevel: 'requires_approval',
        userDecision: 'blocked',
        goal: 'محاولة وصول عبر محادثة أو وضع مختلف',
        status: 'blocked',
        message: 'تم منع الوصول: هذه الخطة معزولة ومرتبطة بمحادثة أو وضع آخر.',
        timestamp: this.nowFn(),
        outputs: [],
      });
      throw new DroeEngineError({
        code: 'APPROVAL_REQUIRED',
        messageAr: 'غير مصرح بالوصول: هذه الخطة تخص محادثة أو وضعاً مختلفاً.',
        messageEn: 'Access denied: plan belongs to a different conversation or mode.',
        retryable: false,
      });
    }

    return plan;
  }

  private refreshPlanStatus(plan: StoredPlan): void {
    if (plan.status === 'cancelled') return;
    const allTerminal = plan.steps.every(
      (s) =>
        s.status === 'executed' ||
        s.status === 'rejected' ||
        s.status === 'cancelled' ||
        s.status === 'blocked'
    );
    const anyExecuted = plan.steps.some((s) => s.status === 'executed');
    if (allTerminal && anyExecuted) {
      plan.status = 'executed';
    } else if (anyExecuted) {
      plan.status = 'in_progress';
    }
  }

  private async performSingleStep(
    plan: StoredPlan,
    step: StoredStep,
    engineManager?: EngineManager
  ): Promise<{
    outputs: string[];
    appliedActions: AgentAppliedAction[];
    deviceNotIntegrated?: boolean;
  }> {
    const outputs: string[] = [];
    const appliedActions: AgentAppliedAction[] = [];

    if (step.isDeviceActionStub) {
      const deviceResult = await this.deviceActionPort.execute({
        actionType: step.actionType as DeviceAgentActionType,
        planId: plan.planId,
        stepId: step.stepId,
        parameters: step.parameters,
      });
      return {
        outputs: [deviceResult.messageAr],
        appliedActions: [],
        deviceNotIntegrated: !deviceResult.executed,
      };
    }

    if (step.actionType === 'run_web_research') {
      try {
        const query = step.parameters.query || plan.goal.slice(0, 140);
        const research = await searchVerifiedWebSources(query, 3);
        if (research.sources.length > 0) {
          outputs.push(
            `${step.stepNumber}) تم جلب ${research.sources.length} مصدر ويب موثق للهدف "${plan.goal}":`
          );
          for (const src of research.sources) {
            outputs.push(`   - ${src.title} (${src.sourceName} · ${src.date}): ${src.url}`);
            if (plan.projectId) {
              appliedActions.push({
                kind: 'continuity_reference',
                projectId: plan.projectId,
                label: src.title.slice(0, 110),
                url: src.url,
                note: `${src.sourceName} (${src.date})`,
              });
            }
          }
          plan.cachedResearchSummary = redactForAudit(
            research.sources.map((s) => `- ${s.title} (${s.url})`).join('\n'),
            900
          );
        } else {
          outputs.push(
            `${step.stepNumber}) لم تُعثر مصادر ويب مطابقة مباشرة؛ تم الانتقال للتجهيز المنظم.`
          );
        }
      } catch {
        outputs.push(
          `${step.stepNumber}) تعذر الاتصال بخدمة البحث الخارجية أثناء التنفيذ؛ استمر التنفيذ المحلي الآمن.`
        );
      }
      return { outputs, appliedActions };
    }

    if (step.actionType === 'create_studio_draft') {
      let synthesizedDraftBody = '';
      if (engineManager && engineManager.getStatus().connected) {
        try {
          const turn = await engineManager.streamChat({
            conversationId: `agent_${plan.planId}`,
            mode: plan.mode,
            message: `ضع خطة تنفيذ مختصرة وعملية للهدف التالي باللغة العربية:\n${plan.goal}${
              plan.cachedResearchSummary
                ? `\n\nالمصادر المرفقة:\n${plan.cachedResearchSummary}`
                : ''
            }`,
            maxTokens: 600,
            temperature: 0.3,
          });
          synthesizedDraftBody = turn.fullText.trim();
          if (synthesizedDraftBody) {
            outputs.push(`${step.stepNumber}) تم توليد صياغة تنفيذية عبر محرك DROE المتصل.`);
          }
        } catch {
          outputs.push(
            `${step.stepNumber}) تعذر استدعاء النموذج اللغوي أثناء التنفيذ؛ تم إنشاء هيكل منظم بديل.`
          );
        }
      } else {
        outputs.push(
          `${step.stepNumber}) محرك النموذج غير متصل حالياً، فتم توليد مسودة هيكلية بدون تزييف ذكاء اصطناعي.`
        );
      }

      const finalDraftBody =
        synthesizedDraftBody ||
        [
          `الهدف: ${plan.goal}`,
          plan.cachedResearchSummary ? `المراجع الموثقة:\n${plan.cachedResearchSummary}` : '',
          'خطوات المتابعة المقترحة:\n- تحديد المتطلبات الأساسية.\n- مراجعة المخرجات واعتمادها يدوياً.',
        ]
          .filter(Boolean)
          .join('\n\n');

      appliedActions.push({
        kind: 'studio_draft',
        projectId: plan.projectId,
        title: `خطة: ${plan.goal.slice(0, 120)}`,
        format: 'article',
        body: finalDraftBody,
      });
      outputs.push(
        `${step.stepNumber}) تم تجهيز مسودة قابلة للتعديل داخل استوديو صُنّاع المحتوى (بدون نشر تلقائي).`
      );
      return { outputs, appliedActions };
    }

    if (step.actionType === 'create_continuity_task' && plan.projectId) {
      appliedActions.push({
        kind: 'continuity_task',
        projectId: plan.projectId,
        title: `تنفيذ: ${plan.goal.slice(0, 140)}`,
        notes: plan.cachedResearchSummary
          ? `مراجع:\n${plan.cachedResearchSummary}`
          : 'أُنشئت عبر وكيل المهام بعد موافقة المستخدم.',
        priority: 'medium',
      });
      outputs.push(
        `${step.stepNumber}) تمت إضافة مهمة فعلية إلى المشروع المرتبط (${plan.projectId}).`
      );
      return { outputs, appliedActions };
    }

    outputs.push(`${step.stepNumber}) تم تنفيذ الخطوة الآمنة: ${step.expectedOutcome}`);
    return { outputs, appliedActions };
  }

  private appendLog(entry: AgentExecutionLogEntry, persist = true): void {
    const safeEntry: AgentExecutionLogEntry = {
      ...entry,
      goal: redactForAudit(entry.goal, 200),
      expectedOutcome: entry.expectedOutcome
        ? redactForAudit(entry.expectedOutcome, 240)
        : undefined,
      message: redactForAudit(entry.message, 280),
      outputs: entry.outputs.map((line) => redactForAudit(line, 360)),
    };
    this.logs.push(safeEntry);
    if (this.logs.length > MAX_LOGS) {
      this.logs.shift();
    }
    if (persist) {
      this.persistState();
    }
  }

  private loadState(): void {
    if (!this.persistenceFilePath) return;
    try {
      if (!fs.existsSync(this.persistenceFilePath)) return;
      const raw = fs.readFileSync(this.persistenceFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedApprovalState>;
      if (parsed.schemaVersion !== 1) return;

      const now = this.nowFn();
      if (Array.isArray(parsed.plans)) {
        for (const rawPlan of parsed.plans.slice(-MAX_PLANS)) {
          if (
            !rawPlan ||
            typeof rawPlan.planId !== 'string' ||
            typeof rawPlan.goal !== 'string' ||
            !Array.isArray(rawPlan.steps)
          ) {
            continue;
          }
          const scope = normalizeScope({
            mode: rawPlan.mode,
            conversationId: rawPlan.conversationId,
          });
          const steps: StoredStep[] = rawPlan.steps
            .filter(
              (s): s is StoredStep =>
                Boolean(s) &&
                typeof s.stepId === 'string' &&
                typeof s.actionType === 'string' &&
                Boolean(ACTION_RISK_POLICY[s.actionType])
            )
            .map((s) => {
              const expired = Boolean(s.tokenExpiresAt && now > s.tokenExpiresAt);
              const keepActiveHash =
                !expired &&
                !s.tokenUsed &&
                !s.tokenInvalidated &&
                s.status === 'awaiting_approval' &&
                typeof s.tokenHash === 'string' &&
                /^[a-f0-9]{64}$/.test(s.tokenHash);
              return {
                stepId: s.stepId,
                stepNumber: typeof s.stepNumber === 'number' ? s.stepNumber : 1,
                title: redactForAudit(String(s.title ?? ''), 160),
                actionType: s.actionType,
                riskLevel: ACTION_RISK_POLICY[s.actionType].riskLevel,
                description: redactForAudit(String(s.description ?? ''), 260),
                expectedOutcome: redactForAudit(String(s.expectedOutcome ?? ''), 260),
                parameters: redactParameters(s.parameters),
                status:
                  expired && s.status === 'awaiting_approval'
                    ? 'blocked'
                    : VALID_STEP_STATUSES.has(s.status)
                      ? s.status
                      : 'blocked',
                requiresApproval: ACTION_RISK_POLICY[s.actionType].requiresApproval,
                requiresExtraConfirmation:
                  ACTION_RISK_POLICY[s.actionType].requiresExtraConfirmation,
                isDeviceActionStub: ACTION_RISK_POLICY[s.actionType].isDeviceActionStub,
                tokenHash: keepActiveHash ? s.tokenHash : undefined,
                tokenExpiresAt: typeof s.tokenExpiresAt === 'number' ? s.tokenExpiresAt : undefined,
                tokenUsed: Boolean(s.tokenUsed),
                tokenInvalidated: Boolean(s.tokenInvalidated) || !keepActiveHash,
              };
            });

          this.plans.set(rawPlan.planId, {
            planId: rawPlan.planId,
            conversationId: scope.conversationId,
            mode: scope.mode,
            goal: redactForAudit(rawPlan.goal, 260),
            projectId:
              typeof rawPlan.projectId === 'string' && rawPlan.projectId.trim()
                ? rawPlan.projectId.trim()
                : undefined,
            requiresApproval: true,
            createdAt: typeof rawPlan.createdAt === 'number' ? rawPlan.createdAt : now,
            expiresAt: typeof rawPlan.expiresAt === 'number' ? rawPlan.expiresAt : now,
            status: VALID_PLAN_STATUSES.has(rawPlan.status)
              ? rawPlan.status
              : 'failed',
            steps,
            cachedResearchSummary:
              typeof rawPlan.cachedResearchSummary === 'string'
                ? redactForAudit(rawPlan.cachedResearchSummary, 900)
                : '',
          });
        }
      }

      if (Array.isArray(parsed.logs)) {
        for (const rawLog of parsed.logs.slice(-MAX_LOGS)) {
          if (
            !rawLog ||
            typeof rawLog.id !== 'string' ||
            typeof rawLog.planId !== 'string' ||
            typeof rawLog.message !== 'string'
          ) {
            continue;
          }
          const scope = normalizeScope({
            mode: rawLog.mode,
            conversationId: rawLog.conversationId,
          });
          this.logs.push({
            id: rawLog.id,
            planId: rawLog.planId,
            conversationId: scope.conversationId,
            mode: scope.mode,
            stepId: typeof rawLog.stepId === 'string' ? rawLog.stepId : undefined,
            actionType:
              typeof rawLog.actionType === 'string' && ACTION_RISK_POLICY[rawLog.actionType]
                ? rawLog.actionType
                : undefined,
            riskLevel: rawLog.riskLevel ?? 'requires_approval',
            userDecision: rawLog.userDecision ?? 'blocked',
            goal: redactForAudit(String(rawLog.goal ?? ''), 200),
            expectedOutcome: rawLog.expectedOutcome
              ? redactForAudit(String(rawLog.expectedOutcome), 240)
              : undefined,
            status:
              rawLog.status === 'executed' ||
              rawLog.status === 'failed' ||
              rawLog.status === 'reissued'
                ? rawLog.status
                : 'blocked',
            message: redactForAudit(rawLog.message, 280),
            timestamp: typeof rawLog.timestamp === 'number' ? rawLog.timestamp : now,
            outputs: Array.isArray(rawLog.outputs)
              ? rawLog.outputs.map((line) => redactForAudit(String(line), 360))
              : [],
          });
        }
      }
      this.storageWarning = null;
    } catch {
      // Corrupt or unreadable state must never crash the server or overwrite files silently
      this.storageWarning = 'تعذر قراءة ملف حالة الموافقات المحفوظ مسبقاً.';
    }
  }

  private persistState(): void {
    if (!this.persistenceFilePath) return;
    try {
      const payload: PersistedApprovalState = {
        schemaVersion: 1,
        savedAt: this.nowFn(),
        plans: Array.from(this.plans.values()).slice(-MAX_PLANS),
        logs: this.logs.slice(-MAX_LOGS),
      };
      const serialized = JSON.stringify(payload, null, 2);
      writeFileAtomic(this.persistenceFilePath, serialized);
      this.storageWarning = null;
    } catch {
      // Non-fatal in read-only environments; keeps in-memory state consistent
      this.storageWarning = 'تعذر حفظ حالة الموافقات على القرص؛ تحقق من صلاحيات مجلد التخزين.';
    }
  }
}
