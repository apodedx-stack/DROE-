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
  validateAgentPlanRequestBody,
  validateChatStreamRequestBody,
  validateFileExtractRequestBody,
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

  // All remaining routes strictly enforce compact 128kb JSON payload limit
  router.use(express.json({ limit: '128kb' }));

  router.get('/health', enforceRateLimit(readLimiter), (_req: Request, res: Response) => {
    res.json(engineManager.getStatus());
  });

  router.get('/models', enforceRateLimit(readLimiter), (_req: Request, res: Response) => {
    res.json({
      models: engineManager.listModels(),
      providers: engineManager.modelManager.listProviders(),
    });
  });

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
    '/agent/logs',
    enforceRateLimit(readLimiter),
    (_req: Request, res: Response) => {
      res.json({ logs: actionGate.getLogs() });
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
      res.flushHeaders?.();

      try {
        await engineManager.streamChat(
          validatedRequest,
          {
            onStart: (meta) => writeSseEvent(res, 'start', meta),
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

        devTelemetry?.recordError({
          source: 'engine',
          code: payload.code,
          messageAr: payload.messageAr,
          messageEn: payload.messageEn,
        });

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
