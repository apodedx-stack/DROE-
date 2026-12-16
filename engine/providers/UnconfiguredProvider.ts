import { DroeEngineError } from '../core/ErrorHandler.ts';
import type {
  EngineStreamChunk,
  ModelDescriptor,
  ModelProvider,
  ProviderGenerateInput,
} from '../types.ts';

/**
 * Default honest provider used until a real open-weight or custom DROE model
 * is configured on the server via environment variables.
 */
export class UnconfiguredProvider implements ModelProvider {
  public readonly id = 'unconfigured';
  public readonly providerType = 'unconfigured' as const;
  public readonly displayName = 'No Model Connected Yet';

  public isAvailable(): boolean {
    return false;
  }

  public listModels(): ModelDescriptor[] {
    return [];
  }

  public async *generateStream(
    _input: ProviderGenerateInput
  ): AsyncIterable<EngineStreamChunk> {
    throw new DroeEngineError({
      code: 'MODEL_NOT_CONFIGURED',
      messageAr: 'لم يتم ربط أي نموذج لغوي فعلي بالمحرك بعد.',
      messageEn: 'No language model is connected to DROE AI ENGINE yet.',
      retryable: false,
    });
  }
}
