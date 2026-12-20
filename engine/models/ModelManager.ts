import type { ModelDescriptor, ModelProvider } from '../types.ts';
import { DroeEngineError } from '../core/ErrorHandler.ts';

export class ModelManager {
  private readonly providers = new Map<string, ModelProvider>();
  private pinnedProviderId?: string;
  private pinnedModelId?: string;

  constructor(params: {
    defaultProviderId?: string;
    defaultModelId?: string;
  } = {}) {
    this.pinnedProviderId = params.defaultProviderId;
    this.pinnedModelId = params.defaultModelId;
  }

  public setActiveOverride(providerId: string, modelId?: string): void {
    this.pinnedProviderId = providerId.trim() || undefined;
    this.pinnedModelId = modelId?.trim() || undefined;
  }

  public clearActiveOverride(): void {
    this.pinnedProviderId = undefined;
    this.pinnedModelId = undefined;
  }

  public getRuntimeOverrides(): {
    providerId: string | null;
    modelId: string | null;
  } {
    return {
      providerId: this.pinnedProviderId ?? null,
      modelId: this.pinnedModelId ?? null,
    };
  }

  public getDefaultProviderId(): string {
    const envProvider = process.env.DROE_ACTIVE_PROVIDER?.trim();
    if (this.pinnedProviderId !== undefined) {
      return this.pinnedProviderId;
    }
    if (envProvider && envProvider !== 'unconfigured') {
      return envProvider;
    }
    // Auto-select configured open-weight provider when env endpoint + model are set
    const openWeight = this.providers.get('open-weight');
    if (openWeight?.isAvailable()) {
      return 'open-weight';
    }
    const droeCustom = this.providers.get('droe-custom');
    if (droeCustom?.isAvailable()) {
      return 'droe-custom';
    }
    // Fallback to temporary server-side Gemini API provider when GEMINI_API_KEY is configured
    const gemini = this.providers.get('gemini');
    if (gemini?.isAvailable()) {
      return 'gemini';
    }
    return envProvider || 'unconfigured';
  }

  public getDefaultModelId(): string {
    if (this.pinnedModelId !== undefined) {
      return this.pinnedModelId;
    }
    return process.env.DROE_ACTIVE_MODEL?.trim() ?? '';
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
    const providerId = params.requestedProviderId?.trim() || this.getDefaultProviderId();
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
      this.getDefaultModelId() ||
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
