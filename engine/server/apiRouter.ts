import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { EngineManager } from '../core/EngineManager.ts';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import {
  validateChatStreamRequestBody,
  validateStopRequestBody,
} from './inputValidator.ts';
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

export function createEngineApiRouter(
  engineManager: EngineManager = new EngineManager(),
  securityOptions: EngineApiSecurityOptions = {}
) {
  const router = express.Router();

  const readLimiter = new InMemoryRateLimiter(
    securityOptions.readRateLimit ?? {
      windowMs: 60_000,
      maxRequests: 60,
    }
  );
  const chatLimiter = new InMemoryRateLimiter(
    securityOptions.chatRateLimit ?? {
      windowMs: 60_000,
      maxRequests: 20,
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

  router.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.use(express.json({ limit: '64kb' }));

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
