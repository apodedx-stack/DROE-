import { OpenWeightHttpProvider } from './OpenWeightHttpProvider.ts';

/**
 * Dedicated provider slot for DROE's own custom/fine-tuned open-weight model.
 * Shares the streaming adapter contract while isolating custom model env configuration.
 */
export class DroeCustomModelProvider extends OpenWeightHttpProvider {
  constructor() {
    super({
      id: 'droe-custom',
      providerType: 'droe-custom',
      displayName: 'DROE Custom Model (Future Fine-Tuned Open-Weight)',
      catalogModels: [
        {
          id: 'droe-core-custom-v1',
          name: 'DROE Custom Model (Planned Slot)',
          providerId: 'droe-custom',
          providerType: 'droe-custom',
          family: 'droe-custom',
          contextWindow: 32768,
          minRamGb: 2.5,
          capabilities: ['streaming', 'arabic', 'english', 'reasoning'],
          isConfigured: false,
        },
      ],
    });
  }

  protected override getEndpointUrl(): string {
    return process.env.DROE_CUSTOM_MODEL_ENDPOINT?.trim() ?? '';
  }

  protected override getApiKey(): string {
    return process.env.DROE_CUSTOM_MODEL_API_KEY?.trim() ?? '';
  }

  protected override getDefaultModelId(): string {
    return process.env.DROE_CUSTOM_MODEL_ID?.trim() ?? '';
  }
}
