import { OpenWeightHttpProvider } from './OpenWeightHttpProvider.ts';

/**
 * Dedicated provider slot for DROE's own custom/fine-tuned open-weight model.
 * Shares the streaming adapter contract while isolating custom model env configuration.
 */
export class DroeCustomModelProvider extends OpenWeightHttpProvider {
  constructor() {
    const customModelId = process.env.DROE_CUSTOM_MODEL_ID?.trim() || 'droe-core-custom-v1';
    super({
      id: 'droe-custom',
      providerType: 'droe-custom',
      displayName: 'DROE Custom Model (Future Fine-Tuned Open-Weight)',
      endpointUrl: process.env.DROE_CUSTOM_MODEL_ENDPOINT?.trim() ?? '',
      apiKey: process.env.DROE_CUSTOM_MODEL_API_KEY?.trim() ?? '',
      defaultModelId: process.env.DROE_CUSTOM_MODEL_ID?.trim() ?? '',
      catalogModels: [
        {
          id: customModelId,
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
}
