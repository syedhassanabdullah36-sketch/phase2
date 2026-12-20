/**
 * Full-stack server entry point.
 * Serves Express API routes and mounts Vite middleware in development
 * or serves built static assets from dist/ in production.
 */

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { loadServerEnv } from './server/config/env.ts';
import { createApiApp } from './server/app.ts';

async function startServer(): Promise<void> {
  const env = loadServerEnv(process.env);
  const app = createApiApp(env);

  if (env.nodeEnv !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexHtml = path.join(distDir, 'index.html');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
        return;
      }
      res.status(404).send('Build output not found. Run "npm run build" first.');
    });
  }

  app.listen(env.port, '0.0.0.0', () => {
    console.info(
      `[DISTROVA Phase 2 Foundation] Listening on http://0.0.0.0:${env.port} (${env.nodeEnv})`,
    );
  });
}

startServer().catch((err) => {
  console.error('[DISTROVA Phase 2 Foundation] Failed to start server:', err);
  process.exit(1);
});
