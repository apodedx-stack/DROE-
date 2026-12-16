import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { EngineManager } from './engine/core/EngineManager.ts';
import { createEngineApiRouter } from './engine/server/apiRouter.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  const engineManager = new EngineManager();

  app.use('/api/engine', createEngineApiRouter(engineManager));

  if (IS_PRODUCTION) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, HOST, () => {
    console.log(`DROE server + AI Engine API listening on http://${HOST}:${PORT}`);
  });
}

void startServer();
