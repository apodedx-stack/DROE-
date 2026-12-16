import { DroeEngineError } from '../core/ErrorHandler.ts';
import type { EngineChatHistoryItem, EngineChatRequest } from '../types.ts';

export const ENGINE_INPUT_LIMITS = {
  maxConversationIdChars: 128,
  maxMessageChars: 8_000,
  maxHistoryMessages: 30,
  maxHistoryTotalChars: 24_000,
  maxIdentifierChars: 100,
  maxTokensCap: 4_096,
} as const;

const SAFE_ID_REGEX = /^[a-zA-Z0-9._:-]+$/;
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
        !SAFE_ID_REGEX.test(cleanModel)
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
    message,
    history,
    providerId,
    modelId,
    temperature,
    maxTokens,
  };
}
