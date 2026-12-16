import { Hono } from 'hono';
import { z } from 'zod';
import QRCode from 'qrcode';
import { type Env, type C, requireUser, requireFullUser, setSessionCookie, readCookie, COOKIE } from '../app.ts';
import {
  AppError, bad, hashPassword, verifyPassword, passwordProblem, newToken, sha256, rateLimit,
  newTotpSecret, totpFor, verifyTotp, encrypt, decrypt, safeReturnTo,
} from '../lib.ts';
import { audit, queueMail, notify, loadMemberCtx, queuePasswordReset } from '../services.ts';
import { needsMfa, MODULES } from '../rbac.ts';
import { config } from '../config.ts';
import type { Q } from '../db.ts';
import { portalsOf, PORTAL_PERMISSIONS } from '../portal.ts';
import { createTrainingTenant } from '../seed.ts';

export const authRoutes = new Hono<Env>();

const email = z.string().trim().toLowerCase().email().max(200);
const password = z.string().min(1).max(200);

async function startSession(c: C, q: Q, userId: string) {
  const token = newToken();
  await q.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at, user_agent, ip) VALUES ($1,$2, now() + make_interval(days => $3), $4, $5)`,
    [sha256(token), userId, config.sessionDays, c.req.header('user-agent')?.slice(0, 300) ?? null, c.get('ip')],
  );
  await q.query('UPDATE users SET last_login_at=now() WHERE id=$1', [userId]);
  setSessionCookie(c, token);
}

// ── Вход ──
authRoutes.post('/login', async (c) => {
  const db = c.get('db');
  const body = z.object({ email, password, returnTo: z.string().max(500).nullish() }).parse(await c.req.json());
  rateLimit(`login:ip:${c.get('ip')}`, 30, 15 * 60_000);
  rateLimit(`login:email:${body.email}`, 8, 15 * 60_000);
  const u = await db.one<any>('SELECT id, password_hash, locked_at, mfa_enabled_at FROM users WHERE lower(email)=$1', [body.email]);
  const ok = await verifyPassword(body.password, u?.password_hash);
  if (!u || !ok) {
    await audit(db, { actor: u?.id ?? null, action: 'auth.login_failed', reason: u ? 'wrong_password' : 'unknown_email', outcome: 'DENIED', ip: c.get('ip'), reqId: c.get('reqId') });
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Неверный email или пароль');
  }
  if (u.locked_at) throw new AppError(403, 'ACCOUNT_LOCKED', 'Аккаунт заблокирован. Обратитесь к администратору предприятия.');
  await startSession(c, db, u.id);
  await audit(db, { actor: u.id, action: 'auth.login', ip: c.get('ip'), reqId: c.get('reqId') });
  return c.json({ ok: true, mfaPending: config.mfaRequired && !!u.mfa_enabled_at, returnTo: safeReturnTo(body.returnTo) });
});

authRoutes.post('/logout', async (c) => {
  const token = readCookie(c, COOKIE);
  if (token) await c.get('db').query('UPDATE sessions SET revoked_at=now() WHERE token_hash=$1', [sha256(token)]);
  setSessionCookie(c, null);
  return c.json({ ok: true });
});

// ── Кто я и куда могу войти ──
authRoutes.get('/me', async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ user: null });
  const db = c.get('db');
  const session = c.get('session')!;
  const mfaPending = config.mfaRequired && user.mfa_enabled && !session.mfa_passed;
  let workspaces: any[] = [];
  let portals: any[] = [];
  if (!mfaPending) {
    portals = (await portalsOf(db, user.id)).map((p) => ({ id: p.id, tenantId: p.tenant_id, tenantName: p.tenant_name, clientName: p.client_name, perms: p.perms, lastUsedAt: p.last_used_at }));
    const rows = await db.query<any>(
      `SELECT t.id, t.name, t.status, t.city, m.last_used_at, t.onboarding_completed_at, t.is_training
         FROM memberships m JOIN tenants t ON t.id=m.tenant_id
        WHERE m.user_id=$1 AND m.status='ACTIVE' ORDER BY m.last_used_at DESC NULLS LAST, t.name`,
      [user.id],
    );
    for (const r of rows) {
      const ctx = await loadMemberCtx(db, user.id, r.id);
      if (!ctx) continue;
      const sites = await db.query<{ name: string; modules: string[] }>('SELECT name, modules FROM sites WHERE id = ANY($1::uuid[]) AND is_active ORDER BY name', [ctx.siteIds]);
      workspaces.push({
        id: r.id, name: r.name, status: r.status, city: r.city, lastUsedAt: r.last_used_at, isTraining: r.is_training,
        roles: ctx.roles.map((x) => x.name), sites: sites.map((s) => s.name),
        modules: MODULES.filter((m) => sites.some((s) => s.modules.includes(m))),
        mfaRequired: config.mfaRequired && needsMfa(ctx.perms) && !r.is_training,
      });
    }
  }
  return c.json({
    user: { id: user.id, email: user.email, name: user.name, isPlatformAdmin: user.is_platform_admin, mfaEnabled: user.mfa_enabled },
    mfaPending,
    mfaSetupRequired: config.mfaRequired && !user.mfa_enabled && (user.is_platform_admin || workspaces.some((w) => w.mfaRequired)),
    workspaces,
    portals,
  });
});

authRoutes.post('/workspaces/:tenantId/touch', async (c) => {
  const user = requireFullUser(c);
  await c.get('db').query(`UPDATE memberships SET last_used_at=now() WHERE user_id=$1 AND tenant_id=$2 AND status='ACTIVE'`, [user.id, c.req.param('tenantId')]);
  return c.json({ ok: true });
});

// ── MFA (TOTP) ──
authRoutes.post('/mfa/setup', async (c) => {
  const user = requireUser(c);
  if (user.mfa_enabled) throw bad('MFA_ALREADY_ENABLED', 'Двухфакторная защита уже включена');
  const secret = newTotpSecret();
  await c.get('db').query('UPDATE users SET mfa_secret=$1 WHERE id=$2', [encrypt(secret), user.id]);
  const uri = totpFor(secret, user.email).toString();
  return c.json({ secret, uri, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) });
});

authRoutes.post('/mfa/enable', async (c) => {
  const user = requireUser(c);
  const { code } = z.object({ code: z.string().max(12) }).parse(await c.req.json());
  rateLimit(`mfa:${user.id}`, 10, 15 * 60_000);
  const db = c.get('db');
  const row = await db.one<any>('SELECT mfa_secret, mfa_enabled_at FROM users WHERE id=$1', [user.id]);
  if (row.mfa_enabled_at) throw bad('MFA_ALREADY_ENABLED', 'Двухфакторная защита уже включена');
  if (!row.mfa_secret || !verifyTotp(decrypt(row.mfa_secret), code)) throw bad('MFA_INVALID', 'Неверный код. Проверьте время на телефоне и попробуйте снова.');
  await db.tx(async (q) => {
    await q.query('UPDATE users SET mfa_enabled_at=now() WHERE id=$1', [user.id]);
    await q.query('UPDATE sessions SET mfa_passed=true WHERE id=$1', [c.get('session')!.id]);
    await audit(q, { actor: user.id, action: 'auth.mfa_enabled', reqId: c.get('reqId'), ip: c.get('ip') });
  });
  return c.json({ ok: true });
});

authRoutes.post('/mfa/verify', async (c) => {
  const user = requireUser(c);
  const { code } = z.object({ code: z.string().max(12) }).parse(await c.req.json());
  rateLimit(`mfa:${user.id}`, 10, 15 * 60_000);
  const db = c.get('db');
  const row = await db.one<any>('SELECT mfa_secret, mfa_enabled_at FROM users WHERE id=$1', [user.id]);
  if (!row.mfa_enabled_at || !verifyTotp(decrypt(row.mfa_secret), code)) {
    await audit(db, { actor: user.id, action: 'auth.mfa_failed', outcome: 'DENIED', ip: c.get('ip') });
    throw bad('MFA_INVALID', 'Неверный код. Проверьте время на телефоне и попробуйте снова.');
  }
  await db.query('UPDATE sessions SET mfa_passed=true WHERE id=$1', [c.get('session')!.id]);
  return c.json({ ok: true });
});

// ── Восстановление пароля: нейтральный ответ, одноразовая ссылка на 1 час ──
authRoutes.post('/forgot', async (c) => {
  const db = c.get('db');
  const body = z.object({ email }).parse(await c.req.json());
  rateLimit(`forgot:ip:${c.get('ip')}`, 10, 60 * 60_000);
  rateLimit(`forgot:email:${body.email}`, 3, 60 * 60_000);
  const u = await db.one<any>('SELECT id FROM users WHERE lower(email)=$1 AND locked_at IS NULL', [body.email]);
  if (u) await db.tx((q) => queuePasswordReset(q, { id: u.id, email: body.email }));
  return c.json({ ok: true });
});

authRoutes.post('/reset', async (c) => {
  const db = c.get('db');
  const body = z.object({ token: z.string().min(10).max(100), password: z.string().max(200) }).parse(await c.req.json());
  const problem = passwordProblem(body.password);
  if (problem) throw bad('WEAK_PASSWORD', problem);
  rateLimit(`reset:ip:${c.get('ip')}`, 20, 60 * 60_000);
  const hash = await hashPassword(body.password);
  await db.tx(async (q) => {
    const r = await q.one<any>(
      `UPDATE password_resets SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL AND expires_at > now() RETURNING user_id`,
      [sha256(body.token)],
    );
    if (!r) throw bad('TOKEN_INVALID', 'Ссылка устарела или уже использована. Запросите новую.');
    await q.query('UPDATE users SET password_hash=$1, updated_at=now() WHERE id=$2', [hash, r.user_id]);
    await q.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [r.user_id]);
    await audit(q, { actor: r.user_id, action: 'auth.password_reset', ip: c.get('ip') });
  });
  return c.json({ ok: true });
});

authRoutes.post('/change-password', async (c) => {
  const user = requireFullUser(c);
  const db = c.get('db');
  const body = z.object({ current: password, next: z.string().max(200) }).parse(await c.req.json());
  rateLimit(`chpw:${user.id}`, 10, 15 * 60_000);
  const row = await db.one<any>('SELECT password_hash FROM users WHERE id=$1', [user.id]);
  if (!(await verifyPassword(body.current, row.password_hash))) throw bad('INVALID_CREDENTIALS', 'Текущий пароль указан неверно');
  const problem = passwordProblem(body.next);
  if (problem) throw bad('WEAK_PASSWORD', problem);
  const hash = await hashPassword(body.next);
  await db.tx(async (q) => {
    await q.query('UPDATE users SET password_hash=$1, updated_at=now() WHERE id=$2', [hash, user.id]);
    await q.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND id<>$2 AND revoked_at IS NULL', [user.id, c.get('session')!.id]);
    await audit(q, { actor: user.id, action: 'auth.password_changed', ip: c.get('ip') });
  });
  return c.json({ ok: true });
});

authRoutes.post('/sessions/revoke-others', async (c) => {
  const user = requireFullUser(c);
  await c.get('db').query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND id<>$2 AND revoked_at IS NULL', [user.id, c.get('session')!.id]);
  return c.json({ ok: true });
});

// ── Приглашения ──
async function findInvitation(q: Q, token: string) {
  return q.one<any>(
    `SELECT i.*, t.name AS tenant_name, t.status AS tenant_status FROM invitations i JOIN tenants t ON t.id=i.tenant_id WHERE i.token_hash=$1`,
    [sha256(token)],
  );
}
function invitationState(i: any): 'VALID' | 'EXPIRED' | 'REVOKED' | 'ACCEPTED' {
  if (i.accepted_at) return 'ACCEPTED';
  if (i.revoked_at || i.tenant_status !== 'ACTIVE') return 'REVOKED';
  if (new Date(i.expires_at) < new Date()) return 'EXPIRED';
  return 'VALID';
}

authRoutes.get('/invitations/:token', async (c) => {
  const db = c.get('db');
  rateLimit(`inv:ip:${c.get('ip')}`, 60, 15 * 60_000);
  const i = await findInvitation(db, c.req.param('token'));
  if (!i) return c.json({ state: 'INVALID' });
  const state = invitationState(i);
  if (state !== 'VALID') return c.json({ state });
  const roles = await db.query<{ name: string }>('SELECT name FROM roles WHERE id = ANY($1::uuid[]) ORDER BY name', [i.role_ids]);
  const userExists = !!(await db.one('SELECT 1 FROM users WHERE lower(email)=$1', [i.email]));
  return c.json({ state, tenantName: i.tenant_name, email: i.email, name: i.name, roles: roles.map((r) => r.name), userExists, mfaRequired: false });
});

authRoutes.post('/invitations/:token/accept', async (c) => {
  const db = c.get('db');
  const body = z.object({ name: z.string().trim().min(2).max(120).optional(), password: z.string().max(200).optional(), acceptTerms: z.literal(true) }).parse(await c.req.json());
  rateLimit(`inv:accept:${c.get('ip')}`, 20, 15 * 60_000);
  const token = c.req.param('token');
  const result = await db.tx(async (q) => {
    const i = await q.one<any>(
      `SELECT i.*, t.status AS tenant_status FROM invitations i JOIN tenants t ON t.id=i.tenant_id WHERE i.token_hash=$1 FOR UPDATE OF i`,
      [sha256(token)],
    );
    if (!i) throw bad('INVITE_INVALID', 'Приглашение не найдено');
    const state = invitationState(i);
    if (state === 'ACCEPTED') throw bad('INVITE_ACCEPTED', 'Приглашение уже использовано. Войдите в аккаунт.');
    if (state === 'EXPIRED') throw bad('INVITE_EXPIRED', 'Срок приглашения истёк. Попросите администратора отправить новое.');
    if (state === 'REVOKED') throw bad('INVITE_REVOKED', 'Приглашение отозвано');

    let user = await q.one<any>('SELECT id, email FROM users WHERE lower(email)=$1', [i.email]);
    let newSession = false;
    if (user) {
      // Существующий аккаунт: принять можно только войдя под ним — иначе кто угодно со ссылкой привязал бы чужой аккаунт.
      const me = c.get('user');
      if (!me || me.id !== user.id) throw new AppError(409, 'LOGIN_REQUIRED', 'Аккаунт с этим email уже есть. Войдите в него, чтобы принять приглашение.');
      await q.query('UPDATE users SET email_verified_at=coalesce(email_verified_at, now()) WHERE id=$1', [user.id]);
    } else {
      if (!body.name) throw bad('VALIDATION', 'Укажите имя');
      const problem = passwordProblem(body.password ?? '');
      if (problem) throw bad('WEAK_PASSWORD', problem);
      user = await q.one<any>(
        `INSERT INTO users (email, name, password_hash, email_verified_at) VALUES ($1,$2,$3, now()) RETURNING id, email`,
        [i.email, body.name, await hashPassword(body.password!)],
      );
      newSession = true;
    }
    const existing = await q.one<any>('SELECT id, status FROM memberships WHERE tenant_id=$1 AND user_id=$2', [i.tenant_id, user.id]);
    let membershipId: string;
    if (existing) {
      if (existing.status === 'ACTIVE') throw new AppError(409, 'ALREADY_MEMBER', 'Вы уже работаете в этом предприятии');
      await q.query(`UPDATE memberships SET status='ACTIVE', revoked_at=NULL, all_sites=$2 WHERE id=$1`, [existing.id, i.all_sites]);
      await q.query('DELETE FROM membership_roles WHERE membership_id=$1', [existing.id]);
      await q.query('DELETE FROM membership_sites WHERE membership_id=$1', [existing.id]);
      membershipId = existing.id;
    } else {
      membershipId = (await q.one<any>('INSERT INTO memberships (tenant_id, user_id, all_sites) VALUES ($1,$2,$3) RETURNING id', [i.tenant_id, user.id, i.all_sites])).id;
    }
    for (const r of i.role_ids) await q.query('INSERT INTO membership_roles (membership_id, role_id) VALUES ($1,$2)', [membershipId, r]);
    if (!i.all_sites) for (const s of i.site_ids) await q.query('INSERT INTO membership_sites (membership_id, site_id) VALUES ($1,$2)', [membershipId, s]);
    await q.query('UPDATE invitations SET accepted_at=now() WHERE id=$1', [i.id]);
    await audit(q, { tenantId: i.tenant_id, actor: user.id, action: 'invitation.accepted', entityType: 'invitation', entityId: i.id, ip: c.get('ip') });
    if (i.invited_by) {
      await notify(q, { tenantId: i.tenant_id, userId: i.invited_by, kind: 'TEAM', title: `${body.name ?? i.email} принял(а) приглашение`, link: '/settings/team', dedupeKey: `inv-accepted:${i.id}` });
    }
    if (newSession) await startSession(c, q, user.id);
    return { tenantId: i.tenant_id };
  });
  return c.json({ ok: true, ...result });
});

// ── Заявка на подключение предприятия (публичная) ──
authRoutes.post('/connect-requests', async (c) => {
  const db = c.get('db');
  const body = z.object({
    companyName: z.string().trim().min(2).max(200),
    partyType: z.enum(['LEGAL', 'SOLE_PROPRIETOR', 'FOREIGN']),
    identifier: z.string().trim().max(40).optional().or(z.literal('')),
    city: z.string().trim().min(2).max(100),
    contactName: z.string().trim().min(2).max(120),
    email,
    phone: z.string().trim().min(6).max(30),
    modules: z.array(z.enum(MODULES)).min(1, 'Выберите хотя бы один модуль'),
    comment: z.string().trim().max(2000).optional(),
    consent: z.literal(true),
  }).parse(await c.req.json());
  if (body.partyType !== 'FOREIGN' && body.identifier && !/^\d{12}$/.test(body.identifier)) throw bad('VALIDATION', 'БИН/ИИН — 12 цифр', [{ path: 'identifier', message: 'БИН/ИИН — 12 цифр' }]);
  rateLimit(`connect:ip:${c.get('ip')}`, 5, 60 * 60_000);
  await db.query(
    `INSERT INTO connect_requests (company_name, party_type, identifier, city, contact_name, email, phone, modules, comment, consent_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now())`,
    [body.companyName, body.partyType, body.identifier || null, body.city, body.contactName, body.email, body.phone, body.modules, body.comment ?? null],
  );
  return c.json({ ok: true });
});

// ── Приглашения в кабинет клиента (этап F) ──
async function findClientInvitation(q: Q, token: string) {
  return q.one<any>(
    `SELECT i.*, t.name AS tenant_name, t.status AS tenant_status, cl.legal_name AS client_name, cl.is_active AS client_active
       FROM client_invitations i JOIN tenants t ON t.id=i.tenant_id JOIN clients cl ON cl.id=i.client_id WHERE i.token_hash=$1`, [sha256(token)]);
}
function clientInvitationState(i: any): 'VALID' | 'EXPIRED' | 'REVOKED' | 'ACCEPTED' {
  if (i.accepted_at) return 'ACCEPTED';
  if (i.revoked_at || i.tenant_status !== 'ACTIVE' || !i.client_active) return 'REVOKED';
  if (new Date(i.expires_at) < new Date()) return 'EXPIRED';
  return 'VALID';
}

authRoutes.get('/client-invitations/:token', async (c) => {
  const db = c.get('db');
  rateLimit(`cinv:ip:${c.get('ip')}`, 60, 15 * 60_000);
  const i = await findClientInvitation(db, c.req.param('token'));
  if (!i) return c.json({ state: 'INVALID' });
  const state = clientInvitationState(i);
  if (state !== 'VALID') return c.json({ state });
  const userExists = !!(await db.one('SELECT 1 FROM users WHERE lower(email)=$1', [i.email]));
  return c.json({ state, tenantName: i.tenant_name, clientName: i.client_name, email: i.email, name: i.name,
    perms: (i.perms as string[]).map((p) => (PORTAL_PERMISSIONS as Record<string, string>)[p] ?? p), userExists });
});

authRoutes.post('/client-invitations/:token/accept', async (c) => {
  const db = c.get('db');
  const body = z.object({ name: z.string().trim().min(2).max(120).optional(), password: z.string().max(200).optional(), acceptTerms: z.literal(true) }).parse(await c.req.json());
  rateLimit(`cinv:accept:${c.get('ip')}`, 20, 15 * 60_000);
  const result = await db.tx(async (q) => {
    const i = await q.one<any>(
      `SELECT i.*, t.status AS tenant_status, cl.is_active AS client_active FROM client_invitations i JOIN tenants t ON t.id=i.tenant_id JOIN clients cl ON cl.id=i.client_id
        WHERE i.token_hash=$1 FOR UPDATE OF i`, [sha256(c.req.param('token'))]);
    if (!i) throw bad('INVITE_INVALID', 'Приглашение не найдено');
    const state = clientInvitationState(i);
    if (state === 'ACCEPTED') throw bad('INVITE_ACCEPTED', 'Приглашение уже использовано. Войдите в аккаунт.');
    if (state === 'EXPIRED') throw bad('INVITE_EXPIRED', 'Срок приглашения истёк. Попросите отправить новое.');
    if (state === 'REVOKED') throw bad('INVITE_REVOKED', 'Приглашение отозвано');
    let user = await q.one<any>('SELECT id FROM users WHERE lower(email)=$1', [i.email]);
    let newSession = false;
    if (user) {
      // Как и у сотрудников: существующий аккаунт привязывается только после входа в него
      const me = c.get('user');
      if (!me || me.id !== user.id) throw new AppError(409, 'LOGIN_REQUIRED', 'Аккаунт с этим email уже есть. Войдите в него, чтобы принять приглашение.');
      await q.query('UPDATE users SET email_verified_at=coalesce(email_verified_at, now()) WHERE id=$1', [user.id]);
    } else {
      if (!body.name) throw bad('VALIDATION', 'Укажите имя');
      const problem = passwordProblem(body.password ?? '');
      if (problem) throw bad('WEAK_PASSWORD', problem);
      user = await q.one<any>(`INSERT INTO users (email, name, password_hash, email_verified_at) VALUES ($1,$2,$3, now()) RETURNING id`, [i.email, body.name, await hashPassword(body.password!)]);
      newSession = true;
    }
    const existing = await q.one<any>('SELECT id, status FROM client_members WHERE client_id=$1 AND user_id=$2', [i.client_id, user.id]);
    let memberId: string;
    if (existing) {
      if (existing.status === 'ACTIVE') throw new AppError(409, 'ALREADY_MEMBER', 'У вас уже есть доступ в этот кабинет');
      await q.query(`UPDATE client_members SET status='ACTIVE', perms=$2, revoked_at=NULL, revoked_by=NULL, invited_by=$3 WHERE id=$1`, [existing.id, i.perms, i.invited_by]);
      memberId = existing.id;
    } else {
      memberId = (await q.one<any>('INSERT INTO client_members (tenant_id, client_id, user_id, perms, invited_by) VALUES ($1,$2,$3,$4,$5) RETURNING id', [i.tenant_id, i.client_id, user.id, i.perms, i.invited_by])).id;
    }
    await q.query('UPDATE client_invitations SET accepted_at=now() WHERE id=$1', [i.id]);
    await audit(q, { tenantId: i.tenant_id, actor: user.id, action: 'portal.invitation_accepted', entityType: 'client', entityId: i.client_id, changes: { memberId }, ip: c.get('ip') });
    if (i.invited_by && i.invited_from === 'STAFF') {
      await notify(q, { tenantId: i.tenant_id, userId: i.invited_by, kind: 'TEAM', title: `${body.name ?? i.email} вошёл(ла) в кабинет клиента`, link: `/clients/${i.client_id}`, dedupeKey: `cinv-accepted:${i.id}` });
    }
    if (newSession) await startSession(c, q, user.id);
    return { memberId };
  });
  return c.json({ ok: true, ...result });
});

// ── Учебное предприятие: тренировка на синтетических данных, ничего не меняет в рабочих ──
const TRAINING_ROLES: Record<string, string[]> = {
  all: ['rail_dispatcher', 'svh_operator', 'svh_supervisor', 'client_manager', 'accountant'],
  rail: ['rail_dispatcher'], svh: ['svh_operator', 'svh_supervisor'], finance: ['accountant'], clients: ['client_manager'],
};
authRoutes.post('/training', async (c) => {
  const user = requireFullUser(c);
  const db = c.get('db');
  const { role } = z.object({ role: z.enum(['all', 'rail', 'svh', 'finance', 'clients']).default('all') }).parse(await c.req.json().catch(() => ({})));
  // Учебный объект — для сотрудников предприятий и админа платформы (клиентам он не нужен)
  const staff = user.is_platform_admin || !!(await db.one(`SELECT 1 FROM memberships m JOIN tenants t ON t.id=m.tenant_id WHERE m.user_id=$1 AND m.status='ACTIVE' AND NOT t.is_training`, [user.id]));
  if (!staff) throw new AppError(403, 'FORBIDDEN', 'Учебный объект доступен сотрудникам предприятий');
  const existing = await db.one<any>(`SELECT id FROM tenants WHERE is_training AND training_owner_id=$1`, [user.id]);
  if (existing) return c.json({ tenantId: existing.id, created: false });
  rateLimit(`training:${user.id}`, 3, 60 * 60_000);
  const me = await db.one<any>('SELECT name FROM users WHERE id=$1', [user.id]);
  const tenantId = await db.tx(async (q) => {
    await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`training:${user.id}`]);
    const again = await q.one<any>(`SELECT id FROM tenants WHERE is_training AND training_owner_id=$1`, [user.id]);
    if (again) return again.id as string;
    return createTrainingTenant(q, user.id, me.name, TRAINING_ROLES[role]);
  });
  return c.json({ tenantId, created: true }, 201);
});

/** Удалить нельзя (журнал), но можно «начать заново»: учебный объект закрывается и создаётся новый. */
authRoutes.post('/training/reset', async (c) => {
  const user = requireFullUser(c);
  const db = c.get('db');
  await db.tx(async (q) => {
    const t = await q.one<any>(`SELECT id FROM tenants WHERE is_training AND training_owner_id=$1 FOR UPDATE`, [user.id]);
    if (!t) return;
    await q.query(`UPDATE tenants SET training_owner_id=NULL, status='SUSPENDED', name=name || ' — закрыт' WHERE id=$1`, [t.id]);
    await q.query(`UPDATE memberships SET status='REVOKED', revoked_at=now() WHERE tenant_id=$1`, [t.id]);
    await audit(q, { tenantId: t.id, actor: user.id, action: 'tenant.training_reset' });
  });
  return c.json({ ok: true });
});
