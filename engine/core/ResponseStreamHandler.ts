import type { EngineStreamChunk, StreamCallbacks } from '../types.ts';
import { DroeEngineError } from './ErrorHandler.ts';

export interface StreamConsumptionResult {
  requestId: string;
  fullText: string;
  providerId: string;
  modelId: string;
  finishReason: 'stop' | 'length' | 'aborted';
}

export class ResponseStreamHandler {
  public async consume(
    stream: AsyncIterable<EngineStreamChunk>,
    signal: AbortSignal,
    callbacks: StreamCallbacks = {}
  ): Promise<StreamConsumptionResult> {
    let fullText = '';
    let requestId = '';
    let providerId = '';
    let modelId = '';
    let finishReason: 'stop' | 'length' | 'aborted' = 'stop';
    let started = false;

    for await (const chunk of stream) {
      if (signal.aborted) {
        throw new DroeEngineError({
          code: 'ABORTED',
          messageAr: 'تم إيقاف التوليد بناءً على طلب المستخدم.',
          messageEn: 'Generation was stopped by the user.',
          retryable: false,
        });
      }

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
