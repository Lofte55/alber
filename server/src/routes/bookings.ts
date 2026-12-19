import { Hono } from 'hono';
import { z } from 'zod';
import type { Env, C } from '../app.ts';
import type { Q } from '../db.ts';
import { AppError, bad, conflict, notFound } from '../lib.ts';
import { audit, requirePerm, requireSite } from '../services.ts';
import { debtRows } from './finance.ts';
import { tenantToday } from './rail.ts';

/**
 * BOOK-01. Бронирование — план; фактическое размещение фиксируется отдельно.
 * Проверка пересечений и ёмкости — на сервере, в транзакции, с блокировкой ресурса (QA-05).
 */
export const bookingRoutes = new Hono<Env>();

const uuid = z.string().uuid();
const iso = z.string().datetime({ offset: true });
const opt = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));

/** Эксклюзивные ресурсы: одно занятие в момент времени. Остальные — делимая ёмкость. */
export const EXCLUSIVE_TYPES = ['PLACE', 'GATE', 'HANDLING_SLOT'];
/** Резервируют ёмкость: HOLD (пока не истёк), CONFIRMED, IN_USE. Запрос (REQUESTED) ресурс не занимает. */
const RESERVING = `(b.status IN ('CONFIRMED','IN_USE') OR (b.status='HOLD' AND (b.hold_until IS NULL OR b.hold_until > now())))`;

const ctxOf = (c: C) => c.get('ctx');

async function assertCapacity(q: Q, tenantId: string, resourceId: string, start: string, end: string, quantity: number | null, selfId?: string) {
  // Блокировка строки ресурса сериализует параллельные подтверждения одного ресурса.
  const r = await q.one<any>('SELECT id, type, capacity_value, capacity_unit, name, is_active FROM resources WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [tenantId, resourceId]);
  if (!r) throw notFound('Ресурс не найден');
  if (!r.is_active) throw bad('RESOURCE_INACTIVE', 'Ресурс в архиве');
  const others = await q.query<any>(
    `SELECT b.id, b.start_at, b.end_at, b.quantity FROM bookings b
      WHERE b.resource_id=$1 AND ${RESERVING} AND b.start_at < $3 AND b.end_at > $2 AND b.id IS DISTINCT FROM $4`,
    [resourceId, start, end, selfId ?? null]);
  if (EXCLUSIVE_TYPES.includes(r.type)) {
    if (others.length) throw new AppError(409, 'CAPACITY_CONFLICT', `«${r.name}» уже забронирован на пересекающийся период`, { conflicts: others.map((o) => o.id) });
    return;
  }
  if (r.capacity_value == null) throw new AppError(409, 'CAPACITY_UNKNOWN', `У ресурса «${r.name}» не указана ёмкость — подтвердить бронь нельзя`);
  const cap = Number(r.capacity_value);
  const own = quantity ?? cap;
  // Сумма на каждом участке времени: проход по границам интервалов.
  const points = [{ t: Date.parse(start), d: own }, { t: Date.parse(end), d: -own }];
  for (const o of others) {
    const qn = o.quantity == null ? cap : Number(o.quantity);
    points.push({ t: Math.max(new Date(o.start_at).getTime(), Date.parse(start)), d: qn }, { t: Math.min(new Date(o.end_at).getTime(), Date.parse(end)), d: -qn });
  }
  points.sort((a, b) => a.t - b.t || a.d - b.d);
  let cur = 0, peak = 0;
  for (const p of points) { cur += p.d; peak = Math.max(peak, cur); }
  if (peak > cap + 1e-9) throw new AppError(409, 'CAPACITY_CONFLICT', `Недостаточно ёмкости «${r.name}»: на пике нужно ${peak} ${r.capacity_unit ?? ''}, доступно ${cap}`, { peak, capacity: cap });
}

function effective(b: any) {
  const now = Date.now();
  const status = b.status === 'HOLD' && b.hold_until && new Date(b.hold_until).getTime() < now ? 'EXPIRED' : b.status;
  return { ...b, effective_status: status, overdue_release: b.status === 'IN_USE' && new Date(b.end_at).getTime() < now };
}

bookingRoutes.get('/', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'booking.read');
  const q = z.object({ siteId: uuid.optional(), from: iso.optional(), to: iso.optional(), status: z.string().max(20).optional() }).parse(c.req.query());
  const sites = q.siteId ? (ctx.siteIds.includes(q.siteId) ? [q.siteId] : []) : ctx.siteIds;
  const rows = await c.get('db').query<any>(
    `SELECT b.*, r.code AS resource_code, r.name AS resource_name, r.type AS resource_type, r.capacity_value, r.capacity_unit, cl.legal_name AS client_name, s.name AS site_name, u.name AS responsible_name
       FROM bookings b JOIN resources r ON r.id=b.resource_id JOIN clients cl ON cl.id=b.client_id JOIN sites s ON s.id=b.site_id LEFT JOIN users u ON u.id=b.responsible_user_id
      WHERE b.tenant_id=$1 AND b.site_id = ANY($2::uuid[]) AND ($3::timestamptz IS NULL OR b.end_at > $3) AND ($4::timestamptz IS NULL OR b.start_at < $4)
        AND ($5='' OR ($5='ACTIVE' AND b.status IN ('REQUESTED','HOLD','CONFIRMED','IN_USE')) OR b.status=$5)
      ORDER BY b.start_at LIMIT 500`,
    [ctx.tenant.id, sites, q.from ?? null, q.to ?? null, q.status ?? '']);
  return c.json({ items: rows.map(effective) });
});

bookingRoutes.get('/resources', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'booking.read');
  const siteId = c.req.query('siteId');
  const sites = siteId ? (ctx.siteIds.includes(siteId) ? [siteId] : []) : ctx.siteIds;
  const rows = await c.get('db').query(
    `SELECT r.id, r.site_id, r.code, r.name, r.type, r.capacity_value, r.capacity_unit, s.name AS site_name
       FROM resources r JOIN sites s ON s.id=r.site_id
      WHERE r.tenant_id=$1 AND r.site_id = ANY($2::uuid[]) AND r.is_active AND s.is_active AND r.type <> 'CUSTOMS_ZONE'
        AND (('PLACES' = ANY(s.modules) AND r.type IN ('PLACE','OPEN_YARD','COVERED_WAREHOUSE','HANDLING_SLOT')) OR ('RAIL' = ANY(s.modules) AND r.type='TRACK'))
      ORDER BY s.name, r.type, r.sort_order, r.code`,
    [ctx.tenant.id, sites]);
  return c.json({ items: rows, exclusiveTypes: EXCLUSIVE_TYPES });
});

/**
 * Склады: простой список — свободен или занят, кем, до когда, и оплачено ли (решение владельца 19.12.2026).
 * Занятость — по подтверждённой или используемой брони на сейчас. Оплата — только при праве finance.read.
 */
bookingRoutes.get('/warehouses', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'booking.read');
  const db = c.get('db');
  const rows = await db.query<any>(
    `SELECT r.id, r.code, r.name, r.type, r.capacity_value, r.capacity_unit, s.name AS site_name,
            cur.id AS booking_id, cur.status AS booking_status, cur.start_at, cur.end_at, cur.client_id, cl.legal_name AS client_name,
            nxt.start_at AS next_start_at, ncl.legal_name AS next_client_name
       FROM resources r JOIN sites s ON s.id=r.site_id
       LEFT JOIN LATERAL (SELECT b.* FROM bookings b WHERE b.resource_id=r.id AND b.status IN ('CONFIRMED','IN_USE') AND b.start_at <= now() AND (b.end_at > now() OR b.status='IN_USE')
                           ORDER BY (b.status='IN_USE') DESC, b.start_at DESC LIMIT 1) cur ON true
       LEFT JOIN clients cl ON cl.id=cur.client_id
       LEFT JOIN LATERAL (SELECT b.* FROM bookings b WHERE b.resource_id=r.id AND b.status IN ('HOLD','CONFIRMED') AND b.start_at > now() ORDER BY b.start_at LIMIT 1) nxt ON true
       LEFT JOIN clients ncl ON ncl.id=nxt.client_id
      WHERE r.tenant_id=$1 AND r.site_id = ANY($2::uuid[]) AND r.is_active AND s.is_active AND 'PLACES' = ANY(s.modules)
        AND r.type IN ('PLACE','COVERED_WAREHOUSE','OPEN_YARD')
      ORDER BY s.name, r.sort_order, r.code`, [ctx.tenant.id, ctx.siteIds]);
  let pay: Map<string, any> | null = null;
  if (ctx.perms.has('finance.read')) {
    const debts = await debtRows(db, ctx.tenant.id, await tenantToday(db, ctx.tenant.id));
    const last = await db.query<any>(`SELECT client_id, to_char(max(received_on),'YYYY-MM-DD') AS d FROM fin_payments WHERE tenant_id=$1 AND status='CONFIRMED' GROUP BY client_id`, [ctx.tenant.id]);
    pay = new Map(debts.map((d: any) => [d.client_id, { balance: d.balance, overdue: d.overdue, uninvoiced: d.uninvoiced }]));
    for (const l of last) pay.set(l.client_id, { ...(pay.get(l.client_id) ?? { balance: '0', overdue: '0', uninvoiced: '0' }), lastPaidOn: l.d });
  }
  return c.json({
    canSeePayments: !!pay,
    items: rows.map((r) => {
      const p = r.client_id && pay ? pay.get(r.client_id) ?? { balance: '0', overdue: '0', uninvoiced: '0', none: true } : null;
      return {
        id: r.id, code: r.code, name: r.name, type: r.type, site: r.site_name, capacity: r.capacity_value, unit: r.capacity_unit,
        busy: !!r.booking_id, bookingId: r.booking_id, client: r.client_name, clientId: r.client_id, from: r.start_at, to: r.end_at,
        overdueRelease: r.booking_status === 'IN_USE' && r.end_at && new Date(r.end_at).getTime() < Date.now(),
        next: r.next_start_at ? { at: r.next_start_at, client: r.next_client_name } : null,
        payment: p && { ...p, status: p.none ? 'NONE' : BigInt(p.overdue) > 0n ? 'OVERDUE' : BigInt(p.balance) > 0n ? 'DEBT' : BigInt(p.uninvoiced) > 0n ? 'UNBILLED' : 'PAID' },
      };
    }),
  });
});

const createSchema = z.object({
  resourceId: uuid, clientId: uuid, startAt: iso, endAt: iso, quantity: z.number().positive().max(1e9).optional().nullable(),
  status: z.enum(['REQUESTED', 'HOLD', 'CONFIRMED']).default('REQUESTED'), holdUntil: iso.optional().nullable(),
  service: opt(200), expectedTransport: opt(300), contact: opt(200), responsibleUserId: uuid.optional().nullable(), note: opt(1000),
});

bookingRoutes.post('/', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'booking.create');
  const b = createSchema.parse(await c.req.json());
  if (b.status === 'CONFIRMED') requirePerm(ctx, 'booking.confirm');
  if (Date.parse(b.endAt) <= Date.parse(b.startAt)) throw bad('VALIDATION', 'Окончание должно быть позже начала', [{ path: 'endAt', message: 'Позже начала' }]);
  if (b.status === 'HOLD' && !b.holdUntil) throw bad('VALIDATION', 'Укажите, до какого момента держится предварительный резерв', [{ path: 'holdUntil', message: 'Нужен срок' }]);
  const db = c.get('db');
  const res = await db.tx(async (q) => {
    const r = await q.one<any>('SELECT site_id FROM resources WHERE tenant_id=$1 AND id=$2', [ctx.tenant.id, b.resourceId]);
    if (!r) throw notFound('Ресурс не найден');
    requireSite(ctx, r.site_id);
    if (!(await q.one('SELECT 1 FROM clients WHERE tenant_id=$1 AND id=$2', [ctx.tenant.id, b.clientId]))) throw bad('VALIDATION', 'Клиент не найден');
    if (b.status !== 'REQUESTED') await assertCapacity(q, ctx.tenant.id, b.resourceId, b.startAt, b.endAt, b.quantity ?? null);
    const row = await q.one<any>(
      `INSERT INTO bookings (tenant_id, site_id, resource_id, client_id, start_at, end_at, quantity, status, hold_until, service, expected_transport, contact, responsible_user_id, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [ctx.tenant.id, r.site_id, b.resourceId, b.clientId, b.startAt, b.endAt, b.quantity ?? null, b.status, b.status === 'HOLD' ? b.holdUntil : null,
        b.service, b.expectedTransport, b.contact, b.responsibleUserId ?? null, b.note, ctx.userId]);
    await audit(q, { tenantId: ctx.tenant.id, actor: ctx.userId, action: 'booking.created', entityType: 'booking', entityId: row.id, changes: b, reqId: c.get('reqId') });
    return row;
  });
  return c.json(res, 201);
});

const TRANSITIONS: Record<string, { from: string[]; to: string; perm: 'booking.create' | 'booking.confirm' }> = {
  hold: { from: ['REQUESTED'], to: 'HOLD', perm: 'booking.create' },
  confirm: { from: ['REQUESTED', 'HOLD'], to: 'CONFIRMED', perm: 'booking.confirm' },
  start: { from: ['CONFIRMED'], to: 'IN_USE', perm: 'booking.confirm' },
  complete: { from: ['IN_USE'], to: 'COMPLETED', perm: 'booking.confirm' },
  cancel: { from: ['REQUESTED', 'HOLD', 'CONFIRMED'], to: 'CANCELLED', perm: 'booking.create' },
  extend: { from: ['HOLD', 'CONFIRMED', 'IN_USE'], to: '', perm: 'booking.confirm' },
};

bookingRoutes.post('/:id/:cmd', async (c) => {
  const ctx = ctxOf(c);
  const cmd = c.req.param('cmd');
  const t = TRANSITIONS[cmd];
  if (!t) throw notFound();
  requirePerm(ctx, t.perm);
  const id = uuid.parse(c.req.param('id'));
  const body = z.object({ reason: opt(500), holdUntil: iso.optional(), endAt: iso.optional(), version: z.number().int().optional() }).parse(await c.req.json().catch(() => ({})));
  await c.get('db').tx(async (q) => {
    const b = await q.one<any>('SELECT * FROM bookings WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [ctx.tenant.id, id]);
    if (!b) throw notFound();
    requireSite(ctx, b.site_id);
    if (body.version != null && body.version !== b.version) throw conflict('STALE_VERSION', 'Бронь уже изменил другой сотрудник. Обновите страницу.');
    const expired = b.status === 'HOLD' && b.hold_until && new Date(b.hold_until).getTime() < Date.now();
    if (!t.from.includes(b.status) || (expired && cmd !== 'cancel')) throw bad('INVALID_TRANSITION', expired ? 'Срок предварительного резерва истёк' : 'Действие недоступно в текущем статусе');
    const startIso = new Date(b.start_at).toISOString();
    let endIso = new Date(b.end_at).toISOString();
    if (cmd === 'hold') {
      if (!body.holdUntil) throw bad('VALIDATION', 'Укажите срок резерва');
      await assertCapacity(q, ctx.tenant.id, b.resource_id, startIso, endIso, b.quantity == null ? null : Number(b.quantity), id);
    }
    if (cmd === 'confirm') await assertCapacity(q, ctx.tenant.id, b.resource_id, startIso, endIso, b.quantity == null ? null : Number(b.quantity), id);
    if (cmd === 'extend') {
      if (!body.endAt || Date.parse(body.endAt) <= Date.parse(startIso)) throw bad('VALIDATION', 'Новое окончание должно быть позже начала');
      endIso = body.endAt;
      await assertCapacity(q, ctx.tenant.id, b.resource_id, startIso, endIso, b.quantity == null ? null : Number(b.quantity), id);
    }
    if (cmd === 'cancel' && !body.reason) throw bad('VALIDATION', 'Укажите причину отмены', [{ path: 'reason', message: 'Нужна причина' }]);
    await q.query(
      `UPDATE bookings SET status=$3, hold_until=CASE WHEN $3='HOLD' THEN $4::timestamptz ELSE hold_until END, end_at=$5,
              actual_start_at=CASE WHEN $3='IN_USE' THEN now() ELSE actual_start_at END, actual_end_at=CASE WHEN $3='COMPLETED' THEN now() ELSE actual_end_at END,
              status_reason=coalesce($6, status_reason), updated_at=now(), version=version+1 WHERE id=$1 AND tenant_id=$2`,
      [id, ctx.tenant.id, t.to || b.status, body.holdUntil ?? null, endIso, body.reason]);
    await audit(q, { tenantId: ctx.tenant.id, actor: ctx.userId, action: `booking.${cmd}`, entityType: 'booking', entityId: id, changes: { from: b.status, to: t.to || b.status, endAt: body.endAt }, reason: body.reason ?? undefined, reqId: c.get('reqId') });
  });
  return c.json({ ok: true });
});
