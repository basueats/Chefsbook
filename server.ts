import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createApiApp, startBackgroundSyncSchedulers } from './server/createApp.ts';
import { queryChefsPaginated } from './server/chefStore.ts';
import { injectSeoIntoHtml } from './server/seo.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const portFlagIndex = process.argv.indexOf('--port');
const cliPort = portFlagIndex !== -1 ? Number(process.argv[portFlagIndex + 1]) : NaN;
const envPort =
  process.env.NODE_ENV !== 'production' && process.env.PORT === process.env.NGINX_PORT
    ? Number(process.env.DEFAULT_APP_PORT) || 3000
    : Number(process.env.PORT);
const PORT = (Number.isFinite(cliPort) && cliPort > 0 ? cliPort : envPort) || 3000;

const STATIC_EXT_RE =
  /\.(?:js|mjs|cjs|ts|tsx|jsx|css|scss|map|json|webmanifest|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|eot|mp4|webm|xml|txt|wasm)$/i;

async function startServer() {
  const app = createApiApp();

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: 'spa',
    });

    // HMR is disabled in AI Studio preview; keep Vite client transport connected cleanly with a no-op socket so neither WebSocket errors nor SendBeforeConnectError occur
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result) return next();
        const codeWithNoopSocket = result.code.replace(
          /createConnection:\s*\(\)\s*=>\s*new WebSocket\([^)]*\)/g,
          'createConnection: () => ({ readyState: 1, OPEN: 1, addEventListener() {}, removeEventListener() {}, send() {}, close() {} })'
        );
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(codeWithNoopSocket);
      } catch (err) {
        next(err);
      }
    });

    // Self-unregister any legacy dev-sw.js from earlier sessions so stale Vite chunks are never cached
    app.get('/dev-sw.js', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.send(
        'self.addEventListener("install", () => self.skipWaiting());' +
          'self.addEventListener("activate", (event) => {' +
          '  event.waitUntil(self.registration.unregister());' +
          '});'
      );
    });

    // Ensure dev entry HTML and /src/* modules never get cached with mismatched ?v= dependency hashes
    app.use((req, res, next) => {
      const reqPath = req.path || '';
      const isViteDep = reqPath.includes('/.vite/deps/');
      const isApi = reqPath.startsWith('/api/');
      if (!isApi && !isViteDep) {
        const origWriteHead = res.writeHead.bind(res);
        res.writeHead = ((statusCode: number, ...args: unknown[]) => {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
          res.setHeader('Pragma', 'no-cache');
          res.setHeader('Expires', '0');
          return origWriteHead(statusCode, ...(args as []));
        }) as typeof res.writeHead;
      }
      next();
    });

    // Inject dynamic per-route SEO metadata, canonical URL, OpenGraph, and JSON-LD on HTML page loads
    const rawIndexHtmlPath = path.resolve(__dirname, 'index.html');
    app.get('*', async (req, res, next) => {
      const reqPath = req.path || '/';
      if (
        reqPath.startsWith('/api/') ||
        reqPath.startsWith('/@') ||
        reqPath.startsWith('/src/') ||
        reqPath.startsWith('/node_modules/') ||
        reqPath.startsWith('/assets/') ||
        reqPath.startsWith('/sitemaps/') ||
        reqPath === '/robots.txt' ||
        reqPath === '/sitemap.xml' ||
        reqPath === '/dev-sw.js' ||
        STATIC_EXT_RE.test(reqPath)
      ) {
        next();
        return;
      }
      const accept = String(req.headers.accept || '');
      if (accept && !accept.includes('text/html') && !accept.includes('*/*')) {
        next();
        return;
      }
      try {
        const template = fs.readFileSync(rawIndexHtmlPath, 'utf8');
        const transformed = await vite.transformIndexHtml(req.originalUrl, template);
        const seoHtml = injectSeoIntoHtml(transformed, req);
        res.status(200);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        res.send(seoHtml);
      } catch (err) {
        next(err);
      }
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const distIndexPath = path.join(distDir, 'index.html');
    const setNoStoreHeaders = (res: express.Response) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    };
    app.use(
      express.static(distDir, {
        index: false,
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath).toLowerCase();
          if (
            base === 'index.html' ||
            base === 'sw.js' ||
            base === 'registersw.js' ||
            base === 'manifest.webmanifest'
          ) {
            setNoStoreHeaders(res);
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (req, res) => {
      setNoStoreHeaders(res);
      try {
        const html = fs.readFileSync(distIndexPath, 'utf8');
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(injectSeoIntoHtml(html, req));
      } catch {
        res.sendFile(distIndexPath);
      }
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Chefsbook server running on http://0.0.0.0:${PORT} (64 shards · ${queryChefsPaginated({ page: 1, limit: 1 }).total.toLocaleString()} chefs indexed · 500+ community feed posts)`
    );
    setTimeout(() => {
      startBackgroundSyncSchedulers();
    }, 6_000);
  });

  // High-concurrency connection pooling & keep-alive tuning for 1M-chef workloads
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.maxRequestsPerSocket = 0;
}

startServer();
