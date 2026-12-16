import type { EngineMessage } from '../types.ts';
import { DroeEngineError } from './ErrorHandler.ts';

export interface ContextPolicy {
  maxMessages: number;
  maxTotalChars: number;
  maxSingleMessageChars: number;
}

const DEFAULT_POLICY: ContextPolicy = {
  maxMessages: 24,
  maxTotalChars: 24_000,
  maxSingleMessageChars: 8_000,
};

export class ContextManager {
  private readonly policy: ContextPolicy;

  constructor(policy: Partial<ContextPolicy> = {}) {
    this.policy = { ...DEFAULT_POLICY, ...policy };
  }

  public validateUserInput(rawInput: unknown): string {
    if (typeof rawInput !== 'string') {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'يجب أن يكون نص الرسالة سلسلة نصية صالحة.',
        messageEn: 'Message must be a valid string.',
        retryable: false,
      });
    }

    const trimmed = rawInput.trim();
    if (!trimmed) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'لا يمكن إرسال رسالة فارغة.',
        messageEn: 'Message cannot be empty.',
        retryable: false,
      });
    }

    if (trimmed.length > this.policy.maxSingleMessageChars) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `الرسالة أطول من الحد المسموح (${this.policy.maxSingleMessageChars} حرف).`,
        messageEn: `Message exceeds maximum length (${this.policy.maxSingleMessageChars} characters).`,
        retryable: false,
      });
    }

    return trimmed;
  }

  public selectContextWindow(history: EngineMessage[]): EngineMessage[] {
    if (history.length === 0) {
      return [];
    }

    const boundedCount = history.slice(-this.policy.maxMessages);
    const selected: EngineMessage[] = [];
    let runningChars = 0;

    for (let i = boundedCount.length - 1; i >= 0; i -= 1) {
      const msg = boundedCount[i];
      if (runningChars + msg.content.length > this.policy.maxTotalChars && selected.length > 0) {
        break;
      }
      runningChars += msg.content.length;
      selected.unshift(msg);
    }

    return selected;
  }
}
