import { Hono, type Context } from 'hono';
import { runJob } from './jobs.ts';
import { randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import type { Db } from './db.ts';
import { AppError, sha256 } from './lib.ts';
import { config } from './config.ts';
import { loadMemberCtx, type MemberCtx } from './services.ts';
import { needsMfa } from './rbac.ts';
import { authRoutes } from './routes/auth.ts';
import { tenantRoutes } from './routes/tenant.ts';
import { platformRoutes } from './routes/platform.ts';
import { fileRoutes } from './routes/files.ts';
import { portalRoutes } from './routes/portal.ts';

export interface SessionUser {
  id: string; email: string; name: string; is_platform_admin: boolean; mfa_enabled: boolean; email_verified: boolean;
}
export type Env = {
  Variables: {
    db: Db;
    reqId: string;
    ip: string;
    session: { id: string; mfa_passed: boolean } | null;
    user: SessionUser | null;
    ctx: MemberCtx;
  };
};
export type C = Context<Env>;

export const COOKIE = 'svh_sid';

export function readCookie(c: C, name: string): string | undefined {
  const raw = c.req.header('cookie');
  if (!raw) return;
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
}
export function setSessionCookie(c: C, token: string | null) {
  const attrs = ['Path=/', 'HttpOnly', 'SameSite=Lax', config.isProd ? 'Secure' : ''].filter(Boolean);
  c.header('Set-Cookie', token ? `${COOKIE}=${token}; ${attrs.join('; ')}; Max-Age=${config.sessionDays * 86400}` : `${COOKIE}=; ${attrs.join('; ')}; Max-Age=0`, { append: true });
}

export function requireUser(c: C): SessionUser {
  const u = c.get('user');
  if (!u) throw new AppError(401, 'UNAUTHENTICATED', 'Сессия истекла. Войдите снова.');
  return u;
}
/** Пользователь, прошедший вход полностью (с MFA, если она включена). */
export function requireFullUser(c: C): SessionUser {
  const u = requireUser(c);
  if (config.mfaRequired && u.mfa_enabled && !c.get('session')!.mfa_passed) throw new AppError(401, 'MFA_REQUIRED', 'Подтвердите вход кодом из приложения-аутентификатора');
  return u;
}

export function createApp(db: Db) {
  const app = new Hono<Env>();

  app.use('*', async (c, next) => {
    c.set('db', db);
    c.set('reqId', c.req.header('x-request-id') ?? randomUUID());
    c.set('ip', c.req.header('x-forwarded-for')?.split(',')[0].trim() ?? 'local');
    c.header('X-Request-Id', c.get('reqId'));
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'same-origin');
    c.header('X-Frame-Options', 'DENY');
    await next();
  });

  // CSRF: для изменяющих запросов нужен собственный заголовок (его нельзя выставить с чужого сайта без CORS, а CORS мы не открываем)
  // и совпадение Origin, если браузер его прислал.
  app.use('/api/*', async (c, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      if (c.req.header('x-svh-csrf') !== '1') throw new AppError(403, 'CSRF', 'Запрос отклонён');
      // Origin должен совпадать с доменом запроса (работает и для превью-деплоев Vercel)
      const origin = c.req.header('origin');
      const host = c.req.header('x-forwarded-host') ?? c.req.header('host');
      if (origin && config.isProd) {
        let ok = false;
        try { ok = new URL(origin).host === host; } catch { ok = false; }
        if (!ok) throw new AppError(403, 'CSRF', 'Запрос отклонён');
      }
    }
    await next();
  });

  // Сессия
  app.use('/api/*', async (c, next) => {
    c.set('session', null);
    c.set('user', null);
    const token = readCookie(c, COOKIE);
    if (token) {
      const row = await db.one<any>(
        `SELECT s.id AS sid, s.mfa_passed, s.last_seen_at, u.id, u.email, u.name, u.is_platform_admin, u.locked_at,
                (u.mfa_enabled_at IS NOT NULL) AS mfa_enabled, (u.email_verified_at IS NOT NULL) AS email_verified
           FROM sessions s JOIN users u ON u.id=s.user_id
          WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at > now()
            AND s.last_seen_at > now() - make_interval(hours => $2)`,
        [sha256(token), config.sessionIdleHours],
      );
      if (row && !row.locked_at) {
        c.set('session', { id: row.sid, mfa_passed: row.mfa_passed });
        c.set('user', { id: row.id, email: row.email, name: row.name, is_platform_admin: row.is_platform_admin, mfa_enabled: row.mfa_enabled, email_verified: row.email_verified });
        if (Date.now() - new Date(row.last_seen_at).getTime() > 60_000) await db.query('UPDATE sessions SET last_seen_at=now() WHERE id=$1', [row.sid]);
      }
    }
    await next();
  });

  // Контекст предприятия для всех /api/t/:tenantId/*
  app.use('/api/t/:tenantId/*', async (c, next) => {
    const user = requireFullUser(c);
    const ctx = await loadMemberCtx(db, user.id, c.req.param('tenantId')!);
    // Одинаковый ответ для «нет такого» и «нет доступа» — не раскрываем существование чужих предприятий.
    if (!ctx) throw new AppError(403, 'NO_ACCESS', 'Нет доступа к этому рабочему пространству');
    if (ctx.tenant.status !== 'ACTIVE') throw new AppError(403, 'TENANT_SUSPENDED', 'Рабочее пространство приостановлено. Обратитесь к администратору платформы.');
    // Учебный объект — синтетические данные: MFA для тренировки не требуется
    if (config.mfaRequired && needsMfa(ctx.perms) && !user.mfa_enabled && !ctx.tenant.is_training) throw new AppError(403, 'MFA_SETUP_REQUIRED', 'Для ваших полномочий нужна двухфакторная защита. Настройте её, чтобы продолжить.');
    c.set('ctx', ctx);
    await next();
  });

  app.get('/api/health', (c) => c.json({ ok: true }));
  // Плановые задачи (Vercel Cron шлёт Authorization: Bearer CRON_SECRET). Без секрета маршрут закрыт.
  app.get('/api/cron/:job', async (c) => {
    const secret = process.env.CRON_SECRET;
    if (!secret || c.req.header('authorization') !== `Bearer ${secret}`) throw new AppError(401, 'UNAUTHENTICATED', 'Нет доступа');
    const job = c.req.param('job');
    if (job !== 'morning' && job !== 'evening') throw new AppError(404, 'NOT_FOUND', 'Задача не найдена');
    return c.json({ job, results: await runJob(db, job) });
  });
  app.route('/api/auth', authRoutes);
  app.route('/api/t/:tenantId', tenantRoutes);
  app.route('/api/platform', platformRoutes);
  app.route('/api/files', fileRoutes);
  // Кабинет клиента: отдельный внешний API и отдельный контекст доступа (client_members), /api/t/* клиенту закрыт
  app.route('/api/portal', portalRoutes as any);

  // Исходящая почта: в dev — всем; в демо на Vercel (DEMO_MAILBOX=1, пока нет SMTP) — только админу платформы с MFA.
  if (!config.isProd || config.demoMailbox) {
    app.get('/api/dev/mail', async (c) => {
      if (config.isProd) {
        const u = requireFullUser(c);
        if (!u.is_platform_admin || (config.mfaRequired && !u.mfa_enabled)) throw new AppError(403, 'FORBIDDEN', 'Демо-почта доступна только администратору платформы');
      }
      return c.json({ items: await db.query('SELECT id, to_email, subject, body, link, created_at FROM mail_outbox ORDER BY created_at DESC LIMIT 50') });
    });
  }

  app.notFound((c) => c.json({ code: 'NOT_FOUND', message: 'Не найдено' }, 404));
  app.onError((err, c) => {
    if (err instanceof AppError) return c.json({ code: err.code, message: err.message, details: err.details }, err.status as any);
    if (err instanceof ZodError) {
      return c.json({ code: 'VALIDATION', message: 'Проверьте заполнение полей', details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) }, 400);
    }
    if (err instanceof SyntaxError) return c.json({ code: 'BAD_JSON', message: 'Некорректный запрос' }, 400);
    console.error(`[${c.get('reqId')}]`, err);
    return c.json({ code: 'SERVER_ERROR', message: 'Ошибка сервера. Повторите попытку.', reqId: c.get('reqId') }, 500);
  });

  return app;
}
