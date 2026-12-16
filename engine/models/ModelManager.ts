import type { ModelDescriptor, ModelProvider } from '../types.ts';
import { DroeEngineError } from '../core/ErrorHandler.ts';

export class ModelManager {
  private readonly providers = new Map<string, ModelProvider>();
  private defaultProviderId: string;
  private defaultModelId: string;

  constructor(params: {
    defaultProviderId?: string;
    defaultModelId?: string;
  } = {}) {
    this.defaultProviderId =
      params.defaultProviderId ?? process.env.DROE_ACTIVE_PROVIDER?.trim() ?? 'unconfigured';
    this.defaultModelId =
      params.defaultModelId ?? process.env.DROE_ACTIVE_MODEL?.trim() ?? '';
  }

  public registerProvider(provider: ModelProvider): void {
    this.providers.set(provider.id, provider);
  }

  public listProviders(): Array<{
    id: string;
    providerType: string;
    displayName: string;
    available: boolean;
  }> {
    return Array.from(this.providers.values()).map((provider) => ({
      id: provider.id,
      providerType: provider.providerType,
      displayName: provider.displayName,
      available: provider.isAvailable(),
    }));
  }

  public listModels(): ModelDescriptor[] {
    const models: ModelDescriptor[] = [];
    for (const provider of this.providers.values()) {
      models.push(...provider.listModels());
    }
    return models;
  }

  public resolveProviderAndModel(params: {
    requestedProviderId?: string;
    requestedModelId?: string;
  } = {}): { provider: ModelProvider; modelId: string } {
    const providerId = params.requestedProviderId?.trim() || this.defaultProviderId;
    const provider = this.providers.get(providerId);

    if (!provider) {
      throw new DroeEngineError({
        code: 'MODEL_NOT_CONFIGURED',
        messageAr: `مزود النماذج "${providerId}" غير مسجل أو غير مهيأ حالياً.`,
        messageEn: `Model provider "${providerId}" is not registered or configured.`,
        retryable: false,
      });
    }

    if (!provider.isAvailable()) {
      throw new DroeEngineError({
        code: 'MODEL_NOT_CONFIGURED',
        messageAr: 'لم يتم ربط نموذج لغوي فعلي أو ضبط عنوان التشغيل في متغيرات البيئة بعد.',
        messageEn: 'No active language model or endpoint is configured in server environment variables yet.',
        retryable: false,
      });
    }

    const models = provider.listModels();
    const chosenModelId =
      params.requestedModelId?.trim() ||
      this.defaultModelId ||
      models[0]?.id ||
      '';

    if (!chosenModelId) {
      throw new DroeEngineError({
        code: 'MODEL_NOT_CONFIGURED',
        messageAr: 'لم يتم تحديد معرف نموذج نشط للتشغيل.',
        messageEn: 'No active model identifier is configured.',
        retryable: false,
      });
    }

    return { provider, modelId: chosenModelId };
  }
}
