import { readdir, readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Тонкий слой над PostgreSQL. В production — настоящий Postgres через `pg` (DATABASE_URL),
 * локально и в тестах — PGlite (тот же Postgres, встроенный), чтобы SQL был один.
 */
export interface Q {
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  one<T = any>(sql: string, params?: unknown[]): Promise<T | undefined>;
}
export interface Db extends Q {
  tx<T>(fn: (q: Q) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const here = path.dirname(fileURLToPath(import.meta.url));
// В бандле функции Vercel модуль лежит в другом месте — тогда берём миграции от корня проекта (includeFiles).
const migrationsDir = [path.resolve(here, '../migrations'), path.resolve(process.cwd(), 'server/migrations')].find((d) => existsSync(d)) ?? path.resolve(here, '../migrations');

function wrap(run: (sql: string, params?: unknown[]) => Promise<any[]>): Q {
  return {
    query: (sql, params) => run(sql, params),
    one: async (sql, params) => (await run(sql, params))[0],
  };
}

export async function openDb(opts: { url?: string; dataDir?: string; memory?: boolean } = {}): Promise<Db> {
  let db: Db;
  if (opts.url) {
    const pg = (await import('pg')).default;
    // Тип date (1082) — строкой ГГГГ-ММ-ДД: иначе часовой пояс сервера сдвигает дату на день.
    pg.types.setTypeParser(1082, (v: string) => v);
    const pool = new pg.Pool({ connectionString: opts.url, max: process.env.VERCEL ? 5 : 10 });
    if (process.env.VERCEL) {
      // Закрывает простаивающие соединения перед заморозкой экземпляра функции
      const { attachDatabasePool } = await import('@vercel/functions');
      attachDatabasePool(pool);
    }
    const base = wrap(async (sql, params) => (await pool.query(sql, params as any[])).rows);
    db = {
      ...base,
      async tx(fn) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const r = await fn(wrap(async (sql, params) => (await client.query(sql, params as any[])).rows));
          await client.query('COMMIT');
          return r;
        } catch (e) {
          await client.query('ROLLBACK').catch(() => {});
          throw e;
        } finally {
          client.release();
        }
      },
      close: () => pool.end(),
    };
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    if (opts.dataDir) await mkdir(opts.dataDir, { recursive: true });
    // bigint (20) — строкой, как у pg на проде: деньги в тиынах не теряют точность и одинаковы в тестах и в работе
    const parsers = { 1082: (v: string) => v, 20: (v: string) => v };
    const lite = opts.memory || !opts.dataDir ? new PGlite({ parsers }) : new PGlite(opts.dataDir, { parsers });
    await lite.waitReady;
    const base = wrap(async (sql, params) => (await lite.query(sql, params as any[])).rows as any[]);
    db = {
      ...base,
      tx: (fn) => lite.transaction((tx) => fn(wrap(async (sql, params) => (await tx.query(sql, params as any[])).rows as any[]))),
      close: () => lite.close(),
    };
  }
  await migrate(db);
  return db;
}

async function migrate(db: Db) {
  // Несколько экземпляров могут стартовать одновременно — миграции под транзакционной advisory-блокировкой
  await db.tx(async (q) => {
    await q.query('SELECT pg_advisory_xact_lock(724001)');
    await q.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  });
  const done = new Set((await db.query<{ name: string }>('SELECT name FROM schema_migrations')).map((r) => r.name));
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = await readFile(path.join(migrationsDir, f), 'utf8');
    await db.tx(async (q) => {
      await q.query('SELECT pg_advisory_xact_lock(724001)');
      if (await q.one('SELECT 1 FROM schema_migrations WHERE name=$1', [f])) return; // применил другой экземпляр
      for (const stmt of splitSql(sql)) await q.query(stmt);
      await q.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
    });
  }
}

function splitSql(sql: string): string[] {
  return sql
    .split('\n')
    .filter((l) => !l.trim().startsWith('--'))
    .join('\n')
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}
