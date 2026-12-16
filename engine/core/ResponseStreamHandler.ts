import type { EngineStreamChunk, StreamCallbacks } from '../types.ts';
import { DroeEngineError } from './ErrorHandler.ts';

export interface StreamConsumptionResult {
  requestId: string;
  fullText: string;
  providerId: string;
  modelId: string;
  finishReason: 'stop' | 'length' | 'aborted';
}

function createAbortOrTimeoutError(signal: AbortSignal): DroeEngineError {
  const reason = signal.reason;
  if (
    (reason instanceof DOMException || reason instanceof Error) &&
    reason.name === 'TimeoutError'
  ) {
    return new DroeEngineError({
      code: 'TIMEOUT',
      messageAr: 'انتهت المهلة الزمنية للطلب قبل اكتمال الاستجابة.',
      messageEn: 'Request timed out before a complete response was received.',
      retryable: true,
    });
  }

  return new DroeEngineError({
    code: 'ABORTED',
    messageAr: 'تم إيقاف التوليد بناءً على طلب المستخدم.',
    messageEn: 'Generation was stopped by the user.',
    retryable: false,
  });
}

export class ResponseStreamHandler {
  public async consume(
    stream: AsyncIterable<EngineStreamChunk>,
    signal: AbortSignal,
    callbacks: StreamCallbacks = {}
  ): Promise<StreamConsumptionResult> {
    if (signal.aborted) {
      throw createAbortOrTimeoutError(signal);
    }

    let fullText = '';
    let requestId = '';
    let providerId = '';
    let modelId = '';
    let finishReason: 'stop' | 'length' | 'aborted' = 'stop';
    let started = false;

    const iterator = stream[Symbol.asyncIterator]();

    const nextWithAbort = (): Promise<IteratorResult<EngineStreamChunk>> => {
      if (signal.aborted) {
        return Promise.reject(createAbortOrTimeoutError(signal));
      }

      return new Promise<IteratorResult<EngineStreamChunk>>((resolve, reject) => {
        const onAbort = () => {
          reject(createAbortOrTimeoutError(signal));
        };

        signal.addEventListener('abort', onAbort, { once: true });

        iterator.next().then(
          (res) => {
            signal.removeEventListener('abort', onAbort);
            resolve(res);
          },
          (err) => {
            signal.removeEventListener('abort', onAbort);
            reject(err);
          }
        );
      });
    };

    try {
      while (true) {
        const step = await nextWithAbort();
        if (step.done) {
          break;
        }

        if (signal.aborted) {
          throw createAbortOrTimeoutError(signal);
        }

        const chunk = step.value;
        requestId = chunk.requestId || requestId;
        providerId = chunk.providerId || providerId;
        modelId = chunk.modelId || modelId;

        if (chunk.type === 'start' && !started) {
          started = true;
          callbacks.onStart?.({ requestId, providerId, modelId });
        } else if (chunk.type === 'delta' && chunk.delta) {
          if (!started) {
            started = true;
            callbacks.onStart?.({ requestId, providerId, modelId });
          }
          fullText += chunk.delta;
          callbacks.onDelta?.(chunk.delta);
        } else if (chunk.type === 'done') {
          finishReason = chunk.finishReason ?? 'stop';
        }
      }
    } catch (error) {
      await iterator.return?.().catch(() => {});
      throw error;
    }

    const result: StreamConsumptionResult = {
      requestId,
      fullText,
      providerId,
      modelId,
      finishReason,
    };

    callbacks.onDone?.(result);
    return result;
  }
}
