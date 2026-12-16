import { Hono } from 'hono';
import { z } from 'zod';
import type { Env, C } from '../app.ts';
import { AppError, bad, forbidden, notFound } from '../lib.ts';
import { audit, nextNumber, requirePerm, requireSite } from '../services.ts';
import { config } from '../config.ts';
import type { Permission } from '../rbac.ts';
import { activeAgreement, normWagon } from './rail.ts';
import {
  createClientInvitation, cleanPerms, notifyClient, PORTAL_PERMISSIONS, PORTAL_ROLE_TEMPLATES,
  REQUEST_KIND_LABEL, REQUEST_KIND_PERMS, REQUEST_STATUS_LABEL,
} from '../portal.ts';

/**
 * Этап F — сторона предприятия: доступы клиентов в кабинет (в карточке клиента) и разбор заявок клиентов.
 * Заявка клиента — запрос: принятие создаёт внутреннюю заявку/бронь в начальном статусе, дальше — обычный процесс.
 */
export const clientPortalRoutes = new Hono<Env>();

const uuid = z.string().uuid();
const ctxOf = (c: C) => c.get('ctx');
const T = (c: C) => ctxOf(c).tenant.id;
const log = (c: C, q: any, e: { action: string; entityType?: string; entityId?: string; changes?: unknown; reason?: string }) =>
  audit(q, { tenantId: T(c), actor: ctxOf(c).userId, ...e, reqId: c.get('reqId'), ip: c.get('ip') });

async function clientOrThrow(c: C, id: string) {
  const r = await c.get('db').one<any>('SELECT id, legal_name, is_active FROM clients WHERE tenant_id=$1 AND id=$2', [T(c), id]);
  if (!r) throw notFound('Клиент не найден');
  return r;
}

// ── Доступы клиента в кабинет ──
clientPortalRoutes.get('/clients/:id/portal', async (c) => {
  requirePerm(ctxOf(c), 'client.read');
  const id = uuid.parse(c.req.param('id'));
  await clientOrThrow(c, id);
  const db = c.get('db');
  const members = await db.query<any>(
    `SELECT cm.id, cm.perms, cm.created_at, cm.last_used_at, u.name, u.email, u.last_login_at
       FROM client_members cm JOIN users u ON u.id=cm.user_id WHERE cm.tenant_id=$1 AND cm.client_id=$2 AND cm.status='ACTIVE' ORDER BY u.name`, [T(c), id]);
  const invitations = await db.query<any>(
    `SELECT i.id, i.email, i.name, i.perms, i.expires_at, i.created_at, i.invited_from, u.name AS invited_by_name
       FROM client_invitations i LEFT JOIN users u ON u.id=i.invited_by
      WHERE i.tenant_id=$1 AND i.client_id=$2 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now() ORDER BY i.created_at DESC`, [T(c), id]);
  return c.json({ members, invitations, permissions: PORTAL_PERMISSIONS, templates: PORTAL_ROLE_TEMPLATES });
});

clientPortalRoutes.post('/clients/:id/portal/invite', async (c) => {
  requirePerm(ctxOf(c), 'client.manage');
  const id = uuid.parse(c.req.param('id'));
  const cl = await clientOrThrow(c, id);
  if (!cl.is_active) throw bad('CLIENT_INACTIVE', 'Клиент в архиве — сначала верните его в работу');
  const b = z.object({ email: z.string().trim().toLowerCase().email().max(200), name: z.string().trim().max(120).nullish(), perms: z.array(z.string()).min(1) }).parse(await c.req.json());
  const res = await c.get('db').tx(async (q) => {
    const r = await createClientInvitation(q, { tenantId: T(c), clientId: id, email: b.email, name: b.name, perms: b.perms, invitedBy: ctxOf(c).userId, from: 'STAFF' });
    await log(c, q, { action: 'portal.invited', entityType: 'client', entityId: id, changes: { email: b.email, perms: b.perms } });
    return r;
  });
  return c.json({ id: res.id, ...(config.isProd ? {} : { devToken: res.token }) }, 201);
});

clientPortalRoutes.put('/clients/:id/portal/members/:mid', async (c) => {
  requirePerm(ctxOf(c), 'client.manage');
  const id = uuid.parse(c.req.param('id'));
  const mid = uuid.parse(c.req.param('mid'));
  const perms = cleanPerms(z.object({ perms: z.array(z.string()).min(1) }).parse(await c.req.json()).perms);
  const r = await c.get('db').one<any>(`UPDATE client_members SET perms=$4 WHERE tenant_id=$1 AND client_id=$2 AND id=$3 AND status='ACTIVE' RETURNING id`, [T(c), id, mid, perms]);
  if (!r) throw notFound();
  await log(c, c.get('db'), { action: 'portal.member_updated', entityType: 'client', entityId: id, changes: { memberId: mid, perms } });
  return c.json({ ok: true });
});

clientPortalRoutes.post('/clients/:id/portal/members/:mid/revoke', async (c) => {
  requirePerm(ctxOf(c), 'client.manage');
  const id = uuid.parse(c.req.param('id'));
  const mid = uuid.parse(c.req.param('mid'));
  const b = z.object({ reason: z.string().trim().min(3, 'Укажите причину').max(500) }).parse(await c.req.json());
  const r = await c.get('db').one<any>(
    `UPDATE client_members SET status='REVOKED', revoked_at=now(), revoked_by=$4 WHERE tenant_id=$1 AND client_id=$2 AND id=$3 AND status='ACTIVE' RETURNING id`, [T(c), id, mid, ctxOf(c).userId]);
  if (!r) throw notFound();
  await log(c, c.get('db'), { action: 'portal.member_revoked', entityType: 'client', entityId: id, changes: { memberId: mid }, reason: b.reason });
  return c.json({ ok: true });
});

clientPortalRoutes.post('/clients/:id/portal/invitations/:iid/revoke', async (c) => {
  requirePerm(ctxOf(c), 'client.manage');
  const id = uuid.parse(c.req.param('id'));
  const iid = uuid.parse(c.req.param('iid'));
  const r = await c.get('db').one<any>(`UPDATE client_invitations SET revoked_at=now() WHERE tenant_id=$1 AND client_id=$2 AND id=$3 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id`, [T(c), id, iid]);
  if (!r) throw notFound();
  await log(c, c.get('db'), { action: 'portal.invitation_revoked', entityType: 'client', entityId: id, changes: { invitationId: iid } });
  return c.json({ ok: true });
});

// ── Заявки клиентов ──
/** Видит заявки тот, у кого есть право рассматривать хотя бы один вид. */
function visibleKinds(c: C) {
  const ctx = ctxOf(c);
  return Object.entries(REQUEST_KIND_PERMS).filter(([, perms]) => perms.some((p) => ctx.perms.has(p))).map(([k]) => k);
}

const REQ_COLS = `r.id, r.number, r.kind, r.status, r.details, r.site_id, to_char(r.desired_from,'YYYY-MM-DD') AS desired_from, to_char(r.desired_to,'YYYY-MM-DD') AS desired_to,
  r.comment, r.decision_note, r.decided_at, r.linked_type, r.linked_id, r.created_at, r.updated_at, r.version, r.client_id,
  cl.legal_name AS client_name, s.name AS site_name, u.name AS created_by_name, u.email AS created_by_email, d.name AS decided_by_name,
  (SELECT count(*)::int FROM documents x WHERE x.tenant_id=r.tenant_id AND x.entity_type='portal_request' AND x.entity_id=r.id) AS files_count`;
const REQ_FROM = `FROM portal_requests r JOIN clients cl ON cl.id=r.client_id LEFT JOIN sites s ON s.id=r.site_id JOIN users u ON u.id=r.created_by LEFT JOIN users d ON d.id=r.decided_by`;
/** Принять может тот, кто вправе создать внутреннюю запись: бронь — booking.create, вагоны — права тупика. */
const ACCEPT_PERMS: Record<string, Permission[]> = { ...REQUEST_KIND_PERMS, BOOKING: ['booking.create'], RAIL_SUPPLY: ['rail.reconcile', 'rail.confirm_event'], RAIL_REMOVAL: ['rail.reconcile', 'rail.confirm_event'] };
const dto = (c: C, r: any) => ({ ...r, kind_label: REQUEST_KIND_LABEL[r.kind], status_label: REQUEST_STATUS_LABEL[r.status], can_accept: ACCEPT_PERMS[r.kind].some((p) => ctxOf(c).perms.has(p)) });

clientPortalRoutes.get('/client-requests', async (c) => {
  const kinds = visibleKinds(c);
  if (!kinds.length) throw forbidden();
  const status = c.req.query('status') ?? 'OPEN';
  const rows = await c.get('db').query<any>(
    `SELECT ${REQ_COLS} ${REQ_FROM} WHERE r.tenant_id=$1 AND r.kind = ANY($2::text[])
       AND (r.site_id IS NULL OR r.site_id = ANY($3::uuid[]))
       AND ($4='' OR ($4='OPEN' AND r.status IN ('NEW','IN_REVIEW')) OR r.status=$4)
     ORDER BY r.created_at DESC LIMIT 300`, [T(c), kinds, ctxOf(c).siteIds, status === 'ALL' ? '' : status]);
  return c.json({ items: rows.map((r) => dto(c, r)), canDecide: kinds });
});

async function loadRequest(c: C, q: any, id: string, lock = false) {
  const r = await q.one(`SELECT ${REQ_COLS} ${REQ_FROM} WHERE r.tenant_id=$1 AND r.id=$2 ${lock ? 'FOR UPDATE OF r' : ''}`, [T(c), id]);
  if (!r || !visibleKinds(c).includes(r.kind)) throw notFound();
  if (r.site_id) requireSite(ctxOf(c), r.site_id);
  return r;
}

clientPortalRoutes.get('/client-requests/:id', async (c) => {
  const id = uuid.parse(c.req.param('id'));
  const db = c.get('db');
  const r = await loadRequest(c, db, id);
  const files = await db.query(`SELECT id, title, original_name, mime, size_bytes, created_at FROM documents WHERE tenant_id=$1 AND entity_type='portal_request' AND entity_id=$2 ORDER BY created_at`, [T(c), id]);
  let booking = null;
  if (r.details?.bookingId) booking = await db.one(`SELECT b.id, b.status, b.start_at, b.end_at, rs.name AS resource_name FROM bookings b JOIN resources rs ON rs.id=b.resource_id WHERE b.tenant_id=$1 AND b.id=$2`, [T(c), r.details.bookingId]);
  let invoice = null;
  if (r.details?.invoiceId) invoice = await db.one(`SELECT id, external_number, total_minor::text, to_char(due_on,'YYYY-MM-DD') AS due_on FROM fin_invoices WHERE tenant_id=$1 AND id=$2`, [T(c), r.details.invoiceId]);
  return c.json({ ...dto(c, r), files, booking, invoice });
});

clientPortalRoutes.post('/client-requests/:id/:cmd{review|accept|reject}', async (c) => {
  const ctx = ctxOf(c);
  const id = uuid.parse(c.req.param('id'));
  const cmd = c.req.param('cmd');
  const b = z.object({ note: z.string().trim().max(1000).optional(), resourceId: uuid.optional(), version: z.number().int().optional() }).parse(await c.req.json().catch(() => ({})));
  const result = await c.get('db').tx(async (q) => {
    const r = await loadRequest(c, q, id, true);
    if (b.version != null && b.version !== r.version) throw new AppError(409, 'STALE_VERSION', 'Заявку уже изменили. Обновите страницу.');
    requirePerm(ctx, ...REQUEST_KIND_PERMS[r.kind]);
    if (cmd === 'review') {
      if (r.status !== 'NEW') throw bad('INVALID_TRANSITION', 'Заявка уже в работе');
      await q.query(`UPDATE portal_requests SET status='IN_REVIEW', updated_at=now(), version=version+1 WHERE id=$1`, [id]);
      await log(c, q, { action: 'portal_request.in_review', entityType: 'portal_request', entityId: id });
      return {};
    }
    if (!['NEW', 'IN_REVIEW'].includes(r.status)) throw bad('INVALID_TRANSITION', 'Заявка уже рассмотрена или отменена клиентом');
    if (cmd === 'reject') {
      if (!b.note || b.note.length < 3) throw bad('VALIDATION', 'Укажите причину отказа — её увидит клиент', [{ path: 'note', message: 'Нужна причина' }]);
      await q.query(`UPDATE portal_requests SET status='REJECTED', decision_note=$2, decided_by=$3, decided_at=now(), updated_at=now(), version=version+1 WHERE id=$1`, [id, b.note, ctx.userId]);
      await log(c, q, { action: 'portal_request.rejected', entityType: 'portal_request', entityId: id, reason: b.note });
      await notifyClient(q, { tenantId: T(c), clientId: r.client_id, perm: 'portal.requests', onlyUser: undefined, title: `Заявка ${r.number} отклонена`, body: b.note, link: '/requests', dedupeKey: `portal-req-dec:${id}` });
      return {};
    }
    // accept: создаём внутреннюю запись в начальном статусе — подтверждение дальше идёт обычным процессом
    let linked: { type: string; id: string; label: string } | null = null;
    if (r.kind === 'BOOKING') {
      requirePerm(ctx, 'booking.create');
      if (!b.resourceId) throw bad('VALIDATION', 'Выберите место или ресурс для брони', [{ path: 'resourceId', message: 'Выберите ресурс' }]);
      const res = await q.one<any>('SELECT id, site_id, name FROM resources WHERE tenant_id=$1 AND id=$2 AND is_active', [T(c), b.resourceId]);
      if (!res) throw notFound('Ресурс не найден');
      requireSite(ctx, res.site_id);
      const tz = ctx.tenant.timezone;
      const row = await q.one<any>(
        `INSERT INTO bookings (tenant_id, site_id, resource_id, client_id, start_at, end_at, quantity, status, service, contact, source, note, created_by)
         VALUES ($1,$2,$3,$4, ($5::date)::timestamp AT TIME ZONE $11::text, ($6::date + 1)::timestamp AT TIME ZONE $11::text, $7, 'REQUESTED', $8, $9, 'CLIENT', $10, $12) RETURNING id`,
        [T(c), res.site_id, res.id, r.client_id, r.desired_from, r.desired_to ?? r.desired_from, r.details?.area ?? null, r.details?.service ?? 'Бронь по заявке клиента',
          `${r.created_by_name}, ${r.created_by_email}`, `Заявка клиента ${r.number}${r.comment ? `: ${r.comment}` : ''}`, tz, ctx.userId]);
      await log(c, q, { action: 'booking.created', entityType: 'booking', entityId: row.id, changes: { fromPortalRequest: r.number } });
      linked = { type: 'booking', id: row.id, label: `бронь (${res.name})` };
    } else if (r.kind === 'RAIL_SUPPLY' || r.kind === 'RAIL_REMOVAL') {
      requirePerm(ctx, 'rail.reconcile', 'rail.confirm_event');
      if (!r.site_id) throw bad('VALIDATION', 'В заявке не указан объект');
      const numbers = [...new Set(((r.details?.wagonNumbers ?? []) as string[]).map(normWagon).filter(Boolean))];
      const type = r.kind === 'RAIL_SUPPLY' ? 'SUPPLY' : 'REMOVAL';
      const agreement = type === 'SUPPLY' ? await activeAgreement(q, T(c), r.client_id, r.site_id, r.desired_from) : null;
      const station = (await q.one<any>('SELECT station FROM sites WHERE id=$1', [r.site_id]))?.station ?? null;
      const number = await nextNumber(q, T(c), 'rail_requests', 'З');
      const row = await q.one<any>(
        `INSERT INTO rail_requests (tenant_id, site_id, number, type, client_id, agreement_id, station, expected_count, wagon_numbers, desired_on, source, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'CLIENT',$11,$12) RETURNING id`,
        [T(c), r.site_id, number, type, r.client_id, agreement?.id ?? null, station, r.details?.expectedCount ?? (numbers.length || null), numbers, r.desired_from,
          `Заявка клиента ${r.number}${r.comment ? `: ${r.comment}` : ''}`, ctx.userId]);
      await log(c, q, { action: 'rail_request.created', entityType: 'rail_request', entityId: row.id, changes: { fromPortalRequest: r.number, type } });
      linked = { type: 'rail_request', id: row.id, label: `заявка ${number}` };
    }
    const note = b.note || (linked ? `Принята в работу: ${linked.label}. Подтверждение — после согласования.` : 'Принята в работу');
    await q.query(
      `UPDATE portal_requests SET status='ACCEPTED', decision_note=$2, decided_by=$3, decided_at=now(), linked_type=$4, linked_id=$5, updated_at=now(), version=version+1 WHERE id=$1`,
      [id, note, ctx.userId, linked?.type ?? null, linked?.id ?? null]);
    await log(c, q, { action: 'portal_request.accepted', entityType: 'portal_request', entityId: id, changes: { linked } });
    await notifyClient(q, { tenantId: T(c), clientId: r.client_id, perm: 'portal.requests', title: `Заявка ${r.number} принята`, body: note, link: '/requests', dedupeKey: `portal-req-dec:${id}` });
    return { linked };
  });
  return c.json({ ok: true, ...result });
});
