import { DroeEngineError } from '../core/ErrorHandler.ts';
import type {
  EngineAttachmentContextItem,
  EngineChatHistoryItem,
  EngineChatRequest,
  EngineMemoryContextItem,
  EngineProjectContext,
  EngineWebSourceItem,
} from '../types.ts';

export const ENGINE_INPUT_LIMITS = {
  maxConversationIdChars: 128,
  maxMessageChars: 8_000,
  maxHistoryMessages: 30,
  maxHistoryTotalChars: 24_000,
  maxIdentifierChars: 100,
  maxTokensCap: 4_096,
  maxMemoryItems: 10,
  maxAttachmentItems: 4,
  maxAttachmentTextChars: 15_000,
  maxWebSources: 8,
} as const;

const SAFE_ID_REGEX = /^[a-zA-Z0-9._:-]+$/;
const SAFE_MODEL_ID_REGEX =
  /^[a-zA-Z0-9][a-zA-Z0-9._:-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._:-]*)*$/;
const CONTROL_CHARS_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function invalidInput(messageAr: string, messageEn: string): never {
  throw new DroeEngineError({
    code: 'INVALID_INPUT',
    messageAr,
    messageEn,
    retryable: false,
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertCleanOptionalString(
  val: unknown,
  fieldLabel: string,
  maxLength: number
): string | undefined {
  if (val === undefined) return undefined;
  if (typeof val !== 'string' || CONTROL_CHARS_REGEX.test(val)) {
    invalidInput(
      `قيمة ${fieldLabel} غير صالحة.`,
      `Invalid string value for ${fieldLabel}.`
    );
  }
  const trimmed = val.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLength);
}

function validateProjectContext(raw: unknown): EngineProjectContext | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    invalidInput('بيانات سياق المشروع غير صالحة.', 'Invalid projectContext object.');
  }

  const projectId = assertCleanOptionalString(raw.projectId, 'projectId', 128);
  const name = assertCleanOptionalString(raw.name, 'project name', 140);
  if (!projectId || !SAFE_ID_REGEX.test(projectId) || !name) {
    invalidInput(
      'معرف المشروع أو اسمه غير صالح في سياق Continuity.',
      'Invalid projectId or name inside projectContext.'
    );
  }

  const mainGoal = assertCleanOptionalString(raw.mainGoal, 'mainGoal', 500);
  const lastDocumentedStage = assertCleanOptionalString(
    raw.lastDocumentedStage,
    'lastDocumentedStage',
    300
  );
  const nextStep = assertCleanOptionalString(raw.nextStep, 'nextStep', 300);

  let decisions: Array<{ title: string; rationale: string }> | undefined;
  if (raw.decisions !== undefined) {
    if (!Array.isArray(raw.decisions)) {
      invalidInput('سجل القرارات غير صالح.', 'projectContext.decisions must be an array.');
    }
    decisions = raw.decisions.slice(0, 8).map((d) => {
      if (!isPlainObject(d)) {
        invalidInput('عنصر قرار غير صالح.', 'Invalid decision item.');
      }
      const title = assertCleanOptionalString(d.title, 'decision.title', 180) ?? '';
      const rationale =
        assertCleanOptionalString(d.rationale, 'decision.rationale', 320) ?? '';
      return { title, rationale };
    });
  }

  let openIssues: Array<{ title: string; severity: string }> | undefined;
  if (raw.openIssues !== undefined) {
    if (!Array.isArray(raw.openIssues)) {
      invalidInput('قائمة المشكلات غير صالحة.', 'projectContext.openIssues must be an array.');
    }
    openIssues = raw.openIssues.slice(0, 8).map((issue) => {
      if (!isPlainObject(issue)) {
        invalidInput('عنصر مشكلة غير صالح.', 'Invalid openIssue item.');
      }
      const title = assertCleanOptionalString(issue.title, 'issue.title', 180) ?? '';
      const severity =
        assertCleanOptionalString(issue.severity, 'issue.severity', 32) ?? 'medium';
      return { title, severity };
    });
  }

  return {
    projectId,
    name,
    mainGoal,
    lastDocumentedStage,
    nextStep,
    decisions,
    openIssues,
  };
}

function validateMemoryContext(raw: unknown): EngineMemoryContextItem[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    invalidInput('سياق الذاكرة غير صالح.', 'memoryContext must be an array.');
  }
  return raw.slice(0, ENGINE_INPUT_LIMITS.maxMemoryItems).map((item, idx) => {
    if (!isPlainObject(item)) {
      invalidInput('عنصر ذاكرة غير صالح.', 'Invalid memoryContext item.');
    }
    const id = assertCleanOptionalString(item.id, 'memory.id', 80) ?? `mem_${idx}`;
    const category =
      assertCleanOptionalString(item.category, 'memory.category', 40) ?? 'general';
    const content = assertCleanOptionalString(item.content, 'memory.content', 500);
    if (!content) {
      invalidInput('محتوى عنصر الذاكرة فارغ.', 'Memory item content cannot be empty.');
    }
    return { id, category, content };
  });
}

function validateAttachmentContexts(
  raw: unknown
): EngineAttachmentContextItem[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    invalidInput('سياق المرفقات غير صالح.', 'attachmentContexts must be an array.');
  }
  return raw.slice(0, ENGINE_INPUT_LIMITS.maxAttachmentItems).map((item) => {
    if (!isPlainObject(item)) {
      invalidInput('عنصر مرفق غير صالح.', 'Invalid attachmentContext item.');
    }
    const filename = assertCleanOptionalString(item.filename, 'attachment.filename', 180);
    const fileType =
      assertCleanOptionalString(item.fileType, 'attachment.fileType', 40) ?? 'text';
    const extractedText = assertCleanOptionalString(
      item.extractedText,
      'attachment.extractedText',
      ENGINE_INPUT_LIMITS.maxAttachmentTextChars
    );
    if (!filename || !extractedText) {
      invalidInput(
        'يجب أن يحتوي المرفق على اسم ومحتوى مستخرج صالح.',
        'Attachment context requires filename and extractedText.'
      );
    }
    return { filename, fileType, extractedText };
  });
}

function validateWebSources(raw: unknown): EngineWebSourceItem[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    invalidInput('مصادر الويب غير صالحة.', 'webSources must be an array.');
  }
  return raw.slice(0, ENGINE_INPUT_LIMITS.maxWebSources).map((item) => {
    if (!isPlainObject(item)) {
      invalidInput('مصدر ويب غير صالح.', 'Invalid webSource item.');
    }
    const title = assertCleanOptionalString(item.title, 'source.title', 200);
    const url = assertCleanOptionalString(item.url, 'source.url', 600);
    const snippet = assertCleanOptionalString(item.snippet, 'source.snippet', 800) ?? '';
    const date = assertCleanOptionalString(item.date, 'source.date', 40);
    if (!title || !url || (!url.startsWith('https://') && !url.startsWith('http://'))) {
      invalidInput(
        'يجب أن يحتوي مصدر الويب على عنوان ورابط HTTP/HTTPS صالح.',
        'Web source requires title and valid HTTP/HTTPS url.'
      );
    }
    return { title, url, snippet, date };
  });
}

export function validateStopRequestBody(body: unknown): { requestId: string } {
  if (!isPlainObject(body)) {
    invalidInput('صيغة طلب الإيقاف غير صالحة.', 'Invalid stop request payload.');
  }

  const rawRequestId = body.requestId;
  if (typeof rawRequestId !== 'string') {
    invalidInput(
      'معرف الطلب مطلوب لإيقاف التوليد.',
      'requestId is required to stop generation.'
    );
  }

  const requestId = rawRequestId.trim();
  if (
    !requestId ||
    requestId.length > ENGINE_INPUT_LIMITS.maxConversationIdChars ||
    !SAFE_ID_REGEX.test(requestId)
  ) {
    invalidInput('معرف الطلب غير صالح.', 'Invalid requestId format.');
  }

  return { requestId };
}

export function validateChatStreamRequestBody(body: unknown): EngineChatRequest {
  if (!isPlainObject(body)) {
    invalidInput(
      'يجب أن يكون جسم الطلب بصيغة JSON صالحة.',
      'Request body must be a valid JSON object.'
    );
  }

  let conversationId = 'default-session';
  if (body.conversationId !== undefined) {
    if (typeof body.conversationId !== 'string') {
      invalidInput('معرف المحادثة غير صالح.', 'conversationId must be a string.');
    }
    const trimmedId = body.conversationId.trim();
    if (trimmedId) {
      if (
        trimmedId.length > ENGINE_INPUT_LIMITS.maxConversationIdChars ||
        !SAFE_ID_REGEX.test(trimmedId)
      ) {
        invalidInput(
          'معرف المحادثة يتجاوز الحد المسموح أو يحتوي رموزاً غير صالحة.',
          'conversationId exceeds limit or contains invalid characters.'
        );
      }
      conversationId = trimmedId;
    }
  }

  let userId: string | undefined;
  if (body.userId !== undefined) {
    if (typeof body.userId !== 'string') {
      invalidInput('معرف المستخدم غير صالح.', 'userId must be a string.');
    }
    const cleanUser = body.userId.trim();
    if (cleanUser) {
      if (
        cleanUser.length > ENGINE_INPUT_LIMITS.maxIdentifierChars ||
        !SAFE_ID_REGEX.test(cleanUser)
      ) {
        invalidInput('تنسيق userId غير صالح.', 'Invalid userId format.');
      }
      userId = cleanUser;
    }
  }

  if (typeof body.message !== 'string') {
    invalidInput(
      'يجب أن يكون نص الرسالة سلسلة نصية صالحة.',
      'Message must be a valid string.'
    );
  }

  if (CONTROL_CHARS_REGEX.test(body.message)) {
    invalidInput(
      'تحتوي الرسالة على محارف تحكم غير مسموح بها.',
      'Message contains disallowed control characters.'
    );
  }

  const message = body.message.trim();
  if (!message) {
    invalidInput('لا يمكن إرسال رسالة فارغة.', 'Message cannot be empty.');
  }

  if (message.length > ENGINE_INPUT_LIMITS.maxMessageChars) {
    invalidInput(
      `الرسالة أطول من الحد المسموح (${ENGINE_INPUT_LIMITS.maxMessageChars} حرف).`,
      `Message exceeds maximum length (${ENGINE_INPUT_LIMITS.maxMessageChars} characters).`
    );
  }

  let history: EngineChatHistoryItem[] | undefined;
  if (body.history !== undefined) {
    if (!Array.isArray(body.history)) {
      invalidInput(
        'سجل المحادثة غير صالح: يجب أن يكون مصفوفة رسائل.',
        'Invalid history: expected an array of messages.'
      );
    }

    if (body.history.length > ENGINE_INPUT_LIMITS.maxHistoryMessages) {
      invalidInput(
        `سجل المحادثة يتجاوز الحد الأقصى المسموح (${ENGINE_INPUT_LIMITS.maxHistoryMessages} رسالة).`,
        `Conversation history exceeds maximum count (${ENGINE_INPUT_LIMITS.maxHistoryMessages} messages).`
      );
    }

    const validatedHistory: EngineChatHistoryItem[] = [];
    let totalHistoryChars = 0;

    for (const item of body.history) {
      if (!isPlainObject(item)) {
        invalidInput(
          'أحد عناصر سجل المحادثة غير صالح.',
          'Invalid item inside conversation history.'
        );
      }

      if (item.role !== 'user' && item.role !== 'assistant') {
        invalidInput(
          'دور الرسالة في سجل المحادثة غير مسموح به.',
          'Disallowed message role in conversation history.'
        );
      }

      if (typeof item.content !== 'string' || CONTROL_CHARS_REGEX.test(item.content)) {
        invalidInput(
          'محتوى إحدى رسائل السجل غير صالح.',
          'Invalid content in conversation history item.'
        );
      }

      const trimmedContent = item.content.trim();
      if (
        !trimmedContent ||
        trimmedContent.length > ENGINE_INPUT_LIMITS.maxMessageChars
      ) {
        invalidInput(
          'تحتوي رسالة في السجل على نص فارغ أو يتجاوز الحد المسموح.',
          'History item content is empty or exceeds maximum length.'
        );
      }

      totalHistoryChars += trimmedContent.length;
      if (totalHistoryChars > ENGINE_INPUT_LIMITS.maxHistoryTotalChars) {
        invalidInput(
          `إجمالي حجم سجل المحادثة يتجاوز الحد المسموح (${ENGINE_INPUT_LIMITS.maxHistoryTotalChars} حرف).`,
          `Total history length exceeds limit (${ENGINE_INPUT_LIMITS.maxHistoryTotalChars} characters).`
        );
      }

      validatedHistory.push({
        role: item.role,
        content: trimmedContent,
      });
    }

    history = validatedHistory;
  }

  let providerId: string | undefined;
  if (body.providerId !== undefined) {
    if (typeof body.providerId !== 'string') {
      invalidInput('معرف المزود غير صالح.', 'providerId must be a string.');
    }
    const cleanProvider = body.providerId.trim();
    if (cleanProvider) {
      if (
        cleanProvider.length > ENGINE_INPUT_LIMITS.maxIdentifierChars ||
        !SAFE_ID_REGEX.test(cleanProvider)
      ) {
        invalidInput('معرف المزود غير صالح.', 'Invalid providerId format.');
      }
      providerId = cleanProvider;
    }
  }

  let modelId: string | undefined;
  if (body.modelId !== undefined) {
    if (typeof body.modelId !== 'string') {
      invalidInput('معرف النموذج غير صالح.', 'modelId must be a string.');
    }
    const cleanModel = body.modelId.trim();
    if (cleanModel) {
      if (
        cleanModel.length > ENGINE_INPUT_LIMITS.maxIdentifierChars ||
        cleanModel.includes('..') ||
        !SAFE_MODEL_ID_REGEX.test(cleanModel)
      ) {
        invalidInput('معرف النموذج غير صالح.', 'Invalid modelId format.');
      }
      modelId = cleanModel;
    }
  }

  let temperature: number | undefined;
  if (body.temperature !== undefined) {
    if (
      typeof body.temperature !== 'number' ||
      !Number.isFinite(body.temperature) ||
      body.temperature < 0 ||
      body.temperature > 2
    ) {
      invalidInput(
        'قيمة temperature يجب أن تكون رقماً بين 0 و 2.',
        'temperature must be a finite number between 0 and 2.'
      );
    }
    temperature = body.temperature;
  }

  let maxTokens: number | undefined;
  if (body.maxTokens !== undefined) {
    if (
      typeof body.maxTokens !== 'number' ||
      !Number.isFinite(body.maxTokens) ||
      body.maxTokens < 1 ||
      body.maxTokens > ENGINE_INPUT_LIMITS.maxTokensCap
    ) {
      invalidInput(
        `قيمة maxTokens يجب أن تكون بين 1 و ${ENGINE_INPUT_LIMITS.maxTokensCap}.`,
        `maxTokens must be between 1 and ${ENGINE_INPUT_LIMITS.maxTokensCap}.`
      );
    }
    maxTokens = Math.floor(body.maxTokens);
  }

  return {
    conversationId,
    userId,
    message,
    history,
    projectContext: validateProjectContext(body.projectContext),
    memoryContext: validateMemoryContext(body.memoryContext),
    attachmentContexts: validateAttachmentContexts(body.attachmentContexts),
    webSources: validateWebSources(body.webSources),
    providerId,
    modelId,
    temperature,
    maxTokens,
  };
}

export function validateFileExtractRequestBody(body: unknown): {
  filename: string;
  mimeType?: string;
  base64Content: string;
} {
  if (!isPlainObject(body)) {
    invalidInput('صيغة طلب تحليل الملف غير صالحة.', 'Invalid file extract payload.');
  }
  const filename = assertCleanOptionalString(body.filename, 'filename', 180);
  if (!filename) {
    invalidInput('اسم الملف مطلوب.', 'filename is required.');
  }
  const mimeType = assertCleanOptionalString(body.mimeType, 'mimeType', 120);
  if (typeof body.base64Content !== 'string' || !body.base64Content.trim()) {
    invalidInput('محتوى الملف مطلوب.', 'base64Content is required.');
  }
  return {
    filename,
    mimeType,
    base64Content: body.base64Content,
  };
}

export function validateWebSearchRequestBody(body: unknown): {
  query: string;
  limit?: number;
} {
  if (!isPlainObject(body)) {
    invalidInput('صيغة طلب البحث غير صالحة.', 'Invalid web search payload.');
  }
  const query = assertCleanOptionalString(body.query, 'query', 240);
  if (!query || query.length < 2) {
    invalidInput(
      'يجب إدخال عبارة بحث من حرفين على الأقل.',
      'Search query must contain at least 2 characters.'
    );
  }
  let limit: number | undefined;
  if (body.limit !== undefined) {
    if (typeof body.limit !== 'number' || !Number.isFinite(body.limit)) {
      invalidInput('قيمة limit غير صالحة.', 'limit must be a number.');
    }
    limit = Math.max(1, Math.min(8, Math.floor(body.limit)));
  }
  return { query, limit };
}

export function validateAgentPlanRequestBody(body: unknown): {
  goal: string;
  projectId?: string;
} {
  if (!isPlainObject(body)) {
    invalidInput('صيغة طلب خطة الوكيل غير صالحة.', 'Invalid agent plan payload.');
  }
  const goal = assertCleanOptionalString(body.goal, 'goal', 600);
  if (!goal || goal.length < 3) {
    invalidInput('هدف المهمة مطلوب (3 أحرف على الأقل).', 'Goal is required (min 3 chars).');
  }
  const projectId = assertCleanOptionalString(body.projectId, 'projectId', 128);
  if (projectId && !SAFE_ID_REGEX.test(projectId)) {
    invalidInput('معرف المشروع غير صالح.', 'Invalid projectId.');
  }
  return { goal, projectId };
}

export function validateAgentExecuteRequestBody(body: unknown): {
  planId: string;
  approvalToken?: string;
  approved?: boolean;
} {
  if (!isPlainObject(body)) {
    invalidInput('صيغة طلب التنفيذ غير صالحة.', 'Invalid agent execute payload.');
  }
  const planId = assertCleanOptionalString(body.planId, 'planId', 80);
  if (!planId || !SAFE_ID_REGEX.test(planId)) {
    invalidInput('معرف الخطة planId غير صالح.', 'Invalid planId.');
  }
  const approvalToken =
    typeof body.approvalToken === 'string' ? body.approvalToken.trim() : undefined;
  const approved = body.approved === true;
  return { planId, approvalToken, approved };
}

export function validateStudioGenerateRequestBody(body: unknown): {
  topic: string;
  format: 'article' | 'post' | 'script';
  tone?: string;
} {
  if (!isPlainObject(body)) {
    invalidInput('صيغة طلب توليد المحتوى غير صالحة.', 'Invalid studio generate payload.');
  }
  const topic = assertCleanOptionalString(body.topic, 'topic', 400);
  if (!topic || topic.length < 3) {
    invalidInput('موضوع المسودة مطلوب (3 أحرف على الأقل).', 'Topic is required (min 3 chars).');
  }
  const rawFormat = body.format;
  const format =
    rawFormat === 'article' || rawFormat === 'post' || rawFormat === 'script'
      ? rawFormat
      : 'article';
  const tone = assertCleanOptionalString(body.tone, 'tone', 100);
  return { topic, format, tone };
}
