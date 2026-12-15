import { Hono } from 'hono';
import { z } from 'zod';
import type { Env, C } from '../app.ts';
import type { Q } from '../db.ts';
import { AppError, bad, conflict, notFound, forbidden } from '../lib.ts';
import { audit, notify, requirePerm, requireSite, nextNumber, type MemberCtx } from '../services.ts';
import { svhFinanceReadiness } from '../finance.ts';
import type { Permission } from '../rbac.ts';

/**
 * Этап C — СВХ (Регламент §1, §2, §4). Система фиксирует факты, источники и ответственных.
 * Кеден, инспектор и бухгалтерия — внешние процессы: здесь только их подтверждённые результаты, внесённые вручную.
 * Выдача, выгрузка и отметки проверяются на сервере в транзакции; роль владельца проверки не обходит.
 */
export const svhRoutes = new Hono<Env>();

const uuid = z.string().uuid();
const opt = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const reqText = (max: number, msg: string) => z.string().trim().min(2, msg).max(max);
const ctxOf = (c: C) => c.get('ctx');
export const TIMER_HOURS = 2;
/** Допуск сверки веса ДТ с фактом. Пилотная настройка; количество мест сверяется точно. */
export const DT_WEIGHT_TOLERANCE = 0.001;
const STORAGE_TYPES = ['CUSTOMS_ZONE', 'COVERED_WAREHOUSE', 'OPEN_YARD', 'PLACE'];

function sitesFilter(c: C, siteId?: string) {
  const ctx = ctxOf(c);
  return siteId ? (ctx.siteIds.includes(siteId) ? [siteId] : []) : ctx.siteIds;
}
async function svhSite(c: C, q: Q, siteId: string) {
  const ctx = ctxOf(c);
  requireSite(ctx, siteId);
  const s = await q.one<any>('SELECT id, modules FROM sites WHERE tenant_id=$1 AND id=$2', [ctx.tenant.id, siteId]);
  if (!s) throw notFound('Объект не найден');
  if (!s.modules.includes('SVH')) throw bad('MODULE_DISABLED', 'На объекте не подключён модуль СВХ');
}
async function siteResource(q: Q, ctx: MemberCtx, siteId: string, id: string, types: string[]) {
  const r = await q.one<any>('SELECT id, type FROM resources WHERE tenant_id=$1 AND site_id=$2 AND id=$3 AND is_active', [ctx.tenant.id, siteId, id]);
  if (!r || !types.includes(r.type)) throw bad('VALIDATION', 'Ресурс не найден на объекте или не подходит по типу');
}
async function member(q: Q, ctx: MemberCtx, userId: string) {
  if (!(await q.one(`SELECT 1 FROM memberships WHERE tenant_id=$1 AND user_id=$2 AND status='ACTIVE'`, [ctx.tenant.id, userId]))) throw bad('VALIDATION', 'Представитель СВХ должен быть сотрудником предприятия');
}
const log = (c: C, q: Q, e: Omit<Parameters<typeof audit>[1], 'tenantId' | 'actor'>) =>
  audit(q, { tenantId: ctxOf(c).tenant.id, actor: ctxOf(c).userId, reqId: c.get('reqId'), ip: c.get('ip'), ...e });

// ── Таймер 2 часа: старт — подтверждённое размещение в зоне СВХ, финиш — подтверждение регистрации ──
export function timerOf(a: any) {
  if (!a.zone_entered_at) return { state: 'NOT_STARTED' as const };
  const deadline = new Date(new Date(a.zone_entered_at).getTime() + TIMER_HOURS * 3600_000);
  if (a.registration_confirmed_at) {
    return { state: 'DONE' as const, deadline: deadline.toISOString(), late: new Date(a.registration_confirmed_at) > deadline };
  }
  const left = deadline.getTime() - Date.now();
  return { state: left < 0 ? ('OVERDUE' as const) : left < 30 * 60_000 ? ('WARNING' as const) : ('RUNNING' as const), deadline: deadline.toISOString(), minutesLeft: Math.round(left / 60_000) };
}

async function latestConfirmation(q: Q, consignmentId: string, type: 'UNLOAD' | 'RELEASE') {
  return q.one<any>(`SELECT * FROM svh_customs_confirmations WHERE consignment_id=$1 AND type=$2 ORDER BY created_at DESC, id DESC LIMIT 1`, [consignmentId, type]);
}
const confStatus = (r: any) => (r ? r.status : 'NOT_REQUESTED');

export interface Check { key: string; label: string; ok: boolean; reason?: string }

/** Условия начала штатной выгрузки (SVH-03). Одна функция — для экрана и для команды. */
export async function unloadReadiness(q: Q, k: any): Promise<Check[]> {
  const unload = await latestConfirmation(q, k.id, 'UNLOAD');
  return [
    { key: 'kind', label: 'Партия размещается на СВХ', ok: k.kind === 'FOR_SVH', reason: k.kind !== 'FOR_SVH' ? 'Груз следует дальше транзитом' : undefined },
    { key: 'placement', label: 'Груз в транспорте', ok: k.placement === 'IN_TRANSPORT', reason: k.placement !== 'IN_TRANSPORT' ? 'Груз уже выгружен или выдан' : undefined },
    { key: 'transit', label: 'Транзит закрыт в Кеден', ok: k.transit_status === 'CLOSED_CONFIRMED', reason: k.transit_status !== 'CLOSED_CONFIRMED' ? 'Закрытие транзита не зафиксировано' : undefined },
    { key: 'unload', label: 'Инспектор подтвердил выгрузку', ok: confStatus(unload) === 'CONFIRMED', reason: confStatus(unload) !== 'CONFIRMED' ? 'Нет подтверждения инспектора (сообщение клиента или брокера его не заменяет)' : undefined },
  ];
}

/** Чек-лист готовности к физической выдаче (SVH-06). Сервер повторяет его в транзакции перед записью. */
export async function issueReadiness(q: Q, k: any): Promise<Check[]> {
  const release = await latestConfirmation(q, k.id, 'RELEASE');
  const inc = await q.one<any>(`SELECT count(*)::int AS n FROM svh_incidents WHERE consignment_id=$1 AND blocking AND status<>'RESOLVED'`, [k.id]);
  const op = await q.one<any>(`SELECT count(*)::int AS n FROM svh_operations WHERE consignment_id=$1 AND status='STARTED'`, [k.id]);
  const docsOk = k.clearance_status === 'KEDEN_RECORDED' && k.dt_check === 'MATCHED' && inc.n === 0;
  const fin = await svhFinanceReadiness(q, k); // ручное подтверждение, договор постоплаты или оплаченные счета (этап D)
  return [
    {
      key: 'documents', label: 'Документы', ok: docsOk,
      reason: k.clearance_status !== 'KEDEN_RECORDED' ? 'Оформление не завершено' : k.dt_check !== 'MATCHED' ? (k.dt_check === 'MISMATCH' ? 'ДТ не совпадает с данными партии' : 'ДТ не сверена') : inc.n ? `Открытых блокирующих инцидентов: ${inc.n}` : undefined,
    },
    { key: 'customs', label: 'Таможня: подтверждение выпуска', ok: confStatus(release) === 'CONFIRMED', reason: { NOT_REQUESTED: 'Подтверждение выпуска не запрошено', PENDING: 'Ожидает инспектора', DENIED: 'Выпуск не разрешён', REVOKED: 'Подтверждение выпуска отозвано', CONFIRMED: undefined }[confStatus(release) as string] },
    { key: 'keden', label: 'Кеден: отметка о выпуске', ok: !!k.keden_release_mark_at, reason: !k.keden_release_mark_at ? 'Внешняя отметка не зафиксирована' : undefined },
    { key: 'finance', label: fin.ok && fin.basis ? `Финансы: ${fin.basis.toLowerCase()}` : 'Финансы', ok: fin.ok, reason: fin.reason },
    { key: 'recipient', label: 'Получатель', ok: ['NOT_REQUIRED', 'CONFIRMED'].includes(k.recipient_check), reason: k.recipient_check === 'NOT_CHECKED' ? 'Полномочия получателя не проверены' : undefined },
    {
      key: 'operation', label: 'Операция', ok: k.kind === 'FOR_SVH' && ['STORED', 'IN_TRANSPORT'].includes(k.placement) && op.n === 0,
      reason: k.placement === 'ISSUED' ? 'Партия уже выдана' : k.kind !== 'FOR_SVH' ? 'Транзитный груз не выдаётся со склада' : op.n ? 'Идёт грузовая операция' : undefined,
    },
  ];
}

/** Агрегированное состояние для списков. Не заменяет исходные измерения. */
export function aggregateState(k: any, hasBlocking: boolean, release: string, unload: string, financeOk?: boolean) {
  if (k.placement === 'ISSUED') return 'ISSUED';
  if (k.placement === 'ONWARD_TRANSIT') return 'ONWARD';
  if (hasBlocking || k.dt_check === 'MISMATCH') return 'PROBLEM';
  if (k.clearance_status !== 'KEDEN_RECORDED') return 'WAITING_DOCUMENTS';
  if (k.placement === 'IN_TRANSPORT' && unload !== 'CONFIRMED') return 'WAITING_UNLOAD';
  if (release !== 'CONFIRMED' || !k.keden_release_mark_at || k.dt_check !== 'MATCHED') return 'WAITING_RELEASE';
  if (!(financeOk ?? ['PAID_CONFIRMED', 'POSTPAY_CONTRACT'].includes(k.finance_status))) return 'WAITING_PAYMENT';
  return 'READY';
}

// ═══════════ SVH-01. Прибытия ═══════════
const consignmentInput = z.object({
  clientId: uuid, payerClientId: uuid.optional().nullable(), brokerId: uuid.optional().nullable(), legalEntityId: uuid.optional().nullable(),
  kind: z.enum(['FOR_SVH', 'ONWARD_TRANSIT']), goods: reqText(500, 'Укажите наименование товаров'), hsCodes: z.array(z.string().trim().regex(/^\d{4,10}$/, 'Код ТН ВЭД — 4–10 цифр')).max(50).default([]),
  weightKg: z.number().positive().max(1e8).optional().nullable(), packages: z.number().int().positive().max(1e6).optional().nullable(),
  itemsCount: z.number().int().positive().max(1e7).optional().nullable(), packaging: opt(100), note: opt(1000),
});

svhRoutes.post('/arrivals', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'svh.receive');
  const b = z.object({
    siteId: uuid, kind: z.enum(['TRUCK', 'WAGON', 'PARCEL']), truckNumber: opt(20), trailerNumber: opt(20), driverName: opt(120), driverPhone: opt(30),
    wagonVisitId: uuid.optional().nullable(), arrivedAt: z.string().datetime({ offset: true }),
    placement: z.enum(['OUTSIDE_SITE', 'ON_SITE_OUTSIDE_CUSTOMS_ZONE', 'IN_CUSTOMS_ZONE']), zoneResourceId: uuid.optional().nullable(), gateResourceId: uuid.optional().nullable(),
    sealNumber: opt(60), sealAbsentReason: opt(300), parcelMatchesDocument: z.boolean().optional().nullable(), note: opt(1000),
    consignments: z.array(consignmentInput).min(1, 'Нужна хотя бы одна партия').max(50),
  }).parse(await c.req.json());
  const db = c.get('db');
  await svhSite(c, db, b.siteId);
  if (b.kind === 'TRUCK' && !b.truckNumber) throw bad('VALIDATION', 'Укажите номер тягача', [{ path: 'truckNumber', message: 'Нужен номер' }]);
  if (b.kind !== 'PARCEL' && !b.sealNumber && !b.sealAbsentReason) throw bad('VALIDATION', 'Укажите номер пломбы или причину её отсутствия', [{ path: 'sealNumber', message: 'Номер или причина' }]);
  if (b.placement === 'IN_CUSTOMS_ZONE' && !b.zoneResourceId) throw bad('VALIDATION', 'Укажите зону хранения', [{ path: 'zoneResourceId', message: 'Нужна зона' }]);
  if (Date.parse(b.arrivedAt) > Date.now() + 5 * 60_000) throw bad('VALIDATION', 'Время прибытия в будущем');
  const res = await db.tx(async (q) => {
    if (b.zoneResourceId) await siteResource(q, ctx, b.siteId, b.zoneResourceId, ['CUSTOMS_ZONE']);
    if (b.gateResourceId) await siteResource(q, ctx, b.siteId, b.gateResourceId, ['GATE']);
    if (b.kind === 'WAGON') {
      if (!b.wagonVisitId) throw bad('VALIDATION', 'Выберите вагон на объекте — физический вагон не дублируется');
      const v = await q.one(`SELECT 1 FROM wagon_visits WHERE tenant_id=$1 AND id=$2 AND site_id=$3 AND status='ON_SITE'`, [ctx.tenant.id, b.wagonVisitId, b.siteId]);
      if (!v) throw bad('VALIDATION', 'Вагон не найден на объекте');
    }
    for (const k of b.consignments) {
      if (!(await q.one('SELECT 1 FROM clients WHERE tenant_id=$1 AND id=$2', [ctx.tenant.id, k.clientId]))) throw bad('VALIDATION', 'Клиент не найден');
      if (k.payerClientId && !(await q.one('SELECT 1 FROM clients WHERE tenant_id=$1 AND id=$2', [ctx.tenant.id, k.payerClientId]))) throw bad('VALIDATION', 'Плательщик не найден');
      if (k.brokerId && !(await q.one('SELECT 1 FROM brokers WHERE tenant_id=$1 AND id=$2', [ctx.tenant.id, k.brokerId]))) throw bad('VALIDATION', 'Брокер не найден');
    }
    const number = await nextNumber(q, ctx.tenant.id, 'svh_arrivals', 'Т');
    const inZone = b.placement === 'IN_CUSTOMS_ZONE';
    const a = await q.one<any>(
      `INSERT INTO svh_arrivals (tenant_id, site_id, number, kind, truck_number, trailer_number, driver_name, driver_phone, wagon_visit_id, arrived_at, placement,
                                 zone_resource_id, gate_resource_id, zone_entered_at, zone_confirmed_by, seal_number, seal_absent_reason, parcel_matches_document, reseal_required, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING id, number`,
      [ctx.tenant.id, b.siteId, number, b.kind, b.truckNumber?.toUpperCase() ?? null, b.trailerNumber?.toUpperCase() ?? null, b.driverName, b.driverPhone, b.wagonVisitId ?? null, b.arrivedAt, b.placement,
        b.zoneResourceId ?? null, b.gateResourceId ?? null, inZone ? new Date().toISOString() : null, inZone ? ctx.userId : null, b.sealNumber, b.sealAbsentReason, b.parcelMatchesDocument ?? null,
        b.consignments.some((k) => k.kind === 'ONWARD_TRANSIT'), b.note, ctx.userId],
    );
    const ids: string[] = [];
    for (const k of b.consignments) {
      const kn = await nextNumber(q, ctx.tenant.id, 'svh_consignments', 'П');
      const r = await q.one<any>(
        `INSERT INTO svh_consignments (tenant_id, site_id, arrival_id, number, kind, client_id, payer_client_id, broker_id, legal_entity_id, goods, hs_codes, declared_weight_kg, packages, items_count, packaging, placement, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
        [ctx.tenant.id, b.siteId, a.id, kn, k.kind, k.clientId, k.payerClientId ?? null, k.brokerId ?? null, k.legalEntityId ?? null, k.goods, k.hsCodes, k.weightKg ?? null, k.packages ?? null,
          k.itemsCount ?? null, k.packaging, k.kind === 'ONWARD_TRANSIT' ? 'ONWARD_TRANSIT' : 'IN_TRANSPORT', k.note, ctx.userId]);
      ids.push(r.id);
    }
    await log(c, q, { action: 'svh_arrival.created', entityType: 'svh_arrival', entityId: a.id, changes: { ...b, consignments: b.consignments.length } });
    return { id: a.id, number: a.number, consignmentIds: ids };
  });
  return c.json(res, 201);
});

const ARRIVAL_COLS = `a.*, s.name AS site_name, z.code AS zone_code, z.name AS zone_name, g.code AS gate_code, g.name AS gate_name, w.number AS wagon_number,
  (SELECT count(*)::int FROM svh_consignments k WHERE k.arrival_id=a.id) AS consignments_count,
  (SELECT string_agg(DISTINCT cl.legal_name, ', ') FROM svh_consignments k JOIN clients cl ON cl.id=k.client_id WHERE k.arrival_id=a.id) AS clients`;
const ARRIVAL_FROM = `FROM svh_arrivals a JOIN sites s ON s.id=a.site_id LEFT JOIN resources z ON z.id=a.zone_resource_id LEFT JOIN resources g ON g.id=a.gate_resource_id
  LEFT JOIN wagon_visits wv ON wv.id=a.wagon_visit_id LEFT JOIN wagons w ON w.id=wv.wagon_id`;

svhRoutes.get('/arrivals', async (c) => {
  requirePerm(ctxOf(c), 'svh.read');
  const status = c.req.query('status') ?? 'ACTIVE';
  const rows = await c.get('db').query<any>(
    `SELECT ${ARRIVAL_COLS} ${ARRIVAL_FROM} WHERE a.tenant_id=$1 AND a.site_id = ANY($2::uuid[]) AND ($3='ALL' OR ($3='ACTIVE' AND a.placement<>'LEFT_SITE') OR a.placement=$3)
      ORDER BY a.arrived_at DESC LIMIT 200`, [ctxOf(c).tenant.id, sitesFilter(c, c.req.query('siteId')), status]);
  return c.json({ items: rows.map((a) => ({ ...a, timer: timerOf(a) })) });
});

svhRoutes.get('/arrivals/:id', async (c) => {
  requirePerm(ctxOf(c), 'svh.read');
  const db = c.get('db');
  const a = await db.one<any>(`SELECT ${ARRIVAL_COLS} ${ARRIVAL_FROM} WHERE a.tenant_id=$1 AND a.id=$2`, [ctxOf(c).tenant.id, uuid.parse(c.req.param('id'))]);
  if (!a) throw notFound();
  requireSite(ctxOf(c), a.site_id);
  const consignments = await db.query(
    `SELECT k.id, k.number, k.kind, k.goods, k.placement, k.clearance_status, k.declared_weight_kg, k.packages, k.client_notified_at, cl.legal_name AS client_name
       FROM svh_consignments k JOIN clients cl ON cl.id=k.client_id WHERE k.arrival_id=$1 ORDER BY k.number`, [a.id]);
  return c.json({ ...a, timer: timerOf(a), consignments, exitChecks: await exitReadiness(db, a) });
});

/** Контроль выезда транспорта (SVH-03, QA-17/18). Выезд транспорта не равен выдаче партий. */
async function exitReadiness(q: Q, a: any): Promise<Check[]> {
  const ks = await q.query<any>('SELECT kind, placement FROM svh_consignments WHERE arrival_id=$1', [a.id]);
  const notUnloaded = ks.filter((k) => k.kind === 'FOR_SVH' && k.placement === 'IN_TRANSPORT').length;
  const checks: Check[] = [
    { key: 'cargo', label: 'Груз для СВХ выгружен или выдан', ok: notUnloaded === 0, reason: notUnloaded ? `Партий в транспорте: ${notUnloaded}` : undefined },
  ];
  if (a.reseal_required) {
    checks.push(
      { key: 'seal', label: 'Новая пломба наложена', ok: !!a.new_seal_number, reason: !a.new_seal_number ? 'Номер новой пломбы не внесён' : undefined },
      { key: 'photo', label: 'Фото новой пломбы передано инспектору', ok: !!a.reseal_photo_sent_at },
      { key: 'registered', label: 'Номер пломбы зарегистрирован у инспектора', ok: !!a.reseal_registered_at },
      { key: 'docs', label: 'Документы переданы водителю', ok: !!a.docs_to_driver_at },
    );
  }
  return checks;
}

svhRoutes.post('/arrivals/:id/:cmd', async (c) => {
  const ctx = ctxOf(c);
  const cmd = c.req.param('cmd');
  const id = uuid.parse(c.req.param('id'));
  const body: any = await c.req.json().catch(() => ({}));
  const PERM: Record<string, Permission> = {
    'enter-zone': 'svh.receive', 'set-gate': 'svh.receive', 'photos-sent': 'svh.receive', 'confirm-registration': 'svh.customs.record',
    'reseal-seal': 'svh.handling.execute', 'reseal-photo-sent': 'svh.handling.execute', 'reseal-registered': 'svh.customs.record', 'docs-to-driver': 'svh.receive', leave: 'svh.receive',
  };
  if (!PERM[cmd]) throw notFound();
  requirePerm(ctx, PERM[cmd]);
  const result = await c.get('db').tx(async (q) => {
    const a = await q.one<any>('SELECT * FROM svh_arrivals WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [ctx.tenant.id, id]);
    if (!a) throw notFound();
    requireSite(ctx, a.site_id);
    if (a.placement === 'LEFT_SITE') throw bad('ARRIVAL_CLOSED', 'Транспорт уже покинул территорию');
    const set = (sql: string, params: unknown[]) => q.query(`UPDATE svh_arrivals SET ${sql}, updated_at=now(), version=version+1 WHERE id=$1`, [id, ...params]);
    if (cmd === 'enter-zone') {
      const b = z.object({ zoneResourceId: uuid }).parse(body);
      if (a.placement === 'IN_CUSTOMS_ZONE') throw bad('INVALID_TRANSITION', 'Транспорт уже в зоне');
      await siteResource(q, ctx, a.site_id, b.zoneResourceId, ['CUSTOMS_ZONE']);
      // Старт таймера — только с подтверждённого размещения в зоне (QA-12)
      await set(`placement='IN_CUSTOMS_ZONE', zone_resource_id=$2, zone_entered_at=now(), zone_confirmed_by=$3`, [b.zoneResourceId, ctx.userId]);
    } else if (cmd === 'set-gate') {
      const b = z.object({ gateResourceId: uuid }).parse(body);
      await siteResource(q, ctx, a.site_id, b.gateResourceId, ['GATE']);
      await set('gate_resource_id=$2', [b.gateResourceId]);
    } else if (cmd === 'photos-sent') {
      const b = z.object({ channel: reqText(60, 'Укажите канал'), recipient: reqText(120, 'Кому передано') }).parse(body);
      await set('photos_sent_at=now(), photos_sent_channel=$2, photos_sent_to=$3', [b.channel, b.recipient]);
    } else if (cmd === 'confirm-registration') {
      if (!a.zone_entered_at) throw bad('INVALID_TRANSITION', 'Транспорт ещё не размещён в зоне СВХ');
      await set('registration_confirmed_at=now(), registration_confirmed_by=$2', [ctx.userId]);
    } else if (cmd === 'reseal-seal') {
      const b = z.object({ newSealNumber: reqText(60, 'Укажите номер пломбы') }).parse(body);
      if (!a.reseal_required) throw bad('VALIDATION', 'Повторное пломбирование не требуется');
      await set('new_seal_number=$2', [b.newSealNumber]);
    } else if (cmd === 'reseal-photo-sent') {
      if (!a.new_seal_number) throw bad('INVALID_TRANSITION', 'Сначала внесите номер новой пломбы');
      await set('reseal_photo_sent_at=now()', []);
    } else if (cmd === 'reseal-registered') {
      if (!a.reseal_photo_sent_at) throw bad('INVALID_TRANSITION', 'Сначала передайте фото пломбы инспектору');
      await set('reseal_registered_at=now()', []);
    } else if (cmd === 'docs-to-driver') {
      await set('docs_to_driver_at=now()', []);
    } else if (cmd === 'leave') {
      const checks = await exitReadiness(q, a);
      const failed = checks.filter((x) => !x.ok);
      if (failed.length) throw new AppError(409, 'EXIT_BLOCKED', `Контроль выезда не завершён: ${failed.map((f) => f.label.toLowerCase()).join('; ')}`, { checks });
      await set(`placement='LEFT_SITE', left_at=now()`, []);
    }
    await log(c, q, { action: `svh_arrival.${cmd}`, entityType: 'svh_arrival', entityId: id, changes: body });
    return { ok: true };
  });
  return c.json(result);
});

svhRoutes.get('/gates', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'svh.read');
  const siteId = uuid.parse(c.req.query('siteId'));
  requireSite(ctx, siteId);
  // Подсказка: правила объекта — в примечании ворот (например, «Пилот: выгрузка»). Номера ворот не зашиты в код.
  const rows = await c.get('db').query<any>(
    `SELECT r.id, r.code, r.name, r.constraints_note,
            (SELECT a.number FROM svh_arrivals a WHERE a.gate_resource_id=r.id AND a.placement<>'LEFT_SITE' ORDER BY a.arrived_at DESC LIMIT 1) AS busy_by
       FROM resources r WHERE r.tenant_id=$1 AND r.site_id=$2 AND r.type='GATE' AND r.is_active ORDER BY r.sort_order, r.code`, [ctx.tenant.id, siteId]);
  const zones = await c.get('db').query(`SELECT id, code, name, capacity_value, capacity_unit FROM resources WHERE tenant_id=$1 AND site_id=$2 AND type='CUSTOMS_ZONE' AND is_active ORDER BY sort_order`, [ctx.tenant.id, siteId]);
  const storage = await c.get('db').query(`SELECT id, code, name, type, capacity_unit, capacity_value FROM resources WHERE tenant_id=$1 AND site_id=$2 AND type = ANY($3::text[]) AND is_active ORDER BY sort_order`, [ctx.tenant.id, siteId, STORAGE_TYPES]);
  return c.json({ gates: rows, zones, storage, suggested: rows.find((g) => !g.busy_by)?.id ?? null });
});

// ═══════════ SVH-02…06. Партии ═══════════
const K_COLS = `k.*, to_char(k.short_decl_date,'YYYY-MM-DD') AS short_decl_date, cl.legal_name AS client_name, pc.legal_name AS payer_name, b.name AS broker_name, b.phone AS broker_phone,
  le.name AS legal_entity_name, r.code AS storage_code, r.name AS storage_name, a.number AS arrival_number, a.kind AS arrival_kind, a.truck_number, a.placement AS arrival_placement, s.name AS site_name`;
const K_FROM = `FROM svh_consignments k JOIN clients cl ON cl.id=k.client_id LEFT JOIN clients pc ON pc.id=k.payer_client_id LEFT JOIN brokers b ON b.id=k.broker_id
  LEFT JOIN legal_entities le ON le.id=k.legal_entity_id LEFT JOIN resources r ON r.id=k.storage_resource_id JOIN svh_arrivals a ON a.id=k.arrival_id JOIN sites s ON s.id=k.site_id`;

export async function listConsignments(q: Q, tenantId: string, siteIds: string[]) {
  const rows = await q.query<any>(
    `SELECT ${K_COLS},
            (SELECT status FROM svh_customs_confirmations x WHERE x.consignment_id=k.id AND x.type='UNLOAD' ORDER BY x.created_at DESC, x.id DESC LIMIT 1) AS unload_status,
            (SELECT status FROM svh_customs_confirmations x WHERE x.consignment_id=k.id AND x.type='RELEASE' ORDER BY x.created_at DESC, x.id DESC LIMIT 1) AS release_status,
            (SELECT count(*)::int FROM svh_incidents i WHERE i.consignment_id=k.id AND i.blocking AND i.status<>'RESOLVED') AS blocking_incidents,
            a.zone_entered_at, a.registration_confirmed_at
       ${K_FROM} WHERE k.tenant_id=$1 AND k.site_id = ANY($2::uuid[]) ORDER BY k.created_at DESC LIMIT 1000`, [tenantId, siteIds]);
  // Плательщики с действующим договором постоплаты — для статуса «ждут оплаты» в списках (подробно — в карточке)
  const postpay = new Set((await q.query<{ client_id: string }>(
    `SELECT DISTINCT client_id FROM fin_contracts WHERE tenant_id=$1 AND status='ACTIVE' AND settlement='POSTPAY' AND valid_from <= CURRENT_DATE AND (valid_to IS NULL OR valid_to >= CURRENT_DATE)`, [tenantId])).map((r) => r.client_id));
  const finOk = (k: any) => k.finance_status !== 'BLOCKED' && (['PAID_CONFIRMED', 'POSTPAY_CONTRACT'].includes(k.finance_status) || postpay.has(k.payer_client_id ?? k.client_id));
  return rows.map((k) => ({
    ...k,
    unload_status: k.unload_status ?? 'NOT_REQUESTED', release_status: k.release_status ?? 'NOT_REQUESTED',
    state: aggregateState(k, k.blocking_incidents > 0, k.release_status ?? 'NOT_REQUESTED', k.unload_status ?? 'NOT_REQUESTED', finOk(k)),
    timer: k.kind === 'FOR_SVH' ? timerOf(k) : { state: 'NOT_STARTED' },
  }));
}

const TAB_FILTER: Record<string, (k: any) => boolean> = {
  clearance: (k) => !['ISSUED', 'ONWARD_TRANSIT'].includes(k.placement) && k.clearance_status !== 'KEDEN_RECORDED',
  unload: (k) => k.kind === 'FOR_SVH' && k.placement === 'IN_TRANSPORT',
  stored: (k) => k.placement === 'STORED',
  release: (k) => ['STORED', 'IN_TRANSPORT'].includes(k.placement) && k.kind === 'FOR_SVH' && ['WAITING_RELEASE', 'WAITING_PAYMENT', 'READY'].includes(k.state),
  issued: (k) => k.placement === 'ISSUED',
  problems: (k) => k.state === 'PROBLEM' || k.timer.state === 'OVERDUE',
  transit: (k) => k.placement === 'ONWARD_TRANSIT',
  all: () => true,
};

svhRoutes.get('/consignments', async (c) => {
  requirePerm(ctxOf(c), 'svh.read');
  const tab = c.req.query('tab') ?? 'all';
  const qs = (c.req.query('q') ?? '').trim().toUpperCase();
  const all = await listConsignments(c.get('db'), ctxOf(c).tenant.id, sitesFilter(c, c.req.query('siteId')));
  const items = all.filter(TAB_FILTER[tab] ?? TAB_FILTER.all).filter((k) => !qs || [k.number, k.short_decl_number, k.truck_number, k.client_name].some((v) => v && String(v).toUpperCase().includes(qs)));
  return c.json({ items: items.slice(0, 300) });
});

svhRoutes.get('/overview', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'svh.read');
  const sites = sitesFilter(c, c.req.query('siteId'));
  return c.json(await svhOverview(c.get('db'), ctx.tenant.id, sites));
});

export async function svhOverview(q: Q, tenantId: string, sites: string[]) {
  const ks = await listConsignments(q, tenantId, sites);
  const arrivals = await q.query<any>(`SELECT placement, zone_entered_at, registration_confirmed_at FROM svh_arrivals WHERE tenant_id=$1 AND site_id = ANY($2::uuid[]) AND placement<>'LEFT_SITE'`, [tenantId, sites]);
  const stored = ks.filter((k) => k.placement === 'STORED');
  const tabs = Object.fromEntries(Object.keys(TAB_FILTER).filter((t) => t !== 'all').map((t) => [t, ks.filter(TAB_FILTER[t]).length]));
  return {
    kpi: {
      vehiclesOutsideZone: arrivals.filter((a) => a.placement !== 'IN_CUSTOMS_ZONE').length,
      vehiclesInZone: arrivals.filter((a) => a.placement === 'IN_CUSTOMS_ZONE').length,
      inClearance: tabs.clearance,
      over2h: arrivals.filter((a) => timerOf(a).state === 'OVERDUE').length,
      awaitingInspector: ks.filter((k) => !['ISSUED', 'ONWARD_TRANSIT'].includes(k.placement) && (k.unload_status === 'PENDING' || k.release_status === 'PENDING')).length,
      storedConsignments: stored.length,
      storedWeightKg: stored.reduce((s, k) => s + Number(k.stored_weight_kg), 0),
      storedPackages: stored.reduce((s, k) => s + Number(k.stored_packages), 0),
      readyToIssue: ks.filter((k) => k.state === 'READY').length,
      discrepancies: ks.filter((k) => k.state === 'PROBLEM').length,
      onwardTransit: tabs.transit,
    },
    tabs,
  };
}

async function loadK(c: C, q: Q, id: string, lock = false) {
  const k = await q.one<any>(`SELECT * FROM svh_consignments WHERE tenant_id=$1 AND id=$2 ${lock ? 'FOR UPDATE' : ''}`, [ctxOf(c).tenant.id, id]);
  if (!k) throw notFound();
  requireSite(ctxOf(c), k.site_id);
  return k;
}

svhRoutes.get('/consignments/:id', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'svh.read');
  const db = c.get('db');
  const id = uuid.parse(c.req.param('id'));
  await loadK(c, db, id);
  const k = await db.one<any>(`SELECT ${K_COLS}, a.zone_entered_at, a.registration_confirmed_at ${K_FROM} WHERE k.id=$1`, [id]);
  const [confirmations, declarations, checks, operations, movements, incidents, issue, history] = await Promise.all([
    db.query(`SELECT x.*, u.name AS recorded_by_name FROM svh_customs_confirmations x LEFT JOIN users u ON u.id=x.recorded_by WHERE x.consignment_id=$1 ORDER BY x.created_at DESC, x.id DESC`, [id]),
    db.query(`SELECT d.*, to_char(d.doc_date,'YYYY-MM-DD') AS doc_date, (SELECT count(*)::int FROM svh_declaration_links l2 WHERE l2.declaration_id=d.id) AS linked_count
                FROM svh_declarations d JOIN svh_declaration_links l ON l.declaration_id=d.id WHERE l.consignment_id=$1 ORDER BY d.created_at`, [id]),
    db.query(`SELECT ch.item, ch.done_at, ch.note, u.name AS done_by_name FROM svh_checks ch LEFT JOIN users u ON u.id=ch.done_by WHERE ch.consignment_id=$1`, [id]),
    db.query(`SELECT o.*, rep.name AS representative_name, fr.code AS from_code, tr.code AS to_code FROM svh_operations o JOIN users rep ON rep.id=o.svh_representative_id
                LEFT JOIN resources fr ON fr.id=o.from_resource_id LEFT JOIN resources tr ON tr.id=o.to_resource_id WHERE o.consignment_id=$1 ORDER BY o.started_at DESC`, [id]),
    db.query(`SELECT m.*, fr.code AS from_code, tr.code AS to_code FROM svh_movements m LEFT JOIN resources fr ON fr.id=m.from_resource_id LEFT JOIN resources tr ON tr.id=m.to_resource_id WHERE m.consignment_id=$1 ORDER BY m.moved_at`, [id]),
    db.query(`SELECT i.*, u.name AS created_by_name FROM svh_incidents i LEFT JOIN users u ON u.id=i.created_by WHERE i.consignment_id=$1 ORDER BY i.created_at DESC`, [id]),
    db.one(`SELECT s.*, rep.name AS representative_name, u.name AS issued_by_name FROM svh_issues s JOIN users rep ON rep.id=s.svh_representative_id LEFT JOIN users u ON u.id=s.issued_by WHERE s.consignment_id=$1`, [id]),
    ctx.perms.has('audit.read') || ctx.perms.has('svh.read')
      ? db.query(`SELECT a.action, a.changes, a.reason, a.outcome, a.created_at, u.name AS actor FROM audit_events a LEFT JOIN users u ON u.id=a.actor_user_id
                   WHERE a.tenant_id=$1 AND a.entity_type='svh_consignment' AND a.entity_id=$2 ORDER BY a.created_at DESC LIMIT 100`, [ctx.tenant.id, id])
      : [],
  ]);
  const unload = confStatus(await latestConfirmation(db, id, 'UNLOAD'));
  const release = confStatus(await latestConfirmation(db, id, 'RELEASE'));
  const blocking = (incidents as any[]).some((i) => i.blocking && i.status !== 'RESOLVED');
  const dup = k.short_decl_number ? await db.query(`SELECT id, number FROM svh_consignments WHERE tenant_id=$1 AND short_decl_number=$2 AND id<>$3`, [ctx.tenant.id, k.short_decl_number, id]) : [];
  return c.json({
    ...k, unload_status: unload, release_status: release, state: aggregateState(k, blocking, release, unload, (await svhFinanceReadiness(db, k)).ok), timer: timerOf(k),
    confirmations, declarations, checks, operations, movements, incidents, issue, history, sameShortDecl: dup,
    unloadChecks: await unloadReadiness(db, k), issueChecks: await issueReadiness(db, k),
  });
});

const CHECK_ITEMS = ['SCAN_BEFORE_PRINT', 'REQUISITES_VERIFIED', 'COPIES_PREPARED', 'PRINT_MARKS', 'SCAN_AFTER_PRINT', 'ARCHIVE_COPY', 'ORIGINALS_RETURNED', 'PHOTOS_TO_INSPECTOR'] as const;
const SAFE_NEXT: Record<string, string[]> = {
  NOT_APPLICABLE: ['SEALED'], SEALED: ['TRANSFERRED_TO_AUTHORIZED_PERSON', 'NOT_APPLICABLE'],
  TRANSFERRED_TO_AUTHORIZED_PERSON: ['OPENED_BY_INSPECTOR_CONFIRMED'], OPENED_BY_INSPECTOR_CONFIRMED: ['RETURNED_DOCUMENTS'], RETURNED_DOCUMENTS: [],
};

/** Команды над партией. Статусы не редактируются выпадающим списком — только этими действиями с проверками. */
svhRoutes.post('/consignments/:id/:cmd', async (c) => {
  const ctx = ctxOf(c);
  const cmd = c.req.param('cmd');
  const id = uuid.parse(c.req.param('id'));
  const body: any = await c.req.json().catch(() => ({}));
  const PERM: Record<string, Permission[]> = {
    'notify-client': ['svh.receive'], 'set-missing-docs': ['svh.receive', 'svh.customs.record'], check: ['svh.receive', 'svh.customs.record'], 'safe-package': ['svh.customs.record'],
    'documents-checked': ['svh.customs.record'], 'keden-record': ['svh.customs.record'], 'transit-close': ['svh.customs.record'], declaration: ['svh.customs.record', 'svh.receive'],
    'customs-request': ['svh.customs.record'], 'customs-decision': ['svh.customs.verify'], 'operation-start': ['svh.handling.execute'], 'operation-finish': ['svh.handling.execute'],
    'dt-check': ['svh.customs.record', 'svh.release.verify'], 'keden-release-mark': ['svh.release.verify'], 'finance-check': ['payment.confirm'], recipient: ['svh.release.verify', 'svh.issue'],
    issue: ['svh.issue'], incident: ['svh.receive', 'svh.handling.execute', 'svh.customs.record'],
  };
  if (!PERM[cmd]) throw notFound();
  requirePerm(ctx, ...PERM[cmd]);
  const db = c.get('db');
  // Отказ фиксируется в журнале вне транзакции: иначе запись откатится вместе с операцией.
  let denied: { action: string; reason: string } | null = null;
  let result: any;
  try {
  result = await db.tx(async (q) => {
    const k = await loadK(c, q, id, true);
    const set = (sql: string, params: unknown[]) => q.query(`UPDATE svh_consignments SET ${sql}, updated_at=now(), version=version+1 WHERE id=$1`, [id, ...params]);
    const incident = async (kind: string, description: string, blocking = true) => {
      await q.query(`INSERT INTO svh_incidents (tenant_id, site_id, consignment_id, arrival_id, kind, blocking, description, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [ctx.tenant.id, k.site_id, id, k.arrival_id, kind, blocking, description, ctx.userId]);
      // Уведомление ответственным по СВХ: задача на проверку, не решение
      const users = await q.query<any>(`SELECT DISTINCT m.user_id FROM memberships m JOIN membership_roles mr ON mr.membership_id=m.id JOIN role_permissions rp ON rp.role_id=mr.role_id
                                         WHERE m.tenant_id=$1 AND m.status='ACTIVE' AND rp.permission IN ('svh.release.verify','svh.customs.verify')`, [ctx.tenant.id]);
      for (const u of users) await notify(q, { tenantId: ctx.tenant.id, userId: u.user_id, kind: 'SVH_INCIDENT', title: `Партия ${k.number}: ${description}`, link: `/svh/consignments/${id}` });
    };
    if (['ISSUED'].includes(k.placement) && !['incident', 'check'].includes(cmd)) throw bad('CONSIGNMENT_CLOSED', 'Партия уже выдана');
    let extra: Record<string, unknown> = {};

    switch (cmd) {
      case 'notify-client': {
        const b = z.object({ channel: reqText(60, 'Укажите канал'), result: reqText(300, 'Укажите результат') }).parse(body);
        await set('client_notified_at=now(), client_notified_channel=$2, client_notified_result=$3', [b.channel, b.result]);
        break;
      }
      case 'set-missing-docs': {
        const b = z.object({ missing: z.array(z.string().trim().min(2).max(120)).max(20) }).parse(body);
        if (k.clearance_status === 'KEDEN_RECORDED') throw bad('INVALID_TRANSITION', 'Оформление уже завершено');
        await set(`missing_documents=$2, clearance_status=CASE WHEN cardinality($2::text[])>0 THEN 'WAITING_DOCUMENTS' WHEN clearance_status='WAITING_DOCUMENTS' THEN 'DRAFT' ELSE clearance_status END`, [b.missing]);
        break;
      }
      case 'check': {
        const b = z.object({ item: z.enum(CHECK_ITEMS), note: opt(300) }).parse(body);
        await q.query(`INSERT INTO svh_checks (tenant_id, consignment_id, item, done_by, note) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (consignment_id, item) DO NOTHING`, [ctx.tenant.id, id, b.item, ctx.userId, b.note]);
        if (b.item === 'PHOTOS_TO_INSPECTOR') await q.query(`UPDATE svh_arrivals SET photos_sent_at=coalesce(photos_sent_at, now()) WHERE id=$1`, [k.arrival_id]);
        break;
      }
      case 'safe-package': {
        // Нет действия «открыть сейф-пакет сотрудником»: открывает только инспектор (QA-14).
        const b = z.object({ to: z.enum(['NOT_APPLICABLE', 'SEALED', 'TRANSFERRED_TO_AUTHORIZED_PERSON', 'OPENED_BY_INSPECTOR_CONFIRMED', 'RETURNED_DOCUMENTS']), who: opt(200) }).parse(body);
        if (!SAFE_NEXT[k.safe_package].includes(b.to)) throw bad('INVALID_TRANSITION', 'Недопустимый переход сейф-пакета');
        if (['TRANSFERRED_TO_AUTHORIZED_PERSON', 'OPENED_BY_INSPECTOR_CONFIRMED'].includes(b.to) && !b.who) {
          throw bad('VALIDATION', b.to === 'TRANSFERRED_TO_AUTHORIZED_PERSON' ? 'Кому передан (клиент или представитель по доверенности)' : 'Какой инспектор вскрыл', [{ path: 'who', message: 'Обязательно' }]);
        }
        await set('safe_package=$2', [b.to]);
        extra = { who: b.who };
        break;
      }
      case 'documents-checked': {
        if (!['DRAFT', 'WAITING_DOCUMENTS'].includes(k.clearance_status)) throw bad('INVALID_TRANSITION', 'Документы уже проверены');
        if (k.missing_documents.length) throw bad('DOCUMENTS_MISSING', `Не хватает документов: ${k.missing_documents.join(', ')}`);
        if (!['NOT_APPLICABLE', 'RETURNED_DOCUMENTS'].includes(k.safe_package)) throw bad('SAFE_PACKAGE_OPEN', 'Сейф-пакет не вскрыт инспектором или документы не возвращены — оформление не завершено');
        const done = (await q.query<any>('SELECT item FROM svh_checks WHERE consignment_id=$1', [id])).map((r) => r.item);
        const need = ['SCAN_BEFORE_PRINT', 'REQUISITES_VERIFIED'].filter((x) => !done.includes(x));
        if (need.length) throw bad('CHECKLIST_INCOMPLETE', 'Нужны отметки: скан до печати и сверка реквизитов, транспорта, ТН ВЭД, веса и количества', { need });
        await set(`clearance_status='DOCUMENTS_CHECKED'`, []);
        break;
      }
      case 'keden-record': {
        // Ручная регистрация: оператор вносит то, что уже сделано в Кеден. Сервис ничего в Кеден не отправляет.
        const b = z.object({ shortNumber: reqText(60, 'Номер краткой'), shortDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), source: reqText(200, 'Источник: кто и как зарегистрировал'), confirmDuplicate: z.boolean().optional() }).parse(body);
        if (k.clearance_status !== 'DOCUMENTS_CHECKED') throw bad('INVALID_TRANSITION', 'Сначала завершите проверку документов');
        const dups = await q.query<any>('SELECT number FROM svh_consignments WHERE tenant_id=$1 AND short_decl_number=$2 AND id<>$3', [ctx.tenant.id, b.shortNumber, id]);
        if (dups.length && !b.confirmDuplicate) throw conflict('DUPLICATE_SUSPECTED', `Номер краткой уже указан у партий: ${dups.map((d) => d.number).join(', ')}. Если это связанные партии одной краткой — подтвердите.`, { matches: dups });
        await set(`clearance_status='KEDEN_RECORDED', short_decl_number=$2, short_decl_date=$3, keden_recorded_at=now(), keden_recorded_by=$4, keden_source=$5`, [b.shortNumber, b.shortDate, ctx.userId, b.source]);
        break;
      }
      case 'transit-close': {
        const b = z.object({ source: reqText(200, 'Источник подтверждения в Кеден') }).parse(body);
        if (k.transit_status === 'CLOSED_CONFIRMED') throw bad('INVALID_TRANSITION', 'Транзит уже закрыт');
        await set(`transit_status='CLOSED_CONFIRMED', transit_closed_at=now(), transit_closed_by=$2, transit_source=$3`, [ctx.userId, b.source]);
        break;
      }
      case 'declaration': {
        const b = z.object({
          kind: z.enum(['TRANSIT', 'CMR', 'TIR', 'INVENTORY', 'INVOICE', 'PACKING_LIST']), number: reqText(60, 'Номер'), docDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
          weightKg: z.number().nonnegative().optional().nullable(), packages: z.number().int().nonnegative().optional().nullable(), alsoConsignmentIds: z.array(uuid).max(20).default([]),
        }).parse(body);
        // Одна декларация на несколько партий — одна запись со связями, а не копии
        let decl = await q.one<any>(`SELECT d.id FROM svh_declarations d WHERE d.tenant_id=$1 AND d.kind=$2 AND d.number=$3`, [ctx.tenant.id, b.kind, b.number]);
        if (!decl) decl = await q.one<any>(`INSERT INTO svh_declarations (tenant_id, kind, number, doc_date, weight_kg, packages, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [ctx.tenant.id, b.kind, b.number, b.docDate ?? null, b.weightKg ?? null, b.packages ?? null, ctx.userId]);
        for (const cid of [id, ...b.alsoConsignmentIds]) {
          const other = await q.one<any>('SELECT arrival_id FROM svh_consignments WHERE tenant_id=$1 AND id=$2', [ctx.tenant.id, cid]);
          if (!other) throw bad('VALIDATION', 'Партия не найдена');
          await q.query('INSERT INTO svh_declaration_links (declaration_id, consignment_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [decl.id, cid]);
        }
        extra = { declarationId: decl.id };
        break;
      }
      case 'customs-request': {
        const b = z.object({ type: z.enum(['UNLOAD', 'RELEASE']), note: opt(300) }).parse(body);
        const cur = confStatus(await latestConfirmation(q, id, b.type));
        if (['PENDING', 'CONFIRMED'].includes(cur)) throw bad('INVALID_TRANSITION', cur === 'PENDING' ? 'Запрос уже ожидает инспектора' : 'Уже подтверждено');
        if (b.type === 'UNLOAD' && k.kind !== 'FOR_SVH') throw bad('VALIDATION', 'Транзитный груз не выгружается на СВХ');
        await q.query(`INSERT INTO svh_customs_confirmations (tenant_id, consignment_id, type, status, recorded_by, note) VALUES ($1,$2,$3,'PENDING',$4,$5)`, [ctx.tenant.id, id, b.type, ctx.userId, b.note]);
        break;
      }
      case 'customs-decision': {
        // Записывает уполномоченный сотрудник по фактическому подтверждению инспектора (QA-15/16/22)
        const b = z.object({ type: z.enum(['UNLOAD', 'RELEASE']), status: z.enum(['CONFIRMED', 'DENIED', 'REVOKED']), inspector: reqText(120, 'Укажите инспектора'), evidence: reqText(300, 'Как получено подтверждение'), note: opt(300) }).parse(body);
        const cur = confStatus(await latestConfirmation(q, id, b.type));
        if (b.status === 'REVOKED' && cur !== 'CONFIRMED') throw bad('INVALID_TRANSITION', 'Отозвать можно только действующее подтверждение');
        if (b.status !== 'REVOKED' && cur === 'CONFIRMED') throw bad('INVALID_TRANSITION', 'Подтверждение уже действует');
        if (/клиент|брокер/i.test(b.evidence) && !/инспектор/i.test(b.evidence)) throw bad('VALIDATION', 'Сообщение клиента или брокера само по себе не заменяет подтверждение инспектора', [{ path: 'evidence', message: 'Нужен источник от инспектора' }]);
        await q.query(`INSERT INTO svh_customs_confirmations (tenant_id, consignment_id, type, status, inspector, evidence, decided_at, recorded_by, note) VALUES ($1,$2,$3,$4,$5,$6, now(), $7, $8)`,
          [ctx.tenant.id, id, b.type, b.status, b.inspector, b.evidence, ctx.userId, b.note]);
        break;
      }
      case 'operation-start': {
        const b = z.object({
          kind: z.enum(['UNLOAD', 'MOVE', 'INSPECTION']), svhRepresentativeId: uuid, clientRepPresence: z.enum(['PRESENT', 'ABSENT', 'UNKNOWN']),
          equipment: z.array(z.string().trim().min(2).max(40)).max(10).default([]), toResourceId: uuid.optional().nullable(), note: opt(500),
        }).parse(body);
        await member(q, ctx, b.svhRepresentativeId);
        if (await q.one(`SELECT 1 FROM svh_operations WHERE consignment_id=$1 AND status='STARTED'`, [id])) throw bad('OPERATION_IN_PROGRESS', 'По партии уже идёт операция');
        if (b.kind === 'UNLOAD') {
          const checks = await unloadReadiness(q, k);
          const failed = checks.filter((x) => !x.ok);
          if (failed.length) {
            denied = { action: 'svh_consignment.unload_denied', reason: failed.map((f) => f.reason).join('; ') };
            throw new AppError(409, failed.some((f) => f.key === 'unload') ? 'CUSTOMS_CONFIRMATION_REQUIRED' : failed.some((f) => f.key === 'transit') ? 'TRANSIT_NOT_CLOSED' : 'UNLOAD_NOT_ALLOWED',
              `Штатная выгрузка заблокирована: ${failed.map((f) => f.reason).join('; ')}`, { checks });
          }
        }
        if (b.kind === 'MOVE' && k.placement !== 'STORED') throw bad('INVALID_TRANSITION', 'Перемещать можно только груз на хранении');
        if (b.toResourceId) await siteResource(q, ctx, k.site_id, b.toResourceId, STORAGE_TYPES);
        const op = await q.one<any>(
          `INSERT INTO svh_operations (tenant_id, consignment_id, kind, from_resource_id, to_resource_id, equipment, svh_representative_id, client_rep_presence, note, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
          [ctx.tenant.id, id, b.kind, k.storage_resource_id, b.toResourceId ?? null, b.equipment, b.svhRepresentativeId, b.clientRepPresence, b.note, ctx.userId]);
        extra = { operationId: op.id };
        break;
      }
      case 'operation-finish': {
        const b = z.object({ weightKg: z.number().nonnegative().max(1e8).optional().nullable(), packages: z.number().int().nonnegative().max(1e6).optional().nullable(),
          condition: z.enum(['OK', 'DAMAGED']), conditionNote: opt(500), toResourceId: uuid.optional().nullable(),
          areaM2: z.number().positive('Площадь больше нуля').max(1e6).optional().nullable() }).parse(body);
        const op = await q.one<any>(`SELECT * FROM svh_operations WHERE consignment_id=$1 AND status='STARTED' FOR UPDATE`, [id]);
        if (!op) throw bad('INVALID_TRANSITION', 'Нет начатой операции');
        if (b.condition === 'DAMAGED' && !b.conditionNote) throw bad('VALIDATION', 'Опишите повреждение', [{ path: 'conditionNote', message: 'Опишите повреждение' }]);
        const to = b.toResourceId ?? op.to_resource_id;
        if (to) await siteResource(q, ctx, k.site_id, to, STORAGE_TYPES);
        // Место, учитываемое в м² (склад, площадка): площадь партии обязательна — из неё строится заполненность
        const toUnit = to ? (await q.one<any>('SELECT capacity_unit FROM resources WHERE id=$1', [to]))?.capacity_unit : null;
        const area = b.areaM2 ?? (op.kind === 'MOVE' ? (k.stored_area_m2 != null ? Number(k.stored_area_m2) : null) : null);
        if (['UNLOAD', 'MOVE'].includes(op.kind) && toUnit === 'м²' && area == null) {
          throw bad('VALIDATION', 'Укажите занятую площадь, м²', [{ path: 'areaM2', message: 'Нужна площадь' }]);
        }
        await q.query(`UPDATE svh_operations SET status='FINISHED', finished_at=now(), weight_kg=$2, packages=$3, condition=$4, condition_note=$5, to_resource_id=$6, area_m2=$7 WHERE id=$1`,
          [op.id, b.weightKg ?? null, b.packages ?? null, b.condition, b.conditionNote, to ?? null, ['UNLOAD', 'MOVE'].includes(op.kind) ? area : null]);
        if (op.kind === 'UNLOAD') {
          if (!to) throw bad('VALIDATION', 'Выберите место хранения', [{ path: 'toResourceId', message: 'Нужно место хранения' }]);
          if (b.weightKg == null || b.packages == null) throw bad('VALIDATION', 'Укажите фактический вес и количество мест');
          await set(`placement='STORED', storage_resource_id=$2, actual_weight_kg=$3, actual_packages=$4, stored_weight_kg=$3, stored_packages=$4, stored_at=now(), stored_area_m2=$5`, [to, b.weightKg, b.packages, area]);
          await q.query(`INSERT INTO svh_movements (tenant_id, consignment_id, operation_id, kind, to_resource_id, weight_kg, packages, area_m2, created_by) VALUES ($1,$2,$3,'IN',$4,$5,$6,$7,$8)`,
            [ctx.tenant.id, id, op.id, to, b.weightKg, b.packages, area, ctx.userId]);
          // Расхождения фиксируются инцидентом; исходные данные документов не исправляются (SVH-03)
          if (k.packages != null && b.packages !== k.packages) await incident('QUANTITY_MISMATCH', `Мест по факту ${b.packages}, по документам ${k.packages}`);
          if (k.declared_weight_kg != null && Math.abs(b.weightKg - Number(k.declared_weight_kg)) > Number(k.declared_weight_kg) * 0.005) {
            await incident('WEIGHT_MISMATCH', `Вес по факту ${b.weightKg} кг, по документам ${Number(k.declared_weight_kg)} кг`);
          }
        } else if (op.kind === 'MOVE') {
          if (!to) throw bad('VALIDATION', 'Укажите, куда перемещён груз');
          await set('storage_resource_id=$2, stored_area_m2=$3', [to, area]);
          await q.query(`INSERT INTO svh_movements (tenant_id, consignment_id, operation_id, kind, from_resource_id, to_resource_id, weight_kg, packages, area_m2, created_by) VALUES ($1,$2,$3,'MOVE',$4,$5,$6,$7,$8,$9)`,
            [ctx.tenant.id, id, op.id, k.storage_resource_id, to, k.stored_weight_kg, k.stored_packages, area, ctx.userId]);
        }
        if (b.condition === 'DAMAGED') await incident('DAMAGE', `Повреждение при операции: ${b.conditionNote}`);
        break;
      }
      case 'dt-check': {
        // Сверка ДТ с партией: несовпадение — блокировка и инцидент; исходные данные не подгоняются (SVH-05, QA-19)
        const b = z.object({ number: reqText(60, 'Номер ДТ'), docDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), weightKg: z.number().nonnegative(), packages: z.number().int().nonnegative() }).parse(body);
        const baseW = k.placement === 'STORED' ? Number(k.stored_weight_kg) : k.declared_weight_kg != null ? Number(k.declared_weight_kg) : null;
        const baseP = k.placement === 'STORED' ? k.stored_packages : k.packages;
        if (baseW == null || baseP == null) throw bad('VALIDATION', 'У партии нет веса или количества мест для сверки');
        const ok = b.packages === baseP && Math.abs(b.weightKg - baseW) <= baseW * DT_WEIGHT_TOLERANCE;
        const d = await q.one<any>(`INSERT INTO svh_declarations (tenant_id, kind, number, doc_date, weight_kg, packages, created_by) VALUES ($1,'DT',$2,$3,$4,$5,$6) RETURNING id`,
          [ctx.tenant.id, b.number, b.docDate, b.weightKg, b.packages, ctx.userId]);
        await q.query('INSERT INTO svh_declaration_links (declaration_id, consignment_id) VALUES ($1,$2)', [d.id, id]);
        await set('dt_check=$2', [ok ? 'MATCHED' : 'MISMATCH']);
        if (!ok) await incident('DT_MISMATCH', `ДТ ${b.number}: ${b.weightKg} кг / ${b.packages} мест, по партии ${baseW} кг / ${baseP} мест`);
        extra = { result: ok ? 'MATCHED' : 'MISMATCH', base: { weightKg: baseW, packages: baseP } };
        break;
      }
      case 'keden-release-mark': {
        // Отметку не ставим раньше допустимого момента: только при действующем подтверждении выпуска
        if (confStatus(await latestConfirmation(q, id, 'RELEASE')) !== 'CONFIRMED') throw new AppError(409, 'CUSTOMS_CONFIRMATION_REQUIRED', 'Нет действующего подтверждения выпуска — отметку в Кеден фиксировать рано');
        if (k.keden_release_mark_at) throw bad('INVALID_TRANSITION', 'Отметка уже зафиксирована');
        await set('keden_release_mark_at=now(), keden_release_mark_by=$2', [ctx.userId]);
        break;
      }
      case 'finance-check': {
        const b = z.object({ status: z.enum(['PAID_CONFIRMED', 'POSTPAY_CONTRACT', 'BLOCKED', 'NOT_CHECKED']), basis: reqText(300, 'Укажите основание: счёт и платёж или договор постоплаты') }).parse(body);
        await set('finance_status=$2, finance_basis=$3, finance_checked_at=now(), finance_checked_by=$4', [b.status, b.basis, ctx.userId]);
        break;
      }
      case 'recipient': {
        const b = z.object({ check: z.enum(['NOT_REQUIRED', 'CONFIRMED']), name: opt(200), basis: opt(300) }).parse(body);
        if (b.check === 'CONFIRMED' && (!b.name || !b.basis)) throw bad('VALIDATION', 'Укажите получателя и основание полномочий (доверенность)', [{ path: 'basis', message: 'Нужно основание' }]);
        await set('recipient_check=$2, recipient_name=$3, recipient_basis=$4', [b.check, b.name, b.basis]);
        break;
      }
      case 'issue': {
        // Выдача: все проверки повторяются в транзакции с блокировкой партии (QA-20/21/22/23)
        const b = z.object({ recipientName: reqText(200, 'Кому выдано'), recipientBasis: opt(300), svhRepresentativeId: uuid, vehicle: opt(60), cmrPrinted: z.boolean().default(false), onwardAddress: opt(300), note: opt(500) }).parse(body);
        await member(q, ctx, b.svhRepresentativeId);
        const checks = await issueReadiness(q, k);
        const failed = checks.filter((x) => !x.ok);
        if (failed.length) {
          denied = { action: 'svh_consignment.issue_denied', reason: failed.map((f) => `${f.label}: ${f.reason}`).join('; ') };
          const code = failed.some((f) => f.key === 'customs') ? 'CUSTOMS_CONFIRMATION_REQUIRED' : failed.some((f) => f.key === 'documents') ? 'DOCUMENT_MISMATCH' : failed.some((f) => f.key === 'finance') ? 'PAYMENT_REQUIRED' : 'ISSUE_NOT_ALLOWED';
          throw new AppError(409, code, `Выдача заблокирована: ${failed.map((f) => f.reason ?? f.label).join('; ')}`, { checks });
        }
        const weight = k.placement === 'STORED' ? Number(k.stored_weight_kg) : Number(k.actual_weight_kg ?? k.declared_weight_kg ?? 0);
        const packages = k.placement === 'STORED' ? k.stored_packages : (k.actual_packages ?? k.packages ?? 0);
        try {
          await q.query(`INSERT INTO svh_issues (tenant_id, consignment_id, recipient_name, recipient_basis, weight_kg, packages, svh_representative_id, vehicle, cmr_printed, onward_address_clarified, checks, issued_by, note)
                         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [ctx.tenant.id, id, b.recipientName, b.recipientBasis ?? k.recipient_basis, weight, packages, b.svhRepresentativeId, b.vehicle, b.cmrPrinted, b.onwardAddress, JSON.stringify(checks), ctx.userId, b.note]);
        } catch (e: any) {
          if (e?.code === '23505') throw conflict('ALREADY_ISSUED', 'Партия уже выдана');
          throw e;
        }
        if (k.placement === 'STORED') {
          await q.query(`INSERT INTO svh_movements (tenant_id, consignment_id, kind, from_resource_id, weight_kg, packages, created_by) VALUES ($1,$2,'OUT',$3,$4,$5,$6)`,
            [ctx.tenant.id, id, k.storage_resource_id, weight, packages, ctx.userId]);
        }
        await set(`placement='ISSUED', stored_weight_kg=0, stored_packages=0`, []);
        extra = { weight, packages };
        break;
      }
      case 'incident': {
        const b = z.object({ kind: z.enum(['DAMAGE', 'QUANTITY_MISMATCH', 'WEIGHT_MISMATCH', 'PROCEDURE', 'OTHER']), description: reqText(500, 'Опишите'), blocking: z.boolean().default(true) }).parse(body);
        await incident(b.kind, b.description, b.blocking);
        break;
      }
    }
    await log(c, q, { action: `svh_consignment.${cmd}`, entityType: 'svh_consignment', entityId: id, changes: { ...body, ...extra } });
    return { ok: true, ...extra };
  });
  } catch (e) {
    const d = denied as { action: string; reason: string } | null;
    if (d) await log(c, db, { action: d.action, entityType: 'svh_consignment', entityId: id, outcome: 'DENIED', reason: d.reason });
    throw e;
  }
  return c.json(result);
});

svhRoutes.post('/incidents/:id/resolve', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'svh.release.verify', 'svh.customs.verify');
  const id = uuid.parse(c.req.param('id'));
  const b = z.object({ resolution: reqText(500, 'Опишите решение') }).parse(await c.req.json());
  await c.get('db').tx(async (q) => {
    const i = await q.one<any>(`SELECT i.*, k.site_id AS ksite FROM svh_incidents i LEFT JOIN svh_consignments k ON k.id=i.consignment_id WHERE i.tenant_id=$1 AND i.id=$2 FOR UPDATE OF i`, [ctx.tenant.id, id]);
    if (!i) throw notFound();
    requireSite(ctx, i.site_id);
    if (i.status === 'RESOLVED') throw bad('INVALID_TRANSITION', 'Инцидент уже закрыт');
    await q.query(`UPDATE svh_incidents SET status='RESOLVED', resolution=$2, resolved_at=now(), resolved_by=$3 WHERE id=$1`, [id, b.resolution, ctx.userId]);
    await audit(q, { tenantId: ctx.tenant.id, actor: ctx.userId, action: 'svh_consignment.incident_resolved', entityType: 'svh_consignment', entityId: i.consignment_id, reason: b.resolution, changes: { incidentId: id } });
  });
  return c.json({ ok: true });
});

svhRoutes.get('/members', async (c) => {
  // Список сотрудников для выбора представителя СВХ (без контактов и ролей)
  const ctx = ctxOf(c);
  requirePerm(ctx, 'svh.read');
  if (!ctx.perms.has('svh.handling.execute') && !ctx.perms.has('svh.issue')) throw forbidden();
  const rows = await c.get('db').query(`SELECT u.id, u.name FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=$1 AND m.status='ACTIVE' ORDER BY u.name`, [ctx.tenant.id]);
  return c.json({ items: rows });
});
