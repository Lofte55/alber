import { Hono } from 'hono';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { type Env, type C, requireFullUser } from '../app.ts';
import { AppError, bad, notFound, sha256, sign, rateLimit } from '../lib.ts';
import { audit, nextNumber, notify } from '../services.ts';
import { config } from '../config.ts';
import { putFile } from '../storage.ts';
import { sniff } from './documents.ts';
import { tenantToday } from './rail.ts';
import { INVOICE_PAID_SQL } from '../finance.ts';
import {
  type PortalCtx, loadPortalCtx, requirePortal, createClientInvitation, cleanPerms, staffWithPerm, notifyClient,
  PORTAL_PERMISSIONS, PORTAL_ROLE_TEMPLATES, REQUEST_KIND_LABEL, REQUEST_KIND_PERMS, REQUEST_STATUS_LABEL,
  cargoStage, CLEARANCE_LABEL, TRANSIT_LABEL, VISIT_LABEL, BOOKING_LABEL, REC_LABEL,
} from '../portal.ts';

/**
 * Этап F — внешний API кабинета клиента: /api/portal/:memberId/*.
 * Отдельные ответы (DTO) от внутреннего API: только данные своего клиента, без заметок сотрудников,
 * ответственных, чужих партий одной машины и внутренних оснований решений (ТЗ §11, QA-35).
 */
type PEnv = Env & { Variables: Env['Variables'] & { pctx: PortalCtx } };
export const portalRoutes = new Hono<PEnv>();

const uuid = z.string().uuid();
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Дата в формате ГГГГ-ММ-ДД');
const P = (c: any): PortalCtx => c.get('pctx');

portalRoutes.use('/:memberId/*', async (c, next) => {
  const user = requireFullUser(c as unknown as C);
  const ctx = await loadPortalCtx(c.get('db'), user.id, c.req.param('memberId')!);
  if (!ctx) throw new AppError(403, 'NO_ACCESS', 'Нет доступа к этому кабинету');
  c.set('pctx', ctx);
  await next();
});

async function log(c: any, q: any, e: { action: string; entityType?: string; entityId?: string; changes?: unknown; reason?: string }) {
  await audit(q, { tenantId: P(c).tenantId, actor: P(c).userId, ...e, reqId: c.get('reqId'), ip: c.get('ip') });
}

// ── Контекст и главная (PORTAL-02) ──
portalRoutes.get('/:memberId/context', async (c) => {
  const ctx = P(c);
  const db = c.get('db');
  await db.query('UPDATE client_members SET last_used_at=now() WHERE id=$1', [ctx.memberId]);
  const sites = await db.query<any>(`SELECT id, name, modules FROM sites WHERE tenant_id=$1 AND is_active ORDER BY name`, [ctx.tenantId]);
  const unread = await db.one<any>(`SELECT count(*)::int AS n FROM notifications WHERE tenant_id=$1 AND user_id=$2 AND kind LIKE 'PORTAL%' AND read_at IS NULL`, [ctx.tenantId, ctx.userId]);
  return c.json({
    memberId: ctx.memberId, tenantName: ctx.tenantName, clientName: ctx.clientName, perms: [...ctx.perms],
    sites: sites.map((s) => ({ id: s.id, name: s.name, modules: s.modules })), unread: unread.n,
  });
});

portalRoutes.get('/:memberId/home', async (c) => {
  const ctx = P(c);
  const db = c.get('db');
  const T = ctx.tenantId, K = ctx.clientId;
  const out: any = { actions: [] };
  if (ctx.perms.has('portal.cargo')) {
    const cargo = await db.one<any>(
      `SELECT count(*) FILTER (WHERE placement NOT IN ('ISSUED','ONWARD_TRANSIT'))::int AS on_site,
              count(*) FILTER (WHERE placement NOT IN ('ISSUED','ONWARD_TRANSIT') AND (clearance_status='WAITING_DOCUMENTS' OR cardinality(missing_documents) > 0))::int AS need_docs,
              count(*) FILTER (WHERE placement NOT IN ('ISSUED','ONWARD_TRANSIT') AND keden_release_mark_at IS NOT NULL)::int AS released
         FROM svh_consignments WHERE tenant_id=$1 AND client_id=$2`, [T, K]);
    const wagons = await db.one<any>(
      `SELECT count(*) FILTER (WHERE status='ON_SITE')::int AS on_site, count(*) FILTER (WHERE status='EXPECTED')::int AS expected FROM wagon_visits WHERE tenant_id=$1 AND client_id=$2`, [T, K]);
    const bookings = await db.one<any>(
      `SELECT count(*)::int AS n FROM bookings WHERE tenant_id=$1 AND client_id=$2 AND status IN ('REQUESTED','HOLD','CONFIRMED','IN_USE') AND end_at > now()`, [T, K]);
    out.cargo = cargo; out.wagons = wagons; out.bookings = bookings.n;
    if (cargo.need_docs) out.actions.push({ kind: 'DOCS', title: `Нужны документы по ${cargo.need_docs} партиям`, link: '/cargo?stage=WAITING_DOCUMENTS' });
  }
  if (ctx.perms.has('portal.finance')) {
    const inv = await db.query<any>(
      `SELECT i.id, i.total_minor::text, ${INVOICE_PAID_SQL}::text AS paid_minor, to_char(i.due_on,'YYYY-MM-DD') AS due_on, (i.due_on < current_date) AS overdue
         FROM fin_invoices i WHERE i.tenant_id=$1 AND i.client_id=$2 AND i.status='ISSUED'`, [T, K]);
    const unpaid = inv.filter((i) => BigInt(i.total_minor) > BigInt(i.paid_minor));
    const debt = unpaid.reduce((s, i) => s + BigInt(i.total_minor) - BigInt(i.paid_minor), 0n);
    const overdue = unpaid.filter((i) => i.overdue);
    const recs = await db.one<any>(`SELECT count(*)::int AS n FROM fin_reconciliations WHERE tenant_id=$1 AND client_id=$2 AND status='SENT_FOR_REVIEW'`, [T, K]);
    out.finance = { unpaidCount: unpaid.length, debtMinor: debt.toString(), overdueCount: overdue.length, reconciliationsToReview: recs.n };
    if (recs.n) out.actions.push({ kind: 'RECONCILIATION', title: `Сверка ждёт вашего ответа (${recs.n})`, link: '/finance?tab=reconciliations' });
    if (overdue.length) out.actions.push({ kind: 'OVERDUE', title: `Просрочена оплата ${overdue.length} счетов`, link: '/finance?tab=invoices' });
  }
  if (ctx.perms.has('portal.requests')) {
    const r = await db.one<any>(`SELECT count(*) FILTER (WHERE status IN ('NEW','IN_REVIEW'))::int AS open FROM portal_requests WHERE tenant_id=$1 AND client_id=$2`, [T, K]);
    out.requests = r;
  }
  out.notifications = await db.query(
    `SELECT id, title, body, link, read_at, created_at FROM notifications WHERE tenant_id=$1 AND user_id=$2 AND kind LIKE 'PORTAL%' ORDER BY created_at DESC LIMIT 8`, [T, ctx.userId]);
  return c.json(out);
});

// ── PORTAL-04. Грузы ──
const CARGO_COLS = `k.id, k.number, k.kind, k.goods, k.packages, k.declared_weight_kg, k.actual_weight_kg, k.actual_packages, k.placement, k.clearance_status,
  k.missing_documents, k.transit_status, k.keden_release_mark_at, k.short_decl_number, k.updated_at, k.stored_at, k.client_notified_at,
  a.arrived_at, a.kind AS arrival_kind, a.truck_number, s.name AS site_name, r.name AS storage_name`;
const CARGO_FROM = `FROM svh_consignments k JOIN svh_arrivals a ON a.id=k.arrival_id JOIN sites s ON s.id=k.site_id LEFT JOIN resources r ON r.id=k.storage_resource_id`;
const cargoDto = (k: any) => {
  const stage = cargoStage(k);
  return {
    id: k.id, number: k.number, kind: k.kind, goods: k.goods, packages: k.actual_packages ?? k.packages,
    weightKg: k.actual_weight_kg ?? k.declared_weight_kg, siteName: k.site_name, storageName: k.storage_name,
    arrivedAt: k.arrived_at, transport: k.arrival_kind === 'TRUCK' ? k.truck_number : k.arrival_kind === 'WAGON' ? 'Вагон' : 'Посылка',
    stage: stage.code, stageLabel: stage.label, stageTone: stage.tone,
    clearance: CLEARANCE_LABEL[k.clearance_status] ?? k.clearance_status, transit: TRANSIT_LABEL[k.transit_status] ?? k.transit_status,
    missingDocuments: k.missing_documents ?? [], declarationNumber: k.short_decl_number, updatedAt: k.updated_at,
  };
};

portalRoutes.get('/:memberId/cargo', async (c) => {
  const ctx = P(c);
  requirePortal(ctx, 'portal.cargo');
  const scope = c.req.query('scope') ?? 'active';
  const rows = await c.get('db').query<any>(
    `SELECT ${CARGO_COLS} ${CARGO_FROM} WHERE k.tenant_id=$1 AND k.client_id=$2
       AND ($3 <> 'active' OR k.placement NOT IN ('ISSUED','ONWARD_TRANSIT') OR k.updated_at > now() - interval '7 days')
     ORDER BY a.arrived_at DESC LIMIT 300`, [ctx.tenantId, ctx.clientId, scope]);
  return c.json({ items: rows.map(cargoDto) });
});

portalRoutes.get('/:memberId/cargo/:id', async (c) => {
  const ctx = P(c);
  requirePortal(ctx, 'portal.cargo');
  const id = uuid.parse(c.req.param('id'));
  const db = c.get('db');
  // Чужая партия той же машины не находится: фильтр по клиенту обязателен (QA-35)
  const k = await db.one<any>(`SELECT ${CARGO_COLS}, k.transit_closed_at, k.keden_recorded_at, k.dt_check ${CARGO_FROM} WHERE k.tenant_id=$1 AND k.client_id=$2 AND k.id=$3`, [ctx.tenantId, ctx.clientId, id]);
  if (!k) throw notFound();
  const issue = await db.one<any>('SELECT issued_at, recipient_name, weight_kg, packages FROM svh_issues WHERE consignment_id=$1', [id]);
  const timeline = [
    { at: k.arrived_at, title: 'Транспорт прибыл на объект' },
    k.client_notified_at && { at: k.client_notified_at, title: 'Вам направлено уведомление о прибытии' },
    k.stored_at && { at: k.stored_at, title: `Груз размещён на хранение${k.storage_name ? ` — ${k.storage_name}` : ''}` },
    k.keden_recorded_at && { at: k.keden_recorded_at, title: 'Декларация зарегистрирована' },
    k.transit_closed_at && { at: k.transit_closed_at, title: 'Транзит закрыт' },
    k.keden_release_mark_at && { at: k.keden_release_mark_at, title: 'Отмечен выпуск товара' },
    issue && { at: issue.issued_at, title: `Груз выдан: ${issue.packages} мест, ${Number(issue.weight_kg)} кг` },
  ].filter(Boolean).sort((a: any, b: any) => new Date(a.at).getTime() - new Date(b.at).getTime());
  const documents = ctx.perms.has('portal.documents') ? await clientDocs(c, `d.entity_type='svh_consignment' AND d.entity_id=$3`, [id]) : [];
  return c.json({ ...cargoDto(k), timeline, issue: issue ? { issuedAt: issue.issued_at, recipient: issue.recipient_name } : null, documents });
});

// ── PORTAL-04. Вагоны ──
portalRoutes.get('/:memberId/wagons', async (c) => {
  const ctx = P(c);
  requirePortal(ctx, 'portal.cargo');
  const db = c.get('db');
  const today = await tenantToday(db, ctx.tenantId);
  const scope = c.req.query('scope') ?? 'active';
  const rows = await db.query<any>(
    `SELECT v.id, w.number, w.wagon_type, v.status, t.name AS track_name, s.name AS site_name, v.removal_requested, v.updated_at,
            to_char(v.planned_supply_on,'YYYY-MM-DD') AS planned_supply_on, to_char(v.supplied_on,'YYYY-MM-DD') AS supplied_on, to_char(v.removed_on,'YYYY-MM-DD') AS removed_on,
            CASE WHEN v.supplied_on IS NOT NULL THEN (coalesce(v.removed_on, $3::date) - v.supplied_on + 1) END AS days_on_site, a.stay_limit_days
       FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id JOIN sites s ON s.id=v.site_id LEFT JOIN resources t ON t.id=v.track_id LEFT JOIN rail_agreements a ON a.id=v.agreement_id
      WHERE v.tenant_id=$1 AND v.client_id=$2 AND ($4 <> 'active' OR v.status IN ('EXPECTED','ON_SITE') OR v.removed_on >= $3::date - 7)
      ORDER BY (v.status='ON_SITE') DESC, coalesce(v.supplied_on, v.planned_supply_on) DESC NULLS LAST LIMIT 300`, [ctx.tenantId, ctx.clientId, today, scope]);
  return c.json({
    items: rows.map((v) => ({
      id: v.id, number: v.number, wagonType: v.wagon_type, status: v.status, statusLabel: VISIT_LABEL[v.status] ?? v.status, trackName: v.track_name, siteName: v.site_name,
      plannedSupplyOn: v.planned_supply_on, suppliedOn: v.supplied_on, removedOn: v.removed_on, removalRequested: v.removal_requested,
      daysOnSite: v.days_on_site, stayLimitDays: v.stay_limit_days,
      overLimit: v.status === 'ON_SITE' && v.stay_limit_days != null && v.days_on_site != null && v.days_on_site > v.stay_limit_days, updatedAt: v.updated_at,
    })),
  });
});

portalRoutes.get('/:memberId/wagons/:id', async (c) => {
  const ctx = P(c);
  requirePortal(ctx, 'portal.cargo');
  const id = uuid.parse(c.req.param('id'));
  const db = c.get('db');
  const v = await db.one<any>(`SELECT v.id, w.number FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id WHERE v.tenant_id=$1 AND v.client_id=$2 AND v.id=$3`, [ctx.tenantId, ctx.clientId, id]);
  if (!v) throw notFound();
  const EVENT: Record<string, string> = { SUPPLIED: 'Подан на путь', TRACK_CHANGED: 'Переставлен на другой путь', REMOVAL_REQUESTED: 'Запрошена уборка', REMOVED: 'Убран', CORRECTED: 'Сведения уточнены', CANCELLED: 'Визит отменён' };
  const events = await db.query<any>(
    `SELECT e.type, to_char(e.occurred_on,'YYYY-MM-DD') AS occurred_on, to_char(e.occurred_time,'HH24:MI') AS occurred_time, e.precision, t.name AS to_track
       FROM rail_events e LEFT JOIN resources t ON t.id=e.to_track_id WHERE e.visit_id=$1 ORDER BY e.occurred_on, e.occurred_time NULLS FIRST, e.created_at`, [id]);
  return c.json({ id, number: v.number, events: events.map((e) => ({ title: EVENT[e.type] ?? e.type, on: e.occurred_on, time: e.precision === 'EXACT' ? e.occurred_time : null, track: e.to_track })) });
});

// ── Брони ──
portalRoutes.get('/:memberId/bookings', async (c) => {
  const ctx = P(c);
  requirePortal(ctx, 'portal.cargo');
  const rows = await c.get('db').query<any>(
    `SELECT b.id, b.status, b.hold_until, b.start_at, b.end_at, b.quantity, b.service, r.name AS resource_name, r.capacity_unit, s.name AS site_name, b.updated_at
       FROM bookings b JOIN resources r ON r.id=b.resource_id JOIN sites s ON s.id=b.site_id
      WHERE b.tenant_id=$1 AND b.client_id=$2 AND (b.end_at > now() - interval '30 days') ORDER BY b.start_at DESC LIMIT 200`, [ctx.tenantId, ctx.clientId]);
  return c.json({
    items: rows.map((b) => {
      const status = b.status === 'HOLD' && b.hold_until && new Date(b.hold_until).getTime() < Date.now() ? 'EXPIRED' : b.status;
      return { id: b.id, status, statusLabel: BOOKING_LABEL[status] ?? status, holdUntil: status === 'HOLD' ? b.hold_until : null, startAt: b.start_at, endAt: b.end_at,
        quantity: b.quantity, unit: b.capacity_unit, service: b.service, resourceName: b.resource_name, siteName: b.site_name, updatedAt: b.updated_at };
    }),
  });
});

// ── PORTAL-03. Заявки ──
const requestSchema = z.object({
  kind: z.enum(['BOOKING', 'RAIL_SUPPLY', 'RAIL_REMOVAL', 'SERVICE', 'EXTENSION', 'PAYMENT_PROOF']),
  siteId: uuid.nullish(),
  desiredFrom: dateStr.nullish().or(z.literal('')).transform((v) => v || null),
  desiredTo: dateStr.nullish().or(z.literal('')).transform((v) => v || null),
  comment: z.string().trim().max(2000).nullish().transform((v) => v || null),
  details: z.object({
    wagonNumbers: z.array(z.string().trim().max(20)).max(200).optional(),
    expectedCount: z.number().int().min(1).max(500).nullish(),
    area: z.number().positive().max(1e6).nullish(),
    service: z.string().trim().max(300).nullish(),
    bookingId: uuid.nullish(),
    invoiceId: uuid.nullish(),
    amount: z.string().trim().max(40).nullish(),
    paymentReference: z.string().trim().max(120).nullish(),
  }).default({}),
});

const REQ_COLS = `r.id, r.number, r.kind, r.status, r.details, to_char(r.desired_from,'YYYY-MM-DD') AS desired_from, to_char(r.desired_to,'YYYY-MM-DD') AS desired_to,
  r.comment, r.decision_note, r.decided_at, r.created_at, r.updated_at, s.name AS site_name, u.name AS created_by_name`;
const reqDto = (r: any) => ({
  id: r.id, number: r.number, kind: r.kind, kindLabel: REQUEST_KIND_LABEL[r.kind], status: r.status, statusLabel: REQUEST_STATUS_LABEL[r.status],
  details: r.details, desiredFrom: r.desired_from, desiredTo: r.desired_to, comment: r.comment, decisionNote: r.decision_note, decidedAt: r.decided_at,
  createdAt: r.created_at, updatedAt: r.updated_at, siteName: r.site_name, createdByName: r.created_by_name,
});

portalRoutes.get('/:memberId/requests', async (c) => {
  const ctx = P(c);
  if (!ctx.perms.has('portal.requests') && !ctx.perms.has('portal.cargo')) requirePortal(ctx, 'portal.requests');
  const rows = await c.get('db').query<any>(
    `SELECT ${REQ_COLS} FROM portal_requests r LEFT JOIN sites s ON s.id=r.site_id JOIN users u ON u.id=r.created_by
      WHERE r.tenant_id=$1 AND r.client_id=$2 ORDER BY r.created_at DESC LIMIT 200`, [ctx.tenantId, ctx.clientId]);
  return c.json({ items: rows.map(reqDto) });
});

portalRoutes.post('/:memberId/requests', async (c) => {
  const ctx = P(c);
  requirePortal(ctx, 'portal.requests');
  rateLimit(`portal:req:${ctx.userId}`, 30, 60 * 60_000);
  const b = requestSchema.parse(await c.req.json());
  const db = c.get('db');
  const fields: { path: string; message: string }[] = [];
  const needSite = ['BOOKING', 'RAIL_SUPPLY', 'RAIL_REMOVAL'].includes(b.kind);
  if (needSite && !b.siteId) fields.push({ path: 'siteId', message: 'Выберите объект' });
  if (['BOOKING', 'RAIL_SUPPLY', 'RAIL_REMOVAL', 'EXTENSION'].includes(b.kind) && !b.desiredFrom) fields.push({ path: 'desiredFrom', message: 'Укажите дату' });
  if (b.kind === 'BOOKING' && !b.desiredTo) fields.push({ path: 'desiredTo', message: 'Укажите дату окончания' });
  if (b.desiredFrom && b.desiredTo && b.desiredTo < b.desiredFrom) fields.push({ path: 'desiredTo', message: 'Не раньше даты начала' });
  if (b.kind.startsWith('RAIL_') && !(b.details.wagonNumbers?.length) && !b.details.expectedCount) fields.push({ path: 'expectedCount', message: 'Укажите номера вагонов или количество' });
  if (b.kind === 'SERVICE' && !b.details.service) fields.push({ path: 'service', message: 'Опишите услугу' });
  if (b.kind === 'EXTENSION' && !b.details.bookingId) fields.push({ path: 'bookingId', message: 'Выберите бронь' });
  if (b.kind === 'PAYMENT_PROOF' && !b.details.paymentReference) fields.push({ path: 'paymentReference', message: 'Укажите номер платёжного документа' });
  if (fields.length) throw bad('VALIDATION', 'Проверьте заполнение полей', fields);
  if (b.kind === 'PAYMENT_PROOF') requirePortal(ctx, 'portal.finance');
  const id = await db.tx(async (q) => {
    if (b.siteId) {
      const s = await q.one<any>('SELECT modules FROM sites WHERE tenant_id=$1 AND id=$2 AND is_active', [ctx.tenantId, b.siteId]);
      if (!s) throw bad('VALIDATION', 'Объект не найден', [{ path: 'siteId', message: 'Объект не найден' }]);
      if (b.kind.startsWith('RAIL_') && !s.modules.includes('RAIL')) throw bad('VALIDATION', 'На этом объекте нет ж/д тупика', [{ path: 'siteId', message: 'Нет тупика' }]);
      if (b.kind === 'BOOKING' && !s.modules.includes('PLACES')) throw bad('VALIDATION', 'На этом объекте не бронируют места', [{ path: 'siteId', message: 'Нет мест для брони' }]);
    }
    if (b.details.bookingId && !(await q.one('SELECT 1 FROM bookings WHERE tenant_id=$1 AND client_id=$2 AND id=$3', [ctx.tenantId, ctx.clientId, b.details.bookingId]))) throw notFound('Бронь не найдена');
    if (b.details.invoiceId && !(await q.one(`SELECT 1 FROM fin_invoices WHERE tenant_id=$1 AND client_id=$2 AND id=$3 AND status='ISSUED'`, [ctx.tenantId, ctx.clientId, b.details.invoiceId]))) throw notFound('Счёт не найден');
    const number = await nextNumber(q, ctx.tenantId, 'portal_requests', 'К');
    const row = await q.one<any>(
      `INSERT INTO portal_requests (tenant_id, client_id, site_id, number, kind, details, desired_from, desired_to, comment, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [ctx.tenantId, ctx.clientId, b.siteId ?? null, number, b.kind, JSON.stringify(b.details), b.desiredFrom, b.desiredTo, b.comment, ctx.userId]);
    await log(c, q, { action: 'portal_request.created', entityType: 'portal_request', entityId: row.id, changes: { number, kind: b.kind } });
    for (const u of await staffWithPerm(q, ctx.tenantId, REQUEST_KIND_PERMS[b.kind])) {
      await notify(q, { tenantId: ctx.tenantId, userId: u, kind: 'CLIENT_REQUEST', title: `Заявка клиента ${number}: ${REQUEST_KIND_LABEL[b.kind].toLowerCase()}`, body: ctx.clientName, link: `/client-requests?id=${row.id}`, dedupeKey: `portal-req:${row.id}` });
    }
    return row.id;
  });
  return c.json({ id }, 201);
});

portalRoutes.post('/:memberId/requests/:id/cancel', async (c) => {
  const ctx = P(c);
  requirePortal(ctx, 'portal.requests');
  const id = uuid.parse(c.req.param('id'));
  await c.get('db').tx(async (q) => {
    const r = await q.one<any>('SELECT status FROM portal_requests WHERE tenant_id=$1 AND client_id=$2 AND id=$3 FOR UPDATE', [ctx.tenantId, ctx.clientId, id]);
    if (!r) throw notFound();
    if (!['NEW', 'IN_REVIEW'].includes(r.status)) throw bad('INVALID_TRANSITION', 'Заявку уже рассмотрели — отменить её можно только через предприятие');
    await q.query(`UPDATE portal_requests SET status='CANCELLED', updated_at=now(), version=version+1 WHERE id=$1`, [id]);
    await log(c, q, { action: 'portal_request.cancelled', entityType: 'portal_request', entityId: id });
  });
  return c.json({ ok: true });
});

/** Файл к заявке (подтверждение оплаты, доверенность). Это вложение, а не платёж и не документ предприятия. */
portalRoutes.post('/:memberId/requests/:id/files', async (c) => {
  const ctx = P(c);
  requirePortal(ctx, 'portal.requests');
  rateLimit(`portal:upload:${ctx.userId}`, 30, 60 * 60_000);
  const id = uuid.parse(c.req.param('id'));
  const db = c.get('db');
  const r = await db.one<any>('SELECT number, status FROM portal_requests WHERE tenant_id=$1 AND client_id=$2 AND id=$3', [ctx.tenantId, ctx.clientId, id]);
  if (!r) throw notFound();
  if (!['NEW', 'IN_REVIEW'].includes(r.status)) throw bad('INVALID_TRANSITION', 'Файлы добавляют к заявке до её рассмотрения');
  const len = Number(c.req.header('content-length') ?? 0);
  if (len > config.maxUploadBytes + 64 * 1024) throw bad('FILE_TOO_LARGE', `Файл больше ${config.maxUploadBytes / 1024 / 1024} МБ`);
  const form = await c.req.formData();
  const file = form.get('file');
  if (!(file instanceof File)) throw bad('FILE_REQUIRED', 'Выберите файл');
  if (file.size > config.maxUploadBytes) throw bad('FILE_TOO_LARGE', `Файл больше ${config.maxUploadBytes / 1024 / 1024} МБ`);
  const buf = Buffer.from(await file.arrayBuffer());
  const kind = sniff(buf);
  if (!kind) throw bad('FILE_TYPE', 'Допустимы PDF, JPEG, PNG, DOCX, XLSX');
  const key = `${ctx.tenantId}/${randomUUID()}`;
  await putFile(key, buf, kind.mime);
  const title = String(form.get('title') ?? '').trim().slice(0, 200) || `Файл к заявке ${r.number}`;
  const doc = await db.one<any>(
    `INSERT INTO documents (tenant_id, entity_type, entity_id, doc_type, title, original_name, mime, size_bytes, sha256, storage_key, uploaded_by, uploaded_by_client)
     VALUES ($1,'portal_request',$2,'OTHER',$3,$4,$5,$6,$7,$8,$9,true) RETURNING id`,
    [ctx.tenantId, id, title, file.name.slice(0, 200), kind.mime, buf.length, sha256(buf), key, ctx.userId]);
  await log(c, db, { action: 'document.uploaded', entityType: 'portal_request', entityId: id, changes: { documentId: doc.id, title, byClient: true } });
  return c.json({ id: doc.id }, 201);
});

// ── PORTAL-05. Документы ──
async function clientDocs(c: any, extra: string, params: unknown[]) {
  const ctx = P(c);
  // Видны: файлы, которые сотрудник явно открыл клиенту, по самому клиенту и его партиям; и собственные вложения клиента к заявкам
  return c.get('db').query(
    `SELECT d.id, d.title, d.doc_type, d.doc_number, to_char(d.doc_date,'YYYY-MM-DD') AS doc_date, to_char(d.valid_until,'YYYY-MM-DD') AS valid_until,
            d.original_name, d.mime, d.size_bytes, d.created_at, d.entity_type, d.uploaded_by_client,
            CASE d.entity_type WHEN 'svh_consignment' THEN k.number WHEN 'portal_request' THEN pr.number END AS entity_number
       FROM documents d
       LEFT JOIN svh_consignments k ON d.entity_type='svh_consignment' AND k.id=d.entity_id AND k.tenant_id=d.tenant_id
       LEFT JOIN portal_requests pr ON d.entity_type='portal_request' AND pr.id=d.entity_id AND pr.tenant_id=d.tenant_id
      WHERE d.tenant_id=$1 AND (
            (d.client_visible AND ((d.entity_type='client' AND d.entity_id=$2) OR (d.entity_type='svh_consignment' AND k.client_id=$2)))
         OR (d.entity_type='portal_request' AND pr.client_id=$2))
        ${extra ? `AND ${extra}` : ''}
      ORDER BY d.created_at DESC LIMIT 300`, [ctx.tenantId, ctx.clientId, ...params]);
}

portalRoutes.get('/:memberId/documents', async (c) => {
  requirePortal(P(c), 'portal.documents');
  return c.json({ items: await clientDocs(c, '', []) });
});

portalRoutes.post('/:memberId/documents/:id/link', async (c) => {
  const ctx = P(c);
  if (!ctx.perms.has('portal.documents') && !ctx.perms.has('portal.requests')) requirePortal(ctx, 'portal.documents');
  const id = uuid.parse(c.req.param('id'));
  const [d] = await clientDocs(c, 'd.id=$3', [id]);
  if (!d) throw notFound();
  const exp = Date.now() + 5 * 60_000;
  const payload = `p.${ctx.memberId}.${id}.${ctx.userId}.${exp}`;
  await log(c, c.get('db'), { action: 'document.link_issued', entityType: 'document', entityId: id, changes: { portal: true } });
  return c.json({ url: `/api/files/${Buffer.from(payload).toString('base64url')}.${sign(payload)}` });
});

/** Проверка доступа к файлу по ссылке кабинета (вызывается из /api/files). */
export async function portalCanReadDoc(db: any, userId: string, memberId: string, docId: string) {
  const ctx = await loadPortalCtx(db, userId, memberId).catch(() => null);
  if (!ctx || (!ctx.perms.has('portal.documents') && !ctx.perms.has('portal.requests'))) return null;
  const [d] = await clientDocs({ get: (k: string) => (k === 'pctx' ? ctx : db) }, 'd.id=$3', [docId]);
  return d ? ctx.tenantId : null;
}

// ── PORTAL-06. Финансы ──
portalRoutes.get('/:memberId/finance', async (c) => {
  const ctx = P(c);
  requirePortal(ctx, 'portal.finance');
  const db = c.get('db');
  const T = ctx.tenantId, K = ctx.clientId;
  const [charges, invoices, payments, recs] = await Promise.all([
    // Предварительные суммы (до утверждения) клиенту не показываем — только утверждённые и выставленные
    db.query<any>(
      `SELECT ch.id, ch.kind, to_char(ch.occurred_on,'YYYY-MM-DD') AS occurred_on, ch.quantity, ch.share, ch.total_minor::text, ch.status, s.name AS service_name, e.source_label, i.external_number AS invoice_number
         FROM fin_charges ch JOIN fin_services s ON s.id=ch.service_id LEFT JOIN fin_service_events e ON e.id=ch.event_id LEFT JOIN fin_invoices i ON i.id=ch.invoice_id
        WHERE ch.tenant_id=$1 AND ch.client_id=$2 AND ch.status IN ('APPROVED','INVOICED') ORDER BY ch.occurred_on DESC LIMIT 300`, [T, K]),
    db.query<any>(
      `SELECT i.id, i.external_number, to_char(i.issued_on,'YYYY-MM-DD') AS issued_on, to_char(i.due_on,'YYYY-MM-DD') AS due_on, i.currency, i.total_minor::text,
              ${INVOICE_PAID_SQL}::text AS paid_minor, le.name AS legal_entity_name, k.number AS contract_number
         FROM fin_invoices i JOIN legal_entities le ON le.id=i.legal_entity_id LEFT JOIN fin_contracts k ON k.id=i.contract_id
        WHERE i.tenant_id=$1 AND i.client_id=$2 AND i.status='ISSUED' ORDER BY i.issued_on DESC NULLS LAST LIMIT 200`, [T, K]),
    db.query<any>(
      `SELECT p.id, to_char(p.received_on,'YYYY-MM-DD') AS received_on, p.amount_minor::text, p.currency, p.method, p.reference
         FROM fin_payments p WHERE p.tenant_id=$1 AND p.client_id=$2 AND p.status='CONFIRMED' ORDER BY p.received_on DESC LIMIT 200`, [T, K]),
    db.query<any>(
      `SELECT r.id, r.number, r.status, to_char(r.period_from,'YYYY-MM-DD') AS period_from, to_char(r.period_to,'YYYY-MM-DD') AS period_to, r.total_minor::text, r.response_note, r.updated_at
         FROM fin_reconciliations r WHERE r.tenant_id=$1 AND r.client_id=$2 AND r.status <> 'DRAFT' ORDER BY r.created_at DESC LIMIT 100`, [T, K]),
  ]);
  const today = await tenantToday(db, T);
  const CH_KIND: Record<string, string> = { SERVICE: 'Услуга', DEMURRAGE: 'Простой', EXTERNAL_FEE: 'Внешний сбор', PENALTY: 'Неустойка', ADJUSTMENT: 'Корректировка' };
  return c.json({
    charges: charges.map((x) => ({ id: x.id, kind: CH_KIND[x.kind] ?? x.kind, occurredOn: x.occurred_on, quantity: x.quantity, share: x.share, totalMinor: x.total_minor,
      serviceName: x.service_name, source: x.source_label, status: x.status === 'INVOICED' ? 'В счёте' : 'Утверждено', invoiceNumber: x.invoice_number })),
    invoices: invoices.map((i) => {
      const remaining = BigInt(i.total_minor) - BigInt(i.paid_minor);
      return { id: i.id, number: i.external_number, issuedOn: i.issued_on, dueOn: i.due_on, currency: i.currency, totalMinor: i.total_minor, paidMinor: i.paid_minor,
        remainingMinor: (remaining > 0n ? remaining : 0n).toString(), legalEntity: i.legal_entity_name, contract: i.contract_number,
        payStatus: remaining <= 0n ? 'Оплачен' : BigInt(i.paid_minor) > 0n ? 'Оплачен частично' : 'Не оплачен',
        overdue: remaining > 0n && !!i.due_on && i.due_on < today };
    }),
    payments: payments.map((p) => ({ id: p.id, receivedOn: p.received_on, amountMinor: p.amount_minor, currency: p.currency, method: p.method === 'CASH' ? 'Наличные' : 'Банк', reference: p.reference })),
    reconciliations: recs.map((r) => ({ id: r.id, number: r.number, status: r.status, statusLabel: REC_LABEL[r.status] ?? r.status, periodFrom: r.period_from, periodTo: r.period_to,
      totalMinor: r.total_minor, canRespond: r.status === 'SENT_FOR_REVIEW', responseNote: r.response_note, updatedAt: r.updated_at })),
  });
});

portalRoutes.get('/:memberId/reconciliations/:id', async (c) => {
  const ctx = P(c);
  requirePortal(ctx, 'portal.finance');
  const id = uuid.parse(c.req.param('id'));
  const db = c.get('db');
  const r = await db.one<any>(`SELECT id, number, status, total_minor::text FROM fin_reconciliations WHERE tenant_id=$1 AND client_id=$2 AND id=$3 AND status <> 'DRAFT'`, [ctx.tenantId, ctx.clientId, id]);
  if (!r) throw notFound();
  const lines = await db.query<any>(
    `SELECT to_char(ch.occurred_on,'YYYY-MM-DD') AS occurred_on, ch.quantity, ch.total_minor::text, s.name AS service_name, e.source_label
       FROM fin_charges ch JOIN fin_services s ON s.id=ch.service_id LEFT JOIN fin_service_events e ON e.id=ch.event_id
      WHERE ch.reconciliation_id=$1 AND ch.client_id=$2 ORDER BY ch.occurred_on, s.name`, [id, ctx.clientId]);
  return c.json({ id: r.id, number: r.number, status: r.status, totalMinor: r.total_minor,
    lines: lines.map((l) => ({ occurredOn: l.occurred_on, quantity: l.quantity, totalMinor: l.total_minor, serviceName: l.service_name, source: l.source_label })) });
});

/** Ответ клиента по сверке: согласие или замечания. Это ответ клиента (ТЗ FIN-05), а не подтверждение оплаты. */
portalRoutes.post('/:memberId/reconciliations/:id/:cmd{agree|dispute}', async (c) => {
  const ctx = P(c);
  requirePortal(ctx, 'portal.finance');
  const id = uuid.parse(c.req.param('id'));
  const cmd = c.req.param('cmd') as 'agree' | 'dispute';
  const b = z.object({ note: z.string().trim().max(1000).optional() }).parse(await c.req.json().catch(() => ({})));
  if (cmd === 'dispute' && (!b.note || b.note.length < 3)) throw bad('VALIDATION', 'Опишите, что не так в сверке', [{ path: 'note', message: 'Опишите замечания' }]);
  const db = c.get('db');
  const user = await db.one<any>('SELECT name FROM users WHERE id=$1', [ctx.userId]);
  await db.tx(async (q) => {
    const r = await q.one<any>('SELECT number, status FROM fin_reconciliations WHERE tenant_id=$1 AND client_id=$2 AND id=$3 FOR UPDATE', [ctx.tenantId, ctx.clientId, id]);
    if (!r) throw notFound();
    if (r.status !== 'SENT_FOR_REVIEW') throw bad('INVALID_TRANSITION', 'Сверка уже не ждёт ответа');
    const note = `Ответ через кабинет клиента: ${user.name}, ${new Date().toLocaleString('ru-RU', { timeZone: 'Asia/Almaty' })}. ${cmd === 'agree' ? 'Согласовано' : 'Замечания'}${b.note ? `: ${b.note}` : ''}`;
    await q.query(`UPDATE fin_reconciliations SET status=$2, response_note=$3, updated_at=now() WHERE id=$1`, [id, cmd === 'agree' ? 'AGREED' : 'DISPUTED', note]);
    await log(c, q, { action: `finance.reconciliation_${cmd}`, entityType: 'fin_reconciliation', entityId: id, changes: { note: b.note ?? null, viaPortal: true } });
    for (const u of await staffWithPerm(q, ctx.tenantId, ['charge.approve', 'invoice.record'])) {
      await notify(q, { tenantId: ctx.tenantId, userId: u, kind: 'FINANCE', title: `Сверка ${r.number}: клиент ${cmd === 'agree' ? 'согласовал' : 'прислал замечания'}`, body: ctx.clientName, link: `/finance?tab=reconciliations`, dedupeKey: `rec-resp:${id}:${Date.now()}` });
    }
  });
  return c.json({ ok: true });
});

// ── PORTAL-07. Команда клиента ──
portalRoutes.get('/:memberId/team', async (c) => {
  const ctx = P(c);
  requirePortal(ctx, 'portal.team');
  const db = c.get('db');
  const members = await db.query<any>(
    `SELECT cm.id, cm.perms, cm.created_at, cm.last_used_at, u.name, u.email, (cm.user_id=$3) AS is_me
       FROM client_members cm JOIN users u ON u.id=cm.user_id WHERE cm.tenant_id=$1 AND cm.client_id=$2 AND cm.status='ACTIVE' ORDER BY u.name`, [ctx.tenantId, ctx.clientId, ctx.userId]);
  const invitations = await db.query<any>(
    `SELECT id, email, name, perms, expires_at, created_at FROM client_invitations
      WHERE tenant_id=$1 AND client_id=$2 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at DESC`, [ctx.tenantId, ctx.clientId]);
  return c.json({ members, invitations, permissions: PORTAL_PERMISSIONS, templates: PORTAL_ROLE_TEMPLATES });
});

portalRoutes.post('/:memberId/team/invite', async (c) => {
  const ctx = P(c);
  requirePortal(ctx, 'portal.team');
  rateLimit(`portal:invite:${ctx.userId}`, 20, 60 * 60_000);
  const b = z.object({ email: z.string().trim().toLowerCase().email().max(200), name: z.string().trim().max(120).nullish(), perms: z.array(z.string()).min(1) }).parse(await c.req.json());
  const res = await c.get('db').tx(async (q) => {
    const r = await createClientInvitation(q, { tenantId: ctx.tenantId, clientId: ctx.clientId, email: b.email, name: b.name, perms: b.perms, invitedBy: ctx.userId, from: 'CLIENT' });
    await log(c, q, { action: 'portal.invited', entityType: 'client', entityId: ctx.clientId, changes: { email: b.email, perms: b.perms, from: 'CLIENT' } });
    return r;
  });
  return c.json({ id: res.id, ...(config.isProd ? {} : { devToken: res.token }) }, 201);
});

async function assertKeepsAdmin(q: any, ctx: PortalCtx, memberId: string, nextPerms: string[] | null) {
  if (nextPerms && nextPerms.includes('portal.team')) return;
  const others = await q.one(`SELECT count(*)::int AS n FROM client_members WHERE client_id=$1 AND status='ACTIVE' AND 'portal.team' = ANY(perms) AND id<>$2`, [ctx.clientId, memberId]);
  if (others.n === 0) throw new AppError(409, 'LAST_TEAM_ADMIN', 'В кабинете должен остаться хотя бы один человек с правом управлять командой');
}

portalRoutes.put('/:memberId/team/:id', async (c) => {
  const ctx = P(c);
  requirePortal(ctx, 'portal.team');
  const id = uuid.parse(c.req.param('id'));
  const perms = cleanPerms(z.object({ perms: z.array(z.string()).min(1) }).parse(await c.req.json()).perms);
  await c.get('db').tx(async (q) => {
    const m = await q.one<any>(`SELECT id FROM client_members WHERE tenant_id=$1 AND client_id=$2 AND id=$3 AND status='ACTIVE' FOR UPDATE`, [ctx.tenantId, ctx.clientId, id]);
    if (!m) throw notFound();
    await assertKeepsAdmin(q, ctx, id, perms);
    await q.query('UPDATE client_members SET perms=$2 WHERE id=$1', [id, perms]);
    await log(c, q, { action: 'portal.member_updated', entityType: 'client', entityId: ctx.clientId, changes: { memberId: id, perms } });
  });
  return c.json({ ok: true });
});

portalRoutes.post('/:memberId/team/:id/revoke', async (c) => {
  const ctx = P(c);
  requirePortal(ctx, 'portal.team');
  const id = uuid.parse(c.req.param('id'));
  await c.get('db').tx(async (q) => {
    const m = await q.one<any>(`SELECT id FROM client_members WHERE tenant_id=$1 AND client_id=$2 AND id=$3 AND status='ACTIVE' FOR UPDATE`, [ctx.tenantId, ctx.clientId, id]);
    if (!m) throw notFound();
    await assertKeepsAdmin(q, ctx, id, null);
    await q.query(`UPDATE client_members SET status='REVOKED', revoked_at=now(), revoked_by=$2 WHERE id=$1`, [id, ctx.userId]);
    await log(c, q, { action: 'portal.member_revoked', entityType: 'client', entityId: ctx.clientId, changes: { memberId: id } });
  });
  return c.json({ ok: true });
});

portalRoutes.post('/:memberId/team/invitations/:id/revoke', async (c) => {
  const ctx = P(c);
  requirePortal(ctx, 'portal.team');
  const id = uuid.parse(c.req.param('id'));
  const r = await c.get('db').one<any>(`UPDATE client_invitations SET revoked_at=now() WHERE tenant_id=$1 AND client_id=$2 AND id=$3 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id`, [ctx.tenantId, ctx.clientId, id]);
  if (!r) throw notFound();
  await log(c, c.get('db'), { action: 'portal.invitation_revoked', entityType: 'client', entityId: ctx.clientId, changes: { invitationId: id } });
  return c.json({ ok: true });
});

// ── Уведомления кабинета ──
portalRoutes.get('/:memberId/notifications', async (c) => {
  const ctx = P(c);
  const items = await c.get('db').query(
    `SELECT id, title, body, link, read_at, created_at FROM notifications WHERE tenant_id=$1 AND user_id=$2 AND kind LIKE 'PORTAL%' ORDER BY created_at DESC LIMIT 100`, [ctx.tenantId, ctx.userId]);
  return c.json({ items });
});
portalRoutes.post('/:memberId/notifications/read', async (c) => {
  const ctx = P(c);
  await c.get('db').query(`UPDATE notifications SET read_at=now() WHERE tenant_id=$1 AND user_id=$2 AND kind LIKE 'PORTAL%' AND read_at IS NULL`, [ctx.tenantId, ctx.userId]);
  return c.json({ ok: true });
});

export { notifyClient };
