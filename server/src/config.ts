import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const onVercel = process.env.VERCEL === '1';
const isProd = process.env.NODE_ENV === 'production' || onVercel;
const dataDir = process.env.DATA_DIR ?? (onVercel ? '/tmp/alber-data' : path.join(root, 'server/.data'));

function devSecret(): string {
  if (process.env.APP_SECRET) return process.env.APP_SECRET;
  if (isProd) throw new Error('APP_SECRET обязателен в production');
  mkdirSync(dataDir, { recursive: true });
  const f = path.join(dataDir, 'dev-secret');
  if (!existsSync(f)) writeFileSync(f, randomBytes(32).toString('hex'), { mode: 0o600 });
  return readFileSync(f, 'utf8');
}

export const config = {
  isProd,
  root,
  // В dev — отдельная переменная: PORT может быть занят фронтом (Vite).
  port: Number(process.env.API_PORT ?? (isProd ? process.env.PORT : undefined) ?? 4100),
  onVercel,
  // Адрес для ссылок в письмах: явный APP_URL, иначе production-домен Vercel, иначе локальный dev
  appUrl: process.env.APP_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'http://localhost:5180'),
  /** Демо-почтовый ящик в production (только для админа платформы) — пока не подключён SMTP. */
  demoMailbox: process.env.DEMO_MAILBOX === '1',
  databaseUrl: process.env.DATABASE_URL,
  dataDir,
  filesDir: process.env.FILES_DIR ?? path.join(dataDir, 'files'),
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB ?? 25) * 1024 * 1024,
  get appSecret() {
    return devSecret();
  },
  /**
   * Двухфакторная защита. По умолчанию обязательна (ТЗ). MFA_REQUIRED=0 — выключатель для демо на синтетических данных
   * (решение владельца 15.12.2026): код не спрашивается ни у кого. Перед реальными данными — убрать переменную.
   */
  get mfaRequired() {
    return process.env.MFA_REQUIRED !== '0';
  },
  sessionDays: 7,
  sessionIdleHours: 12,
};
