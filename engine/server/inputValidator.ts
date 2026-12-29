import { DroeEngineError } from '../core/ErrorHandler.ts';
import type {
  AssetKind,
  AssetScope,
  EngineAttachmentContextItem,
  EngineChatHistoryItem,
  EngineChatMode,
  EngineChatRequest,
  EngineMemoryContextItem,
  EngineProjectContext,
  EngineWebSourceItem,
  PrivacyTier,
  RoutingPreference,
  TaskIntent,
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

const VALID_TASK_INTENTS: readonly TaskIntent[] = [
  'chat',
  'reasoning',
  'coding',
  'research',
  'multimodal',
  'studio',
  'agent',
];
const VALID_ROUTING_PREFERENCES: readonly RoutingPreference[] = [
  'local-first',
  'free-first',
  'quality-first',
  'latency-first',
];
const VALID_PRIVACY_TIERS: readonly PrivacyTier[] = [
  'local',
  'self_hosted',
  'external_api',
];

function parseOptionalTaskIntent(raw: unknown): TaskIntent | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    invalidInput('قيمة taskIntent غير صالحة.', 'taskIntent must be a string.');
  }
  const clean = raw.trim();
  if (!clean) return undefined;
  if (!(VALID_TASK_INTENTS as readonly string[]).includes(clean)) {
    invalidInput(
      `قيمة taskIntent غير مدعومة. المسموح: ${VALID_TASK_INTENTS.join(', ')}.`,
      `Unsupported taskIntent value. Allowed: ${VALID_TASK_INTENTS.join(', ')}.`
    );
  }
  return clean as TaskIntent;
}

function parseOptionalRoutingPreference(raw: unknown): RoutingPreference | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    invalidInput(
      'قيمة routingPreference غير صالحة.',
      'routingPreference must be a string.'
    );
  }
  const clean = raw.trim();
  if (!clean) return undefined;
  if (!(VALID_ROUTING_PREFERENCES as readonly string[]).includes(clean)) {
    invalidInput(
      `قيمة routingPreference غير مدعومة. المسموح: ${VALID_ROUTING_PREFERENCES.join(', ')}.`,
      `Unsupported routingPreference value. Allowed: ${VALID_ROUTING_PREFERENCES.join(', ')}.`
    );
  }
  return clean as RoutingPreference;
}

function parseOptionalPrivacyTier(raw: unknown): PrivacyTier | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    invalidInput(
      'قيمة privacyBoundary غير صالحة.',
      'privacyBoundary must be a string.'
    );
  }
  const clean = raw.trim();
  if (!clean) return undefined;
  if (!(VALID_PRIVACY_TIERS as readonly string[]).includes(clean)) {
    invalidInput(
      `قيمة privacyBoundary غير مدعومة. المسموح: ${VALID_PRIVACY_TIERS.join(', ')}.`,
      `Unsupported privacyBoundary value. Allowed: ${VALID_PRIVACY_TIERS.join(', ')}.`
    );
  }
  return clean as PrivacyTier;
}

function parseOptionalProviderId(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    invalidInput('معرف المزود غير صالح.', 'providerId must be a string.');
  }
  const cleanProvider = raw.trim();
  if (!cleanProvider) return undefined;
  if (
    cleanProvider.length > ENGINE_INPUT_LIMITS.maxIdentifierChars ||
    !SAFE_ID_REGEX.test(cleanProvider)
  ) {
    invalidInput('معرف المزود غير صالح.', 'Invalid providerId format.');
  }
  return cleanProvider;
}

function parseOptionalModelId(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    invalidInput('معرف النموذج غير صالح.', 'modelId must be a string.');
  }
  const cleanModel = raw.trim();
  if (!cleanModel) return undefined;
  if (
    cleanModel.length > ENGINE_INPUT_LIMITS.maxIdentifierChars ||
    cleanModel.includes('..') ||
    !SAFE_MODEL_ID_REGEX.test(cleanModel)
  ) {
    invalidInput('معرف النموذج غير صالح.', 'Invalid modelId format.');
  }
  return cleanModel;
}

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

  let mode: EngineChatMode | undefined;
  if (body.mode !== undefined) {
    if (typeof body.mode !== 'string') {
      invalidInput('قيمة mode غير صالحة.', 'mode must be a string.');
    }
    const cleanMode = body.mode.trim();
    if (cleanMode) {
      if (cleanMode !== 'default' && cleanMode !== 'developer') {
        invalidInput(
          'قيمة mode غير مدعومة. المسموح: default أو developer.',
          'Unsupported mode value. Allowed: default or developer.'
        );
      }
      mode = cleanMode;
    }
  }

  const taskIntent = parseOptionalTaskIntent(body.taskIntent);
  const routingPreference = parseOptionalRoutingPreference(body.routingPreference);
  const privacyBoundary = parseOptionalPrivacyTier(body.privacyBoundary);
  const assetIds = parseOptionalAssetIds(body.assetIds);

  return {
    conversationId,
    userId,
    message,
    history,
    mode,
    projectContext: validateProjectContext(body.projectContext),
    memoryContext: validateMemoryContext(body.memoryContext),
    attachmentContexts: validateAttachmentContexts(body.attachmentContexts),
    webSources: validateWebSources(body.webSources),
    providerId,
    modelId,
    taskIntent,
    routingPreference,
    privacyBoundary,
    assetIds,
    temperature,
    maxTokens,
  };
}

const VALID_ASSET_KINDS: readonly AssetKind[] = [
  'file',
  'image',
  'audio',
  'video',
  'draft',
  'report',
];

function parseOptionalAssetIds(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    invalidInput('قائمة assetIds يجب أن تكون مصفوفة.', 'assetIds must be an array.');
  }
  const result: string[] = [];
  for (const item of raw.slice(0, 8)) {
    if (typeof item !== 'string') {
      invalidInput('معرف أصل غير صالح في assetIds.', 'Invalid assetId in assetIds.');
    }
    const clean = item.trim();
    if (!clean) continue;
    if (
      clean.length > ENGINE_INPUT_LIMITS.maxConversationIdChars ||
      clean.includes('..') ||
      !SAFE_ID_REGEX.test(clean)
    ) {
      invalidInput('تنسيق assetId غير صالح.', 'Invalid assetId format.');
    }
    result.push(clean);
  }
  return result.length > 0 ? result : undefined;
}

function parseOptionalAssetKind(raw: unknown): AssetKind | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    invalidInput('قيمة kind غير صالحة.', 'kind must be a string.');
  }
  const clean = raw.trim();
  if (!clean) return undefined;
  if (!(VALID_ASSET_KINDS as readonly string[]).includes(clean)) {
    invalidInput(
      `قيمة kind غير مدعومة. المسموح: ${VALID_ASSET_KINDS.join(', ')}.`,
      `Unsupported kind value. Allowed: ${VALID_ASSET_KINDS.join(', ')}.`
    );
  }
  return clean as AssetKind;
}

function parseLibraryScope(raw: Record<string, unknown>): AssetScope {
  const userId =
    assertCleanOptionalString(raw.userId, 'userId', ENGINE_INPUT_LIMITS.maxIdentifierChars) ??
    'local-user';
  if (!SAFE_ID_REGEX.test(userId)) {
    invalidInput('تنسيق userId غير صالح.', 'Invalid userId format.');
  }
  let mode: EngineChatMode = 'default';
  if (raw.mode !== undefined) {
    if (raw.mode !== 'default' && raw.mode !== 'developer') {
      invalidInput(
        'قيمة mode غير مدعومة. المسموح: default أو developer.',
        'Unsupported mode value. Allowed: default or developer.'
      );
    }
    mode = raw.mode;
  }
  const projectId = assertCleanOptionalString(raw.projectId, 'projectId', 128);
  if (projectId && !SAFE_ID_REGEX.test(projectId)) {
    invalidInput('معرف المشروع غير صالح.', 'Invalid projectId format.');
  }
  return { userId, mode, ...(projectId ? { projectId } : {}) };
}

export function validateLibraryAssetUploadBody(body: unknown): {
  filename: string;
  mimeType?: string;
  base64Content: string;
  kind?: AssetKind;
  scope: AssetScope;
} {
  if (!isPlainObject(body)) {
    invalidInput('صيغة طلب رفع الأصل غير صالحة.', 'Invalid library asset upload payload.');
  }
  const file = validateFileExtractRequestBody(body);
  return {
    ...file,
    kind: parseOptionalAssetKind(body.kind),
    scope: parseLibraryScope(body),
  };
}

export function validateLibraryScopeQuery(query: unknown): {
  scope: AssetScope;
  kind?: AssetKind;
  query?: string;
  limit?: number;
} {
  const raw = isPlainObject(query) ? query : {};
  const limitRaw = typeof raw.limit === 'string' ? Number.parseInt(raw.limit, 10) : raw.limit;
  const limit =
    typeof limitRaw === 'number' && Number.isFinite(limitRaw)
      ? Math.max(1, Math.min(Math.floor(limitRaw), 200))
      : undefined;
  return {
    scope: parseLibraryScope(raw),
    kind: parseOptionalAssetKind(raw.kind),
    query: assertCleanOptionalString(raw.query, 'query', 160),
    limit,
  };
}

export function validateLibraryAssetIdParam(rawId: unknown): string {
  if (typeof rawId !== 'string') {
    invalidInput('معرف الأصل مطلوب.', 'assetId parameter is required.');
  }
  const clean = rawId.trim();
  if (
    !clean ||
    clean.length > ENGINE_INPUT_LIMITS.maxConversationIdChars ||
    clean.includes('..') ||
    !SAFE_ID_REGEX.test(clean)
  ) {
    invalidInput('معرف الأصل غير صالح.', 'Invalid assetId parameter.');
  }
  return clean;
}

export function validateLibrarySearchBody(body: unknown): {
  query: string;
  scope: AssetScope;
  assetIds?: string[];
  limit?: number;
} {
  if (!isPlainObject(body)) {
    invalidInput('صيغة طلب البحث في المكتبة غير صالحة.', 'Invalid library search payload.');
  }
  const query = assertCleanOptionalString(body.query, 'query', 300);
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
    limit = Math.max(1, Math.min(Math.floor(body.limit), 12));
  }
  return {
    query,
    scope: parseLibraryScope(body),
    assetIds: parseOptionalAssetIds(body.assetIds),
    limit,
  };
}

export function validateContextDigestQuery(query: unknown): {
  conversationId: string;
  userId: string;
  projectId?: string;
  mode: EngineChatMode;
} {
  if (!isPlainObject(query)) {
    invalidInput('معاملات ملخص الجلسة مطلوبة.', 'Digest query parameters are required.');
  }
  const conversationId = assertCleanOptionalString(
    query.conversationId,
    'conversationId',
    ENGINE_INPUT_LIMITS.maxConversationIdChars
  );
  if (!conversationId || !SAFE_ID_REGEX.test(conversationId)) {
    invalidInput('معرف المحادثة conversationId غير صالح.', 'Invalid conversationId.');
  }
  const scope = parseLibraryScope(query);
  return {
    conversationId,
    userId: scope.userId,
    projectId: scope.projectId,
    mode: scope.mode,
  };
}

export function validateGatewayRoutePreviewBody(body: unknown): {
  message: string;
  mode?: EngineChatMode;
  requestedIntent?: TaskIntent;
  attachmentContexts?: EngineAttachmentContextItem[];
  webSources?: EngineWebSourceItem[];
  requestedProviderId?: string;
  requestedModelId?: string;
  routingPreference?: RoutingPreference;
  privacyBoundary?: PrivacyTier;
} {
  if (!isPlainObject(body)) {
    invalidInput(
      'صيغة طلب معاينة التوجيه غير صالحة.',
      'Invalid gateway route-preview payload.'
    );
  }

  if (typeof body.message !== 'string' || CONTROL_CHARS_REGEX.test(body.message)) {
    invalidInput(
      'يجب أن يكون نص الرسالة سلسلة نصية صالحة.',
      'Message must be a valid string.'
    );
  }
  const message = body.message.trim();
  if (!message) {
    invalidInput('لا يمكن معاينة توجيه رسالة فارغة.', 'Message cannot be empty.');
  }
  if (message.length > ENGINE_INPUT_LIMITS.maxMessageChars) {
    invalidInput(
      `الرسالة أطول من الحد المسموح (${ENGINE_INPUT_LIMITS.maxMessageChars} حرف).`,
      `Message exceeds maximum length (${ENGINE_INPUT_LIMITS.maxMessageChars} characters).`
    );
  }

  let mode: EngineChatMode | undefined;
  if (body.mode !== undefined) {
    if (typeof body.mode !== 'string') {
      invalidInput('قيمة mode غير صالحة.', 'mode must be a string.');
    }
    const cleanMode = body.mode.trim();
    if (cleanMode) {
      if (cleanMode !== 'default' && cleanMode !== 'developer') {
        invalidInput(
          'قيمة mode غير مدعومة. المسموح: default أو developer.',
          'Unsupported mode value. Allowed: default or developer.'
        );
      }
      mode = cleanMode;
    }
  }

  return {
    message,
    mode,
    requestedIntent: parseOptionalTaskIntent(body.taskIntent),
    attachmentContexts: validateAttachmentContexts(body.attachmentContexts),
    webSources: validateWebSources(body.webSources),
    requestedProviderId: parseOptionalProviderId(body.providerId),
    requestedModelId: parseOptionalModelId(body.modelId),
    routingPreference: parseOptionalRoutingPreference(body.routingPreference),
    privacyBoundary: parseOptionalPrivacyTier(body.privacyBoundary),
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

function parseAgentScope(rawMode: unknown, rawConversationId: unknown): {
  mode: 'default' | 'developer';
  conversationId: string;
} {
  if (rawMode !== 'default' && rawMode !== 'developer') {
    invalidInput(
      'يجب تحديد mode صالح (default أو developer).',
      'Valid mode (default or developer) is required.'
    );
  }
  const conversationId = assertCleanOptionalString(
    rawConversationId,
    'conversationId',
    128
  );
  if (!conversationId || !SAFE_ID_REGEX.test(conversationId)) {
    invalidInput(
      'معرف المحادثة conversationId مطلوب وغير صالح.',
      'Valid conversationId is required.'
    );
  }
  return { mode: rawMode, conversationId };
}

export function validateAgentScopeQuery(query: unknown): {
  mode: 'default' | 'developer';
  conversationId: string;
} {
  if (!isPlainObject(query)) {
    invalidInput('معاملات النطاق مطلوبة.', 'Scope query parameters are required.');
  }
  return parseAgentScope(query.mode, query.conversationId);
}

export function validateAgentPlanRequestBody(body: unknown): {
  goal: string;
  projectId?: string;
  mode: 'default' | 'developer';
  conversationId: string;
} {
  if (!isPlainObject(body)) {
    invalidInput('صيغة طلب خطة الوكيل غير صالحة.', 'Invalid agent plan payload.');
  }
  const scope = parseAgentScope(body.mode, body.conversationId);
  const goal = assertCleanOptionalString(body.goal, 'goal', 600);
  if (!goal || goal.length < 3) {
    invalidInput('هدف المهمة مطلوب (3 أحرف على الأقل).', 'Goal is required (min 3 chars).');
  }
  const projectId = assertCleanOptionalString(body.projectId, 'projectId', 128);
  if (projectId && !SAFE_ID_REGEX.test(projectId)) {
    invalidInput('معرف المشروع غير صالح.', 'Invalid projectId.');
  }
  return { goal, projectId, ...scope };
}

export function validateAgentExecuteRequestBody(body: unknown): {
  planId: string;
  mode?: 'default' | 'developer';
  conversationId?: string;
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
  const mode =
    body.mode === 'developer' ? 'developer' : body.mode === 'default' ? 'default' : undefined;
  const conversationId = assertCleanOptionalString(
    body.conversationId,
    'conversationId',
    128
  );
  if (conversationId && !SAFE_ID_REGEX.test(conversationId)) {
    invalidInput('معرف المحادثة conversationId غير صالح.', 'Invalid conversationId.');
  }
  const approvalToken =
    typeof body.approvalToken === 'string'
      ? body.approvalToken.trim().slice(0, 128)
      : undefined;
  const approved = body.approved === true;
  return { planId, mode, conversationId, approvalToken, approved };
}

export function validateAgentStepExecuteRequestBody(body: unknown): {
  planId: string;
  stepId: string;
  mode: 'default' | 'developer';
  conversationId: string;
  approvalToken?: string;
  approved?: boolean;
  extraConfirmed?: boolean;
} {
  if (!isPlainObject(body)) {
    invalidInput('صيغة طلب تنفيذ الخطوة غير صالحة.', 'Invalid agent step execute payload.');
  }
  const scope = parseAgentScope(body.mode, body.conversationId);
  const planId = assertCleanOptionalString(body.planId, 'planId', 80);
  if (!planId || !SAFE_ID_REGEX.test(planId)) {
    invalidInput('معرف الخطة planId غير صالح.', 'Invalid planId.');
  }
  const stepId = assertCleanOptionalString(body.stepId, 'stepId', 80);
  if (!stepId || !SAFE_ID_REGEX.test(stepId)) {
    invalidInput('معرف الخطوة stepId غير صالح.', 'Invalid stepId.');
  }
  const approvalToken =
    typeof body.approvalToken === 'string'
      ? body.approvalToken.trim().slice(0, 128)
      : undefined;
  const approved =
    typeof body.approved === 'boolean' ? body.approved : undefined;
  const extraConfirmed = body.extraConfirmed === true;
  return { planId, stepId, ...scope, approvalToken, approved, extraConfirmed };
}

export function validateAgentStepRejectRequestBody(body: unknown): {
  planId: string;
  stepId: string;
  mode: 'default' | 'developer';
  conversationId: string;
  reason?: string;
} {
  if (!isPlainObject(body)) {
    invalidInput('صيغة طلب رفض الخطوة غير صالحة.', 'Invalid agent step reject payload.');
  }
  const scope = parseAgentScope(body.mode, body.conversationId);
  const planId = assertCleanOptionalString(body.planId, 'planId', 80);
  if (!planId || !SAFE_ID_REGEX.test(planId)) {
    invalidInput('معرف الخطة planId غير صالح.', 'Invalid planId.');
  }
  const stepId = assertCleanOptionalString(body.stepId, 'stepId', 80);
  if (!stepId || !SAFE_ID_REGEX.test(stepId)) {
    invalidInput('معرف الخطوة stepId غير صالح.', 'Invalid stepId.');
  }
  const reason = assertCleanOptionalString(body.reason, 'reason', 240);
  return { planId, stepId, ...scope, reason };
}

export function validateAgentStepReissueRequestBody(body: unknown): {
  planId: string;
  stepId: string;
  mode: 'default' | 'developer';
  conversationId: string;
} {
  if (!isPlainObject(body)) {
    invalidInput('صيغة طلب إعادة إصدار رمز الموافقة غير صالحة.', 'Invalid agent step reissue payload.');
  }
  const scope = parseAgentScope(body.mode, body.conversationId);
  const planId = assertCleanOptionalString(body.planId, 'planId', 80);
  if (!planId || !SAFE_ID_REGEX.test(planId)) {
    invalidInput('معرف الخطة planId غير صالح.', 'Invalid planId.');
  }
  const stepId = assertCleanOptionalString(body.stepId, 'stepId', 80);
  if (!stepId || !SAFE_ID_REGEX.test(stepId)) {
    invalidInput('معرف الخطوة stepId غير صالح.', 'Invalid stepId.');
  }
  return { planId, stepId, ...scope };
}

export function validateAgentPlanCancelRequestBody(body: unknown): {
  planId: string;
  mode: 'default' | 'developer';
  conversationId: string;
  reason?: string;
} {
  if (!isPlainObject(body)) {
    invalidInput('صيغة طلب إلغاء الخطة غير صالحة.', 'Invalid agent plan cancel payload.');
  }
  const scope = parseAgentScope(body.mode, body.conversationId);
  const planId = assertCleanOptionalString(body.planId, 'planId', 80);
  if (!planId || !SAFE_ID_REGEX.test(planId)) {
    invalidInput('معرف الخطة planId غير صالح.', 'Invalid planId.');
  }
  const reason = assertCleanOptionalString(body.reason, 'reason', 240);
  return { planId, ...scope, reason };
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
