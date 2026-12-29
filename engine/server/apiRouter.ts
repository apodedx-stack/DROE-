import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { ActionApprovalGate } from '../agent/actionApprovalGate.ts';
import { getServerCloudSyncStatus } from '../auth/AuthBoundary.ts';
import { EngineManager } from '../core/EngineManager.ts';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import { analyzeUploadedBuffer } from '../files/fileAnalyzer.ts';
import {
  generateMediaAsset,
  getMediaProvidersStatus,
  type MediaAssetKind,
} from '../media/mediaProviderService.ts';
import { searchVerifiedWebSources } from '../search/webSearchService.ts';
import {
  validateAgentExecuteRequestBody,
  validateAgentPlanCancelRequestBody,
  validateAgentPlanRequestBody,
  validateAgentScopeQuery,
  validateAgentStepExecuteRequestBody,
  validateAgentStepReissueRequestBody,
  validateAgentStepRejectRequestBody,
  validateChatStreamRequestBody,
  validateContextDigestQuery,
  validateFileExtractRequestBody,
  validateGatewayRoutePreviewBody,
  validateLibraryAssetIdParam,
  validateLibraryAssetUploadBody,
  validateLibraryScopeQuery,
  validateLibrarySearchBody,
  validateStopRequestBody,
  validateStudioGenerateRequestBody,
  validateWebSearchRequestBody,
} from './inputValidator.ts';
import type { DevTelemetryService, LogCategory } from '../dev/devTelemetryService.ts';
import {
  ConcurrentStreamTracker,
  InMemoryRateLimiter,
  type RateLimitRule,
} from './rateLimiter.ts';

export interface EngineApiSecurityOptions {
  readRateLimit?: RateLimitRule;
  chatRateLimit?: RateLimitRule;
  maxConcurrentStreamsPerIp?: number;
  maxConcurrentStreamsGlobal?: number;
  actionGate?: ActionApprovalGate;
  devTelemetry?: DevTelemetryService;
  allowedCorsOrigins?: string[];
}

const DEFAULT_CAPACITOR_ORIGINS = [
  'https://localhost',
  'http://localhost',
  'capacitor://localhost',
  'ionic://localhost',
];

const DEV_LOOPBACK_ORIGINS = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];

function normalizeCorsOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '*') return null;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== 'https:' &&
      parsed.protocol !== 'http:' &&
      parsed.protocol !== 'capacitor:' &&
      parsed.protocol !== 'ionic:'
    ) {
      return null;
    }
    return parsed.origin && parsed.origin !== 'null'
      ? parsed.origin
      : `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

export function resolveTrustedCorsOrigins(explicitOrigins?: string[]): Set<string> {
  const allowed = new Set<string>(DEFAULT_CAPACITOR_ORIGINS);

  const envAppUrl = process.env.APP_URL?.trim();
  if (envAppUrl) {
    const normalized = normalizeCorsOrigin(envAppUrl);
    if (normalized) allowed.add(normalized);
  }

  const envOriginsRaw = process.env.DROE_CORS_ALLOWED_ORIGINS?.trim();
  if (envOriginsRaw) {
    for (const part of envOriginsRaw.split(',')) {
      const normalized = normalizeCorsOrigin(part);
      if (normalized) allowed.add(normalized);
    }
  }

  if (process.env.NODE_ENV !== 'production') {
    for (const origin of DEV_LOOPBACK_ORIGINS) {
      allowed.add(origin);
    }
  }

  if (explicitOrigins) {
    for (const item of explicitOrigins) {
      const normalized = normalizeCorsOrigin(item);
      if (normalized) allowed.add(normalized);
    }
  }

  return allowed;
}

function writeSseEvent(res: Response, event: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) {
    return;
  }
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function getClientKey(req: Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function resolveLogCategory(reqPath: string): LogCategory {
  if (reqPath.startsWith('/files')) return 'files';
  if (reqPath.startsWith('/search')) return 'search';
  if (reqPath.startsWith('/agent')) return 'agent';
  if (reqPath.startsWith('/studio')) return 'studio';
  if (reqPath.startsWith('/media')) return 'media';
  if (reqPath.startsWith('/sync')) return 'sync';
  return 'engine';
}

export function createEngineApiRouter(
  engineManager: EngineManager = new EngineManager(),
  securityOptions: EngineApiSecurityOptions = {}
) {
  const router = express.Router();
  const actionGate = securityOptions.actionGate ?? new ActionApprovalGate();
  const devTelemetry = securityOptions.devTelemetry;

  const readLimiter = new InMemoryRateLimiter(
    securityOptions.readRateLimit ?? {
      windowMs: 60_000,
      maxRequests: 60,
    }
  );
  const chatLimiter = new InMemoryRateLimiter(
    securityOptions.chatRateLimit ?? {
      windowMs: 60_000,
      maxRequests: 25,
    }
  );
  const streamTracker = new ConcurrentStreamTracker({
    maxPerClient: securityOptions.maxConcurrentStreamsPerIp ?? 3,
    maxGlobal: securityOptions.maxConcurrentStreamsGlobal ?? 24,
  });

  const enforceRateLimit =
    (limiter: InMemoryRateLimiter) =>
    (req: Request, res: Response, next: NextFunction): void => {
      const decision = limiter.consume(getClientKey(req));
      if (!decision.allowed) {
        res.setHeader('Retry-After', String(decision.retryAfterSeconds));
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            messageAr: 'تم تجاوز الحد المسموح من الطلبات مؤقتاً. يرجى المحاولة بعد قليل.',
            messageEn: 'Rate limit exceeded. Please try again shortly.',
            retryable: true,
          },
        });
        return;
      }
      next();
    };

  router.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');

    const rawOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (rawOrigin) {
      res.setHeader('Vary', 'Origin');
      const allowedOrigins = resolveTrustedCorsOrigins(securityOptions.allowedCorsOrigins);
      const normalizedOrigin = normalizeCorsOrigin(rawOrigin);
      const isTrustedOrigin = normalizedOrigin !== null && allowedOrigins.has(normalizedOrigin);

      if (isTrustedOrigin) {
        res.setHeader('Access-Control-Allow-Origin', normalizedOrigin);
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
        res.setHeader('Access-Control-Max-Age', '600');
      }

      if (req.method === 'OPTIONS') {
        if (!isTrustedOrigin) {
          res.status(403).end();
          return;
        }
        res.status(204).end();
        return;
      }
    } else if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    if (devTelemetry) {
      const started = Date.now();
      const cat = resolveLogCategory(req.path);
      res.on('finish', () => {
        devTelemetry.recordRequest({
          method: req.method,
          path: `/api/engine${req.path}`,
          statusCode: res.statusCode,
          durationMs: Date.now() - started,
          category: cat,
        });
      });
    }
    next();
  });

  // File extraction endpoint has its own bounded JSON limit (7.5 MB for 5 MB base64 files)
  router.post(
    '/files/extract',
    enforceRateLimit(chatLimiter),
    express.json({ limit: '7.5mb' }),
    async (req: Request, res: Response) => {
      try {
        const validated = validateFileExtractRequestBody(req.body);
        const result = await analyzeUploadedBuffer(validated);
        res.json(result);
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        devTelemetry?.recordError({
          source: 'files',
          code: payload.code,
          messageAr: payload.messageAr,
          messageEn: payload.messageEn,
        });
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  // Library upload endpoint shares the bounded 7.5 MB JSON limit for 5 MB base64 files
  router.post(
    '/library/assets',
    enforceRateLimit(chatLimiter),
    express.json({ limit: '7.5mb' }),
    async (req: Request, res: Response) => {
      try {
        const validated = validateLibraryAssetUploadBody(req.body);
        const extracted = await analyzeUploadedBuffer({
          filename: validated.filename,
          mimeType: validated.mimeType,
          base64Content: validated.base64Content,
          maxExtractedChars: 200_000,
        });
        const indexed = await engineManager.indexLibraryAsset({
          filename: extracted.filename,
          fileType: extracted.fileType,
          mimeType: extracted.mimeType,
          sizeBytes: extracted.byteLength,
          kind: validated.kind ?? (extracted.fileType === 'image' ? 'image' : 'file'),
          scope: validated.scope,
          fullText: extracted.extractedText,
          warnings: extracted.warnings,
        });
        res.status(201).json({
          asset: indexed.metadata,
          truncated: extracted.truncated,
          warnings: extracted.warnings,
          untrustedNotice: extracted.untrustedNotice,
        });
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        devTelemetry?.recordError({
          source: 'files',
          code: payload.code,
          messageAr: payload.messageAr,
          messageEn: payload.messageEn,
        });
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  // All remaining routes strictly enforce compact 128kb JSON payload limit
  router.use(express.json({ limit: '128kb' }));

  router.get('/health', enforceRateLimit(readLimiter), (_req: Request, res: Response) => {
    res.json(engineManager.getStatus());
  });

  router.get(
    '/library/assets',
    enforceRateLimit(readLimiter),
    async (req: Request, res: Response) => {
      try {
        const validated = validateLibraryScopeQuery(req.query);
        const assets = await engineManager.listLibraryAssets(validated.scope, {
          kind: validated.kind,
          query: validated.query,
          limit: validated.limit,
        });
        res.json({ assets });
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  router.get(
    '/library/assets/:assetId',
    enforceRateLimit(readLimiter),
    async (req: Request, res: Response) => {
      try {
        const assetId = validateLibraryAssetIdParam(req.params.assetId);
        const { scope } = validateLibraryScopeQuery(req.query);
        const record = await engineManager.getLibraryAsset(assetId, scope);
        if (!record) {
          res.status(404).json({
            error: {
              code: 'INVALID_INPUT',
              messageAr: 'الأصل غير موجود ضمن هذا النطاق.',
              messageEn: 'Asset not found within the specified scope.',
              retryable: false,
            },
          });
          return;
        }
        res.json({
          asset: record.metadata,
          chunksCount: record.chunks.length,
        });
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  router.delete(
    '/library/assets/:assetId',
    enforceRateLimit(chatLimiter),
    async (req: Request, res: Response) => {
      try {
        const assetId = validateLibraryAssetIdParam(req.params.assetId);
        const { scope } = validateLibraryScopeQuery(req.query);
        const deleted = await engineManager.deleteLibraryAsset(assetId, scope);
        res.json({ deleted });
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  router.post(
    '/library/search',
    enforceRateLimit(readLimiter),
    async (req: Request, res: Response) => {
      try {
        const validated = validateLibrarySearchBody(req.body);
        const results = await engineManager.searchLibraryChunks(validated.query, {
          scope: validated.scope,
          assetIds: validated.assetIds,
          limit: validated.limit,
        });
        res.json({ results });
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  router.get(
    '/context/digest',
    enforceRateLimit(readLimiter),
    (req: Request, res: Response) => {
      try {
        const validated = validateContextDigestQuery(req.query);
        const digest = engineManager.getSessionDigest(validated);
        res.json({ digest });
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  router.delete(
    '/context/digest',
    enforceRateLimit(chatLimiter),
    (req: Request, res: Response) => {
      try {
        const validated = validateContextDigestQuery(req.query);
        const deleted = engineManager.deleteSessionDigest(validated);
        res.json({ deleted });
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  router.get('/models', enforceRateLimit(readLimiter), (_req: Request, res: Response) => {
    res.json({
      models: engineManager.listModels(),
      providers: engineManager.modelManager.listProviders(),
    });
  });

  router.get(
    '/gateway/capabilities',
    enforceRateLimit(readLimiter),
    (_req: Request, res: Response) => {
      res.json(engineManager.getGatewayCapabilities());
    }
  );

  router.post(
    '/gateway/route-preview',
    enforceRateLimit(readLimiter),
    (req: Request, res: Response) => {
      try {
        const validated = validateGatewayRoutePreviewBody(req.body);
        const decision = engineManager.previewGatewayRoute(validated);
        res.json({ decision });
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  router.post(
    '/search',
    enforceRateLimit(chatLimiter),
    async (req: Request, res: Response) => {
      try {
        const { query, limit } = validateWebSearchRequestBody(req.body);
        const results = await searchVerifiedWebSources(query, limit);
        res.json(results);
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        devTelemetry?.recordError({
          source: 'search',
          code: payload.code,
          messageAr: payload.messageAr,
          messageEn: payload.messageEn,
        });
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  router.post(
    '/agent/plan',
    enforceRateLimit(chatLimiter),
    (req: Request, res: Response) => {
      try {
        const input = validateAgentPlanRequestBody(req.body);
        const plan = actionGate.createPlan(input);
        res.json({ plan });
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        devTelemetry?.recordError({
          source: 'agent',
          code: payload.code,
          messageAr: payload.messageAr,
          messageEn: payload.messageEn,
        });
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  router.post(
    '/agent/execute',
    enforceRateLimit(chatLimiter),
    async (req: Request, res: Response) => {
      try {
        const input = validateAgentExecuteRequestBody(req.body);
        const result = await actionGate.executePlan(input, engineManager);
        res.json(result);
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        devTelemetry?.recordError({
          source: 'agent',
          code: payload.code,
          messageAr: payload.messageAr,
          messageEn: payload.messageEn,
        });
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  router.get(
    '/agent/policy',
    enforceRateLimit(readLimiter),
    (_req: Request, res: Response) => {
      res.json({ policy: actionGate.getPolicyCatalog() });
    }
  );

  router.post(
    '/agent/step/execute',
    enforceRateLimit(chatLimiter),
    async (req: Request, res: Response) => {
      try {
        const input = validateAgentStepExecuteRequestBody(req.body);
        const result = await actionGate.executeStep(input, engineManager);
        res.json(result);
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        devTelemetry?.recordError({
          source: 'agent',
          code: payload.code,
          messageAr: payload.messageAr,
          messageEn: payload.messageEn,
        });
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  router.post(
    '/agent/step/reject',
    enforceRateLimit(chatLimiter),
    (req: Request, res: Response) => {
      try {
        const input = validateAgentStepRejectRequestBody(req.body);
        const result = actionGate.rejectStep(input);
        res.json(result);
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        devTelemetry?.recordError({
          source: 'agent',
          code: payload.code,
          messageAr: payload.messageAr,
          messageEn: payload.messageEn,
        });
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  router.post(
    '/agent/step/reissue',
    enforceRateLimit(chatLimiter),
    (req: Request, res: Response) => {
      try {
        const input = validateAgentStepReissueRequestBody(req.body);
        const result = actionGate.reissueStepToken(input);
        res.json(result);
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        devTelemetry?.recordError({
          source: 'agent',
          code: payload.code,
          messageAr: payload.messageAr,
          messageEn: payload.messageEn,
        });
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  router.post(
    '/agent/plan/cancel',
    enforceRateLimit(chatLimiter),
    (req: Request, res: Response) => {
      try {
        const input = validateAgentPlanCancelRequestBody(req.body);
        const result = actionGate.cancelPlan(input);
        res.json(result);
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        devTelemetry?.recordError({
          source: 'agent',
          code: payload.code,
          messageAr: payload.messageAr,
          messageEn: payload.messageEn,
        });
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  router.get(
    '/agent/plans',
    enforceRateLimit(readLimiter),
    (req: Request, res: Response) => {
      try {
        const scope = validateAgentScopeQuery(req.query);
        res.json({ plans: actionGate.getPlans(scope) });
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  router.get(
    '/agent/logs',
    enforceRateLimit(readLimiter),
    (req: Request, res: Response) => {
      try {
        const scope = validateAgentScopeQuery(req.query);
        res.json({ logs: actionGate.getLogs(scope) });
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  router.post(
    '/studio/generate',
    enforceRateLimit(chatLimiter),
    async (req: Request, res: Response) => {
      try {
        const { topic, format, tone } = validateStudioGenerateRequestBody(req.body);
        const formatLabel =
          format === 'article' ? 'مقال منظم' : format === 'post' ? 'منشور احترافي' : 'سيناريو / سكريبت';
        const prompt = [
          `أنشئ ${formatLabel} باللغة العربية (أو لغة الموضوع) حول: "${topic}".`,
          tone ? `النبرة المطلوبة: ${tone}.` : '',
          'اجعل السطر الأول عنواناً موجزاً واضحاً، ثم اكتب المسودة الكاملة منسقة وجاهزة للمراجعة البشرية.',
        ]
          .filter(Boolean)
          .join('\n');

        const turn = await engineManager.streamChat({
          conversationId: `studio_${Date.now()}`,
          message: prompt,
          maxTokens: 900,
          temperature: 0.5,
        });

        const lines = turn.fullText.trim().split('\n');
        const firstLine = (lines[0] ?? topic).replace(/^[#*\-\s]+/, '').trim();
        const title = firstLine.slice(0, 140) || topic.slice(0, 140);
        const body = lines.slice(1).join('\n').trim() || turn.fullText.trim();

        res.json({
          title,
          body,
          format,
          autoPublishEnabled: false,
        });
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        devTelemetry?.recordError({
          source: 'studio',
          code: payload.code,
          messageAr: payload.messageAr,
          messageEn: payload.messageEn,
        });
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  router.get('/media/status', enforceRateLimit(readLimiter), (_req: Request, res: Response) => {
    res.json({ capabilities: getMediaProvidersStatus() });
  });

  router.post(
    '/media/generate',
    enforceRateLimit(chatLimiter),
    async (req: Request, res: Response) => {
      try {
        const raw = req.body as { kind?: unknown; prompt?: unknown } | null;
        const kind: MediaAssetKind =
          raw?.kind === 'audio' ? 'audio' : raw?.kind === 'video' ? 'video' : 'image';
        const prompt = typeof raw?.prompt === 'string' ? raw.prompt : '';
        const output = await generateMediaAsset({ kind, prompt });
        res.json(output);
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        devTelemetry?.recordError({
          source: 'media',
          code: payload.code,
          messageAr: payload.messageAr,
          messageEn: payload.messageEn,
        });
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
      }
    }
  );

  router.get('/sync/status', enforceRateLimit(readLimiter), (_req: Request, res: Response) => {
    res.json(getServerCloudSyncStatus());
  });

  router.post(
    '/chat/stop',
    enforceRateLimit(chatLimiter),
    (req: Request, res: Response) => {
      let requestId: string;
      try {
        requestId = validateStopRequestBody(req.body).requestId;
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
        return;
      }

      const stopped = engineManager.stopGeneration(requestId);
      res.json({ stopped, requestId });
    }
  );

  router.post(
    '/chat/stream',
    enforceRateLimit(chatLimiter),
    async (req: Request, res: Response) => {
      let validatedRequest;
      try {
        validatedRequest = validateChatStreamRequestBody(req.body);
      } catch (error) {
        const payload = engineManager.errorHandler.handle(error);
        res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
          error: payload,
        });
        return;
      }

      const releaseStream = streamTracker.tryAcquire(getClientKey(req));
      if (!releaseStream) {
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            messageAr: 'تم الوصول للحد الأقصى للاتصالات المتزامنة حالياً. يرجى المحاولة بعد قليل.',
            messageEn: 'Too many concurrent streams active right now.',
            retryable: true,
          },
        });
        return;
      }

      const clientAbort = new AbortController();
      const onConnectionClose = () => {
        if (!res.writableEnded) {
          clientAbort.abort(new DOMException('Client disconnected', 'AbortError'));
        }
      };
      res.on('close', onConnectionClose);

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      try {
        let pendingRouteMeta: unknown = null;
        await engineManager.streamChat(
          validatedRequest,
          {
            onRouteMeta: (meta) => {
              pendingRouteMeta = meta;
            },
            onStart: (meta) => {
              writeSseEvent(res, 'start', meta);
              if (pendingRouteMeta !== null) {
                writeSseEvent(res, 'route_meta', pendingRouteMeta);
                pendingRouteMeta = null;
              }
            },
            onDelta: (delta) => writeSseEvent(res, 'delta', { delta }),
            onDone: (result) => writeSseEvent(res, 'done', result),
          },
          clientAbort.signal
        );
        if (!res.writableEnded) {
          res.end();
        }
      } catch (error) {
        const payload =
          error instanceof DroeEngineError
            ? error.toPayload()
            : engineManager.errorHandler.handle(error);

        if (payload.code === 'ABORTED') {
          devTelemetry?.recordAudit({
            level: 'info',
            category: 'engine',
            action: 'generation_stopped',
            detail: payload.messageAr,
          });
        } else {
          devTelemetry?.recordError({
            source: 'engine',
            code: payload.code,
            messageAr: payload.messageAr,
            messageEn: payload.messageEn,
          });
        }

        if (!res.writableEnded && !res.destroyed) {
          writeSseEvent(res, 'error', payload);
          res.end();
        }
      } finally {
        res.off('close', onConnectionClose);
        releaseStream();
      }
    }
  );

  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      if (!res.writableEnded) {
        res.end();
      }
      return;
    }

    const bodyErr = err as { status?: number; statusCode?: number; type?: string };
    const statusCandidate = bodyErr?.status ?? bodyErr?.statusCode;

    if (bodyErr?.type === 'entity.too.large' || statusCandidate === 413) {
      res.status(413).json({
        error: {
          code: 'INVALID_INPUT',
          messageAr: 'حجم الطلب يتجاوز الحد الأقصى المسموح به.',
          messageEn: 'Request payload exceeds maximum allowed size.',
          retryable: false,
        },
      });
      return;
    }

    if (
      err instanceof SyntaxError ||
      bodyErr?.type === 'entity.parse.failed' ||
      statusCandidate === 400
    ) {
      res.status(400).json({
        error: {
          code: 'INVALID_INPUT',
          messageAr: 'تنسيق JSON في الطلب غير صالح.',
          messageEn: 'Malformed JSON request body.',
          retryable: false,
        },
      });
      return;
    }

    const payload = engineManager.errorHandler.handle(err);
    res.status(engineManager.errorHandler.getHttpStatus(payload.code)).json({
      error: payload,
    });
  });

  return router;
}
