import type { EngineErrorCode, EngineErrorPayload } from '../types.ts';

const SECRET_LIKE_PATTERN =
  /(?:Bearer\s+[A-Za-z0-9._-]+|sk-[A-Za-z0-9_-]{8,}|gsk_[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{12,}|gh[pous]_[A-Za-z0-9]{12,})/gi;

export function sanitizePublicMessage(text: string, fallback: string): string {
  const cleaned = text.replace(SECRET_LIKE_PATTERN, '[REDACTED]').trim();
  return cleaned || fallback;
}

export class DroeEngineError extends Error {
  public readonly code: EngineErrorCode;
  public readonly messageAr: string;
  public readonly messageEn: string;
  public readonly retryable: boolean;

  constructor(payload: EngineErrorPayload, cause?: unknown) {
    const safeEn = sanitizePublicMessage(
      payload.messageEn,
      'An engine error occurred.'
    );
    const safeAr = sanitizePublicMessage(
      payload.messageAr,
      'حدث خطأ في محرك DROE.'
    );
    super(safeEn, cause ? { cause } : undefined);
    this.name = 'DroeEngineError';
    this.code = payload.code;
    this.messageAr = safeAr;
    this.messageEn = safeEn;
    this.retryable = Boolean(payload.retryable);
  }

  public toPayload(): EngineErrorPayload {
    return {
      code: this.code,
      messageAr: this.messageAr,
      messageEn: this.messageEn,
      retryable: this.retryable,
    };
  }
}

export class ErrorHandler {
  public handle(error: unknown): EngineErrorPayload {
    if (error instanceof DroeEngineError) {
      return error.toPayload();
    }

    if (
      (error instanceof DOMException || error instanceof Error) &&
      error.name === 'AbortError'
    ) {
      return {
        code: 'ABORTED',
        messageAr: 'تم إيقاف التوليد بناءً على طلب المستخدم.',
        messageEn: 'Generation was stopped by the user.',
        retryable: false,
      };
    }

    if (
      (error instanceof DOMException || error instanceof Error) &&
      error.name === 'TimeoutError'
    ) {
      return {
        code: 'TIMEOUT',
        messageAr: 'انتهت المهلة الزمنية للطلب قبل اكتمال الاستجابة.',
        messageEn: 'Request timed out before a complete response was received.',
        retryable: true,
      };
    }

    // Never forward arbitrary internal Error.message or stack traces to clients
    return {
      code: 'INTERNAL_ERROR',
      messageAr: 'حدث خطأ داخلي غير متوقع في نواة المحرك.',
      messageEn: 'An unexpected internal engine error occurred.',
      retryable: false,
    };
  }

  public getHttpStatus(code: EngineErrorCode): number {
    switch (code) {
      case 'INVALID_INPUT':
        return 400;
      case 'APPROVAL_REQUIRED':
        return 403;
      case 'MODEL_NOT_CONFIGURED':
        return 503;
      case 'PROVIDER_UNAVAILABLE':
        return 502;
      case 'RATE_LIMITED':
        return 429;
      case 'TIMEOUT':
        return 504;
      case 'ABORTED':
        return 499;
      default:
        return 500;
    }
  }
}
