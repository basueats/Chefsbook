import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createApiApp, startBackgroundSyncSchedulers } from './server/createApp.ts';
import { queryChefsPaginated } from './server/chefStore.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const portFlagIndex = process.argv.indexOf('--port');
const cliPort = portFlagIndex !== -1 ? Number(process.argv[portFlagIndex + 1]) : NaN;
const envPort =
  process.env.NODE_ENV !== 'production' && process.env.PORT === process.env.NGINX_PORT
    ? Number(process.env.DEFAULT_APP_PORT) || 3000
    : Number(process.env.PORT);
const PORT = (Number.isFinite(cliPort) && cliPort > 0 ? cliPort : envPort) || 3000;

async function startServer() {
  const app = createApiApp();

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Chefsbook server running on http://0.0.0.0:${PORT} (64 shards · ${queryChefsPaginated({ page: 1, limit: 1 }).total.toLocaleString()} chefs indexed · 500+ community feed posts)`
    );
    startBackgroundSyncSchedulers();
  });

  // High-concurrency connection pooling & keep-alive tuning for 1M-chef workloads
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.maxRequestsPerSocket = 0;
}

startServer();
