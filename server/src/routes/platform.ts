import { Hono } from 'hono';
import { z } from 'zod';
import { type Env, type C, requireFullUser } from '../app.ts';
import { AppError, bad, notFound } from '../lib.ts';
import { audit, createTenant, createInvitation, roleIdByKey } from '../services.ts';

/**
 * Контур администратора платформы: подключение и приостановка предприятий, приглашения владельцам.
 * Доступа к содержимому грузовых документов и справочникам предприятий здесь нет.
 */
export const platformRoutes = new Hono<Env>();

platformRoutes.use('*', async (c, next) => {
  const u = requireFullUser(c);
  if (!u.is_platform_admin) throw new AppError(403, 'FORBIDDEN', 'Раздел доступен только администраторам платформы');
  if (!u.mfa_enabled) throw new AppError(403, 'MFA_SETUP_REQUIRED', 'Для администратора платформы нужна двухфакторная защита');
  await next();
});

const actor = (c: C) => c.get('user')!.id;

platformRoutes.get('/connect-requests', async (c) => {
  const status = c.req.query('status') ?? 'NEW';
  const items = await c.get('db').query(
    `SELECT r.*, u.name AS decided_by_name FROM connect_requests r LEFT JOIN users u ON u.id=r.decided_by
      WHERE ($1='ALL' OR r.status=$1) ORDER BY r.created_at DESC LIMIT 200`, [status]);
  return c.json({ items });
});

platformRoutes.post('/connect-requests/:id/approve', async (c) => {
  const id = z.string().uuid().parse(c.req.param('id'));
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
  const id = z.string().uuid().parse(c.req.param('id'));
  const b = z.object({ note: z.string().trim().min(3, 'Укажите причину').max(500) }).parse(await c.req.json());
  const r = await c.get('db').one(
    `UPDATE connect_requests SET status='REJECTED', decided_by=$2, decided_at=now(), decision_note=$3 WHERE id=$1 AND status='NEW' RETURNING id`, [id, actor(c), b.note]);
  if (!r) throw bad('ALREADY_DECIDED', 'Заявка уже рассмотрена');
  await audit(c.get('db'), { actor: actor(c), action: 'platform.request_rejected', entityType: 'connect_request', entityId: id, reason: b.note });
  return c.json({ ok: true });
});

platformRoutes.get('/tenants', async (c) => {
  const items = await c.get('db').query(
    `SELECT t.id, t.name, t.city, t.status, t.created_at, t.onboarding_completed_at,
            (SELECT count(*)::int FROM memberships m WHERE m.tenant_id=t.id AND m.status='ACTIVE') AS members,
            (SELECT count(*)::int FROM invitations i WHERE i.tenant_id=t.id AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()) AS pending_invites,
            (SELECT array_agg(DISTINCT x) FROM sites s, unnest(s.modules) x WHERE s.tenant_id=t.id AND s.is_active) AS modules
       FROM tenants t ORDER BY t.created_at DESC`);
  return c.json({ items });
});

platformRoutes.post('/tenants/:id/status', async (c) => {
  const id = z.string().uuid().parse(c.req.param('id'));
  const b = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']), reason: z.string().trim().min(3, 'Укажите причину').max(500) }).parse(await c.req.json());
  const r = await c.get('db').one('UPDATE tenants SET status=$2, updated_at=now() WHERE id=$1 RETURNING id', [id, b.status]);
  if (!r) throw notFound();
  await audit(c.get('db'), { tenantId: id, actor: actor(c), action: b.status === 'SUSPENDED' ? 'platform.tenant_suspended' : 'platform.tenant_activated', reason: b.reason });
  return c.json({ ok: true });
});

platformRoutes.post('/tenants/:id/owner-invitation', async (c) => {
  const id = z.string().uuid().parse(c.req.param('id'));
  const b = z.object({ email: z.string().trim().toLowerCase().email(), name: z.string().trim().max(120).optional() }).parse(await c.req.json());
  const res = await c.get('db').tx(async (q) => {
    if (!(await q.one('SELECT 1 FROM tenants WHERE id=$1', [id]))) throw notFound();
    const inv = await createInvitation(q, { tenantId: id, email: b.email, name: b.name, roleIds: [await roleIdByKey(q, id, 'owner')], allSites: true, siteIds: [], invitedBy: actor(c) });
    await audit(q, { tenantId: id, actor: actor(c), action: 'invitation.created', entityType: 'invitation', entityId: inv.id, changes: { role: 'owner', email: b.email } });
    return { id: inv.id };
  });
  return c.json(res, 201);
});
