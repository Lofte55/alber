import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { config } from './config.ts';
import { getRuntime } from './runtime.ts';

/** Локальный и самостоятельный (VPS) запуск. На Vercel вход — api/index.ts. */
const { app, db } = await getRuntime();

if (config.isProd && !config.onVercel) {
  // Собранный фронтенд: лендинг, ассеты и SPA кабинета (см. scripts/assemble.mjs)
  const dist = path.join(config.root, 'dist');
  app.use('/*', serveStatic({ root: path.relative(process.cwd(), dist) }));
  const index = await readFile(path.join(dist, 'app.html'), 'utf8');
  app.get('*', (c) => c.html(index));
}

serve({ fetch: app.fetch, port: config.port, hostname: '127.0.0.1' }, (info) => {
  console.log(`API: http://127.0.0.1:${info.port}  (${process.env.DATABASE_URL ? 'PostgreSQL' : 'PGlite ' + config.dataDir})`);
});

const stop = async () => {
  await db.close().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
