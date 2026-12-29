import os from 'node:os';
import type {
  AssetKind,
  AssetScope,
  EngineChatMode,
  EngineChatRequest,
  HardwareProfile,
  ModelDescriptor,
  ModelProvider,
  StreamCallbacks,
} from '../types.ts';
import {
  InMemoryAssetStore,
  LocalDiskAssetStore,
  type AssetListFilter,
  type AssetStorePort,
} from '../context/AssetStorePort.ts';
import { ChunkIndexer } from '../context/ChunkIndexer.ts';
import { ContextBudgeter } from '../context/ContextBudgeter.ts';
import { SessionDigestStore } from '../context/SessionDigest.ts';
import { ContextManager } from './ContextManager.ts';
import { ConversationOrchestrator } from './ConversationOrchestrator.ts';
import { ErrorHandler } from './ErrorHandler.ts';
import { PromptManager } from './PromptManager.ts';
import { ResponseStreamHandler } from './ResponseStreamHandler.ts';
import { ModelManager } from '../models/ModelManager.ts';
import { DroeCustomModelProvider } from '../providers/DroeCustomModelProvider.ts';
import { GeminiApiProvider } from '../providers/GeminiApiProvider.ts';
import { OpenWeightHttpProvider } from '../providers/OpenWeightHttpProvider.ts';
import { UnconfiguredProvider } from '../providers/UnconfiguredProvider.ts';

export class EngineManager {
  public readonly modelManager: ModelManager;
  public readonly contextManager: ContextManager;
  public readonly contextBudgeter: ContextBudgeter;
  public readonly sessionDigests: SessionDigestStore;
  public readonly assetStore: AssetStorePort;
  public readonly chunkIndexer: ChunkIndexer;
  public readonly promptManager: PromptManager;
  public readonly streamHandler: ResponseStreamHandler;
  public readonly errorHandler: ErrorHandler;
  public readonly orchestrator: ConversationOrchestrator;

  constructor(options: {
    defaultProviderId?: string;
    defaultModelId?: string;
    providers?: ModelProvider[];
    requestTimeoutMs?: number;
    maxSessions?: number;
    maxMessagesPerSession?: number;
    dataDir?: string;
    assetStore?: AssetStorePort;
    chunkIndexer?: ChunkIndexer;
    contextBudgeter?: ContextBudgeter;
    sessionDigests?: SessionDigestStore;
  } = {}) {
    this.modelManager = new ModelManager({
      defaultProviderId: options.defaultProviderId,
      defaultModelId: options.defaultModelId,
    });
    this.contextManager = new ContextManager();
    this.contextBudgeter = options.contextBudgeter ?? new ContextBudgeter();
    this.sessionDigests =
      options.sessionDigests ?? new SessionDigestStore({ dataDir: options.dataDir });
    this.assetStore =
      options.assetStore ??
      (options.dataDir
        ? new LocalDiskAssetStore(options.dataDir)
        : new InMemoryAssetStore());
    this.chunkIndexer = options.chunkIndexer ?? new ChunkIndexer(this.assetStore);
    this.promptManager = new PromptManager();
    this.streamHandler = new ResponseStreamHandler();
    this.errorHandler = new ErrorHandler();

    if (options.providers && options.providers.length > 0) {
      for (const provider of options.providers) {
        this.modelManager.registerProvider(provider);
      }
    } else {
      this.modelManager.registerProvider(new UnconfiguredProvider());
      this.modelManager.registerProvider(new GeminiApiProvider());
      this.modelManager.registerProvider(new OpenWeightHttpProvider());
      this.modelManager.registerProvider(new DroeCustomModelProvider());
    }

    this.orchestrator = new ConversationOrchestrator({
      modelManager: this.modelManager,
      contextManager: this.contextManager,
      contextBudgeter: this.contextBudgeter,
      sessionDigests: this.sessionDigests,
      chunkIndexer: this.chunkIndexer,
      promptManager: this.promptManager,
      streamHandler: this.streamHandler,
      errorHandler: this.errorHandler,
      requestTimeoutMs: options.requestTimeoutMs,
      maxSessions: options.maxSessions,
      maxMessagesPerSession: options.maxMessagesPerSession,
    });
  }

  public getHardwareProfile(): HardwareProfile {
    const totalRamGb = Number((os.totalmem() / 1024 ** 3).toFixed(2));
    const freeRamGb = Number((os.freemem() / 1024 ** 3).toFixed(2));
    const cpuCores = os.cpus().length;
    const hasGpu = false;

    return {
      cpuCores,
      totalRamGb,
      freeRamGb,
      hasGpu,
      nodeVersion: process.version,
      recommendedLocalTier:
        totalRamGb >= 4 ? 'cpu-tiny-quantized' : 'external-open-weight-api',
      freeModelOptions: [
        {
          name: 'Qwen2.5-1.5B-Instruct (Q4_K_M)',
          parameters: '1.5B',
          format: 'GGUF (llama.cpp / Ollama)',
          approxRamGb: 1.4,
          deploymentMode: 'local-cpu',
        },
        {
          name: 'SmolLM2-1.7B-Instruct (Q4_K_M)',
          parameters: '1.7B',
          format: 'GGUF (llama.cpp / Ollama)',
          approxRamGb: 1.5,
          deploymentMode: 'local-cpu',
        },
        {
          name: 'Gemma-3-1B-IT (Q4_K_M)',
          parameters: '1B',
          format: 'GGUF (llama.cpp / Ollama)',
          approxRamGb: 1.1,
          deploymentMode: 'local-cpu',
        },
        {
          name: 'Qwen2.5-7B / Llama-3.3-70B (Free Open-Weight Tier)',
          parameters: '7B–70B',
          format: 'OpenAI-Compatible SSE API (HuggingFace / Groq / OpenRouter)',
          approxRamGb: 0,
          deploymentMode: 'free-cloud-api',
        },
      ],
    };
  }

  public getStatus() {
    const providers = this.modelManager.listProviders();
    const models = this.modelManager.listModels();
    const hasConnectedProvider = providers.some(
      (p) => p.id !== 'unconfigured' && p.available
    );
    const activeProvider = this.modelManager.getDefaultProviderId();
    const activeModel =
      this.modelManager.getDefaultModelId() ||
      models.find((m) => m.providerId === activeProvider && m.isConfigured)?.id ||
      null;

    return {
      engineName: 'DROE AI ENGINE',
      phase: 'core-foundation-v1',
      connected: hasConnectedProvider,
      activeProvider,
      activeModel,
      runtimeOverrides: this.modelManager.getRuntimeOverrides(),
      providers,
      models,
      hardware: this.getHardwareProfile(),
    };
  }

  public listModels(): ModelDescriptor[] {
    return this.modelManager.listModels();
  }

  public streamChat(
    request: EngineChatRequest,
    callbacks: StreamCallbacks = {},
    signal?: AbortSignal
  ) {
    return this.orchestrator.runTurn(request, callbacks, signal);
  }

  public stopGeneration(requestId: string): boolean {
    return this.orchestrator.abortRequest(requestId);
  }

  public getActiveRequestCount(): number {
    return this.orchestrator.getActiveRequestCount();
  }

  public getSessionSummaries() {
    return this.orchestrator.getSessionSummaries();
  }

  public setRuntimeModelOverride(providerId: string, modelId?: string): void {
    this.modelManager.setActiveOverride(providerId, modelId);
  }

  public clearRuntimeModelOverride(): void {
    this.modelManager.clearActiveOverride();
  }

  public getRuntimeOverrides() {
    return this.modelManager.getRuntimeOverrides();
  }

  public getGatewayCapabilities() {
    return {
      gatewayVersion: 'v1',
      supportedIntents: [
        'chat',
        'reasoning',
        'coding',
        'research',
        'multimodal',
        'studio',
        'agent',
      ],
      routingPreferences: [
        'local-first',
        'free-first',
        'quality-first',
        'latency-first',
      ],
      privacyTiers: ['local', 'self_hosted', 'external_api'],
      modelSpecs: this.modelManager.listModelSpecs(),
      telemetry: this.modelManager.getGatewayTelemetry(),
    };
  }

  public previewGatewayRoute(params: Parameters<typeof this.modelManager.planGatewayRoute>[0]) {
    return this.modelManager.planGatewayRoute(params).decision;
  }

  public indexLibraryAsset(input: {
    id?: string;
    filename: string;
    fileType: string;
    mimeType: string;
    sizeBytes: number;
    kind?: AssetKind;
    scope: AssetScope;
    fullText: string;
    warnings?: string[];
  }) {
    return this.chunkIndexer.indexAsset(input);
  }

  public listLibraryAssets(scope: AssetScope, filter?: AssetListFilter) {
    return this.assetStore.listAssets(scope, filter);
  }

  public getLibraryAsset(assetId: string, scope: AssetScope) {
    return this.assetStore.getAsset(assetId, scope);
  }

  public deleteLibraryAsset(assetId: string, scope: AssetScope) {
    return this.chunkIndexer.removeAsset(assetId, scope);
  }

  public searchLibraryChunks(
    query: string,
    options: { scope: AssetScope; assetIds?: string[]; limit?: number }
  ) {
    return this.chunkIndexer.search(query, options);
  }

  public getSessionDigest(params: {
    conversationId: string;
    userId?: string;
    projectId?: string;
    mode?: EngineChatMode;
  }) {
    const key = this.orchestrator.buildScopedSessionKey(
      params.conversationId,
      params.userId,
      params.projectId,
      params.mode
    );
    return this.sessionDigests.getDigest(key);
  }

  public deleteSessionDigest(params: {
    conversationId: string;
    userId?: string;
    projectId?: string;
    mode?: EngineChatMode;
  }) {
    const key = this.orchestrator.buildScopedSessionKey(
      params.conversationId,
      params.userId,
      params.projectId,
      params.mode
    );
    return this.sessionDigests.deleteDigest(key);
  }
}
