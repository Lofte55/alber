import path from 'node:path';
import { z } from 'zod';
import { openDb, type Db } from './db.ts';
import { createApp } from './app.ts';
import { config } from './config.ts';
import { refreshDemo } from './demo-refresh.ts';
import { setAppSecret } from './lib.ts';
import { seedIfEmpty, ensurePortalDemo, ensureRailLayoutDemo } from './seed.ts';
import { ensureFinanceDefaults } from './finance.ts';

/**
 * Единая инициализация: база (Postgres по DATABASE_URL или локальный PGlite), миграции, демо-данные, приложение.
 * Ленивая — чтобы функция Vercel не падала при сборке и переиспользовала соединения между запросами.
 */
let ready: Promise<{ app: ReturnType<typeof createApp>; db: Db }> | null = null;

export function getRuntime() {
  if (!ready) {
    ready = (async () => {
      z.config(z.locales.ru());
      setAppSecret(config.appSecret);
      const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
      if (config.onVercel && !url) throw new Error('DATABASE_URL не задан: подключите Postgres (Neon) к проекту Vercel');
      const db = await openDb({ url, dataDir: path.join(config.dataDir, 'pglite') });
      await seedIfEmpty(db);
      // Справочник услуг для всех предприятий; демо-прайс — только предприятиям «(демо)» и только при демо-режиме
      await ensureFinanceDefaults(db, { demo: !config.isProd || process.env.SEED_DEMO === '1' });
      await ensurePortalDemo(db);
      await ensureRailLayoutDemo(db);
      // Демо «в сегодняшнем дне»: сдвиг дат и разовое дозаполнение (только «(демо)» и только в демо-режиме)
      await refreshDemo(db).catch((e) => console.error('demo refresh failed', e));
      return { app: createApp(db), db };
    })().catch((e) => {
      ready = null; // следующий запрос попробует заново
      throw e;
    });
  }
  return ready;
}
