import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { DroeEngineError, ErrorHandler } from '../core/ErrorHandler.ts';
import { resolveTrustedCorsOrigins } from '../server/apiRouter.ts';
import { InMemoryRateLimiter, type RateLimitRule } from '../server/rateLimiter.ts';
import {
  buildPortableModelBundle,
  importPortableModelBundle,
} from './artifactStorePort.ts';
import { assertSafeSelfDevId } from './modelRegistry.ts';
import {
  generateSelfDevChatReply,
  type SelfDevChatTurn,
} from './selfDevChatEngine.ts';
import {
  collectSelfDevInspection,
  type DevTelemetryInspectionInput,
  type MainEngineInspectionInput,
  type MediaInspectionInput,
} from './selfDevInspector.ts';
import type { AgentCore, AgentSseEvent } from './agent/agentCore.ts';
import type { ProjectFileCategory, ProjectIndexer } from './agent/projectIndexer.ts';
import type { SandboxWorkspaceManager } from './agent/sandboxWorkspace.ts';
import type { SelfDevOrchestrator } from './selfDevOrchestrator.ts';
import type {
  LicenseMetadata,
  ModelModality,
  PortableModelBundleManifest,
  ResumeMode,
  TrainingHyperparams,
  TrainingMethod,
} from './types.ts';

export interface SelfDevAuthDecision {
  allowed: boolean;
  actorId?: string;
  reasonAr?: string;
}

export interface SelfDevRouterOptions {
  orchestrator: SelfDevOrchestrator;
  /** Optional real auth verifier hook (e.g. Firebase Auth / OAuth / RBAC). */
  authorizeRequest?: (req: Request) => Promise<SelfDevAuthDecision> | SelfDevAuthDecision;
  /** Optional admin bearer token override (defaults strictly to process.env.DROE_SELFDEV_ADMIN_TOKEN). */
  adminTokenEnvValue?: string;
  /** Optional confined root directory permitted for local dataset file imports. */
  allowedDatasetImportRoot?: string;
  /** Optional trusted CORS origins override. */
  allowedCorsOrigins?: string[];
  readRateLimit?: RateLimitRule;
  writeRateLimit?: RateLimitRule;
  /** Optional env gate override (defaults to process.env.DROE_SELFDEV_ENABLED !== 'false'). */
  enabled?: boolean;
  /** Optional read-only inspection callbacks injected by server.ts. */
  projectRoot?: string;
  dataDir?: string;
  getMainEngineStatus?: () => MainEngineInspectionInput | null;
  getMediaStatus?: () => MediaInspectionInput | null;
  getDevTelemetry?: () => DevTelemetryInspectionInput | null;
  /** Optional Batch 7A autonomous Self-Development Agent Core. */
  agentCore?: AgentCore;
  /** Optional Batch 7B read-only ProjectIndexer. */
  projectIndexer?: ProjectIndexer;
  /** Optional Batch 7C isolated SandboxWorkspaceManager (merge disabled in 7C). */
  sandboxManager?: SandboxWorkspaceManager;
}

const VALID_MODALITIES = new Set<ModelModality>(['text', 'image', 'audio', 'video']);
const VALID_METHODS = new Set<TrainingMethod>([
  'qlora',
  'lora',
  'full_finetune',
  'tts_adapt',
  'whisper_lora',
  'bundle_export',
]);
const VALID_RESUME_MODES = new Set<ResumeMode>([
  'scratch',
  'exact_checkpoint',
  'continue_adapter',
  'merged_base',
]);

function timingSafeBearerMatch(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader || !expectedToken) return false;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match?.[1]) return false;
  const suppliedHash = crypto.createHash('sha256').update(match[1].trim(), 'utf8').digest();
  const expectedHash = crypto.createHash('sha256').update(expectedToken.trim(), 'utf8').digest();
  return crypto.timingSafeEqual(suppliedHash, expectedHash);
}

function parseHyperparams(raw: unknown): TrainingHyperparams {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const epochs = typeof obj.epochs === 'number' && Number.isFinite(obj.epochs) ? obj.epochs : 1;
  const batchSize =
    typeof obj.batchSize === 'number' && Number.isFinite(obj.batchSize) ? obj.batchSize : 1;
  const gradAccum =
    typeof obj.gradientAccumulationSteps === 'number' &&
    Number.isFinite(obj.gradientAccumulationSteps)
      ? obj.gradientAccumulationSteps
      : 4;
  const lr =
    typeof obj.learningRate === 'number' && Number.isFinite(obj.learningRate)
      ? obj.learningRate
      : 2e-4;
  const precision =
    obj.precision === 'bf16' || obj.precision === 'fp16' || obj.precision === 'nf4'
      ? obj.precision
      : 'nf4';

  return {
    epochs: Math.max(1, Math.min(100, Math.round(epochs))),
    batchSize: Math.max(1, Math.min(128, Math.round(batchSize))),
    gradientAccumulationSteps: Math.max(1, Math.min(256, Math.round(gradAccum))),
    learningRate: Math.max(1e-7, Math.min(0.1, lr)),
    ...(typeof obj.loraRank === 'number' && Number.isFinite(obj.loraRank)
      ? { loraRank: Math.max(1, Math.min(256, Math.round(obj.loraRank))) }
      : {}),
    ...(typeof obj.loraAlpha === 'number' && Number.isFinite(obj.loraAlpha)
      ? { loraAlpha: Math.max(1, Math.min(512, Math.round(obj.loraAlpha))) }
      : {}),
    ...(typeof obj.maxSeqLen === 'number' && Number.isFinite(obj.maxSeqLen)
      ? { maxSeqLen: Math.max(64, Math.min(32768, Math.round(obj.maxSeqLen))) }
      : {}),
    precision,
    gradientCheckpointing: obj.gradientCheckpointing !== false,
  };
}

/**
 * Creates the isolated `/api/self-dev` Express router.
 *
 * IMPORTANT SECURITY POSTURE:
 * DROE does not currently ship a verified multi-user auth/RBAC session layer in `server.ts`.
 * Rather than faking cosmetic protection, this router **fails closed** on ALL sensitive/mutating
 * operations (`403 APPROVAL_REQUIRED`) unless either:
 *   1. A real `authorizeRequest` verifier callback is supplied, OR
 *   2. `DROE_SELFDEV_ADMIN_TOKEN` is configured on the server and matched via constant-time Bearer auth.
 */
export function createSelfDevRouter(options: SelfDevRouterOptions) {
  const router = express.Router();
  const errorHandler = new ErrorHandler();
  const allowedOrigins = resolveTrustedCorsOrigins(options.allowedCorsOrigins);
  const readLimiter = new InMemoryRateLimiter(
    options.readRateLimit ?? { windowMs: 60_000, maxRequests: 90 }
  );
  const writeLimiter = new InMemoryRateLimiter(
    options.writeRateLimit ?? { windowMs: 60_000, maxRequests: 20 }
  );

  const getAdminToken = () =>
    (options.adminTokenEnvValue ?? process.env.DROE_SELFDEV_ADMIN_TOKEN ?? '').trim();

  const isEnabled = () =>
    options.enabled !== undefined
      ? options.enabled
      : process.env.DROE_SELFDEV_ENABLED !== 'false';

  const getAuthPosture = () => {
    const hasCallback = typeof options.authorizeRequest === 'function';
    const hasToken = getAdminToken().length >= 16;
    if (hasCallback) {
      return {
        authConfigured: true,
        authMode: 'external_verifier' as const,
        sensitiveOperationsEnabled: true,
      };
    }
    if (hasToken) {
      return {
        authConfigured: true,
        authMode: 'server_admin_bearer_token' as const,
        sensitiveOperationsEnabled: true,
      };
    }
    return {
      authConfigured: false,
      authMode: 'unauthenticated_personal_mode' as const,
      sensitiveOperationsEnabled: false,
      limitationAr:
        'نظام المصادقة والصلاحيات متعدد المستخدمين غير مفعّل في الخادم حالياً؛ تم منع جميع العمليات الحساسة افتراضياً حتى ضبط DROE_SELFDEV_ADMIN_TOKEN (16 حرفاً فأكثر) أو ربط طبقة تحقق حقيقية.',
    };
  };

  // Security headers & strict allowlisted CORS (no wildcard *)
  router.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');

    const origin = req.headers.origin;
    if (typeof origin === 'string' && allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Requested-With'
      );
    }

    if (req.method === 'OPTIONS') {
      res.status(origin && !allowedOrigins.has(origin) ? 403 : 204).end();
      return;
    }

    if (!isEnabled()) {
      res.status(503).json({
        error: {
          code: 'MODEL_NOT_CONFIGURED',
          messageAr: 'واجهة تطوير الذات معطلة حالياً عبر DROE_SELFDEV_ENABLED=false.',
          messageEn: 'Self-Development API is disabled by configuration.',
          retryable: false,
        },
      });
      return;
    }

    next();
  });

  // Strict bounded JSON parser (no large binary weight uploads through Node RAM)
  router.use(express.json({ limit: '128kb' }));

  // Malformed or oversized JSON error handler
  router.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err && typeof err === 'object' && 'type' in err && err.type === 'entity.too.large') {
      res.status(413).json({
        error: {
          code: 'INVALID_INPUT',
          messageAr: 'حجم الطلب يتجاوز الحد المسموح (128KB). استخدم روابط الرفع الموقّعة للملفات الكبيرة.',
          messageEn: 'Request payload exceeds 128KB limit; use presigned URLs for large artifacts.',
          retryable: false,
        },
      });
      return;
    }
    if (err instanceof SyntaxError) {
      res.status(400).json({
        error: {
          code: 'INVALID_INPUT',
          messageAr: 'صيغة JSON غير صالحة.',
          messageEn: 'Malformed JSON body.',
          retryable: false,
        },
      });
      return;
    }
    next(err);
  });

  // Rate limiting
  router.use((req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const isReadOnlyPost =
      req.method === 'POST' && (req.path === '/chat' || req.path === '/agent/run');
    const limiter = req.method === 'GET' || isReadOnlyPost ? readLimiter : writeLimiter;
    const decision = limiter.consume(key);
    if (!decision.allowed) {
      res.setHeader('Retry-After', String(decision.retryAfterSeconds));
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          messageAr: 'تم تجاوز حد الطلبات المسموح لواجهة تطوير الذات.',
          messageEn: 'Self-Development API rate limit exceeded.',
          retryable: true,
        },
      });
      return;
    }
    next();
  });

  // Fail-closed authorization guard for all sensitive / mutating endpoints
  const requireSensitiveAuth = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    const posture = getAuthPosture();
    if (!posture.authConfigured) {
      res.status(403).json({
        error: {
          code: 'APPROVAL_REQUIRED',
          messageAr:
            'تم منع هذه العملية الحساسة افتراضياً لعدم وجود نظام مصادقة/صلاحيات مهيأ على الخادم (DROE_SELFDEV_ADMIN_TOKEN غير مضبوط).',
          messageEn:
            'Sensitive Self-Development operation blocked by default: no authentication verifier or DROE_SELFDEV_ADMIN_TOKEN is configured.',
          retryable: false,
        },
      });
      return;
    }

    if (options.authorizeRequest) {
      try {
        const decision = await options.authorizeRequest(req);
        if (!decision.allowed) {
          res.status(403).json({
            error: {
              code: 'APPROVAL_REQUIRED',
              messageAr: decision.reasonAr ?? 'غير مصرح لك بتنفيذ هذه العملية.',
              messageEn: 'Forbidden: unauthorized Self-Development request.',
              retryable: false,
            },
          });
          return;
        }
        res.locals.selfDevActorId = decision.actorId ?? 'developer_verified';
        next();
        return;
      } catch {
        res.status(403).json({
          error: {
            code: 'APPROVAL_REQUIRED',
            messageAr: 'تعذر التحقق من الصلاحية؛ تم رفض الطلب احترازياً.',
            messageEn: 'Authorization check failed; request denied.',
            retryable: false,
          },
        });
        return;
      }
    }

    const token = getAdminToken();
    if (!timingSafeBearerMatch(req.headers.authorization, token)) {
      res.status(401).json({
        error: {
          code: 'APPROVAL_REQUIRED',
          messageAr: 'بيانات المصادقة مفقودة أو غير صالحة لتنفيذ هذه العملية.',
          messageEn: 'Missing or invalid Bearer token for sensitive Self-Development operation.',
          retryable: false,
        },
      });
      return;
    }

    res.locals.selfDevActorId = 'developer_admin_token';
    next();
  };

  const requireConfirmed = (req: Request, res: Response): boolean => {
    const body = req.body as { confirmed?: unknown } | null;
    if (body?.confirmed !== true) {
      res.status(403).json({
        error: {
          code: 'APPROVAL_REQUIRED',
          messageAr: 'تتطلب هذه العملية الحساسة تأكيداً صريحاً (confirmed: true).',
          messageEn: 'Explicit confirmation (confirmed: true) is required.',
          retryable: false,
        },
      });
      return false;
    }
    return true;
  };

  const sendError = (res: Response, err: unknown) => {
    const payload = errorHandler.handle(err);
    const status = errorHandler.getHttpStatus(payload.code);
    res.status(status).json({ error: payload });
  };

  const orch = options.orchestrator;

  // ===================== READ-ONLY ROUTES =====================

  router.get('/inspect', async (_req: Request, res: Response) => {
    try {
      const snapshot = await collectSelfDevInspection({
        orchestrator: orch,
        projectRoot: options.projectRoot,
        dataDir: options.dataDir,
        getMainEngineStatus: options.getMainEngineStatus,
        getMediaStatus: options.getMediaStatus,
        getDevTelemetry: options.getDevTelemetry,
        probeRemoteWorker: false,
      });
      res.json({ ok: true, snapshot });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Strictly read-only natural-language inspection & analysis chat (no mutations, no shell from user input)
  router.post('/chat', async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as {
        message?: unknown;
        history?: unknown;
      };
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'اكتب سؤالك أو أمر الفحص باللغة الطبيعية أولاً.',
          messageEn: 'message is required.',
          retryable: false,
        });
      }
      if (message.length > 4000) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'الرسالة أطول من الحد المسموح (4000 حرف).',
          messageEn: 'message exceeds 4000 characters.',
          retryable: false,
        });
      }

      const history: SelfDevChatTurn[] = Array.isArray(body.history)
        ? body.history
            .filter(
              (item): item is { role: 'user' | 'assistant'; content: string } =>
                Boolean(
                  item &&
                    typeof item === 'object' &&
                    ('role' in item && (item.role === 'user' || item.role === 'assistant')) &&
                    ('content' in item && typeof item.content === 'string')
                )
            )
            .slice(-12)
            .map((item) => ({
              role: item.role,
              content: item.content.slice(0, 2000),
            }))
        : [];

      const snapshot = await collectSelfDevInspection({
        orchestrator: orch,
        projectRoot: options.projectRoot,
        dataDir: options.dataDir,
        getMainEngineStatus: options.getMainEngineStatus,
        getMediaStatus: options.getMediaStatus,
        getDevTelemetry: options.getDevTelemetry,
        probeRemoteWorker: true,
      });

      const reply = generateSelfDevChatReply(message, snapshot, history);
      res.json({
        ok: true,
        ...reply,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/status', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      ...orch.getSystemStatus(),
      auth: getAuthPosture(),
    });
  });

  router.get('/catalog', (req: Request, res: Response) => {
    const runnableOnly = req.query.runnableOnly === 'true';
    const modalityRaw = typeof req.query.modality === 'string' ? req.query.modality : undefined;
    const modality =
      modalityRaw && VALID_MODALITIES.has(modalityRaw as ModelModality)
        ? (modalityRaw as ModelModality)
        : undefined;
    const items = runnableOnly
      ? orch.catalog.listRunnableModels({ modality })
      : orch.catalog.listAll({ modality });
    res.json({ ok: true, runnableOnly, items });
  });

  router.get('/projects', (_req: Request, res: Response) => {
    res.json({ ok: true, projects: orch.listProjects() });
  });

  router.get('/projects/:projectId', (req: Request, res: Response) => {
    try {
      const projectId = assertSafeSelfDevId(String(req.params.projectId ?? ''), 'projectId');
      const project = orch.getProject(projectId);
      if (!project) {
        res.status(404).json({
          error: {
            code: 'INVALID_INPUT',
            messageAr: 'المشروع غير موجود.',
            messageEn: 'Project not found.',
            retryable: false,
          },
        });
        return;
      }
      res.json({
        ok: true,
        project,
        experiments: orch.registry.listExperiments(projectId),
        events: orch.listEvents({ projectId, limit: 100 }),
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/models', (req: Request, res: Response) => {
    const projectId =
      typeof req.query.projectId === 'string' ? req.query.projectId.trim() : undefined;
    res.json({
      ok: true,
      versions: orch.registry.listVersions(projectId ? { projectId } : undefined),
      activePromoted: {
        text: orch.registry.getActivePromotedVersion('text'),
        image: orch.registry.getActivePromotedVersion('image'),
        audio: orch.registry.getActivePromotedVersion('audio'),
        video: orch.registry.getActivePromotedVersion('video'),
      },
    });
  });

  router.get('/models/:versionId', (req: Request, res: Response) => {
    try {
      const versionId = assertSafeSelfDevId(String(req.params.versionId ?? ''), 'versionId');
      const version = orch.registry.getVersion(versionId);
      if (!version) {
        res.status(404).json({
          error: {
            code: 'INVALID_INPUT',
            messageAr: 'إصدار النموذج غير موجود.',
            messageEn: 'Model version not found.',
            retryable: false,
          },
        });
        return;
      }
      res.json({
        ok: true,
        version,
        lineage: orch.registry.getLineageChain(versionId),
        reports: orch.evalRunner.listReports({ versionId }),
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/datasets', (req: Request, res: Response) => {
    const projectId =
      typeof req.query.projectId === 'string' ? req.query.projectId.trim() : undefined;
    res.json({
      ok: true,
      datasets: orch.datasetManager.listDatasets(projectId),
    });
  });

  router.get('/datasets/:datasetId', (req: Request, res: Response) => {
    try {
      const datasetId = assertSafeSelfDevId(String(req.params.datasetId ?? ''), 'datasetId');
      const dataset = orch.datasetManager.getDataset(datasetId);
      if (!dataset) {
        res.status(404).json({
          error: {
            code: 'INVALID_INPUT',
            messageAr: 'مجموعة البيانات غير موجودة.',
            messageEn: 'Dataset not found.',
            retryable: false,
          },
        });
        return;
      }
      res.json({ ok: true, dataset });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/evaluations', (req: Request, res: Response) => {
    const versionId =
      typeof req.query.versionId === 'string' ? req.query.versionId.trim() : undefined;
    res.json({
      ok: true,
      executors: orch.evalRunner.getExecutorAvailability(),
      suites: orch.evalRunner.listSuites(),
      reports: orch.evalRunner.listReports(versionId ? { versionId } : undefined),
    });
  });

  router.get('/events', (req: Request, res: Response) => {
    const projectId =
      typeof req.query.projectId === 'string' ? req.query.projectId.trim() : undefined;
    const limitRaw = Number.parseInt(String(req.query.limit ?? '100'), 10);
    const limit = Number.isFinite(limitRaw) ? limitRaw : 100;
    res.json({
      ok: true,
      events: orch.listEvents({ projectId, limit }),
    });
  });

  // ===================== PROTECTED MUTATING ROUTES =====================

  router.post('/projects', requireSensitiveAuth, (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const modality = String(body.modality ?? '') as ModelModality;
      const method = String(body.method ?? '') as TrainingMethod;
      if (!VALID_MODALITIES.has(modality) || !VALID_METHODS.has(method)) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'نمط النموذج أو طريقة التدريب غير صالحة.',
          messageEn: 'Invalid modality or training method.',
          retryable: false,
        });
      }
      const project = orch.createProject({
        projectId: String(body.projectId ?? ''),
        name: String(body.name ?? ''),
        modality,
        method,
        requireCommercialUse: body.requireCommercialUse === true,
        notes: typeof body.notes === 'string' ? body.notes : undefined,
      });
      res.status(201).json({ ok: true, project });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/projects/:projectId/plan', requireSensitiveAuth, async (req: Request, res: Response) => {
    try {
      const projectId = assertSafeSelfDevId(String(req.params.projectId ?? ''), 'projectId');
      const goal = String((req.body as { goal?: unknown })?.goal ?? '').trim();
      if (goal.length < 3 || goal.length > 4000) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'وصف الهدف يجب أن يكون بين 3 و4000 حرف.',
          messageEn: 'Goal must be between 3 and 4000 characters.',
          retryable: false,
        });
      }
      const result = await orch.planProjectWithAgent(projectId, goal);
      res.status(result.ok ? 200 : 503).json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/catalog/verify', requireSensitiveAuth, (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const baseModelId = String(body.baseModelId ?? '').trim();
      const revision = String(body.revision ?? '').trim();
      const license = body.license as LicenseMetadata | undefined;
      if (!baseModelId || !revision || !license || typeof license !== 'object') {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'حقول baseModelId وrevision وlicense مطلوبة للتحقق.',
          messageEn: 'baseModelId, revision, and license are required.',
          retryable: false,
        });
      }
      const updated = orch.catalog.markEntryVerified(baseModelId, {
        revision,
        license,
        sourceUrl: typeof body.sourceUrl === 'string' ? body.sourceUrl : undefined,
        approxVramGb:
          typeof body.approxVramGb === 'number' ? body.approxVramGb : undefined,
      });
      orch.recordEvent({
        projectId: null,
        stage: 'catalog',
        action: 'verify',
        outcome: 'ok',
        messageAr: `تم توثيق مراجعة النموذج (${updated.baseModelId} @ ${updated.revision}).`,
      });
      res.json({ ok: true, entry: updated });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/projects/:projectId/select-model', requireSensitiveAuth, (req: Request, res: Response) => {
    try {
      const projectId = assertSafeSelfDevId(String(req.params.projectId ?? ''), 'projectId');
      const baseModelId = String((req.body as { baseModelId?: unknown })?.baseModelId ?? '').trim();
      const project = orch.selectVerifiedBaseModel(projectId, baseModelId);
      res.json({ ok: true, project });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/projects/:projectId/attach-dataset', requireSensitiveAuth, async (req: Request, res: Response) => {
    try {
      const projectId = assertSafeSelfDevId(String(req.params.projectId ?? ''), 'projectId');
      const datasetId = assertSafeSelfDevId(
        String((req.body as { datasetId?: unknown })?.datasetId ?? ''),
        'datasetId'
      );
      const project = await orch.attachDataset(projectId, datasetId);
      res.json({ ok: true, project });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/projects/:projectId/resource-plan', requireSensitiveAuth, (req: Request, res: Response) => {
    try {
      const projectId = assertSafeSelfDevId(String(req.params.projectId ?? ''), 'projectId');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const plan = orch.planResources(projectId, parseHyperparams(body.hyperparams), {
        allowMeteredWorkers: body.allowMeteredWorkers === true,
      });
      res.json({ ok: true, plan });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/projects/:projectId/export-notebook', requireSensitiveAuth, async (req: Request, res: Response) => {
    try {
      const projectId = assertSafeSelfDevId(String(req.params.projectId ?? ''), 'projectId');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const targetPlatform =
        body.targetPlatform === 'colab' || body.targetPlatform === 'jupyter_generic'
          ? body.targetPlatform
          : 'kaggle';
      const exported = await orch.exportProjectNotebook({
        projectId,
        hyperparams: parseHyperparams(body.hyperparams),
        targetPlatform,
      });
      res.json({
        ok: true,
        executed: false,
        metadata: exported.metadata,
        notebookObject: exported.notebookObject,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/projects/:projectId/training/start', requireSensitiveAuth, async (req: Request, res: Response) => {
    if (!requireConfirmed(req, res)) return;
    try {
      const projectId = assertSafeSelfDevId(String(req.params.projectId ?? ''), 'projectId');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const versionId = assertSafeSelfDevId(String(body.versionId ?? ''), 'versionId');
      const resumeRaw = String(body.resumeMode ?? 'scratch') as ResumeMode;
      const resumeMode = VALID_RESUME_MODES.has(resumeRaw) ? resumeRaw : 'scratch';
      const result = await orch.startTraining({
        projectId,
        versionId,
        hyperparams: parseHyperparams(body.hyperparams),
        resumeMode,
        parentVersionId:
          typeof body.parentVersionId === 'string' ? body.parentVersionId : undefined,
        allowMeteredWorkers: body.allowMeteredWorkers === true,
      });
      res.status(202).json({ ok: true, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/projects/:projectId/training/sync', requireSensitiveAuth, async (req: Request, res: Response) => {
    try {
      const projectId = assertSafeSelfDevId(String(req.params.projectId ?? ''), 'projectId');
      const result = await orch.syncExperimentStatus(projectId);
      res.json({ ok: true, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/projects/:projectId/pause', requireSensitiveAuth, async (req: Request, res: Response) => {
    if (!requireConfirmed(req, res)) return;
    try {
      const projectId = assertSafeSelfDevId(String(req.params.projectId ?? ''), 'projectId');
      const project = await orch.pauseProject(projectId);
      res.json({ ok: true, project });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/projects/:projectId/resume', requireSensitiveAuth, async (req: Request, res: Response) => {
    try {
      const projectId = assertSafeSelfDevId(String(req.params.projectId ?? ''), 'projectId');
      const project = await orch.resumeProject(projectId);
      res.json({ ok: true, project });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/datasets/import-local', requireSensitiveAuth, async (req: Request, res: Response) => {
    try {
      const rootDir = options.allowedDatasetImportRoot
        ? path.resolve(options.allowedDatasetImportRoot)
        : null;
      if (!rootDir) {
        throw new DroeEngineError({
          code: 'APPROVAL_REQUIRED',
          messageAr:
            'الاستيراد من القرص المحلي غير مفعّل. استخدم روابط الرفع الموقّعة أو عيّن مجلد استيراد محصور على الخادم.',
          messageEn: 'Local dataset import root is not configured on this server.',
          retryable: false,
        });
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const relFile = String(body.relativePath ?? '').trim();
      if (!relFile || relFile.includes('\0') || relFile.includes('\\') || path.isAbsolute(relFile)) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'مسار ملف البيانات النسبي غير صالح.',
          messageEn: 'Invalid relative dataset file path.',
          retryable: false,
        });
      }
      const resolved = path.resolve(rootDir, relFile);
      if (!resolved.startsWith(rootDir + path.sep)) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'تم رفض محاولة اجتياز المسار خارج مجلد الاستيراد المسموح.',
          messageEn: 'Path traversal rejected outside allowed import root.',
          retryable: false,
        });
      }
      const dataset = await orch.datasetManager.importDatasetFileStream({
        datasetId: String(body.datasetId ?? ''),
        projectId: String(body.projectId ?? ''),
        name: String(body.name ?? ''),
        version: String(body.version ?? 'v1'),
        parentDatasetId:
          typeof body.parentDatasetId === 'string' ? body.parentDatasetId : undefined,
        sourceFilePath: resolved,
        languages: Array.isArray(body.languages)
          ? body.languages.filter((l): l is string => typeof l === 'string')
          : ['ar'],
        sourceDescription: String(body.sourceDescription ?? ''),
        containsClosedApiOutputs: body.containsClosedApiOutputs !== false,
        license: body.license as LicenseMetadata,
      });
      res.status(201).json({ ok: true, dataset });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/datasets/presign-upload', requireSensitiveAuth, async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const ticket = await orch.createPresignedDatasetUpload(
        assertSafeSelfDevId(String(body.projectId ?? ''), 'projectId'),
        String(body.datasetId ?? ''),
        String(body.version ?? 'v1')
      );
      res.json({ ok: true, ticket });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/datasets/verify', requireSensitiveAuth, async (req: Request, res: Response) => {
    try {
      const datasetId = assertSafeSelfDevId(
        String((req.body as { datasetId?: unknown })?.datasetId ?? ''),
        'datasetId'
      );
      const result = await orch.datasetManager.verifyDatasetIntegrity(datasetId);
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/models/:versionId/evaluate', requireSensitiveAuth, async (req: Request, res: Response) => {
    try {
      const versionId = assertSafeSelfDevId(String(req.params.versionId ?? ''), 'versionId');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const projectId = assertSafeSelfDevId(String(body.projectId ?? ''), 'projectId');
      const suiteId = assertSafeSelfDevId(String(body.suiteId ?? ''), 'suiteId');
      const result = await orch.evaluateModelVersion({
        projectId,
        versionId,
        suiteId,
      });
      res.status(result.report.passed ? 200 : 422).json({
        ok: result.report.passed,
        ...result,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/models/:versionId/approve', requireSensitiveAuth, (req: Request, res: Response) => {
    if (!requireConfirmed(req, res)) return;
    try {
      const versionId = assertSafeSelfDevId(String(req.params.versionId ?? ''), 'versionId');
      const projectId = assertSafeSelfDevId(
        String((req.body as { projectId?: unknown })?.projectId ?? ''),
        'projectId'
      );
      const version = orch.approveVersion(projectId, versionId);
      res.json({ ok: true, version });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/models/:versionId/promote', requireSensitiveAuth, (req: Request, res: Response) => {
    if (!requireConfirmed(req, res)) return;
    try {
      const versionId = assertSafeSelfDevId(String(req.params.versionId ?? ''), 'versionId');
      const projectId = assertSafeSelfDevId(
        String((req.body as { projectId?: unknown })?.projectId ?? ''),
        'projectId'
      );
      const version = orch.promoteVersion(projectId, versionId);
      res.json({ ok: true, version });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/models/rollback', requireSensitiveAuth, (req: Request, res: Response) => {
    if (!requireConfirmed(req, res)) return;
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const modality = String(body.modality ?? '') as ModelModality;
      if (!VALID_MODALITIES.has(modality)) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'نمط النموذج غير صالح.',
          messageEn: 'Invalid modality.',
          retryable: false,
        });
      }
      const result = orch.rollbackModality(
        modality,
        typeof body.targetVersionId === 'string' ? body.targetVersionId : undefined
      );
      res.json({ ok: true, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/models/:versionId/presign-download', requireSensitiveAuth, async (req: Request, res: Response) => {
    try {
      const versionId = assertSafeSelfDevId(String(req.params.versionId ?? ''), 'versionId');
      const version = orch.registry.getVersion(versionId);
      if (!version) {
        res.status(404).json({
          error: {
            code: 'INVALID_INPUT',
            messageAr: 'إصدار النموذج غير موجود.',
            messageEn: 'Model version not found.',
            retryable: false,
          },
        });
        return;
      }
      const ticket = await orch.artifactStore.createPresignedDownload(
        version.logicalArtifactUri,
        { expiresInSeconds: 900 }
      );
      res.json({ ok: true, ticket });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/models/export-bundle', requireSensitiveAuth, (req: Request, res: Response) => {
    try {
      const versionId = assertSafeSelfDevId(
        String((req.body as { versionId?: unknown })?.versionId ?? ''),
        'versionId'
      );
      const version = orch.registry.getVersion(versionId);
      if (!version) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'إصدار النموذج غير موجود.',
          messageEn: 'Model version not found.',
          retryable: false,
        });
      }
      // Validate bundle eligibility metadata without pulling multi-GB weights into RAM
      const placeholder = buildPortableModelBundle({
        versionId: version.versionId,
        projectId: version.projectId,
        modality: version.modality,
        baseModelId: version.baseModelId,
        baseModelRevision: version.baseModelRevision,
        trainingMethod: version.trainingMethod,
        artifactFormat: version.artifactFormat,
        license: version.license,
        verificationProof: version.verificationProof,
        files: [
          {
            relativePath: `metadata-ref.${version.artifactFormat}`,
            role: 'weights',
            content: Buffer.from(version.logicalArtifactUri, 'utf8'),
          },
        ],
      });
      res.json({
        ok: true,
        metadataOnly: true,
        manifest: placeholder.manifest,
        noticeAr:
          'تم إنشاء وصف الحزمة فقط دون تمرير الأوزان الكبيرة عبر ذاكرة الخادم. استخدم رابط التنزيل الموقّع لنقل ملفات الأوزان.',
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/models/import-bundle', requireSensitiveAuth, async (req: Request, res: Response) => {
    if (!requireConfirmed(req, res)) return;
    try {
      const body = (req.body ?? {}) as {
        manifest?: PortableModelBundleManifest;
        filesBase64?: Record<string, string>;
        targetProjectId?: string;
        targetVersionId?: string;
      };
      if (!body.manifest || !body.filesBase64 || typeof body.filesBase64 !== 'object') {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'حقول manifest وfilesBase64 مطلوبة لاستيراد حزمة صغيرة.',
          messageEn: 'manifest and filesBase64 are required.',
          retryable: false,
        });
      }
      const files = new Map<string, Buffer>();
      for (const [relPath, b64] of Object.entries(body.filesBase64)) {
        if (typeof b64 === 'string') {
          files.set(relPath, Buffer.from(b64, 'base64'));
        }
      }
      const imported = await importPortableModelBundle({
        store: orch.artifactStore,
        manifest: body.manifest,
        files,
        targetProjectId: body.targetProjectId,
        targetVersionId: body.targetVersionId,
      });
      res.status(201).json({ ok: true, ...imported });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/agent/config', requireSensitiveAuth, (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const updated = orch.agentProvider.updateConfig({
        providerId: typeof body.providerId === 'string' ? body.providerId : undefined,
        modelId: typeof body.modelId === 'string' ? body.modelId : undefined,
        fallbackProviderIds: Array.isArray(body.fallbackProviderIds)
          ? body.fallbackProviderIds.filter((i): i is string => typeof i === 'string')
          : undefined,
      });
      orch.recordEvent({
        projectId: null,
        stage: 'agent',
        action: 'update_config',
        outcome: 'ok',
        messageAr: `تم تحديث مزود وكيل تطوير الذات المعزول إلى (${updated.providerId}) دون المساس بمحرك المحادثات الأساسي.`,
      });
      res.json({ ok: true, config: updated });
    } catch (err) {
      sendError(res, err);
    }
  });

  // ===================== BATCH 7A: AGENT CORE ROUTES =====================

  const requireAgentCore = (): AgentCore => {
    if (!options.agentCore) {
      throw new DroeEngineError({
        code: 'MODEL_NOT_CONFIGURED',
        messageAr: 'نواة وكيل تطوير الذات (AgentCore) غير مفعلة في هذا الخادم.',
        messageEn: 'Self-Development AgentCore is not wired on this server.',
        retryable: false,
      });
    }
    return options.agentCore;
  };

  router.get('/agent/status', (_req: Request, res: Response) => {
    try {
      const agent = requireAgentCore();
      res.json({
        ok: true,
        ...agent.getStatus(),
        auth: getAuthPosture(),
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/agent/tools', (_req: Request, res: Response) => {
    try {
      const agent = requireAgentCore();
      res.json({ ok: true, tools: agent.listTools() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/agent/sessions', (_req: Request, res: Response) => {
    try {
      const agent = requireAgentCore();
      res.json({
        ok: true,
        sessions: agent.memory.listSessions(),
        storage: agent.memory.getStorageInfo(),
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/agent/sessions/:sessionId', (req: Request, res: Response) => {
    try {
      const agent = requireAgentCore();
      const sessionId = String(req.params.sessionId ?? '');
      const session = agent.memory.getSession(sessionId);
      if (!session) {
        res.status(404).json({
          error: {
            code: 'INVALID_INPUT',
            messageAr: 'جلسة التطوير المطلوبة غير موجودة.',
            messageEn: 'Dev agent session not found.',
            retryable: false,
          },
        });
        return;
      }
      const digest = agent.memory.getSessionDigest(session.sessionId);
      res.json({ ok: true, session, digest });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/agent/sessions', (req: Request, res: Response) => {
    try {
      const agent = requireAgentCore();
      const body = (req.body ?? {}) as Record<string, unknown>;
      const session = agent.memory.createSession({
        title: typeof body.title === 'string' ? body.title : undefined,
        projectId: typeof body.projectId === 'string' ? body.projectId : null,
      });
      res.status(201).json({ ok: true, session });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.delete('/agent/sessions/:sessionId', requireSensitiveAuth, (req: Request, res: Response) => {
    try {
      const agent = requireAgentCore();
      const sessionId = String(req.params.sessionId ?? '');
      const deleted = agent.memory.deleteSession(sessionId);
      res.json({ ok: true, deleted });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/agent/decisions', (req: Request, res: Response) => {
    try {
      const agent = requireAgentCore();
      const rawLimit = Number.parseInt(String(req.query.limit ?? '30'), 10);
      const limit = Number.isFinite(rawLimit) ? rawLimit : 30;
      res.json({ ok: true, decisions: agent.memory.listDecisions(limit) });
    } catch (err) {
      sendError(res, err);
    }
  });

  // ===================== BATCH 7B: READ-ONLY PROJECT & PLANS ROUTES =====================

  const requireProjectIndexer = (): ProjectIndexer => {
    if (!options.projectIndexer) {
      throw new DroeEngineError({
        code: 'MODEL_NOT_CONFIGURED',
        messageAr: 'محرك فهم المشروع (ProjectIndexer) غير مفعّل في هذا الخادم.',
        messageEn: 'ProjectIndexer is not wired on this server.',
        retryable: false,
      });
    }
    return options.projectIndexer;
  };

  router.get('/agent/project/overview', (_req: Request, res: Response) => {
    try {
      const indexer = requireProjectIndexer();
      res.json({ ok: true, overview: indexer.getProjectOverview() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/agent/project/search', (req: Request, res: Response) => {
    try {
      const indexer = requireProjectIndexer();
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (!q) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'أدخل نص البحث عبر المعامل q.',
          messageEn: 'Query parameter q is required.',
          retryable: false,
        });
      }
      const validCats = new Set<ProjectFileCategory>([
        'engine', 'selfdev', 'worker', 'frontend', 'test', 'config', 'docs', 'mobile', 'other',
      ]);
      const catRaw = typeof req.query.category === 'string' ? req.query.category : undefined;
      const category = catRaw && validCats.has(catRaw as ProjectFileCategory)
        ? (catRaw as ProjectFileCategory)
        : undefined;
      const subpath = typeof req.query.subpath === 'string' ? req.query.subpath : undefined;
      const preferSubpath =
        typeof req.query.preferSubpath === 'string' && req.query.preferSubpath.trim()
          ? req.query.preferSubpath.trim()
          : undefined;
      const rawLimit = Number.parseInt(String(req.query.limit ?? '10'), 10);
      const limit = Number.isFinite(rawLimit) ? rawLimit : 10;
      try {
        const hits = indexer.searchCode(q, {
          category,
          subpath,
          ...(preferSubpath ? { preferSubpaths: [preferSubpath] } : {}),
          limit,
        });
        res.json({ ok: true, query: q, hits });
      } catch (innerErr) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'مسار البحث المطلوب غير مسموح به أو خارج جذر المشروع.',
          messageEn: innerErr instanceof Error ? innerErr.message : 'Invalid search subpath.',
          retryable: false,
        });
      }
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/agent/project/file-deps', (req: Request, res: Response) => {
    try {
      const indexer = requireProjectIndexer();
      const relPath = typeof req.query.path === 'string' ? req.query.path.trim() : '';
      if (!relPath) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'حدد مسار الملف النسبي عبر المعامل path.',
          messageEn: 'Query parameter path is required.',
          retryable: false,
        });
      }
      const rawDepth = Number.parseInt(String(req.query.maxDepth ?? '4'), 10);
      const maxDepth = Number.isFinite(rawDepth) ? Math.max(1, Math.min(rawDepth, 10)) : 4;
      try {
        const deps = indexer.getFileDependencies(relPath, { maxDepth });
        res.json({ ok: true, dependencies: deps });
      } catch (innerErr) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'المسار المطلوب محجوب أو غير متاح داخل جذر المشروع.',
          messageEn: innerErr instanceof Error ? innerErr.message : 'Invalid file path.',
          retryable: false,
        });
      }
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/agent/plans', (req: Request, res: Response) => {
    try {
      const agent = requireAgentCore();
      const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId.trim() : undefined;
      const rawLimit = Number.parseInt(String(req.query.limit ?? '30'), 10);
      const limit = Number.isFinite(rawLimit) ? rawLimit : 30;
      res.json({ ok: true, plans: agent.memory.listPlans({ sessionId, limit }) });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/agent/plans/:planId', (req: Request, res: Response) => {
    try {
      const agent = requireAgentCore();
      const planId = String(req.params.planId ?? '');
      const plan = agent.memory.getPlan(planId);
      if (!plan) {
        res.status(404).json({
          error: {
            code: 'INVALID_INPUT',
            messageAr: 'خطة التنفيذ المطلوبة غير موجودة.',
            messageEn: 'Execution plan not found.',
            retryable: false,
          },
        });
        return;
      }
      res.json({ ok: true, plan });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/agent/decisions', requireSensitiveAuth, (req: Request, res: Response) => {
    try {
      const agent = requireAgentCore();
      const body = (req.body ?? {}) as Record<string, unknown>;
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const rationale = typeof body.rationale === 'string' ? body.rationale.trim() : '';
      if (!title || !rationale) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'العنوان والمبرر مطلوبان لتسجيل القرار المعماري.',
          messageEn: 'title and rationale are required.',
          retryable: false,
        });
      }
      const decision = agent.memory.recordDecision({
        sessionId: typeof body.sessionId === 'string' ? body.sessionId : null,
        projectId: typeof body.projectId === 'string' ? body.projectId : null,
        title,
        rationale,
      });
      res.status(201).json({ ok: true, decision });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/agent/adapter/config', requireSensitiveAuth, (req: Request, res: Response) => {
    try {
      const agent = requireAgentCore();
      const body = (req.body ?? {}) as Record<string, unknown>;
      const updated = agent.adapter.updateConfig({
        providerId: typeof body.providerId === 'string' ? body.providerId : undefined,
        modelId: typeof body.modelId === 'string' ? body.modelId : undefined,
        fallbackProviderIds: Array.isArray(body.fallbackProviderIds)
          ? body.fallbackProviderIds.filter((i): i is string => typeof i === 'string')
          : undefined,
      });
      orch.recordEvent({
        projectId: null,
        stage: 'agent',
        action: 'update_agent_adapter_config',
        outcome: 'ok',
        messageAr: `تم تبديل مزود AgentModelAdapter إلى (${updated.providerId}) دون المساس بالمحادثة الأساسية.`,
      });
      res.json({ ok: true, config: updated, status: agent.adapter.getStatus() });
    } catch (err) {
      sendError(res, err);
    }
  });

  // ===================== BATCH 7C: ISOLATED SANDBOX COPY ROUTES =====================

  const requireSandboxManager = (): SandboxWorkspaceManager => {
    if (!options.sandboxManager) {
      throw new DroeEngineError({
        code: 'MODEL_NOT_CONFIGURED',
        messageAr: 'محرك Sandbox Copy غير مفعّل في هذا الخادم.',
        messageEn: 'SandboxWorkspaceManager is not wired on this server.',
        retryable: false,
      });
    }
    return options.sandboxManager;
  };

  const getDeveloperActorId = (res: Response): string =>
    typeof res.locals.selfDevActorId === 'string'
      ? res.locals.selfDevActorId
      : 'developer';

  const sendSandboxError = (res: Response, err: unknown) => {
    if (err instanceof DroeEngineError) {
      sendError(res, err);
      return;
    }
    const statusCode =
      err && typeof err === 'object' && 'statusCode' in err && typeof err.statusCode === 'number'
        ? err.statusCode
        : undefined;
    const messageEn = err instanceof Error ? err.message : 'Sandbox operation error.';
    if (statusCode === 409) {
      res.status(409).json({
        error: {
          code: 'INVALID_INPUT',
          messageAr:
            'تغيّرت ملفات Sandbox بعد إصدار Diff؛ تم إبطال الموافقة القديمة. اطلب Diff وموافقة جديدة.',
          messageEn,
          retryable: false,
        },
      });
      return;
    }
    if (statusCode === 403) {
      res.status(403).json({
        error: {
          code: 'APPROVAL_REQUIRED',
          messageAr:
            'دمج تغييرات Sandbox في ملفات المشروع الأصلية معطّل صراحةً في الدفعة 7C.',
          messageEn,
          retryable: false,
        },
      });
      return;
    }
    if (/does not exist|not found/i.test(messageEn)) {
      res.status(404).json({
        error: {
          code: 'INVALID_INPUT',
          messageAr: 'العنصر المطلوب داخل Sandbox غير موجود.',
          messageEn,
          retryable: false,
        },
      });
      return;
    }
    res.status(400).json({
      error: {
        code: 'INVALID_INPUT',
        messageAr: 'تعذر تنفيذ عملية Sandbox: تحقق من المسار أو المعطيات المدخلة.',
        messageEn,
        retryable: false,
      },
    });
  };

  router.get('/agent/sandboxes', (_req: Request, res: Response) => {
    try {
      const sbx = requireSandboxManager();
      res.json({
        ok: true,
        mergeEnabled: false,
        terminalEnabled: false,
        sandboxes: sbx.listSandboxes(),
      });
    } catch (err) {
      sendSandboxError(res, err);
    }
  });

  router.post('/agent/sandboxes', requireSensitiveAuth, (req: Request, res: Response) => {
    try {
      const sbx = requireSandboxManager();
      const body = (req.body ?? {}) as Record<string, unknown>;
      const sandbox = sbx.createSandbox({
        sandboxId: typeof body.sandboxId === 'string' ? body.sandboxId : undefined,
        title: typeof body.title === 'string' ? body.title : undefined,
        actorRole: 'developer',
        actorId: getDeveloperActorId(res),
      });
      res.status(201).json({ ok: true, sandbox });
    } catch (err) {
      sendSandboxError(res, err);
    }
  });

  router.get('/agent/sandboxes/:sandboxId', (req: Request, res: Response) => {
    try {
      const sbx = requireSandboxManager();
      const sandboxId = String(req.params.sandboxId ?? '');
      const summary = sbx.getSandboxSummary(sandboxId);
      const snapshots = sbx.listSnapshots(sandboxId);
      const approvals = sbx.listApprovals(sandboxId);
      const auditCount = sbx.getAuditLog(sandboxId, 1000).length;
      res.json({ ok: true, sandbox: summary, snapshots, approvals, auditCount });
    } catch (err) {
      sendSandboxError(res, err);
    }
  });

  router.get('/agent/sandboxes/:sandboxId/files', (req: Request, res: Response) => {
    try {
      const sbx = requireSandboxManager();
      const sandboxId = String(req.params.sandboxId ?? '');
      const subpath = typeof req.query.subpath === 'string' ? req.query.subpath : '.';
      const rawMax = Number.parseInt(String(req.query.maxEntries ?? '200'), 10);
      const maxEntries = Number.isFinite(rawMax) ? rawMax : 200;
      const listing = sbx.listFiles(sandboxId, { subpath, maxEntries, actorRole: 'developer' });
      res.json({ ok: true, ...listing });
    } catch (err) {
      sendSandboxError(res, err);
    }
  });

  router.get('/agent/sandboxes/:sandboxId/file', (req: Request, res: Response) => {
    try {
      const sbx = requireSandboxManager();
      const sandboxId = String(req.params.sandboxId ?? '');
      const relPath = typeof req.query.path === 'string' ? req.query.path : '';
      const rawStart = Number.parseInt(String(req.query.startLine ?? '1'), 10);
      const rawEnd = Number.parseInt(String(req.query.endLine ?? ''), 10);
      const file = sbx.readFile(sandboxId, relPath, {
        startLine: Number.isFinite(rawStart) ? rawStart : undefined,
        endLine: Number.isFinite(rawEnd) ? rawEnd : undefined,
        actorRole: 'developer',
      });
      res.json({
        ok: true,
        path: file.path,
        totalLines: file.totalLines,
        startLine: file.startLine,
        endLine: file.endLine,
        content: file.content,
      });
    } catch (err) {
      sendSandboxError(res, err);
    }
  });

  router.get('/agent/sandboxes/:sandboxId/diff', (req: Request, res: Response) => {
    try {
      const sbx = requireSandboxManager();
      const sandboxId = String(req.params.sandboxId ?? '');
      const diff = sbx.getDiff(sandboxId, { actorRole: 'developer' });
      res.json({ ok: true, diff });
    } catch (err) {
      sendSandboxError(res, err);
    }
  });

  router.get('/agent/sandboxes/:sandboxId/snapshots', (req: Request, res: Response) => {
    try {
      const sbx = requireSandboxManager();
      const sandboxId = String(req.params.sandboxId ?? '');
      res.json({ ok: true, snapshots: sbx.listSnapshots(sandboxId) });
    } catch (err) {
      sendSandboxError(res, err);
    }
  });

  router.get('/agent/sandboxes/:sandboxId/audit', (req: Request, res: Response) => {
    try {
      const sbx = requireSandboxManager();
      const sandboxId = String(req.params.sandboxId ?? '');
      const rawLimit = Number.parseInt(String(req.query.limit ?? '100'), 10);
      const limit = Number.isFinite(rawLimit) ? rawLimit : 100;
      res.json({ ok: true, entries: sbx.getAuditLog(sandboxId, limit) });
    } catch (err) {
      sendSandboxError(res, err);
    }
  });

  router.get('/agent/sandboxes/:sandboxId/approvals', (req: Request, res: Response) => {
    try {
      const sbx = requireSandboxManager();
      const sandboxId = String(req.params.sandboxId ?? '');
      res.json({ ok: true, approvals: sbx.listApprovals(sandboxId) });
    } catch (err) {
      sendSandboxError(res, err);
    }
  });

  router.post('/agent/sandboxes/:sandboxId/write', requireSensitiveAuth, (req: Request, res: Response) => {
    try {
      const sbx = requireSandboxManager();
      const sandboxId = String(req.params.sandboxId ?? '');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const relPath = typeof body.path === 'string' ? body.path : '';
      const content = typeof body.content === 'string' ? body.content : null;
      if (content === null) {
        res.status(400).json({
          error: {
            code: 'INVALID_INPUT',
            messageAr: 'الحقل content يجب أن يكون نصاً.',
            messageEn: 'content must be a string.',
            retryable: false,
          },
        });
        return;
      }
      const result = sbx.writeFile(sandboxId, relPath, content, {
        actorRole: 'developer',
        actorId: getDeveloperActorId(res),
      });
      res.json({ ok: true, result });
    } catch (err) {
      sendSandboxError(res, err);
    }
  });

  router.post('/agent/sandboxes/:sandboxId/edit', requireSensitiveAuth, (req: Request, res: Response) => {
    try {
      const sbx = requireSandboxManager();
      const sandboxId = String(req.params.sandboxId ?? '');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const relPath = typeof body.path === 'string' ? body.path : '';
      const targetContent = typeof body.targetContent === 'string' ? body.targetContent : '';
      const replacementContent =
        typeof body.replacementContent === 'string' ? body.replacementContent : '';
      const result = sbx.editFile(sandboxId, relPath, targetContent, replacementContent, {
        allowMultiple: body.allowMultiple === true,
        actorRole: 'developer',
        actorId: getDeveloperActorId(res),
      });
      res.json({ ok: true, result });
    } catch (err) {
      sendSandboxError(res, err);
    }
  });

  router.post('/agent/sandboxes/:sandboxId/delete', requireSensitiveAuth, (req: Request, res: Response) => {
    try {
      const sbx = requireSandboxManager();
      const sandboxId = String(req.params.sandboxId ?? '');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const relPath = typeof body.path === 'string' ? body.path : '';
      const result = sbx.deleteFile(sandboxId, relPath, {
        actorRole: 'developer',
        actorId: getDeveloperActorId(res),
      });
      res.json({ ok: true, result });
    } catch (err) {
      sendSandboxError(res, err);
    }
  });

  router.post('/agent/sandboxes/:sandboxId/snapshots', requireSensitiveAuth, (req: Request, res: Response) => {
    try {
      const sbx = requireSandboxManager();
      const sandboxId = String(req.params.sandboxId ?? '');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const snapshot = sbx.createSnapshot(sandboxId, {
        label: typeof body.label === 'string' ? body.label : undefined,
        reason: 'manual',
        actorRole: 'developer',
        actorId: getDeveloperActorId(res),
      });
      res.status(201).json({ ok: true, snapshot });
    } catch (err) {
      sendSandboxError(res, err);
    }
  });

  router.post('/agent/sandboxes/:sandboxId/rollback', requireSensitiveAuth, (req: Request, res: Response) => {
    try {
      const sbx = requireSandboxManager();
      const sandboxId = String(req.params.sandboxId ?? '');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const snapshotId = typeof body.snapshotId === 'string' ? body.snapshotId : '';
      const result = sbx.rollbackToSnapshot(sandboxId, snapshotId, {
        actorRole: 'developer',
        actorId: getDeveloperActorId(res),
      });
      res.json({ ok: true, result });
    } catch (err) {
      sendSandboxError(res, err);
    }
  });

  router.post(
    '/agent/sandboxes/:sandboxId/approvals/request',
    requireSensitiveAuth,
    (req: Request, res: Response) => {
      try {
        const sbx = requireSandboxManager();
        const sandboxId = String(req.params.sandboxId ?? '');
        const body = (req.body ?? {}) as Record<string, unknown>;
        const approval = sbx.requestMergeApproval(sandboxId, {
          summaryAr: typeof body.summaryAr === 'string' ? body.summaryAr : undefined,
          actorRole: 'developer',
          actorId: getDeveloperActorId(res),
        });
        res.status(201).json({ ok: true, approval });
      } catch (err) {
        sendSandboxError(res, err);
      }
    }
  );

  router.post(
    '/agent/sandboxes/:sandboxId/approvals/:approvalId/approve',
    requireSensitiveAuth,
    (req: Request, res: Response) => {
      try {
        const sbx = requireSandboxManager();
        const sandboxId = String(req.params.sandboxId ?? '');
        const approvalId = String(req.params.approvalId ?? '');
        const body = (req.body ?? {}) as Record<string, unknown>;
        const approval = sbx.decideMergeApproval(sandboxId, approvalId, 'approve', {
          actorRole: 'developer',
          actorId: getDeveloperActorId(res),
          note: typeof body.note === 'string' ? body.note : undefined,
        });
        res.json({ ok: true, approval });
      } catch (err) {
        sendSandboxError(res, err);
      }
    }
  );

  router.post(
    '/agent/sandboxes/:sandboxId/approvals/:approvalId/reject',
    requireSensitiveAuth,
    (req: Request, res: Response) => {
      try {
        const sbx = requireSandboxManager();
        const sandboxId = String(req.params.sandboxId ?? '');
        const approvalId = String(req.params.approvalId ?? '');
        const body = (req.body ?? {}) as Record<string, unknown>;
        const approval = sbx.decideMergeApproval(sandboxId, approvalId, 'reject', {
          actorRole: 'developer',
          actorId: getDeveloperActorId(res),
          note: typeof body.note === 'string' ? body.note : undefined,
        });
        res.json({ ok: true, approval });
      } catch (err) {
        sendSandboxError(res, err);
      }
    }
  );

  router.post('/agent/sandboxes/:sandboxId/merge', requireSensitiveAuth, (req: Request, res: Response) => {
    try {
      const sbx = requireSandboxManager();
      const sandboxId = String(req.params.sandboxId ?? '');
      sbx.recordBlockedMergeAttempt(sandboxId, {
        actorRole: 'developer',
        actorId: getDeveloperActorId(res),
      });
    } catch (err) {
      sendSandboxError(res, err);
    }
  });

  router.delete('/agent/sandboxes/:sandboxId', requireSensitiveAuth, (req: Request, res: Response) => {
    try {
      const sbx = requireSandboxManager();
      const sandboxId = String(req.params.sandboxId ?? '');
      const result = sbx.deleteSandbox(sandboxId, {
        actorRole: 'developer',
        actorId: getDeveloperActorId(res),
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      sendSandboxError(res, err);
    }
  });

  // Streaming SSE endpoint driving AgentCore ReAct / JSON Action Protocol loop
  router.post('/agent/run', async (req: Request, res: Response) => {
    let agent: AgentCore;
    try {
      agent = requireAgentCore();
    } catch (err) {
      sendError(res, err);
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : undefined;
    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : null;
    const maxIterations =
      typeof body.maxIterations === 'number' && Number.isFinite(body.maxIterations)
        ? body.maxIterations
        : undefined;

    if (!message) {
      sendError(
        res,
        new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'الرسالة مطلوبة لتشغيل وكيل التطوير الذاتي.',
          messageEn: 'message is required.',
          retryable: false,
        })
      );
      return;
    }
    if (message.length > 8000) {
      sendError(
        res,
        new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'الرسالة أطول من الحد المسموح (8000 حرف).',
          messageEn: 'message exceeds 8000 characters.',
          retryable: false,
        })
      );
      return;
    }
    if (sessionId && !/^[a-zA-Z0-9_-]{4,64}$/.test(sessionId)) {
      sendError(
        res,
        new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'معرّف جلسة التطوير غير صالح.',
          messageEn: 'Invalid sessionId format.',
          retryable: false,
        })
      );
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const abortController = new AbortController();
    let clientClosed = false;
    const onClose = () => {
      if (!res.writableEnded) {
        clientClosed = true;
        abortController.abort();
      }
    };
    res.on('close', onClose);

    const writeSse = (event: AgentSseEvent) => {
      if (clientClosed || res.writableEnded) return;
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };

    try {
      await agent.runTurn({
        sessionId,
        message,
        projectId,
        maxIterations,
        signal: abortController.signal,
        onEvent: writeSse,
      });
    } catch (err) {
      writeSse({
        type: 'error',
        code: 'INTERNAL_ERROR',
        messageAr: 'حدث خطأ غير متوقع أثناء تشغيل الوكيل.',
        retryable: false,
      });
      void err;
    } finally {
      res.off('close', onClose);
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  return router;
}
