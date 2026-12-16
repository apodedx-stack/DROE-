import express from 'express';
import type { Request, Response } from 'express';
import { EngineManager } from '../core/EngineManager.ts';
import { DroeEngineError } from '../core/ErrorHandler.ts';

function writeSseEvent(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

export function createEngineApiRouter(engineManager: EngineManager = new EngineManager()) {
  const router = express.Router();
  router.use(express.json({ limit: '64kb' }));

  router.get('/health', (_req: Request, res: Response) => {
    res.json(engineManager.getStatus());
  });

  router.get('/models', (_req: Request, res: Response) => {
    res.json({
      models: engineManager.listModels(),
      providers: engineManager.modelManager.listProviders(),
    });
  });

  router.post('/chat/stop', (req: Request, res: Response) => {
    const requestId =
      typeof req.body?.requestId === 'string' ? req.body.requestId.trim() : '';
    if (!requestId) {
      res.status(400).json({
        error: {
          code: 'INVALID_INPUT',
          messageAr: 'معرف الطلب مطلوب لإيقاف التوليد.',
          messageEn: 'requestId is required to stop generation.',
          retryable: false,
        },
      });
      return;
    }

    const stopped = engineManager.stopGeneration(requestId);
    res.json({ stopped, requestId });
  });

  router.post('/chat/stream', async (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined;
    const conversationId =
      typeof body?.conversationId === 'string' && body.conversationId.trim()
        ? body.conversationId.trim()
        : 'default-session';
    const message = body?.message;
    const providerId =
      typeof body?.providerId === 'string' ? body.providerId.trim() : undefined;
    const modelId =
      typeof body?.modelId === 'string' ? body.modelId.trim() : undefined;
    const temperature =
      typeof body?.temperature === 'number' && Number.isFinite(body.temperature)
        ? Math.min(Math.max(body.temperature, 0), 2)
        : undefined;
    const maxTokens =
      typeof body?.maxTokens === 'number' && Number.isFinite(body.maxTokens)
        ? Math.min(Math.max(Math.floor(body.maxTokens), 1), 8192)
        : undefined;

    const clientAbort = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) {
        clientAbort.abort();
      }
    });

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    try {
      await engineManager.streamChat(
        {
          conversationId,
          message: message as string,
          providerId,
          modelId,
          temperature,
          maxTokens,
        },
        {
          onStart: (meta) => writeSseEvent(res, 'start', meta),
          onDelta: (delta) => writeSseEvent(res, 'delta', { delta }),
          onDone: (result) => writeSseEvent(res, 'done', result),
        },
        clientAbort.signal
      );
      res.end();
    } catch (error) {
      const payload =
        error instanceof DroeEngineError
          ? error.toPayload()
          : engineManager.errorHandler.handle(error);

      if (!res.writableEnded) {
        writeSseEvent(res, 'error', payload);
        res.end();
      }
    }
  });

  return router;
}
