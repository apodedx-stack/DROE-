import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { ActionApprovalGate } from './engine/agent/actionApprovalGate.ts';
import { EngineManager } from './engine/core/EngineManager.ts';
import { createDevControlRouter } from './engine/dev/devControlRouter.ts';
import { DevTelemetryService } from './engine/dev/devTelemetryService.ts';
import { createEngineApiRouter } from './engine/server/apiRouter.ts';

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

  const engineManager = new EngineManager();
  const actionGate = new ActionApprovalGate();
  const devTelemetry = new DevTelemetryService();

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
