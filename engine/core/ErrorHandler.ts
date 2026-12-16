import type { EngineErrorCode, EngineErrorPayload } from '../types.ts';

export class DroeEngineError extends Error {
  public readonly code: EngineErrorCode;
  public readonly messageAr: string;
  public readonly messageEn: string;
  public readonly retryable: boolean;

  constructor(payload: EngineErrorPayload, cause?: unknown) {
    super(payload.messageEn, cause ? { cause } : undefined);
    this.name = 'DroeEngineError';
    this.code = payload.code;
    this.messageAr = payload.messageAr;
    this.messageEn = payload.messageEn;
    this.retryable = payload.retryable;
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

    if (error instanceof DOMException && error.name === 'AbortError') {
      return {
        code: 'ABORTED',
        messageAr: 'تم إيقاف التوليد بناءً على طلب المستخدم.',
        messageEn: 'Generation was stopped by the user.',
        retryable: false,
      };
    }

    if (error instanceof Error && error.name === 'AbortError') {
      return {
        code: 'ABORTED',
        messageAr: 'تم إيقاف التوليد بناءً على طلب المستخدم.',
        messageEn: 'Generation was stopped by the user.',
        retryable: false,
      };
    }

    if (error instanceof Error && error.name === 'TimeoutError') {
      return {
        code: 'TIMEOUT',
        messageAr: 'انتهت مهلة الاتصال بمزود النموذج اللغوي.',
        messageEn: 'Timed out waiting for the language model provider.',
        retryable: true,
      };
    }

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
