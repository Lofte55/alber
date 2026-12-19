import { Hono } from 'hono';
import { z } from 'zod';
import type { Env, C } from '../app.ts';
import type { Q } from '../db.ts';
import { AppError, bad, conflict, forbidden, notFound } from '../lib.ts';
import { audit, requirePerm, requireSite, nextNumber, type MemberCtx } from '../services.ts';

/**
 * Этап B — железнодорожный тупик (Регламент §3). Система фиксирует факты и их источник;
 * управление движением и подтверждения станции остаются у уполномоченных лиц.
 */
export const railRoutes = new Hono<Env>();

const uuid = z.string().uuid();
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Дата в формате ГГГГ-ММ-ДД');
const timeStr = z.string().regex(/^\d{2}:\d{2}$/, 'Время ЧЧ:ММ').optional().nullable().or(z.literal('')).transform((v) => v || null);
const opt = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const SOURCES = ['MANUAL', 'STATION', 'REQUEST'] as const;

const ctxOf = (c: C) => c.get('ctx');
const log = (c: C, q: Q, e: Omit<Parameters<typeof audit>[1], 'tenantId' | 'actor'>) =>
  audit(q, { tenantId: ctxOf(c).tenant.id, actor: ctxOf(c).userId, reqId: c.get('reqId'), ip: c.get('ip'), ...e });

export async function tenantToday(q: Q, tenantId: string): Promise<string> {
  const r = await q.one<{ d: string }>(`SELECT to_char((now() AT TIME ZONE timezone)::date, 'YYYY-MM-DD') AS d FROM tenants WHERE id=$1`, [tenantId]);
  return r!.d;
}
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

// ── Номер вагона: строка, ведущие нули сохраняются. 8 цифр + контрольная цифра (колея 1520). ──
export function normWagon(raw: string) {
  return raw.replace(/[\s.-]/g, '').toUpperCase();
}
export function wagonNumberIssue(n: string): string | null {
  if (!/^\d{8}$/.test(n)) return 'Номер не из 8 цифр';
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    const p = Number(n[i]) * (i % 2 === 0 ? 2 : 1);
    sum += p > 9 ? p - 9 : p;
  }
  return (10 - (sum % 10)) % 10 === Number(n[7]) ? null : 'Не сходится контрольная цифра';
}

async function railSite(c: C, q: Q, siteId: string) {
  const ctx = ctxOf(c);
  requireSite(ctx, siteId);
  const s = await q.one<any>('SELECT id, name, modules, station FROM sites WHERE tenant_id=$1 AND id=$2', [ctx.tenant.id, siteId]);
  if (!s) throw notFound('Объект не найден');
  if (!s.modules.includes('RAIL')) throw bad('MODULE_DISABLED', 'На объекте не подключён модуль тупика');
  return s;
}
function sitesFilter(c: C, siteId?: string) {
  const ctx = ctxOf(c);
  if (siteId) return ctx.siteIds.includes(siteId) ? [siteId] : [];
  return ctx.siteIds;
}
async function trackOf(q: Q, ctx: MemberCtx, siteId: string, trackId: string) {
  const t = await q.one<any>(`SELECT id FROM resources WHERE tenant_id=$1 AND site_id=$2 AND id=$3 AND type='TRACK' AND is_active`, [ctx.tenant.id, siteId, trackId]);
  if (!t) throw bad('VALIDATION', 'Путь не найден на этом объекте');
}
async function clientOf(q: Q, ctx: MemberCtx, clientId: string) {
  if (!(await q.one('SELECT 1 FROM clients WHERE tenant_id=$1 AND id=$2', [ctx.tenant.id, clientId]))) throw bad('VALIDATION', 'Клиент не найден');
}

/** Действующее соглашение клиента на объекте на дату (ТЗ RAIL-01, QA-11). */
export async function activeAgreement(q: Q, tenantId: string, clientId: string, siteId: string, on: string) {
  return q.one<any>(
    `SELECT id, number, stay_limit_days FROM rail_agreements
      WHERE tenant_id=$1 AND client_id=$2 AND site_id=$3 AND status='ACTIVE' AND valid_from <= $4::date AND valid_to >= $4::date
      ORDER BY valid_to DESC LIMIT 1`,
    [tenantId, clientId, siteId, on],
  );
}

// ═══════════ RAIL-01. Трёхсторонние соглашения ═══════════
const canAgreements = (ctx: MemberCtx) => requirePerm(ctx, 'rail.confirm_event', 'contract.manage');

railRoutes.get('/agreements', async (c) => {
  requirePerm(ctxOf(c), 'rail.observe', 'contract.manage');
  const db = c.get('db');
  const today = await tenantToday(db, ctxOf(c).tenant.id);
  const rows = await db.query<any>(
    `SELECT a.*, to_char(a.valid_from,'YYYY-MM-DD') AS valid_from, to_char(a.valid_to,'YYYY-MM-DD') AS valid_to,
            c.legal_name AS client_name, s.name AS site_name, l.name AS legal_entity_name
       FROM rail_agreements a JOIN clients c ON c.id=a.client_id JOIN sites s ON s.id=a.site_id LEFT JOIN legal_entities l ON l.id=a.legal_entity_id
      WHERE a.tenant_id=$1 AND a.site_id = ANY($2::uuid[]) ORDER BY a.valid_to DESC, c.legal_name`,
    [ctxOf(c).tenant.id, sitesFilter(c, c.req.query('siteId'))],
  );
  return c.json({
    today,
    items: rows.map((a) => ({
      ...a,
      effective_status: a.status === 'ACTIVE' && a.valid_to < today ? 'EXPIRED' : a.status,
      days_left: a.status === 'ACTIVE' ? daysBetween(today, a.valid_to) : null,
    })),
  });
});

const agreementSchema = z.object({
  siteId: uuid, clientId: uuid, legalEntityId: uuid.optional().nullable(), number: z.string().trim().min(1).max(60), station: z.string().trim().min(2).max(120),
  validFrom: dateStr, validTo: dateStr, stayLimitDays: z.number().int().min(0).max(3650).optional().nullable(), originalLocation: opt(300), note: opt(2000),
});
async function checkAgreementRefs(c: C, q: Q, b: z.infer<typeof agreementSchema>) {
  await railSite(c, q, b.siteId);
  await clientOf(q, ctxOf(c), b.clientId);
  if (b.legalEntityId && !(await q.one('SELECT 1 FROM legal_entities WHERE tenant_id=$1 AND id=$2', [ctxOf(c).tenant.id, b.legalEntityId]))) throw bad('VALIDATION', 'Юрлицо не найдено');
  if (b.validTo < b.validFrom) throw bad('VALIDATION', 'Дата окончания раньше даты начала', [{ path: 'validTo', message: 'Раньше начала' }]);
}
railRoutes.post('/agreements', async (c) => {
  canAgreements(ctxOf(c));
  const b = agreementSchema.parse(await c.req.json());
  const db = c.get('db');
  await checkAgreementRefs(c, db, b);
  const row = await db.tx(async (q) => {
    const r = await q.one<any>(
      `INSERT INTO rail_agreements (tenant_id, site_id, client_id, legal_entity_id, number, station, valid_from, valid_to, stay_limit_days, original_location, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [ctxOf(c).tenant.id, b.siteId, b.clientId, b.legalEntityId ?? null, b.number, b.station, b.validFrom, b.validTo, b.stayLimitDays ?? null, b.originalLocation, b.note, ctxOf(c).userId],
    );
    await log(c, q, { action: 'rail_agreement.created', entityType: 'rail_agreement', entityId: r.id, changes: b });
    return r;
  });
  return c.json(row, 201);
});
railRoutes.put('/agreements/:id', async (c) => {
  canAgreements(ctxOf(c));
  const id = uuid.parse(c.req.param('id'));
  const b = agreementSchema.extend({ version: z.number().int() }).parse(await c.req.json());
  const db = c.get('db');
  await checkAgreementRefs(c, db, b);
  const r = await db.tx(async (q) => {
    const cur = await q.one<any>('SELECT status FROM rail_agreements WHERE tenant_id=$1 AND id=$2', [ctxOf(c).tenant.id, id]);
    if (!cur) throw notFound();
    if (cur.status === 'TERMINATED') throw bad('AGREEMENT_CLOSED', 'Расторгнутое соглашение не редактируется');
    const row = await q.one(
      `UPDATE rail_agreements SET site_id=$3, client_id=$4, legal_entity_id=$5, number=$6, station=$7, valid_from=$8, valid_to=$9, stay_limit_days=$10,
              original_location=$11, note=$12, updated_at=now(), version=version+1 WHERE tenant_id=$1 AND id=$2 AND version=$13 RETURNING id`,
      [ctxOf(c).tenant.id, id, b.siteId, b.clientId, b.legalEntityId ?? null, b.number, b.station, b.validFrom, b.validTo, b.stayLimitDays ?? null, b.originalLocation, b.note, b.version],
    );
    if (!row) throw conflict('STALE_VERSION', 'Запись уже изменил другой сотрудник. Обновите страницу.');
    await log(c, q, { action: 'rail_agreement.updated', entityType: 'rail_agreement', entityId: id, changes: b });
    return row;
  });
  return c.json(r);
});

/** Подпись каждой стороны фиксируется отдельно; статус следует из фактов, а не из выпадающего списка. */
railRoutes.post('/agreements/:id/:cmd', async (c) => {
  canAgreements(ctxOf(c));
  const id = uuid.parse(c.req.param('id'));
  const cmd = c.req.param('cmd');
  const body: any = await c.req.json().catch(() => ({}));
  const db = c.get('db');
  await db.tx(async (q) => {
    const a = await q.one<any>('SELECT * FROM rail_agreements WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [ctxOf(c).tenant.id, id]);
    if (!a) throw notFound();
    requireSite(ctxOf(c), a.site_id);
    if (a.status === 'TERMINATED') throw bad('AGREEMENT_CLOSED', 'Соглашение расторгнуто');
    if (cmd === 'send') {
      if (a.status !== 'DRAFT') throw bad('INVALID_TRANSITION', 'Отправить можно только черновик');
      await q.query(`UPDATE rail_agreements SET status='AWAITING_CLIENT', updated_at=now(), version=version+1 WHERE id=$1`, [id]);
    } else if (cmd === 'sign') {
      const b = z.object({ party: z.enum(['PROVIDER', 'CLIENT', 'STATION']), on: dateStr }).parse(body);
      const col = { PROVIDER: 'signed_provider_on', CLIENT: 'signed_client_on', STATION: 'signed_station_on' }[b.party];
      const next = { ...a, [col]: b.on };
      const all = next.signed_provider_on && next.signed_client_on && next.signed_station_on;
      const status = a.status === 'ACTIVE' ? 'ACTIVE' : all ? 'SIGNED_PENDING_CHECK' : next.signed_client_on ? 'AWAITING_STATION' : 'AWAITING_CLIENT';
      await q.query(`UPDATE rail_agreements SET ${col}=$2, status=$3, updated_at=now(), version=version+1 WHERE id=$1`, [id, b.on, status]);
    } else if (cmd === 'activate') {
      if (!(a.signed_provider_on && a.signed_client_on && a.signed_station_on)) throw bad('SIGNATURES_REQUIRED', 'Нужны отметки подписи всех трёх сторон');
      await q.query(`UPDATE rail_agreements SET status='ACTIVE', updated_at=now(), version=version+1 WHERE id=$1`, [id]);
    } else if (cmd === 'handover') {
      const b = z.object({ on: dateStr, originalLocation: opt(300) }).parse(body);
      await q.query(`UPDATE rail_agreements SET handed_to_dispatcher_on=$2, original_location=coalesce($3, original_location), updated_at=now(), version=version+1 WHERE id=$1`, [id, b.on, b.originalLocation]);
    } else if (cmd === 'terminate') {
      const b = z.object({ reason: z.string().trim().min(3, 'Укажите причину').max(500) }).parse(body);
      await q.query(`UPDATE rail_agreements SET status='TERMINATED', terminated_reason=$2, updated_at=now(), version=version+1 WHERE id=$1`, [id, b.reason]);
    } else throw notFound();
    await log(c, q, { action: `rail_agreement.${cmd}`, entityType: 'rail_agreement', entityId: id, changes: body });
  });
  return c.json({ ok: true });
});

// ═══════════ RAIL-02. Заявки на подачу/уборку ═══════════
const REQ_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['RECEIVED', 'CANCELLED'],
  RECEIVED: ['CHECKING', 'REJECTED', 'CANCELLED'],
  CHECKING: ['COORDINATED', 'REJECTED', 'CANCELLED'],
  COORDINATED: ['PARTIALLY_EXECUTED', 'EXECUTED', 'CANCELLED'],
  PARTIALLY_EXECUTED: ['EXECUTED', 'CANCELLED'],
  EXECUTED: [], CANCELLED: [], REJECTED: [],
};

railRoutes.get('/requests', async (c) => {
  requirePerm(ctxOf(c), 'rail.observe');
  const status = c.req.query('status') ?? '';
  const rows = await c.get('db').query<any>(
    `SELECT r.*, to_char(r.desired_on,'YYYY-MM-DD') AS desired_on, to_char(r.agreed_on,'YYYY-MM-DD') AS agreed_on,
            c.legal_name AS client_name, s.name AS site_name, a.number AS agreement_number, u.name AS responsible_name,
            (SELECT count(*)::int FROM wagon_visits v WHERE v.request_id=r.id AND v.status IN ('ON_SITE','REMOVED')) AS done_count
       FROM rail_requests r JOIN clients c ON c.id=r.client_id JOIN sites s ON s.id=r.site_id
       LEFT JOIN rail_agreements a ON a.id=r.agreement_id LEFT JOIN users u ON u.id=r.responsible_user_id
      WHERE r.tenant_id=$1 AND r.site_id = ANY($2::uuid[])
        AND ($3='' OR ($3='OPEN' AND r.status IN ('DRAFT','RECEIVED','CHECKING','COORDINATED','PARTIALLY_EXECUTED')) OR r.status=$3)
      ORDER BY r.created_at DESC LIMIT 200`,
    [ctxOf(c).tenant.id, sitesFilter(c, c.req.query('siteId')), status],
  );
  return c.json({ items: rows });
});

railRoutes.get('/requests/:id', async (c) => {
  requirePerm(ctxOf(c), 'rail.observe');
  const db = c.get('db');
  const id = uuid.parse(c.req.param('id'));
  const r = await db.one<any>(
    `SELECT r.*, to_char(r.desired_on,'YYYY-MM-DD') AS desired_on, to_char(r.agreed_on,'YYYY-MM-DD') AS agreed_on, c.legal_name AS client_name, a.number AS agreement_number
       FROM rail_requests r JOIN clients c ON c.id=r.client_id LEFT JOIN rail_agreements a ON a.id=r.agreement_id WHERE r.tenant_id=$1 AND r.id=$2`,
    [ctxOf(c).tenant.id, id]);
  if (!r) throw notFound();
  requireSite(ctxOf(c), r.site_id);
  const visits = await db.query(`SELECT v.id, w.number, v.status, to_char(v.supplied_on,'YYYY-MM-DD') AS supplied_on, to_char(v.removed_on,'YYYY-MM-DD') AS removed_on
                                   FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id WHERE v.request_id=$1 ORDER BY w.number`, [id]);
  const history = await db.query(`SELECT a.action, a.changes, a.reason, a.created_at, u.name AS actor FROM audit_events a LEFT JOIN users u ON u.id=a.actor_user_id
                                   WHERE a.tenant_id=$1 AND a.entity_type='rail_request' AND a.entity_id=$2 ORDER BY a.created_at`, [ctxOf(c).tenant.id, id]);
  return c.json({ ...r, visits, history });
});

railRoutes.post('/requests', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'rail.reconcile', 'rail.confirm_event');
  const b = z.object({
    siteId: uuid, type: z.enum(['SUPPLY', 'REMOVAL']), clientId: uuid, station: opt(120), expectedCount: z.number().int().min(1).max(500).optional().nullable(),
    wagonNumbers: z.array(z.string().max(20)).max(500).default([]), desiredOn: dateStr.optional().nullable().or(z.literal('')).transform((v) => v || null),
    source: z.enum(['GUARD', 'STAFF', 'STATION', 'CLIENT']), responsibleUserId: uuid.optional().nullable(), note: opt(2000),
  }).parse(await c.req.json());
  const db = c.get('db');
  const site = await railSite(c, db, b.siteId);
  await clientOf(db, ctx, b.clientId);
  const numbers = [...new Set(b.wagonNumbers.map(normWagon).filter(Boolean))];
  if (!numbers.length && !b.expectedCount) throw bad('VALIDATION', 'Укажите номера вагонов или ожидаемое количество', [{ path: 'expectedCount', message: 'Нужно количество или номера' }]);
  const res = await db.tx(async (q) => {
    const number = await nextNumber(q, ctx.tenant.id, 'rail_requests', 'З');
    const agreement = b.type === 'SUPPLY' ? await activeAgreement(q, ctx.tenant.id, b.clientId, b.siteId, b.desiredOn ?? (await tenantToday(q, ctx.tenant.id))) : null;
    const r = await q.one<any>(
      `INSERT INTO rail_requests (tenant_id, site_id, number, type, client_id, agreement_id, station, expected_count, wagon_numbers, desired_on, source, responsible_user_id, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id, number`,
      [ctx.tenant.id, b.siteId, number, b.type, b.clientId, agreement?.id ?? null, b.station ?? site.station, b.expectedCount ?? (numbers.length || null),
        numbers, b.desiredOn, b.source, b.responsibleUserId ?? null, b.note, ctx.userId],
    );
    await log(c, q, { action: 'rail_request.created', entityType: 'rail_request', entityId: r.id, changes: { ...b, wagonNumbers: numbers } });
    return { ...r, agreementFound: b.type === 'REMOVAL' || !!agreement };
  });
  return c.json(res, 201);
});

railRoutes.post('/requests/:id/transition', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'rail.reconcile', 'rail.confirm_event');
  const id = uuid.parse(c.req.param('id'));
  const b = z.object({
    to: z.enum(['RECEIVED', 'CHECKING', 'COORDINATED', 'PARTIALLY_EXECUTED', 'EXECUTED', 'CANCELLED', 'REJECTED']),
    agreedOn: dateStr.optional(), stationConfirmation: opt(500), reason: opt(500),
  }).parse(await c.req.json());
  await c.get('db').tx(async (q) => {
    const r = await q.one<any>('SELECT * FROM rail_requests WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [ctx.tenant.id, id]);
    if (!r) throw notFound();
    requireSite(ctx, r.site_id);
    if (!REQ_TRANSITIONS[r.status].includes(b.to)) throw bad('INVALID_TRANSITION', 'Такой переход для заявки недоступен');
    if (['CANCELLED', 'REJECTED'].includes(b.to) && !b.reason) throw bad('VALIDATION', 'Укажите причину', [{ path: 'reason', message: 'Укажите причину' }]);
    let agreementId = r.agreement_id;
    if (b.to === 'COORDINATED') {
      // Согласование подтверждается фактическими сведениями станции, а не нажатием кнопки.
      if (!b.agreedOn || !b.stationConfirmation) throw bad('VALIDATION', 'Укажите согласованную дату и кто/как подтвердил на станции',
        [...(!b.agreedOn ? [{ path: 'agreedOn', message: 'Нужна дата' }] : []), ...(!b.stationConfirmation ? [{ path: 'stationConfirmation', message: 'Нужен источник подтверждения' }] : [])]);
      if (r.type === 'SUPPLY') {
        const a = await activeAgreement(q, ctx.tenant.id, r.client_id, r.site_id, b.agreedOn);
        if (!a) throw new AppError(409, 'AGREEMENT_REQUIRED', 'Нет действующего трёхстороннего соглашения с клиентом на эту дату — заявку подачи согласовать нельзя');
        agreementId = a.id;
      }
    }
    await q.query(
      `UPDATE rail_requests SET status=$3, agreed_on=coalesce($4, agreed_on), station_confirmation=coalesce($5, station_confirmation), status_reason=coalesce($6, status_reason),
              agreement_id=$7, updated_at=now(), version=version+1 WHERE tenant_id=$1 AND id=$2`,
      [ctx.tenant.id, id, b.to, b.agreedOn ?? null, b.stationConfirmation, b.reason, agreementId],
    );
    await log(c, q, { action: `rail_request.${b.to.toLowerCase()}`, entityType: 'rail_request', entityId: id, changes: { from: r.status, to: b.to, agreedOn: b.agreedOn, stationConfirmation: b.stationConfirmation }, reason: b.reason ?? undefined });
  });
  return c.json({ ok: true });
});

// ═══════════ RAIL-03. Вагоны и визиты ═══════════
const VISIT_COLS = `v.id, v.site_id, v.status, v.track_id, v.client_id, v.request_id, v.agreement_id, v.removal_requested, v.disputed, v.incident, v.number_issue, v.note, v.version,
  to_char(v.planned_supply_on,'YYYY-MM-DD') AS planned_supply_on, to_char(v.supplied_on,'YYYY-MM-DD') AS supplied_on, to_char(v.supplied_time,'HH24:MI') AS supplied_time, v.supplied_precision,
  to_char(v.removed_on,'YYYY-MM-DD') AS removed_on, to_char(v.removed_time,'HH24:MI') AS removed_time, v.removed_precision, v.created_at,
  w.number, w.wagon_type, w.id AS wagon_id, t.code AS track_code, t.name AS track_name, c.legal_name AS client_name, s.name AS site_name,
  r.number AS request_number, a.number AS agreement_number, a.stay_limit_days`;
const VISIT_FROM = `FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id JOIN sites s ON s.id=v.site_id LEFT JOIN resources t ON t.id=v.track_id
  LEFT JOIN clients c ON c.id=v.client_id LEFT JOIN rail_requests r ON r.id=v.request_id LEFT JOIN rail_agreements a ON a.id=v.agreement_id`;

function decorateVisit(v: any, today: string) {
  const end = v.status === 'REMOVED' ? v.removed_on : today;
  const days = v.supplied_on && end ? daysBetween(v.supplied_on, end) + 1 : null;
  return { ...v, days_on_site: days, overdue: v.status === 'ON_SITE' && v.stay_limit_days != null && days != null && days > v.stay_limit_days };
}

railRoutes.get('/visits', async (c) => {
  requirePerm(ctxOf(c), 'rail.observe');
  const db = c.get('db');
  const today = await tenantToday(db, ctxOf(c).tenant.id);
  const status = c.req.query('status') ?? 'ACTIVE';
  const qstr = normWagon(c.req.query('q') ?? '');
  const trackId = c.req.query('trackId') ?? '';
  const rows = await db.query<any>(
    `SELECT ${VISIT_COLS} ${VISIT_FROM}
      WHERE v.tenant_id=$1 AND v.site_id = ANY($2::uuid[])
        AND ($3='ALL' OR ($3='ACTIVE' AND v.status IN ('EXPECTED','ON_SITE')) OR v.status=$3)
        AND ($4='' OR w.number LIKE '%'||$4||'%') AND ($5='' OR v.track_id::text=$5)
      ORDER BY (v.status='ON_SITE') DESC, t.sort_order NULLS LAST, t.code, w.number LIMIT 500`,
    [ctxOf(c).tenant.id, sitesFilter(c, c.req.query('siteId')), status, qstr, trackId],
  );
  return c.json({ today, items: rows.map((v) => decorateVisit(v, today)) });
});

railRoutes.get('/visits/:id', async (c) => {
  requirePerm(ctxOf(c), 'rail.observe');
  const db = c.get('db');
  const id = uuid.parse(c.req.param('id'));
  const v = await db.one<any>(`SELECT ${VISIT_COLS} ${VISIT_FROM} WHERE v.tenant_id=$1 AND v.id=$2`, [ctxOf(c).tenant.id, id]);
  if (!v) throw notFound();
  requireSite(ctxOf(c), v.site_id);
  const today = await tenantToday(db, ctxOf(c).tenant.id);
  const events = await db.query(
    `SELECT e.id, e.type, to_char(e.occurred_on,'YYYY-MM-DD') AS occurred_on, to_char(e.occurred_time,'HH24:MI') AS occurred_time, e.precision, e.source, e.note, e.created_at,
            ft.code AS from_track, tt.code AS to_track, u.name AS actor
       FROM rail_events e LEFT JOIN resources ft ON ft.id=e.from_track_id LEFT JOIN resources tt ON tt.id=e.to_track_id LEFT JOIN users u ON u.id=e.created_by
      WHERE e.visit_id=$1 ORDER BY e.occurred_on, e.created_at`, [id]);
  const weighings = await db.query(`SELECT * FROM rail_weighings WHERE visit_id=$1 ORDER BY rail_weighings.weighed_on DESC, created_at DESC`, [id]);
  const previous = await db.query(
    `SELECT v2.id, v2.status, to_char(v2.supplied_on,'YYYY-MM-DD') AS supplied_on, to_char(v2.removed_on,'YYYY-MM-DD') AS removed_on
       FROM wagon_visits v2 WHERE v2.wagon_id=$1 AND v2.id<>$2 ORDER BY v2.created_at DESC LIMIT 20`, [v.wagon_id, id]);
  return c.json({ ...decorateVisit(v, today), events, weighings, previous });
});

const factSchema = { on: dateStr, time: timeStr, source: z.enum(SOURCES).default('MANUAL'), note: opt(500) };

railRoutes.post('/visits', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'rail.reconcile', 'rail.confirm_event');
  const b = z.object({
    siteId: uuid, number: z.string().trim().min(1).max(20), wagonType: opt(40), status: z.enum(['EXPECTED', 'ON_SITE']), trackId: uuid.optional().nullable(),
    clientId: uuid.optional().nullable(), requestId: uuid.optional().nullable(), plannedOn: dateStr.optional().nullable(), numberIssue: opt(300), ...factSchema,
  }).parse(await c.req.json());
  const db = c.get('db');
  await railSite(c, db, b.siteId);
  const number = normWagon(b.number);
  const issue = wagonNumberIssue(number);
  if (issue && !b.numberIssue) throw bad('WAGON_NUMBER', `${issue}. Проверьте номер или зарегистрируйте как исключение с пояснением.`, [{ path: 'number', message: issue }]);
  if (b.trackId) await trackOf(db, ctx, b.siteId, b.trackId);
  if (b.status === 'ON_SITE' && !b.trackId) throw bad('VALIDATION', 'Укажите путь', [{ path: 'trackId', message: 'Укажите путь' }]);
  if (b.clientId) await clientOf(db, ctx, b.clientId);
  if (b.requestId && !(await db.one('SELECT 1 FROM rail_requests WHERE tenant_id=$1 AND id=$2 AND site_id=$3', [ctx.tenant.id, b.requestId, b.siteId]))) throw bad('VALIDATION', 'Заявка не найдена');
  const res = await db.tx(async (q) => {
    const wagon = await q.one<any>(
      `INSERT INTO wagons (tenant_id, number, wagon_type) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, number) DO UPDATE SET wagon_type=coalesce(EXCLUDED.wagon_type, wagons.wagon_type) RETURNING id`,
      [ctx.tenant.id, number, b.wagonType],
    );
    // Фактический вагон регистрируется всегда; отсутствие соглашения — инцидент, а не запрет (QA-11).
    const agreement = b.clientId && b.status === 'ON_SITE' ? await activeAgreement(q, ctx.tenant.id, b.clientId, b.siteId, b.on) : null;
    const incident = b.status === 'ON_SITE' ? (!b.clientId ? 'Клиент не определён' : !agreement ? 'Нет действующего трёхстороннего соглашения' : null) : null;
    let visit: any;
    try {
      visit = await q.one<any>(
        `INSERT INTO wagon_visits (tenant_id, site_id, wagon_id, track_id, client_id, request_id, agreement_id, status, planned_supply_on, supplied_on, supplied_time, supplied_precision, incident, number_issue, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
        [ctx.tenant.id, b.siteId, wagon.id, b.trackId ?? null, b.clientId ?? null, b.requestId ?? null, agreement?.id ?? null, b.status, b.plannedOn ?? (b.status === 'EXPECTED' ? b.on : null),
          b.status === 'ON_SITE' ? b.on : null, b.status === 'ON_SITE' ? b.time : null, b.status === 'ON_SITE' ? (b.time ? 'EXACT' : 'DATE_ONLY') : null,
          incident, issue ? b.numberIssue : null, b.note, ctx.userId],
      );
    } catch (e: any) {
      if (e?.code === '23505') throw conflict('ACTIVE_VISIT_EXISTS', `Вагон ${number} уже числится на объекте или ожидается`);
      throw e;
    }
    if (b.status === 'ON_SITE') {
      await q.query(`INSERT INTO rail_events (tenant_id, visit_id, type, occurred_on, occurred_time, precision, source, to_track_id, note, created_by) VALUES ($1,$2,'SUPPLIED',$3,$4,$5,$6,$7,$8,$9)`,
        [ctx.tenant.id, visit.id, b.on, b.time, b.time ? 'EXACT' : 'DATE_ONLY', b.source, b.trackId, b.note, ctx.userId]);
    }
    await log(c, q, { action: 'wagon_visit.created', entityType: 'wagon_visit', entityId: visit.id, changes: { ...b, number }, reason: incident ?? undefined });
    return { id: visit.id, incident };
  });
  return c.json(res, 201);
});

/** Команды над визитом: каждая — событие с датой, точностью и источником. */
railRoutes.post('/visits/:id/:cmd', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'rail.reconcile', 'rail.confirm_event');
  const id = uuid.parse(c.req.param('id'));
  const cmd = c.req.param('cmd');
  const body: any = await c.req.json().catch(() => ({}));
  await c.get('db').tx(async (q) => {
    const v = await q.one<any>(`SELECT *, to_char(supplied_on,'YYYY-MM-DD') AS supplied_on_s FROM wagon_visits WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [ctx.tenant.id, id]);
    if (!v) throw notFound();
    requireSite(ctx, v.site_id);
    const ev = (type: string, f: { on: string; time: string | null; source: string; note: string | null }, extra: { from?: string | null; to?: string | null } = {}) =>
      q.query(`INSERT INTO rail_events (tenant_id, visit_id, type, occurred_on, occurred_time, precision, source, from_track_id, to_track_id, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [ctx.tenant.id, id, type, f.on, f.time, f.time ? 'EXACT' : 'DATE_ONLY', f.source, extra.from ?? null, extra.to ?? null, f.note, ctx.userId]);
    if (cmd === 'supply') {
      const b = z.object({ trackId: uuid, ...factSchema }).parse(body);
      if (v.status !== 'EXPECTED') throw bad('INVALID_TRANSITION', 'Подать можно только ожидаемый вагон');
      await trackOf(q, ctx, v.site_id, b.trackId);
      const agreement = v.client_id ? await activeAgreement(q, ctx.tenant.id, v.client_id, v.site_id, b.on) : null;
      const incident = !v.client_id ? 'Клиент не определён' : !agreement ? 'Нет действующего трёхстороннего соглашения' : null;
      await q.query(`UPDATE wagon_visits SET status='ON_SITE', track_id=$2, supplied_on=$3, supplied_time=$4, supplied_precision=$5, agreement_id=$6, incident=coalesce(incident,$7), updated_at=now(), version=version+1 WHERE id=$1`,
        [id, b.trackId, b.on, b.time, b.time ? 'EXACT' : 'DATE_ONLY', agreement?.id ?? null, incident]);
      await ev('SUPPLIED', b, { to: b.trackId });
    } else if (cmd === 'move') {
      const b = z.object({ trackId: uuid, ...factSchema }).parse(body);
      if (v.status !== 'ON_SITE') throw bad('INVALID_TRANSITION', 'Переставить можно только вагон на объекте');
      if (b.trackId === v.track_id) throw bad('VALIDATION', 'Вагон уже на этом пути');
      await trackOf(q, ctx, v.site_id, b.trackId);
      await q.query(`UPDATE wagon_visits SET track_id=$2, updated_at=now(), version=version+1 WHERE id=$1`, [id, b.trackId]);
      await ev('TRACK_CHANGED', b, { from: v.track_id, to: b.trackId });
    } else if (cmd === 'request-removal') {
      const b = z.object(factSchema).parse(body);
      if (v.status !== 'ON_SITE') throw bad('INVALID_TRANSITION', 'Вагон не на объекте');
      await q.query(`UPDATE wagon_visits SET removal_requested=true, updated_at=now(), version=version+1 WHERE id=$1`, [id]);
      await ev('REMOVAL_REQUESTED', b);
    } else if (cmd === 'remove') {
      const b = z.object(factSchema).parse(body);
      if (v.status !== 'ON_SITE') throw bad('INVALID_TRANSITION', 'Убрать можно только вагон на объекте');
      if (v.supplied_on_s && b.on < v.supplied_on_s) throw bad('VALIDATION', 'Дата уборки раньше даты подачи', [{ path: 'on', message: 'Раньше подачи' }]);
      await q.query(`UPDATE wagon_visits SET status='REMOVED', removed_on=$2, removed_time=$3, removed_precision=$4, updated_at=now(), version=version+1 WHERE id=$1`, [id, b.on, b.time, b.time ? 'EXACT' : 'DATE_ONLY']);
      await ev('REMOVED', b, { from: v.track_id });
    } else if (cmd === 'cancel') {
      const b = z.object({ reason: z.string().trim().min(3, 'Укажите причину').max(500) }).parse(body);
      if (v.status !== 'EXPECTED') throw bad('INVALID_TRANSITION', 'Отменить можно только до прибытия');
      await q.query(`UPDATE wagon_visits SET status='CANCELLED', note=coalesce(note||E'\\n','')||$2, updated_at=now(), version=version+1 WHERE id=$1`, [id, b.reason]);
      await ev('CANCELLED', { on: await tenantToday(q, ctx.tenant.id), time: null, source: 'MANUAL', note: b.reason });
    } else if (cmd === 'correct') {
      // Исправление — отдельное событие с причиной; прежние значения остаются в журнале.
      const b = z.object({
        field: z.enum(['supplied', 'removed']), on: dateStr, time: timeStr, reason: z.string().trim().min(3, 'Укажите причину').max(500), disputed: z.boolean().optional(),
      }).parse(body);
      if (b.field === 'removed' && v.status !== 'REMOVED') throw bad('VALIDATION', 'Вагон ещё не убран');
      if (b.field === 'supplied' && !v.supplied_on) throw bad('VALIDATION', 'Подача ещё не зафиксирована');
      const col = b.field === 'supplied' ? 'supplied' : 'removed';
      await q.query(`UPDATE wagon_visits SET ${col}_on=$2, ${col}_time=$3, ${col}_precision=$4, disputed=coalesce($5, disputed), updated_at=now(), version=version+1 WHERE id=$1`,
        [id, b.on, b.time, b.time ? 'EXACT' : 'DATE_ONLY', b.disputed ?? null]);
      await ev('CORRECTED', { on: b.on, time: b.time, source: 'MANUAL', note: `${b.field === 'supplied' ? 'Подача' : 'Уборка'}: ${b.reason}` });
    } else if (cmd === 'resolve-incident') {
      const b = z.object({ resolution: z.string().trim().min(3).max(500), clientId: uuid.optional() }).parse(body);
      if (b.clientId) await clientOf(q, ctx, b.clientId);
      const clientId = b.clientId ?? v.client_id;
      const agreement = clientId && v.supplied_on_s ? await activeAgreement(q, ctx.tenant.id, clientId, v.site_id, v.supplied_on_s) : null;
      await q.query(`UPDATE wagon_visits SET incident=NULL, client_id=$2, agreement_id=coalesce($3, agreement_id), note=coalesce(note||E'\\n','')||$4, updated_at=now(), version=version+1 WHERE id=$1`,
        [id, clientId, agreement?.id ?? null, `Инцидент закрыт: ${b.resolution}`]);
    } else throw notFound();
    await log(c, q, { action: `wagon_visit.${cmd}`, entityType: 'wagon_visit', entityId: id, changes: body, reason: body?.reason });
  });
  return c.json({ ok: true });
});

// ═══════════ RAIL-05. Взвешивания ═══════════
railRoutes.get('/weighings', async (c) => {
  requirePerm(ctxOf(c), 'rail.observe');
  const rows = await c.get('db').query(
    `SELECT g.*, to_char(g.weighed_on,'YYYY-MM-DD') AS weighed_on, w.number, cl.legal_name AS client_name, v.id AS visit_id
       FROM rail_weighings g JOIN wagon_visits v ON v.id=g.visit_id JOIN wagons w ON w.id=v.wagon_id LEFT JOIN clients cl ON cl.id=v.client_id
      WHERE g.tenant_id=$1 AND v.site_id = ANY($2::uuid[]) ORDER BY g.weighed_on DESC, g.created_at DESC LIMIT 300`,
    [ctxOf(c).tenant.id, sitesFilter(c, c.req.query('siteId'))]);
  return c.json({ items: rows });
});

railRoutes.post('/weighings', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'rail.reconcile', 'rail.confirm_event');
  const num = z.number().nonnegative().max(1e7).optional().nullable();
  const b = z.object({
    visitId: uuid, weighedOn: dateStr, kind: z.enum(['ARRIVAL', 'DEPARTURE', 'CONTROL', 'REWEIGH']), unit: z.enum(['t', 'kg']).default('t'),
    gross: num, tare: num, net: num, allowed: num, winterMode: z.boolean().default(false), actNumber: opt(60), performer: opt(120), note: opt(500),
  }).parse(await c.req.json());
  const db = c.get('db');
  const v = await db.one<any>('SELECT site_id FROM wagon_visits WHERE tenant_id=$1 AND id=$2', [ctx.tenant.id, b.visitId]);
  if (!v) throw notFound('Визит не найден');
  requireSite(ctx, v.site_id);
  // Арифметика проверяется, но результат официальных весов не подменяется.
  const round = (x: number) => Math.round(x * 1000) / 1000;
  let net = b.net ?? null;
  if (b.gross != null && b.tare != null) {
    const calc = round(b.gross - b.tare);
    if (calc < 0) throw bad('WEIGHT_ARITHMETIC', 'Тара больше брутто', [{ path: 'tare', message: 'Больше брутто' }]);
    if (net != null && Math.abs(net - calc) > 0.001) throw bad('WEIGHT_ARITHMETIC', `Нетто не сходится: брутто − тара = ${calc}`, [{ path: 'net', message: `Ожидается ${calc}` }]);
    net = calc;
  }
  if (net == null && b.gross == null) throw bad('VALIDATION', 'Укажите брутто или нетто');
  if (b.winterMode && (b.tare == null || b.allowed == null)) {
    throw bad('VALIDATION', 'В зимнем режиме для акта нужны тара и допустимый вес',
      [...(b.tare == null ? [{ path: 'tare', message: 'Нужна тара' }] : []), ...(b.allowed == null ? [{ path: 'allowed', message: 'Нужен допустимый вес' }] : [])]);
  }
  const deviation = b.allowed != null && net != null && net > b.allowed;
  const row = await db.tx(async (q) => {
    const r = await q.one<any>(
      `INSERT INTO rail_weighings (tenant_id, visit_id, weighed_on, kind, unit, gross, tare, net, allowed, winter_mode, act_number, performer, check_status, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id, check_status`,
      [ctx.tenant.id, b.visitId, b.weighedOn, b.kind, b.unit, b.gross ?? null, b.tare ?? null, net, b.allowed ?? null, b.winterMode, b.actNumber, b.performer, deviation ? 'DEVIATION' : 'OK', b.note, ctx.userId]);
    await log(c, q, { action: 'rail_weighing.created', entityType: 'wagon_visit', entityId: b.visitId, changes: { ...b, net } });
    return r;
  });
  return c.json(row, 201);
});

// ═══════════ RAIL-04. Перепись и сверка ═══════════
export interface DiffItem {
  key: string;
  kind: 'NEW' | 'MISSING' | 'MOVED' | 'UNCHANGED' | 'DUPLICATE' | 'NOT_CHECKED';
  number: string;
  trackId?: string | null;
  fromTrackId?: string | null;
  visitId?: string | null;
  expectedVisitId?: string | null;
  proposedOn?: string;
  numberIssue?: string | null;
  tracks?: string[];
}

export async function computeDiff(q: Q, snap: { id: string; tenant_id: string; site_id: string; snapshot_on: string }) {
  const tracks = await q.query<any>(`SELECT id, code, name FROM resources WHERE tenant_id=$1 AND site_id=$2 AND type='TRACK' AND is_active ORDER BY sort_order, code`, [snap.tenant_id, snap.site_id]);
  const obs = await q.query<any>('SELECT track_id, checked, numbers FROM track_observations WHERE snapshot_id=$1', [snap.id]);
  const obsBy = new Map(obs.map((o) => [o.track_id, o]));
  const active = await q.query<any>(
    `SELECT v.id, v.track_id, v.status, w.number FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id WHERE v.tenant_id=$1 AND v.site_id=$2 AND v.status IN ('ON_SITE','EXPECTED')`,
    [snap.tenant_id, snap.site_id]);
  const onSite = new Map(active.filter((v) => v.status === 'ON_SITE').map((v) => [v.number, v]));
  const expected = new Map(active.filter((v) => v.status === 'EXPECTED').map((v) => [v.number, v]));
  const seen = new Map<string, string[]>();
  for (const o of obs) if (o.checked) for (const n of o.numbers) seen.set(n, [...(seen.get(n) ?? []), o.track_id]);
  const items: DiffItem[] = [];
  for (const [n, at] of seen) {
    if (at.length > 1) { items.push({ key: `DUPLICATE:${n}`, kind: 'DUPLICATE', number: n, tracks: at, visitId: onSite.get(n)?.id ?? null }); continue; }
    const v = onSite.get(n);
    if (!v) items.push({ key: `NEW:${n}`, kind: 'NEW', number: n, trackId: at[0], expectedVisitId: expected.get(n)?.id ?? null, proposedOn: snap.snapshot_on, numberIssue: wagonNumberIssue(n) });
    else if (v.track_id === at[0]) items.push({ key: `UNCHANGED:${n}`, kind: 'UNCHANGED', number: n, trackId: at[0], visitId: v.id });
    else items.push({ key: `MOVED:${n}`, kind: 'MOVED', number: n, trackId: at[0], fromTrackId: v.track_id, visitId: v.id, proposedOn: snap.snapshot_on });
  }
  for (const [n, v] of onSite) {
    if (seen.has(n)) continue;
    // Непроверенный путь не означает пустой: уборку для него не предлагаем (QA-08).
    if (v.track_id && obsBy.get(v.track_id)?.checked) items.push({ key: `MISSING:${n}`, kind: 'MISSING', number: n, trackId: v.track_id, visitId: v.id, proposedOn: addDays(snap.snapshot_on, -1) });
    else items.push({ key: `NOT_CHECKED:${n}`, kind: 'NOT_CHECKED', number: n, trackId: v.track_id, visitId: v.id });
  }
  const order = { DUPLICATE: 0, NEW: 1, MOVED: 2, MISSING: 3, NOT_CHECKED: 4, UNCHANGED: 5 };
  items.sort((a, b) => order[a.kind] - order[b.kind] || a.number.localeCompare(b.number));
  const summary = Object.fromEntries(Object.keys(order).map((k) => [k, items.filter((i) => i.kind === k).length]));
  return {
    tracks: tracks.map((t) => ({ ...t, checked: !!obsBy.get(t.id)?.checked, numbers: obsBy.get(t.id)?.numbers ?? [] })),
    items, summary: { ...summary, uncheckedTracks: tracks.filter((t) => !obsBy.get(t.id)?.checked).length },
  };
}

async function loadSnap(c: C, q: Q, id: string, lock = false) {
  const s = await q.one<any>(`SELECT *, to_char(snapshot_on,'YYYY-MM-DD') AS snapshot_on FROM track_snapshots WHERE tenant_id=$1 AND id=$2 ${lock ? 'FOR UPDATE' : ''}`, [ctxOf(c).tenant.id, id]);
  if (!s) throw notFound();
  requireSite(ctxOf(c), s.site_id);
  return s;
}

railRoutes.get('/snapshots', async (c) => {
  requirePerm(ctxOf(c), 'rail.observe');
  const rows = await c.get('db').query(
    `SELECT sn.id, sn.site_id, to_char(sn.snapshot_on,'YYYY-MM-DD') AS snapshot_on, sn.shift, sn.status, sn.summary, sn.applied_at, s.name AS site_name, u.name AS applied_by_name,
            (SELECT count(*)::int FROM track_observations o WHERE o.snapshot_id=sn.id AND o.checked) AS checked_tracks,
            (SELECT count(*)::int FROM resources r WHERE r.site_id=sn.site_id AND r.type='TRACK' AND r.is_active) AS total_tracks
       FROM track_snapshots sn JOIN sites s ON s.id=sn.site_id LEFT JOIN users u ON u.id=sn.applied_by
      WHERE sn.tenant_id=$1 AND sn.site_id = ANY($2::uuid[]) ORDER BY sn.snapshot_on DESC, sn.created_at DESC LIMIT 60`,
    [ctxOf(c).tenant.id, sitesFilter(c, c.req.query('siteId'))]);
  return c.json({ items: rows });
});

railRoutes.post('/snapshots', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'rail.reconcile');
  const b = z.object({ siteId: uuid, on: dateStr, shift: z.enum(['DAY', 'NIGHT']).default('DAY') }).parse(await c.req.json());
  const db = c.get('db');
  await railSite(c, db, b.siteId);
  if (b.on > (await tenantToday(db, ctx.tenant.id))) throw bad('VALIDATION', 'Перепись не может быть на будущую дату');
  const existing = await db.one<any>('SELECT id FROM track_snapshots WHERE site_id=$1 AND snapshot_on=$2 AND shift=$3', [b.siteId, b.on, b.shift]);
  if (existing) return c.json({ id: existing.id, existing: true });
  const r = await db.one<any>('INSERT INTO track_snapshots (tenant_id, site_id, snapshot_on, shift, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id', [ctx.tenant.id, b.siteId, b.on, b.shift, ctx.userId]);
  return c.json({ id: r.id }, 201);
});

railRoutes.get('/snapshots/:id', async (c) => {
  requirePerm(ctxOf(c), 'rail.observe');
  const db = c.get('db');
  const s = await loadSnap(c, db, uuid.parse(c.req.param('id')));
  const site = await db.one<any>('SELECT name FROM sites WHERE id=$1', [s.site_id]);
  // Последнее подтверждённое положение и время его актуальности
  const last = await db.one<any>(`SELECT to_char(snapshot_on,'YYYY-MM-DD') AS on, shift, applied_at FROM track_snapshots WHERE site_id=$1 AND status='APPLIED' AND id<>$2 ORDER BY snapshot_on DESC, applied_at DESC LIMIT 1`, [s.site_id, s.id]);
  const current = await db.query(`SELECT w.number, v.track_id FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id WHERE v.site_id=$1 AND v.status='ON_SITE' ORDER BY w.number`, [s.site_id]);
  const diff = s.status === 'APPLIED' ? null : await computeDiff(db, s);
  const tracks = diff?.tracks ?? (await computeDiff(db, s)).tracks;
  return c.json({ ...s, site_name: site.name, lastApplied: last ?? null, current, tracks, diff });
});

railRoutes.put('/snapshots/:id/tracks/:trackId', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'rail.reconcile');
  const id = uuid.parse(c.req.param('id'));
  const trackId = uuid.parse(c.req.param('trackId'));
  const b = z.object({ checked: z.boolean(), numbers: z.array(z.string().max(20)).max(200) }).parse(await c.req.json());
  const numbers = [...new Set(b.numbers.map(normWagon).filter(Boolean))];
  await c.get('db').tx(async (q) => {
    const s = await loadSnap(c, q, id, true);
    if (s.status !== 'DRAFT') throw bad('SNAPSHOT_APPLIED', 'Перепись уже применена. Создайте новую на следующую смену.');
    await trackOf(q, ctx, s.site_id, trackId);
    // Если номера введены — путь фактически проверен.
    const checked = b.checked || numbers.length > 0;
    await q.query(
      `INSERT INTO track_observations (snapshot_id, track_id, checked, numbers, checked_at, checked_by) VALUES ($1,$2,$3,$4, CASE WHEN $3 THEN now() END, $5)
       ON CONFLICT (snapshot_id, track_id) DO UPDATE SET checked=EXCLUDED.checked, numbers=EXCLUDED.numbers, checked_at=EXCLUDED.checked_at, checked_by=EXCLUDED.checked_by`,
      [id, trackId, checked, numbers, ctx.userId]);
    await q.query('UPDATE track_snapshots SET updated_at=now(), version=version+1 WHERE id=$1', [id]);
  });
  return c.json({ ok: true });
});

/**
 * Применение переписи: атомарно, идемпотентно (QA-09). Предложения пересчитываются на сервере;
 * клиент лишь решает, какие принять и с какой датой. Отклонённые и конфликтные — в расхождения.
 */
railRoutes.post('/snapshots/:id/apply', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'rail.reconcile');
  requirePerm(ctx, 'rail.confirm_event');
  const id = uuid.parse(c.req.param('id'));
  const b = z.object({ decisions: z.array(z.object({ key: z.string().max(60), apply: z.boolean(), on: dateStr.optional(), clientId: uuid.optional().nullable() })).max(2000).default([]) }).parse(await c.req.json());
  const dec = new Map(b.decisions.map((d) => [d.key, d]));
  const result = await c.get('db').tx(async (q) => {
    const s = await loadSnap(c, q, id, true);
    if (s.status === 'APPLIED') return { alreadyApplied: true, summary: s.summary };
    const diff = await computeDiff(q, s);
    const ev = (visitId: string, type: string, on: string, extra: { from?: string | null; to?: string | null; note?: string } = {}) =>
      q.query(`INSERT INTO rail_events (tenant_id, visit_id, type, occurred_on, precision, source, from_track_id, to_track_id, snapshot_id, note, created_by)
               VALUES ($1,$2,$3,$4,'DATE_ONLY','INFERRED_FROM_SNAPSHOT',$5,$6,$7,$8,$9)`,
        [ctx.tenant.id, visitId, type, on, extra.from ?? null, extra.to ?? null, id, extra.note ?? 'Предположено по переписи; уточнить у станции', ctx.userId]);
    const discrepancy = (kind: string, number: string, trackId: string | null | undefined, description: string) =>
      q.query('INSERT INTO rail_discrepancies (tenant_id, site_id, snapshot_id, kind, wagon_number, track_id, description) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [ctx.tenant.id, s.site_id, id, kind, number, trackId ?? null, description]);
    const counts = { applied: 0, skipped: 0, conflicts: 0 };
    for (const it of diff.items) {
      if (it.kind === 'UNCHANGED' || it.kind === 'NOT_CHECKED') continue;
      if (it.kind === 'DUPLICATE') {
        counts.conflicts++;
        await discrepancy('DUPLICATE', it.number, null, `Номер ${it.number} записан на нескольких путях — ни один не занят автоматически`);
        continue;
      }
      const d = dec.get(it.key);
      const on = d?.on ?? it.proposedOn!;
      if (d && !d.apply) {
        counts.skipped++;
        await discrepancy(it.kind, it.number, it.trackId, { NEW: 'Новый вагон не подтверждён', MOVED: 'Перестановка не подтверждена', MISSING: 'Отсутствие вагона не подтверждено' }[it.kind]);
        continue;
      }
      if (on > s.snapshot_on) throw bad('VALIDATION', `Дата для ${it.number} позже даты переписи`);
      if (it.kind === 'NEW') {
        const wagon = await q.one<any>(`INSERT INTO wagons (tenant_id, number) VALUES ($1,$2) ON CONFLICT (tenant_id, number) DO UPDATE SET number=EXCLUDED.number RETURNING id`, [ctx.tenant.id, it.number]);
        let visitId = it.expectedVisitId;
        if (visitId) {
          const ex = await q.one<any>('SELECT client_id FROM wagon_visits WHERE id=$1', [visitId]);
          const ag = ex.client_id ? await activeAgreement(q, ctx.tenant.id, ex.client_id, s.site_id, on) : null;
          await q.query(`UPDATE wagon_visits SET status='ON_SITE', track_id=$2, supplied_on=$3, supplied_precision='DATE_ONLY', agreement_id=$4,
                           incident=CASE WHEN client_id IS NULL THEN 'Клиент не определён' WHEN $4::uuid IS NULL THEN 'Нет действующего трёхстороннего соглашения' ELSE incident END,
                           updated_at=now(), version=version+1 WHERE id=$1`, [visitId, it.trackId, on, ag?.id ?? null]);
        } else {
          const clientId = d?.clientId ?? null;
          if (clientId) await clientOf(q, ctx, clientId);
          const ag = clientId ? await activeAgreement(q, ctx.tenant.id, clientId, s.site_id, on) : null;
          const r = await q.one<any>(
            `INSERT INTO wagon_visits (tenant_id, site_id, wagon_id, track_id, client_id, agreement_id, status, supplied_on, supplied_precision, incident, number_issue, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,'ON_SITE',$7,'DATE_ONLY',$8,$9,$10) RETURNING id`,
            [ctx.tenant.id, s.site_id, wagon.id, it.trackId, clientId, ag?.id ?? null, on,
              !clientId ? 'Клиент не определён' : !ag ? 'Нет действующего трёхстороннего соглашения' : null, it.numberIssue ?? null, ctx.userId]);
          visitId = r.id;
        }
        await ev(visitId!, 'SUPPLIED', on, { to: it.trackId });
      } else if (it.kind === 'MOVED') {
        await q.query('UPDATE wagon_visits SET track_id=$2, updated_at=now(), version=version+1 WHERE id=$1', [it.visitId, it.trackId]);
        await ev(it.visitId!, 'TRACK_CHANGED', on, { from: it.fromTrackId, to: it.trackId });
      } else if (it.kind === 'MISSING') {
        await q.query(`UPDATE wagon_visits SET status='REMOVED', removed_on=GREATEST($2::date, supplied_on), removed_precision='DATE_ONLY', updated_at=now(), version=version+1 WHERE id=$1`, [it.visitId, on]);
        await ev(it.visitId!, 'REMOVED', on, { from: it.trackId });
      }
      counts.applied++;
    }
    const summary = { ...diff.summary, ...counts };
    await q.query(`UPDATE track_snapshots SET status='APPLIED', applied_at=now(), applied_by=$2, summary=$3, updated_at=now(), version=version+1 WHERE id=$1`, [id, ctx.userId, JSON.stringify(summary)]);
    await audit(q, { tenantId: ctx.tenant.id, actor: ctx.userId, action: 'rail_snapshot.applied', entityType: 'track_snapshot', entityId: id, changes: summary, reqId: c.get('reqId') });
    return { alreadyApplied: false, summary };
  });
  return c.json(result);
});

railRoutes.get('/discrepancies', async (c) => {
  requirePerm(ctxOf(c), 'rail.observe');
  const rows = await c.get('db').query(
    `SELECT d.*, t.code AS track_code, to_char(sn.snapshot_on,'YYYY-MM-DD') AS snapshot_on FROM rail_discrepancies d LEFT JOIN resources t ON t.id=d.track_id LEFT JOIN track_snapshots sn ON sn.id=d.snapshot_id
      WHERE d.tenant_id=$1 AND d.site_id = ANY($2::uuid[]) AND ($3='' OR d.status=$3) ORDER BY d.created_at DESC LIMIT 200`,
    [ctxOf(c).tenant.id, sitesFilter(c, c.req.query('siteId')), c.req.query('status') ?? 'OPEN']);
  return c.json({ items: rows });
});
railRoutes.post('/discrepancies/:id/resolve', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'rail.reconcile', 'rail.confirm_event');
  const id = uuid.parse(c.req.param('id'));
  const b = z.object({ resolution: z.string().trim().min(3, 'Опишите решение').max(500) }).parse(await c.req.json());
  const r = await c.get('db').one(`UPDATE rail_discrepancies SET status='RESOLVED', resolution=$3, resolved_by=$4, resolved_at=now() WHERE tenant_id=$1 AND id=$2 AND status='OPEN' AND site_id = ANY($5::uuid[]) RETURNING id`,
    [ctx.tenant.id, id, b.resolution, ctx.userId, ctx.siteIds]);
  if (!r) throw notFound();
  await audit(c.get('db'), { tenantId: ctx.tenant.id, actor: ctx.userId, action: 'rail_discrepancy.resolved', entityType: 'rail_discrepancy', entityId: id, reason: b.resolution });
  return c.json({ ok: true });
});

/** Суточная разноска CSV: подан / убран / остаётся / перемещён. Защита от формул Excel. */
railRoutes.get('/journal.csv', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'rail.observe');
  if (!ctx.perms.has('report.export') && !ctx.perms.has('rail.reconcile')) throw forbidden('Нет права на выгрузку');
  const on = dateStr.parse(c.req.query('on'));
  const siteId = uuid.parse(c.req.query('siteId'));
  requireSite(ctx, siteId);
  const db = c.get('db');
  const rows = await db.query<any>(
    `SELECT w.number, t.code AS track, cl.legal_name AS client, v.status,
            to_char(v.supplied_on,'DD.MM.YYYY') AS supplied, to_char(v.removed_on,'DD.MM.YYYY') AS removed, v.supplied_precision, v.removed_precision,
            CASE WHEN v.supplied_on=$3::date AND v.removed_on=$3::date THEN 'Подан и убран' WHEN v.supplied_on=$3::date THEN 'Подан' WHEN v.removed_on=$3::date THEN 'Убран'
                 WHEN EXISTS (SELECT 1 FROM rail_events e WHERE e.visit_id=v.id AND e.type='TRACK_CHANGED' AND e.occurred_on=$3::date) THEN 'Перемещён' ELSE 'Остаётся' END AS mark,
            (SELECT e.source FROM rail_events e WHERE e.visit_id=v.id ORDER BY e.occurred_on DESC, e.created_at DESC LIMIT 1) AS source
       FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id LEFT JOIN resources t ON t.id=v.track_id LEFT JOIN clients cl ON cl.id=v.client_id
      WHERE v.tenant_id=$1 AND v.site_id=$2 AND v.supplied_on <= $3::date AND (v.removed_on IS NULL OR v.removed_on >= $3::date) AND v.status IN ('ON_SITE','REMOVED')
      ORDER BY t.sort_order, t.code, w.number`,
    [ctx.tenant.id, siteId, on]);
  const safe = (v: unknown) => {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const src: Record<string, string> = { MANUAL: 'Вручную', STATION: 'Станция', INFERRED_FROM_SNAPSHOT: 'По переписи (предположение)', REQUEST: 'Заявка' };
  // Точность — отдельно для подачи и уборки: «только дата» по одному факту не портит другой
  const prec = (p: string | null, has: boolean) => (!has ? '' : p === 'EXACT' ? 'точное время' : 'только дата');
  const lines = [['Вагон', 'Путь', 'Клиент', 'Отметка', 'Подан', 'Точность подачи', 'Убран', 'Точность уборки', 'Источник'].map(safe).join(';'),
    ...rows.map((r) => [r.number, r.track, r.client, r.mark, r.supplied, prec(r.supplied_precision, !!r.supplied), r.removed, prec(r.removed_precision, !!r.removed), src[r.source] ?? r.source].map(safe).join(';'))];
  await audit(db, { tenantId: ctx.tenant.id, actor: ctx.userId, action: 'rail_journal.exported', entityType: 'site', entityId: siteId, changes: { on } });
  return new Response('﻿' + lines.join('\r\n'), {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="raznoska-${on}.csv"`, 'Cache-Control': 'no-store' },
  });
});

// ═══════════ RAIL-06. Экран тупика ═══════════
export async function railOverview(q: Q, ctx: MemberCtx, siteIds: string[]) {
  const today = await tenantToday(q, ctx.tenant.id);
  const tracks = await q.query<any>(
    `SELECT r.id, r.site_id, r.code, r.name, r.capacity_value, r.capacity_unit, s.name AS site_name,
            (SELECT count(*)::int FROM wagon_visits v WHERE v.track_id=r.id AND v.status='ON_SITE') AS on_site,
            (SELECT array_agg(w.number ORDER BY w.number) FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id WHERE v.track_id=r.id AND v.status='ON_SITE') AS numbers,
            (SELECT to_char(max(sn.snapshot_on),'YYYY-MM-DD') FROM track_observations o JOIN track_snapshots sn ON sn.id=o.snapshot_id WHERE o.track_id=r.id AND o.checked AND sn.status='APPLIED') AS last_checked_on,
            (SELECT count(*)::int FROM bookings b WHERE b.resource_id=r.id AND b.status IN ('CONFIRMED','IN_USE') AND b.start_at < now() + interval '7 days' AND b.end_at > now()) AS bookings_7d
       FROM resources r JOIN sites s ON s.id=r.site_id
      WHERE r.tenant_id=$1 AND r.site_id = ANY($2::uuid[]) AND r.type='TRACK' AND r.is_active AND 'RAIL' = ANY(s.modules)
      ORDER BY s.name, r.sort_order, r.code`,
    [ctx.tenant.id, siteIds]);
  const visits = await q.query<any>(
    `SELECT v.status, v.removal_requested, v.incident
       FROM wagon_visits v WHERE v.tenant_id=$1 AND v.site_id = ANY($2::uuid[]) AND v.status IN ('ON_SITE','EXPECTED')`,
    [ctx.tenant.id, siteIds]);
  const reqs = await q.query<any>(
    `SELECT type, count(*)::int AS n FROM rail_requests WHERE tenant_id=$1 AND site_id = ANY($2::uuid[]) AND status IN ('RECEIVED','CHECKING','COORDINATED','PARTIALLY_EXECUTED') GROUP BY type`,
    [ctx.tenant.id, siteIds]);
  const disc = await q.one<any>(`SELECT count(*)::int AS n FROM rail_discrepancies WHERE tenant_id=$1 AND site_id = ANY($2::uuid[]) AND status='OPEN'`, [ctx.tenant.id, siteIds]);
  const lastSnap = await q.one<any>(
    `SELECT to_char(sn.snapshot_on,'YYYY-MM-DD') AS on, sn.shift, sn.applied_at, u.name AS applied_by_name FROM track_snapshots sn LEFT JOIN users u ON u.id=sn.applied_by
      WHERE sn.tenant_id=$1 AND sn.site_id = ANY($2::uuid[]) AND sn.status='APPLIED' ORDER BY sn.applied_at DESC NULLS LAST LIMIT 1`, [ctx.tenant.id, siteIds]);
  // Факт за день и с начала месяца: подано и убрано, по клиентам. Постоянные — по имени, остальные — «Залётные».
  const month = `${today.slice(0, 7)}-01`;
  const moves = await q.query<any>(
    `SELECT CASE WHEN v.supplied_on = $3::date THEN 'S' END AS s_today, CASE WHEN v.removed_on = $3::date THEN 'R' END AS r_today,
            (v.supplied_on >= $4::date AND v.supplied_on <= $3::date) AS s_month, (v.removed_on >= $4::date AND v.removed_on <= $3::date) AS r_month,
            cl.id AS client_id, cl.legal_name AS client, coalesce(cl.is_regular,false) AS regular
       FROM wagon_visits v LEFT JOIN clients cl ON cl.id=v.client_id
      WHERE v.tenant_id=$1 AND v.site_id = ANY($2::uuid[]) AND v.status IN ('ON_SITE','REMOVED')
        AND ((v.supplied_on BETWEEN $4::date AND $3::date) OR (v.removed_on BETWEEN $4::date AND $3::date))`, [ctx.tenant.id, siteIds, today, month]);
  const groupBy = (rows: any[]) => {
    const m = new Map<string, { key: string; label: string; regular: boolean; n: number }>();
    for (const r of rows) {
      const key = r.regular && r.client_id ? r.client_id : r.client_id ? 'ONEOFF' : 'NOCLIENT';
      const label = r.regular && r.client_id ? r.client : r.client_id ? 'Залётные' : 'Клиент не указан';
      const g = m.get(key) ?? { key, label, regular: !!(r.regular && r.client_id), n: 0 };
      g.n++; m.set(key, g);
    }
    return [...m.values()].sort((a, b) => Number(b.regular) - Number(a.regular) || b.n - a.n || a.label.localeCompare(b.label, 'ru'));
  };
  const onSite = visits.filter((v) => v.status === 'ON_SITE');
  const tr = tracks.map((t) => ({ ...t, numbers: t.numbers ?? [], checked_today: t.last_checked_on === today }));
  return {
    today,
    lastSnapshot: lastSnap ?? null,
    kpi: {
      tracks: tr.length,
      occupied: tr.filter((t) => t.on_site > 0).length,
      freeChecked: tr.filter((t) => t.on_site === 0 && t.checked_today).length,
      notCheckedToday: tr.filter((t) => !t.checked_today).length,
      wagonsOnSite: onSite.length,
      expectedSupply: visits.filter((v) => v.status === 'EXPECTED').length,
      supplyRequests: reqs.find((r) => r.type === 'SUPPLY')?.n ?? 0,
      removalRequested: onSite.filter((v) => v.removal_requested).length,
      removalRequests: reqs.find((r) => r.type === 'REMOVAL')?.n ?? 0,
      openDiscrepancies: disc.n,
      incidents: onSite.filter((v) => v.incident).length,
      suppliedToday: moves.filter((r) => r.s_today).length,
      removedToday: moves.filter((r) => r.r_today).length,
      suppliedMonth: moves.filter((r) => r.s_month).length,
      removedMonth: moves.filter((r) => r.r_month).length,
    },
    supplied: { today: groupBy(moves.filter((r) => r.s_today)), month: groupBy(moves.filter((r) => r.s_month)) },
    removed: { today: groupBy(moves.filter((r) => r.r_today)), month: groupBy(moves.filter((r) => r.r_month)) },
    tracks: tr,
  };
}

railRoutes.get('/overview', async (c) => {
  requirePerm(ctxOf(c), 'rail.observe');
  return c.json(await railOverview(c.get('db'), ctxOf(c), sitesFilter(c, c.req.query('siteId'))));
});
