import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { ActionApprovalGate } from './engine/agent/actionApprovalGate.ts';
import { EngineManager } from './engine/core/EngineManager.ts';
import { createDevControlRouter } from './engine/dev/devControlRouter.ts';
import { DevTelemetryService } from './engine/dev/devTelemetryService.ts';
import { createEngineApiRouter } from './engine/server/apiRouter.ts';
import { resolveDroeDataDir, verifyDroeDataDir } from './engine/server/dataDir.ts';
import { mountInstagramOAuthRoutes } from './engine/instagram/instagramOAuthRouter.ts';
import { MediaProjectStore } from './engine/media/mediaProjectStore.ts';
import { createMediaStudioRouter } from './engine/media/mediaStudioRouter.ts';
import { ProductionOrchestrator } from './engine/media/productionOrchestrator.ts';
import { VideoProviderRegistry } from './engine/media/videoProviderRegistry.ts';
import { DroeCustomModelProvider } from './engine/providers/DroeCustomModelProvider.ts';
import { GeminiApiProvider } from './engine/providers/GeminiApiProvider.ts';
import { OpenWeightHttpProvider } from './engine/providers/OpenWeightHttpProvider.ts';
import { UnconfiguredProvider } from './engine/providers/UnconfiguredProvider.ts';
import {
  AgentCore,
  createBatch7CSandboxTools,
} from './engine/selfdev/agent/agentCore.ts';
import { AgentModelAdapter } from './engine/selfdev/agent/agentModelAdapter.ts';
import { DevMemoryStore } from './engine/selfdev/agent/devMemoryStore.ts';
import { DevPlanner } from './engine/selfdev/agent/devPlanner.ts';
import { ProjectIndexer } from './engine/selfdev/agent/projectIndexer.ts';
import { ResearchTool } from './engine/selfdev/agent/researchTool.ts';
import { SandboxWorkspaceManager } from './engine/selfdev/agent/sandboxWorkspace.ts';
import { collectSelfDevInspection } from './engine/selfdev/selfDevInspector.ts';
import { LocalDiskArtifactStore } from './engine/selfdev/artifactStorePort.ts';
import { DatasetManager } from './engine/selfdev/datasetManager.ts';
import { EvalRunner } from './engine/selfdev/evalRunner.ts';
import { ModelCatalog } from './engine/selfdev/modelCatalog.ts';
import { ModelRegistry } from './engine/selfdev/modelRegistry.ts';
import {
  loadRemoteWorkerConfigFromEnv,
  RemoteHttpWorkerAdapter,
} from './engine/selfdev/remoteHttpWorkerAdapter.ts';
import { SelfDevAgentProvider } from './engine/selfdev/selfDevAgentProvider.ts';
import { SelfDevOrchestrator } from './engine/selfdev/selfDevOrchestrator.ts';
import { createSelfDevRouter } from './engine/selfdev/selfDevRouter.ts';
import { UnconfiguredTrainingWorker } from './engine/selfdev/trainingWorkerPort.ts';

try {
  // Load server-side .env if present (never tracked in Git)
  process.loadEnvFile?.();
} catch {
  // Ignore when .env is absent
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const parsedPort = Number.parseInt(process.env.PORT ?? '', 10);
const PORT =
  Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535
    ? parsedPort
    : 3000;
const HOST = '0.0.0.0';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const dataDirInfo = resolveDroeDataDir({
    envValue: process.env.DROE_DATA_DIR,
    defaultBaseDir: __dirname,
  });
  const dataDirCheck = verifyDroeDataDir(dataDirInfo.path);
  if (!dataDirCheck.ok) {
    console.warn(
      `[DROE storage warning] (${dataDirInfo.source}): ${dataDirCheck.errorEn ?? 'Data directory verification failed.'}`
    );
  }
  const engineManager = new EngineManager({ dataDir: dataDirInfo.path });
  const actionGate = new ActionApprovalGate({ dataDir: dataDirInfo.path });
  const devTelemetry = new DevTelemetryService({ dataDir: dataDirInfo.path });
  const mediaStore = new MediaProjectStore(dataDirInfo.path);
  const videoRegistry = new VideoProviderRegistry();
  const productionOrchestrator = new ProductionOrchestrator(mediaStore, videoRegistry);

  app.use(
    '/api/engine',
    createEngineApiRouter(engineManager, { actionGate, devTelemetry })
  );
  app.use(
    '/api/dev',
    createDevControlRouter({
      engineManager,
      actionGate,
      devTelemetry,
      dataDir: dataDirInfo.path,
      dataDirSource: dataDirInfo.source,
    })
  );
  app.use(
    '/api/media-studio',
    createMediaStudioRouter({
      store: mediaStore,
      registry: videoRegistry,
      orchestrator: productionOrchestrator,
      engineManager,
      dataDir: dataDirInfo.path,
    })
  );
  app.use('/api/instagram', express.json({ limit: '1mb' }));
  mountInstagramOAuthRoutes(app);

  // Isolated Self-Development API (mutations fail closed 403 unless auth is configured)
  const selfDevWorkerConfig = loadRemoteWorkerConfigFromEnv();
  const selfDevOrchestrator = new SelfDevOrchestrator({
    dataDir: dataDirInfo.path,
    catalog: new ModelCatalog(),
    registry: new ModelRegistry({ dataDir: dataDirInfo.path }),
    artifactStore: new LocalDiskArtifactStore(dataDirInfo.path),
    datasetManager: new DatasetManager(dataDirInfo.path),
    worker: selfDevWorkerConfig
      ? new RemoteHttpWorkerAdapter(selfDevWorkerConfig)
      : new UnconfiguredTrainingWorker(),
    agentProvider: new SelfDevAgentProvider(),
    evalRunner: new EvalRunner({ dataDir: dataDirInfo.path }),
  });
  void selfDevOrchestrator.recoverAfterRestart().catch(() => {});

  const getMainEngineInspection = () => {
    const status = engineManager.getStatus();
    return {
      connected: status.connected,
      activeProvider: status.activeProvider,
      activeModel: status.activeModel,
      providers: status.providers,
      models: status.models,
    };
  };
  const getMediaInspection = () => ({
    videoProviders: videoRegistry.listCapabilities(),
    companions: videoRegistry.listCompanionCapabilities(),
  });
  const getDevTelemetryInspection = () => {
    const logs = devTelemetry.getLogs({ limit: 20 });
    return {
      startedAt: devTelemetry.startedAt,
      errors: logs.errors,
      events: logs.events,
    };
  };

  // Batch 7A + 7B + 7C: Isolated Self-Development Agent Core (edits allowed ONLY inside isolated Sandbox Copy; zero merge/shell permissions)
  const selfDevAgentAdapter = new AgentModelAdapter({
    providers: [
      new UnconfiguredProvider(),
      new OpenWeightHttpProvider(),
      new DroeCustomModelProvider(),
      new GeminiApiProvider(),
    ],
  });
  const selfDevMemoryStore = new DevMemoryStore(dataDirInfo.path);
  const selfDevProjectIndexer = new ProjectIndexer(__dirname);
  const selfDevResearchTool = new ResearchTool();
  const selfDevSandboxManager = new SandboxWorkspaceManager({
    projectRoot: __dirname,
    dataDir: dataDirInfo.path,
  });
  const selfDevPlanner = new DevPlanner({
    adapter: selfDevAgentAdapter,
    indexer: selfDevProjectIndexer,
    memory: selfDevMemoryStore,
  });
  const selfDevAgentCore = new AgentCore({
    adapter: selfDevAgentAdapter,
    memory: selfDevMemoryStore,
    maxIterations: 8,
    allowSandboxWrites: true,
    tools: createBatch7CSandboxTools({
      projectRoot: __dirname,
      indexer: selfDevProjectIndexer,
      sandboxManager: selfDevSandboxManager,
      research: selfDevResearchTool,
      planner: selfDevPlanner,
      collectInspection: () =>
        collectSelfDevInspection({
          orchestrator: selfDevOrchestrator,
          projectRoot: __dirname,
          dataDir: dataDirInfo.path,
          getMainEngineStatus: getMainEngineInspection,
          getMediaStatus: getMediaInspection,
          getDevTelemetry: getDevTelemetryInspection,
          probeRemoteWorker: true,
        }),
    }),
  });

  app.use(
    '/api/self-dev',
    createSelfDevRouter({
      orchestrator: selfDevOrchestrator,
      agentCore: selfDevAgentCore,
      projectIndexer: selfDevProjectIndexer,
      sandboxManager: selfDevSandboxManager,
      projectRoot: __dirname,
      dataDir: dataDirInfo.path,
      getMainEngineStatus: getMainEngineInspection,
      getMediaStatus: getMediaInspection,
      getDevTelemetry: getDevTelemetryInspection,
    })
  );

  if (IS_PRODUCTION) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(async (req, res, next) => {
      if (req.method === 'GET' && req.path === '/@vite/client') {
        try {
          const transformed = await vite.transformRequest('/@vite/client');
          if (transformed?.code) {
            const codeWithoutWs = transformed.code.replace(
              'transport.connect(createHMRHandler(handleMessage));',
              '/* WebSocket HMR disabled in preview environment */'
            );
            res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.end(codeWithoutWs);
            return;
          }
        } catch (err) {
          next(err);
          return;
        }
      }
      next();
    });
    app.use(vite.middlewares);
  }

  app.use((_err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      return;
    }
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        messageAr: 'حدث خطأ داخلي في الخادم.',
        messageEn: 'Internal server error.',
        retryable: false,
      },
    });
  });

  app.listen(PORT, HOST, () => {
    console.log(`DROE server + AI Engine API listening on http://${HOST}:${PORT}`);
  });
}

void startServer();
