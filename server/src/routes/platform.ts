import { Hono } from 'hono';
import { z } from 'zod';
import { type Env, type C, requireFullUser } from '../app.ts';
import { AppError, bad, conflict, forbidden, notFound } from '../lib.ts';
import type { Q } from '../db.ts';
import {
  audit, createTenant, createInvitation, roleIdByKey, notify, queuePasswordReset, sendInviteMail, INVITE_TTL_DAYS, SUPPORT_MAX_HOURS,
} from '../services.ts';
import { newToken, sha256 } from '../lib.ts';
import { config } from '../config.ts';
import { buildAnalytics } from '../analytics.ts';
import { runJob } from '../jobs.ts';

/**
 * Админка платформы (ТЗ §3): предприятия, пользователи, доступы, безопасность учёток, журнал платформы.
 * Грузовые данные и документы предприятий здесь не показываются — только счётчики.
 * Просмотр данных предприятия — только через временный доступ поддержки (support_access) с причиной и записью в журнал.
 * Каждое изменение требует причину и пишется в журнал того предприятия, которого касается.
 */
export const platformRoutes = new Hono<Env>();

platformRoutes.use('*', async (c, next) => {
  const u = requireFullUser(c);
  if (!u.is_platform_admin) throw new AppError(403, 'FORBIDDEN', 'Раздел доступен только администраторам платформы');
  if (config.mfaRequired && !u.mfa_enabled) throw new AppError(403, 'MFA_SETUP_REQUIRED', 'Для администратора платформы нужна двухфакторная защита');
  await next();
});

const actor = (c: C) => c.get('user')!.id;
const uuid = z.string().uuid();
const reason = z.string().trim().min(3, 'Укажите причину').max(500);
const pid = (c: C, name = 'id') => uuid.parse(c.req.param(name));

/** Запись о действии над пользователем — в журнал каждого предприятия, где он работает (владелец увидит), иначе — в журнал платформы. */
async function auditUser(q: Q, c: C, userId: string, e: { action: string; reason?: string; changes?: unknown }) {
  const tenants = await q.query<{ tenant_id: string }>(`SELECT DISTINCT tenant_id FROM memberships WHERE user_id=$1 AND status='ACTIVE'`, [userId]);
  const base = { actor: actor(c), entityType: 'user', entityId: userId, reqId: c.get('reqId'), ip: c.get('ip'), ...e, changes: { ...(e.changes as object ?? {}), byPlatform: true } };
  if (!tenants.length) await audit(q, { ...base, tenantId: null });
  for (const t of tenants) await audit(q, { ...base, tenantId: t.tenant_id });
}

const auditTenant = (q: Q, c: C, tenantId: string, e: Omit<Parameters<typeof audit>[1], 'tenantId' | 'actor'>) =>
  audit(q, { tenantId, actor: actor(c), reqId: c.get('reqId'), ip: c.get('ip'), ...e, changes: { ...((e.changes as object) ?? {}), byPlatform: true } });

async function tenantOr404(q: Q, id: string) {
  const t = await q.one<any>('SELECT * FROM tenants WHERE id=$1', [id]);
  if (!t) throw notFound('Предприятие не найдено');
  return t;
}

// ═══════════ Обзор ═══════════
platformRoutes.get('/overview', async (c) => {
  const db = c.get('db');
  const [tenants, users, requests, sessions, support, highRiskNoMfa, recent] = await Promise.all([
    db.one<any>(`SELECT count(*)::int AS total, count(*) FILTER (WHERE status='ACTIVE')::int AS active, count(*) FILTER (WHERE status='SUSPENDED')::int AS suspended,
                        count(*) FILTER (WHERE onboarding_completed_at IS NULL)::int AS onboarding FROM tenants`),
    db.one<any>(`SELECT count(*)::int AS total, count(*) FILTER (WHERE locked_at IS NOT NULL)::int AS locked, count(*) FILTER (WHERE is_platform_admin)::int AS admins,
                        count(*) FILTER (WHERE last_login_at > now() - interval '7 days')::int AS active7d FROM users`),
    db.one<any>(`SELECT count(*)::int AS n FROM connect_requests WHERE status='NEW'`),
    db.one<any>(`SELECT count(DISTINCT user_id)::int AS n FROM sessions WHERE revoked_at IS NULL AND expires_at > now() AND last_seen_at > now() - interval '1 hour'`),
    db.one<any>(`SELECT count(*)::int AS n FROM support_access WHERE ended_at IS NULL AND expires_at > now()`),
    db.one<any>(`SELECT count(DISTINCT u.id)::int AS n FROM users u JOIN memberships m ON m.user_id=u.id AND m.status='ACTIVE'
                   JOIN membership_roles mr ON mr.membership_id=m.id JOIN role_permissions rp ON rp.role_id=mr.role_id
                  WHERE u.mfa_enabled_at IS NULL AND rp.permission IN ('tenant.manage','member.invite','member.manage','tariff.manage','charge.approve','invoice.record','payment.confirm','report.finance.read','svh.release.verify','svh.issue')`),
    db.query<any>(`SELECT e.id, e.action, e.outcome, e.reason, e.created_at, t.name AS tenant_name, u.name AS actor_name, u.email AS actor_email
                     FROM audit_events e LEFT JOIN tenants t ON t.id=e.tenant_id LEFT JOIN users u ON u.id=e.actor_user_id
                    WHERE e.action NOT IN ('auth.login') ORDER BY e.created_at DESC LIMIT 12`),
  ]);
  return c.json({ tenants, users, requestsNew: requests.n, onlineUsers: sessions.n, supportActive: support.n, highRiskNoMfa: highRiskNoMfa.n, recent });
});

// ═══════════ Заявки на подключение ═══════════
platformRoutes.get('/connect-requests', async (c) => {
  const status = c.req.query('status') ?? 'NEW';
  const items = await c.get('db').query(
    `SELECT r.*, u.name AS decided_by_name FROM connect_requests r LEFT JOIN users u ON u.id=r.decided_by
      WHERE ($1='ALL' OR r.status=$1) ORDER BY r.created_at DESC LIMIT 200`, [status]);
  return c.json({ items });
});

platformRoutes.post('/connect-requests/:id/approve', async (c) => {
  const id = pid(c);
  const b = z.object({ ownerEmail: z.string().trim().toLowerCase().email().optional(), ownerName: z.string().trim().max(120).optional(), note: z.string().max(500).optional() }).parse(await c.req.json());
  const res = await c.get('db').tx(async (q) => {
    const r = await q.one<any>('SELECT * FROM connect_requests WHERE id=$1 FOR UPDATE', [id]);
    if (!r) throw notFound();
    if (r.status !== 'NEW') throw bad('ALREADY_DECIDED', 'Заявка уже рассмотрена');
    const tenantId = await createTenant(q, { name: r.company_name, city: r.city, email: r.email, phone: r.phone });
    const inv = await createInvitation(q, {
      tenantId, email: b.ownerEmail ?? r.email, name: b.ownerName ?? r.contact_name,
      roleIds: [await roleIdByKey(q, tenantId, 'owner')], allSites: true, siteIds: [], invitedBy: actor(c),
    });
    await q.query(`UPDATE connect_requests SET status='APPROVED', decided_by=$2, decided_at=now(), decision_note=$3, tenant_id=$4 WHERE id=$1`, [id, actor(c), b.note ?? null, tenantId]);
    await audit(q, { tenantId, actor: actor(c), action: 'platform.tenant_created', entityType: 'connect_request', entityId: id, changes: { modules: r.modules } });
    await audit(q, { tenantId, actor: actor(c), action: 'invitation.created', entityType: 'invitation', entityId: inv.id, changes: { role: 'owner', email: b.ownerEmail ?? r.email } });
    return { tenantId };
  });
  return c.json(res);
});

platformRoutes.post('/connect-requests/:id/reject', async (c) => {
  const id = pid(c);
  const b = z.object({ note: reason }).parse(await c.req.json());
  const r = await c.get('db').one(
    `UPDATE connect_requests SET status='REJECTED', decided_by=$2, decided_at=now(), decision_note=$3 WHERE id=$1 AND status='NEW' RETURNING id`, [id, actor(c), b.note]);
  if (!r) throw bad('ALREADY_DECIDED', 'Заявка уже рассмотрена');
  await audit(c.get('db'), { actor: actor(c), action: 'platform.request_rejected', entityType: 'connect_request', entityId: id, reason: b.note });
  return c.json({ ok: true });
});

// ═══════════ Предприятия ═══════════
platformRoutes.get('/tenants', async (c) => {
  const items = await c.get('db').query(
    `SELECT t.id, t.name, t.city, t.status, t.created_at, t.onboarding_completed_at,
            (SELECT count(*)::int FROM memberships m WHERE m.tenant_id=t.id AND m.status='ACTIVE') AS members,
            (SELECT count(*)::int FROM invitations i WHERE i.tenant_id=t.id AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()) AS pending_invites,
            (SELECT array_agg(DISTINCT x) FROM sites s, unnest(s.modules) x WHERE s.tenant_id=t.id AND s.is_active) AS modules,
            (SELECT string_agg(u.name, ', ') FROM memberships m JOIN users u ON u.id=m.user_id JOIN membership_roles mr ON mr.membership_id=m.id JOIN roles r ON r.id=mr.role_id
              WHERE m.tenant_id=t.id AND m.status='ACTIVE' AND r.key='owner') AS owners,
            (SELECT max(e.created_at) FROM audit_events e WHERE e.tenant_id=t.id) AS last_activity_at
       FROM tenants t ORDER BY t.created_at DESC`);
  return c.json({ items });
});

platformRoutes.get('/tenants/:id', async (c) => {
  const id = pid(c);
  const db = c.get('db');
  const t = await tenantOr404(db, id);
  const [sites, members, mroles, msites, invitations, roles, stats, support] = await Promise.all([
    db.query<any>(`SELECT s.id, s.name, s.code, s.modules, s.is_active, s.station,
                          (SELECT count(*)::int FROM resources r WHERE r.site_id=s.id AND r.is_active) AS resources
                     FROM sites s WHERE s.tenant_id=$1 ORDER BY s.name`, [id]),
    db.query<any>(`SELECT m.id, m.status, m.all_sites, m.created_at, m.revoked_at, m.last_used_at, u.id AS user_id, u.name, u.email,
                          (u.mfa_enabled_at IS NOT NULL) AS mfa_enabled, u.locked_at, u.last_login_at
                     FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=$1 ORDER BY m.status, u.name`, [id]),
    db.query<any>(`SELECT mr.membership_id, r.id, r.key, r.name FROM membership_roles mr JOIN roles r ON r.id=mr.role_id WHERE r.tenant_id=$1`, [id]),
    db.query<any>(`SELECT ms.membership_id, s.id, s.name FROM membership_sites ms JOIN sites s ON s.id=ms.site_id WHERE s.tenant_id=$1`, [id]),
    db.query<any>(`SELECT i.id, i.email, i.name, i.role_ids, i.all_sites, i.expires_at, i.send_count, i.created_at, (i.expires_at < now()) AS expired, u.name AS invited_by_name
                     FROM invitations i LEFT JOIN users u ON u.id=i.invited_by
                    WHERE i.tenant_id=$1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL ORDER BY i.created_at DESC`, [id]),
    db.query<any>(`SELECT r.id, r.key, r.name, r.description, array_agg(rp.permission) FILTER (WHERE rp.permission IS NOT NULL) AS permissions
                     FROM roles r LEFT JOIN role_permissions rp ON rp.role_id=r.id WHERE r.tenant_id=$1 GROUP BY r.id ORDER BY r.name`, [id]),
    db.one<any>(`SELECT
        (SELECT count(*)::int FROM clients WHERE tenant_id=$1 AND is_active) AS clients,
        (SELECT count(*)::int FROM wagon_visits WHERE tenant_id=$1 AND status='ON_SITE') AS wagons_on_site,
        (SELECT count(*)::int FROM rail_requests WHERE tenant_id=$1 AND status IN ('RECEIVED','CHECKING','COORDINATED','PARTIALLY_EXECUTED')) AS rail_requests_open,
        (SELECT count(*)::int FROM svh_arrivals WHERE tenant_id=$1 AND placement<>'LEFT_SITE') AS svh_arrivals_active,
        (SELECT count(*)::int FROM svh_consignments WHERE tenant_id=$1 AND placement IN ('IN_TRANSPORT','STORED')) AS svh_consignments_open,
        (SELECT count(*)::int FROM svh_incidents WHERE tenant_id=$1 AND status<>'RESOLVED') AS svh_incidents_open,
        (SELECT count(*)::int FROM bookings WHERE tenant_id=$1 AND status IN ('HOLD','CONFIRMED','IN_USE')) AS bookings_active,
        (SELECT count(*)::int FROM documents WHERE tenant_id=$1) AS documents,
        (SELECT max(created_at) FROM audit_events WHERE tenant_id=$1) AS last_activity_at`, [id]),
    db.one<any>(`SELECT id, expires_at, reason FROM support_access WHERE tenant_id=$1 AND admin_user_id=$2 AND ended_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1`, [id, actor(c)]),
  ]);
  return c.json({
    tenant: t, sites, invitations, roles, stats, support,
    members: members.map((m) => ({
      ...m,
      roles: mroles.filter((r) => r.membership_id === m.id).map(({ id, key, name }) => ({ id, key, name })),
      sites: msites.filter((s) => s.membership_id === m.id).map(({ id, name }) => ({ id, name })),
    })),
  });
});

/** Занятость предприятия для админки: только агрегаты (схемы и заполненность), без грузовых документов. */
platformRoutes.get('/tenants/:id/analytics', async (c) => {
  const id = pid(c);
  const db = c.get('db');
  await tenantOr404(db, id);
  const sites = (await db.query<{ id: string }>('SELECT id FROM sites WHERE tenant_id=$1', [id])).map((s) => s.id);
  const a = await buildAnalytics(db, id, sites, { rail: true, svh: true, places: true }, 14);
  // Номера вагонов и клиенты — данные предприятия: в админке остаются только состояния мест
  if (a.rail) {
    const strip = (ws: any[]) => ws.map((w: any) => ({ state: w.state, daysOnSite: w.daysOnSite }));
    for (const t of a.rail.tracks) t.wagons = strip(t.wagons);
    a.rail.unplaced = strip(a.rail.unplaced);
    a.rail.clients = [];
  }
  if (a.places) for (const r of a.places.resources) r.days = r.days.map((d: any) => d && { status: d.status, share: d.share });
  return c.json(a);
});

platformRoutes.put('/tenants/:id', async (c) => {
  const id = pid(c);
  const b = z.object({
    name: z.string().trim().min(2, 'Название слишком короткое').max(200), city: z.string().trim().max(100).nullish(),
    contactEmail: z.string().trim().toLowerCase().email().max(200).nullish().or(z.literal('')), contactPhone: z.string().trim().max(30).nullish(), reason,
  }).parse(await c.req.json());
  await c.get('db').tx(async (q) => {
    const before = await tenantOr404(q, id);
    await q.query('UPDATE tenants SET name=$2, city=$3, contact_email=$4, contact_phone=$5, version=version+1, updated_at=now() WHERE id=$1',
      [id, b.name, b.city || null, b.contactEmail || null, b.contactPhone || null]);
    await auditTenant(q, c, id, { action: 'platform.tenant_updated', entityType: 'tenant', entityId: id, reason: b.reason,
      changes: { before: { name: before.name, city: before.city }, after: { name: b.name, city: b.city } } });
  });
  return c.json({ ok: true });
});

platformRoutes.post('/tenants/:id/status', async (c) => {
  const id = pid(c);
  const b = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']), reason }).parse(await c.req.json());
  const r = await c.get('db').one('UPDATE tenants SET status=$2, updated_at=now() WHERE id=$1 RETURNING id', [id, b.status]);
  if (!r) throw notFound();
  await audit(c.get('db'), { tenantId: id, actor: actor(c), action: b.status === 'SUSPENDED' ? 'platform.tenant_suspended' : 'platform.tenant_activated', reason: b.reason });
  return c.json({ ok: true });
});

platformRoutes.post('/tenants/:id/owner-invitation', async (c) => {
  const id = pid(c);
  const b = z.object({ email: z.string().trim().toLowerCase().email(), name: z.string().trim().max(120).optional() }).parse(await c.req.json());
  const res = await c.get('db').tx(async (q) => {
    await tenantOr404(q, id);
    const inv = await createInvitation(q, { tenantId: id, email: b.email, name: b.name, roleIds: [await roleIdByKey(q, id, 'owner')], allSites: true, siteIds: [], invitedBy: actor(c) });
    await audit(q, { tenantId: id, actor: actor(c), action: 'invitation.created', entityType: 'invitation', entityId: inv.id, changes: { role: 'owner', email: b.email } });
    return { id: inv.id };
  });
  return c.json(res, 201);
});

// ── Доступы внутри предприятия ──
const scope = z.object({ roleIds: z.array(uuid).min(1, 'Назначьте хотя бы одну роль'), allSites: z.boolean(), siteIds: z.array(uuid).default([]) });

async function checkTenantScope(q: Q, tenantId: string, s: z.infer<typeof scope>) {
  const roles = await q.query('SELECT id FROM roles WHERE tenant_id=$1 AND id = ANY($2::uuid[])', [tenantId, s.roleIds]);
  if (roles.length !== new Set(s.roleIds).size) throw forbidden('Роль не найдена в этом предприятии');
  if (!s.allSites) {
    if (!s.siteIds.length) throw bad('VALIDATION', 'Выберите объекты или «Все объекты»', [{ path: 'siteIds', message: 'Выберите объекты' }]);
    const sites = await q.query('SELECT id FROM sites WHERE tenant_id=$1 AND id = ANY($2::uuid[])', [tenantId, s.siteIds]);
    if (sites.length !== new Set(s.siteIds).size) throw forbidden('Объект не найден в этом предприятии');
  }
}

async function ownersExcept(q: Q, tenantId: string, membershipId: string) {
  const r = await q.one<any>(
    `SELECT count(DISTINCT m.id)::int AS n FROM memberships m JOIN membership_roles mr ON mr.membership_id=m.id JOIN roles r ON r.id=mr.role_id
      WHERE m.tenant_id=$1 AND m.status='ACTIVE' AND r.key='owner' AND m.id<>$2`, [tenantId, membershipId]);
  return r.n as number;
}

platformRoutes.post('/tenants/:id/invitations', async (c) => {
  const id = pid(c);
  const b = scope.extend({ email: z.string().trim().toLowerCase().email().max(200), name: z.string().trim().max(120).nullish(), reason }).parse(await c.req.json());
  const res = await c.get('db').tx(async (q) => {
    await tenantOr404(q, id);
    await checkTenantScope(q, id, b);
    const inv = await createInvitation(q, { tenantId: id, email: b.email, name: b.name ?? null, roleIds: b.roleIds, allSites: b.allSites, siteIds: b.siteIds, invitedBy: actor(c) });
    await auditTenant(q, c, id, { action: 'invitation.created', entityType: 'invitation', entityId: inv.id, reason: b.reason, changes: { email: b.email, roleIds: b.roleIds, allSites: b.allSites, siteIds: b.siteIds } });
    return { id: inv.id };
  });
  return c.json(res, 201);
});

platformRoutes.post('/tenants/:id/invitations/:invId/:cmd', async (c) => {
  const id = pid(c);
  const invId = pid(c, 'invId');
  const cmd = c.req.param('cmd');
  if (!['resend', 'revoke'].includes(cmd)) throw notFound();
  await c.get('db').tx(async (q) => {
    if (cmd === 'resend') {
      const token = newToken();
      const r = await q.one<any>(
        `UPDATE invitations SET token_hash=$3, expires_at=now() + interval '${INVITE_TTL_DAYS} days', last_sent_at=now(), send_count=send_count+1
          WHERE tenant_id=$1 AND id=$2 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING email`, [id, invId, sha256(token)]);
      if (!r) throw notFound('Приглашение не найдено или уже закрыто');
      await sendInviteMail(q, id, r.email, token);
      await auditTenant(q, c, id, { action: 'invitation.resent', entityType: 'invitation', entityId: invId });
    } else {
      const r = await q.one(`UPDATE invitations SET revoked_at=now() WHERE tenant_id=$1 AND id=$2 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id`, [id, invId]);
      if (!r) throw notFound('Приглашение не найдено или уже закрыто');
      await auditTenant(q, c, id, { action: 'invitation.revoked', entityType: 'invitation', entityId: invId });
    }
  });
  return c.json({ ok: true });
});

platformRoutes.put('/tenants/:id/members/:mid/access', async (c) => {
  const id = pid(c);
  const mid = pid(c, 'mid');
  const b = scope.extend({ reason }).parse(await c.req.json());
  await c.get('db').tx(async (q) => {
    const m = await q.one<any>(`SELECT id FROM memberships WHERE tenant_id=$1 AND id=$2 AND status='ACTIVE' FOR UPDATE`, [id, mid]);
    if (!m) throw notFound('Сотрудник не найден');
    await checkTenantScope(q, id, b);
    const before = await q.query<any>('SELECT r.id, r.key FROM membership_roles mr JOIN roles r ON r.id=mr.role_id WHERE mr.membership_id=$1', [mid]);
    const owner = await roleIdByKey(q, id, 'owner');
    if (before.some((r) => r.key === 'owner') && !b.roleIds.includes(owner) && (await ownersExcept(q, id, mid)) === 0) {
      throw conflict('LAST_OWNER', 'Нельзя снять последнего владельца — сначала назначьте другого');
    }
    await q.query('DELETE FROM membership_roles WHERE membership_id=$1', [mid]);
    for (const r of new Set(b.roleIds)) await q.query('INSERT INTO membership_roles (membership_id, role_id) VALUES ($1,$2)', [mid, r]);
    await q.query('UPDATE memberships SET all_sites=$2 WHERE id=$1', [mid, b.allSites]);
    await q.query('DELETE FROM membership_sites WHERE membership_id=$1', [mid]);
    if (!b.allSites) for (const s of new Set(b.siteIds)) await q.query('INSERT INTO membership_sites (membership_id, site_id) VALUES ($1,$2)', [mid, s]);
    await auditTenant(q, c, id, { action: 'member.access_changed', entityType: 'membership', entityId: mid, reason: b.reason,
      changes: { before: before.map((r) => r.id), after: b.roleIds, allSites: b.allSites, siteIds: b.siteIds } });
  });
  return c.json({ ok: true });
});

platformRoutes.post('/tenants/:id/members/:mid/revoke', async (c) => {
  const id = pid(c);
  const mid = pid(c, 'mid');
  const b = z.object({ reason }).parse(await c.req.json());
  await c.get('db').tx(async (q) => {
    const m = await q.one<any>(
      `SELECT m.id, bool_or(r.key='owner') AS is_owner FROM memberships m LEFT JOIN membership_roles mr ON mr.membership_id=m.id LEFT JOIN roles r ON r.id=mr.role_id
        WHERE m.tenant_id=$1 AND m.id=$2 AND m.status='ACTIVE' GROUP BY m.id`, [id, mid]);
    if (!m) throw notFound('Сотрудник не найден');
    if (m.is_owner && (await ownersExcept(q, id, mid)) === 0) throw conflict('LAST_OWNER', 'Нельзя отозвать последнего владельца — сначала назначьте другого');
    await q.query(`UPDATE memberships SET status='REVOKED', revoked_at=now() WHERE id=$1`, [mid]);
    await auditTenant(q, c, id, { action: 'member.revoked', entityType: 'membership', entityId: mid, reason: b.reason });
  });
  return c.json({ ok: true });
});

// ── Доступ поддержки: просмотр данных предприятия, только чтение, до 8 часов ──
platformRoutes.post('/tenants/:id/support-access', async (c) => {
  const id = pid(c);
  const b = z.object({ reason, hours: z.number().int().min(1).max(SUPPORT_MAX_HOURS).default(2) }).parse(await c.req.json());
  const res = await c.get('db').tx(async (q) => {
    const t = await tenantOr404(q, id);
    if (t.status !== 'ACTIVE') throw bad('TENANT_SUSPENDED', 'Предприятие приостановлено — сначала активируйте его');
    await q.query(`UPDATE support_access SET ended_at=now() WHERE tenant_id=$1 AND admin_user_id=$2 AND ended_at IS NULL`, [id, actor(c)]);
    const s = await q.one<any>(
      `INSERT INTO support_access (tenant_id, admin_user_id, reason, expires_at) VALUES ($1,$2,$3, now() + make_interval(hours => $4)) RETURNING id, expires_at`,
      [id, actor(c), b.reason, b.hours]);
    await auditTenant(q, c, id, { action: 'support.access_started', entityType: 'support_access', entityId: s.id, reason: b.reason, changes: { hours: b.hours } });
    const owners = await q.query<any>(
      `SELECT DISTINCT m.user_id FROM memberships m JOIN membership_roles mr ON mr.membership_id=m.id JOIN roles r ON r.id=mr.role_id
        WHERE m.tenant_id=$1 AND m.status='ACTIVE' AND r.key='owner'`, [id]);
    for (const o of owners) {
      await notify(q, { tenantId: id, userId: o.user_id, kind: 'SUPPORT_ACCESS', title: 'Поддержка платформы открыла просмотр данных',
        body: `Причина: ${b.reason}. Срок: ${b.hours} ч. Только просмотр, действия записаны в журнал.`, link: '/audit', dedupeKey: `support:${s.id}` });
    }
    return { id: s.id, expiresAt: s.expires_at };
  });
  return c.json(res, 201);
});

platformRoutes.post('/support-access/:id/end', async (c) => {
  const id = pid(c);
  await c.get('db').tx(async (q) => {
    const s = await q.one<any>(`UPDATE support_access SET ended_at=now() WHERE id=$1 AND ended_at IS NULL RETURNING tenant_id`, [id]);
    if (!s) throw notFound('Доступ уже закрыт');
    await auditTenant(q, c, s.tenant_id, { action: 'support.access_ended', entityType: 'support_access', entityId: id });
  });
  return c.json({ ok: true });
});

platformRoutes.get('/support-access', async (c) => {
  const items = await c.get('db').query(
    `SELECT sa.id, sa.reason, sa.expires_at, sa.created_at, t.id AS tenant_id, t.name AS tenant_name, u.name AS admin_name
       FROM support_access sa JOIN tenants t ON t.id=sa.tenant_id JOIN users u ON u.id=sa.admin_user_id
      WHERE sa.ended_at IS NULL AND sa.expires_at > now() ORDER BY sa.created_at DESC`);
  return c.json({ items });
});

// ═══════════ Пользователи ═══════════
platformRoutes.get('/users', async (c) => {
  const qtext = (c.req.query('q') ?? '').trim().toLowerCase();
  const filter = c.req.query('filter') ?? 'all';
  const items = await c.get('db').query(
    `SELECT u.id, u.name, u.email, u.is_platform_admin, u.locked_at, u.last_login_at, u.created_at, (u.mfa_enabled_at IS NOT NULL) AS mfa_enabled,
            (SELECT json_agg(json_build_object('tenantId', t.id, 'tenant', t.name) ORDER BY t.name) FROM memberships m JOIN tenants t ON t.id=m.tenant_id
              WHERE m.user_id=u.id AND m.status='ACTIVE') AS tenants
       FROM users u
      WHERE ($1='' OR lower(u.email) LIKE '%'||$1||'%' OR lower(u.name) LIKE '%'||$1||'%')
        AND ($2='all' OR ($2='locked' AND u.locked_at IS NOT NULL) OR ($2='admins' AND u.is_platform_admin) OR ($2='nomfa' AND u.mfa_enabled_at IS NULL))
      ORDER BY u.locked_at IS NULL, u.name LIMIT 200`, [qtext, filter]);
  return c.json({ items });
});

platformRoutes.get('/users/:id', async (c) => {
  const id = pid(c);
  const db = c.get('db');
  const u = await db.one<any>(
    `SELECT u.id, u.name, u.email, u.is_platform_admin, u.locked_at, u.locked_reason, u.last_login_at, u.created_at, u.mfa_enabled_at,
            lb.name AS locked_by_name FROM users u LEFT JOIN users lb ON lb.id=u.locked_by WHERE u.id=$1`, [id]);
  if (!u) throw notFound('Пользователь не найден');
  const [memberships, sessions, events] = await Promise.all([
    db.query<any>(
      `SELECT m.id, m.status, m.all_sites, m.created_at, m.revoked_at, m.last_used_at, t.id AS tenant_id, t.name AS tenant_name, t.status AS tenant_status,
              (SELECT json_agg(r.name ORDER BY r.name) FROM membership_roles mr JOIN roles r ON r.id=mr.role_id WHERE mr.membership_id=m.id) AS roles
         FROM memberships m JOIN tenants t ON t.id=m.tenant_id WHERE m.user_id=$1 ORDER BY m.status, t.name`, [id]),
    db.one<any>(`SELECT count(*)::int AS active, max(last_seen_at) AS last_seen_at FROM sessions WHERE user_id=$1 AND revoked_at IS NULL AND expires_at > now()`, [id]),
    db.query<any>(
      `SELECT DISTINCT ON (e.created_at, e.action) e.id, e.action, e.outcome, e.reason, e.created_at, e.ip, t.name AS tenant_name, a.name AS actor_name
         FROM audit_events e LEFT JOIN tenants t ON t.id=e.tenant_id LEFT JOIN users a ON a.id=e.actor_user_id
        WHERE e.actor_user_id=$1 OR (e.entity_type='user' AND e.entity_id=$1::text)
        ORDER BY e.created_at DESC, e.action LIMIT 40`, [id]),
  ]);
  return c.json({ user: { ...u, mfa_enabled: !!u.mfa_enabled_at, mfa_enabled_at: undefined }, memberships, sessions, events, isMe: id === actor(c) });
});

/** Безопасность учётки: ссылка на смену пароля, сброс MFA, блокировка, завершение сессий. Пароль администратор не видит и не задаёт. */
platformRoutes.post('/users/:id/:cmd', async (c) => {
  const id = pid(c);
  const cmd = c.req.param('cmd');
  if (!['password-reset', 'reset-mfa', 'lock', 'unlock', 'revoke-sessions'].includes(cmd)) throw notFound();
  const b = z.object({ reason }).parse(await c.req.json());
  if (id === actor(c) && cmd !== 'password-reset') throw forbidden('Это действие нельзя выполнить над своей учёткой — попросите другого администратора');
  await c.get('db').tx(async (q) => {
    const u = await q.one<any>('SELECT id, email, locked_at, mfa_enabled_at FROM users WHERE id=$1 FOR UPDATE', [id]);
    if (!u) throw notFound('Пользователь не найден');
    const endSessions = () => q.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [id]);
    switch (cmd) {
      case 'password-reset':
        if (u.locked_at) throw bad('ACCOUNT_LOCKED', 'Учётка заблокирована — сначала разблокируйте');
        await queuePasswordReset(q, u);
        await auditUser(q, c, id, { action: 'platform.password_reset_sent', reason: b.reason });
        break;
      case 'reset-mfa':
        if (!u.mfa_enabled_at) throw bad('MFA_NOT_ENABLED', 'У пользователя MFA не включена');
        await q.query('UPDATE users SET mfa_secret=NULL, mfa_enabled_at=NULL, updated_at=now() WHERE id=$1', [id]);
        await endSessions();
        await auditUser(q, c, id, { action: 'platform.mfa_reset', reason: b.reason });
        break;
      case 'lock':
        if (u.locked_at) throw bad('ALREADY_LOCKED', 'Учётка уже заблокирована');
        await q.query('UPDATE users SET locked_at=now(), locked_reason=$2, locked_by=$3, updated_at=now() WHERE id=$1', [id, b.reason, actor(c)]);
        await endSessions();
        await auditUser(q, c, id, { action: 'platform.user_locked', reason: b.reason });
        break;
      case 'unlock':
        if (!u.locked_at) throw bad('NOT_LOCKED', 'Учётка не заблокирована');
        await q.query('UPDATE users SET locked_at=NULL, locked_reason=NULL, locked_by=NULL, updated_at=now() WHERE id=$1', [id]);
        await auditUser(q, c, id, { action: 'platform.user_unlocked', reason: b.reason });
        break;
      case 'revoke-sessions':
        await endSessions();
        await auditUser(q, c, id, { action: 'platform.sessions_revoked', reason: b.reason });
        break;
    }
  });
  return c.json({ ok: true });
});

// ═══════════ Плановые задачи: ручной запуск и журнал ═══════════
platformRoutes.post('/jobs/:job', async (c) => {
  const job = c.req.param('job');
  if (job !== 'morning' && job !== 'evening') throw notFound();
  const results = await runJob(c.get('db'), job);
  await audit(c.get('db'), { actor: actor(c), action: `platform.job_${job}`, changes: { tenants: results.length } });
  return c.json({ results });
});

platformRoutes.get('/jobs', async (c) => {
  const items = await c.get('db').query(`SELECT j.job, j.run_key, j.status, j.error, j.result, j.started_at, j.finished_at, t.name AS tenant_name FROM job_runs j LEFT JOIN tenants t ON t.id=j.tenant_id ORDER BY j.started_at DESC LIMIT 100`);
  return c.json({ items });
});

// ═══════════ Журнал платформы ═══════════
platformRoutes.get('/audit', async (c) => {
  const tenantId = c.req.query('tenantId') ?? '';
  const qtext = (c.req.query('q') ?? '').trim().toLowerCase();
  const outcome = c.req.query('outcome') ?? '';
  const scopeF = c.req.query('scope') ?? '';
  const page = Math.max(1, Number(c.req.query('page') ?? 1) || 1);
  const size = 50;
  if (tenantId && !uuid.safeParse(tenantId).success) throw bad('VALIDATION', 'Неверный фильтр предприятия');
  const where = `WHERE ($1='' OR e.tenant_id::text=$1) AND ($2='' OR lower(e.action) LIKE '%'||$2||'%' OR lower(coalesce(a.email,'')) LIKE '%'||$2||'%' OR lower(coalesce(e.reason,'')) LIKE '%'||$2||'%')
    AND ($3='' OR e.outcome=$3) AND ($4='' OR ($4='platform' AND a.is_platform_admin))`;
  const db = c.get('db');
  const [items, total] = await Promise.all([
    db.query<any>(
      `SELECT e.id, e.action, e.outcome, e.reason, e.entity_type, e.entity_id, e.changes, e.ip, e.created_at, t.id AS tenant_id, t.name AS tenant_name, a.name AS actor_name, a.email AS actor_email
         FROM audit_events e LEFT JOIN tenants t ON t.id=e.tenant_id LEFT JOIN users a ON a.id=e.actor_user_id ${where}
        ORDER BY e.created_at DESC, e.id DESC LIMIT ${size} OFFSET ${(page - 1) * size}`, [tenantId, qtext, outcome, scopeF]),
    db.one<any>(`SELECT count(*)::int AS n FROM audit_events e LEFT JOIN users a ON a.id=e.actor_user_id ${where}`, [tenantId, qtext, outcome, scopeF]),
  ]);
  return c.json({ items, total: total.n, page, size });
});
