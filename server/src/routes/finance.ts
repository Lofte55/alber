import { Hono } from 'hono';
import { z } from 'zod';
import type { Env, C } from '../app.ts';
import type { Q } from '../db.ts';
import { bad, conflict, forbidden, notFound } from '../lib.ts';
import { audit, requirePerm, requireSite, type MemberCtx } from '../services.ts';
import type { Permission } from '../rbac.ts';
import { tenantToday } from './rail.ts';
import {
  UNIT_LABEL, activeContract, chargeEvent, collectServices, createReconciliation, recalcEstimated, runReconciliations,
  INVOICE_PAID_SQL, PAYMENT_ALLOCATED_SQL, invoicePayStatus,
} from '../finance.ts';

/** Этап D — финансы (ТЗ §9). Все суммы в API — строки тиынов (minor), ввод с экрана — строки в тенге. */
export const financeRoutes = new Hono<Env>();
const ctxOf = (c: C) => c.get('ctx') as MemberCtx;
const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Дата в формате ГГГГ-ММ-ДД');
const opt = (n: number) => z.string().trim().max(n).optional().nullable().transform((v) => v || null);
const reason = z.string().trim().min(3, 'Укажите причину').max(500);
/** «15 000,50» → 1500050 тиынов. Без float. */
const money = z.string().trim().regex(/^-?\d[\d\s]*([.,]\d{1,2})?$/, 'Сумма в тенге, до 2 знаков после запятой').transform((v) => {
  const [i, f = ''] = v.replace(/\s/g, '').replace(',', '.').split('.');
  const neg = i.startsWith('-');
  const minor = BigInt(i.replace('-', '')) * 100n + BigInt((f + '00').slice(0, 2));
  return (neg ? -minor : minor).toString();
});
const perm = (c: C, ...p: Permission[]) => requirePerm(ctxOf(c), ...p);
const log = (c: C, q: Q, e: Omit<Parameters<typeof audit>[1], 'tenantId' | 'actor'>) =>
  audit(q, { tenantId: ctxOf(c).tenant.id, actor: ctxOf(c).userId, reqId: c.get('reqId'), ip: c.get('ip'), ...e });
const T = (c: C) => ctxOf(c).tenant.id;

async function own(q: Q, table: string, tenantId: string, id: string, lock = false) {
  const r = await q.one<any>(`SELECT * FROM ${table} WHERE tenant_id=$1 AND id=$2 ${lock ? 'FOR UPDATE' : ''}`, [tenantId, id]);
  if (!r) throw notFound();
  return r;
}
const refCheck = async (q: Q, table: string, tenantId: string, id: string | null | undefined, msg: string) => {
  if (id && !(await q.one(`SELECT 1 FROM ${table} WHERE tenant_id=$1 AND id=$2`, [tenantId, id]))) throw bad('VALIDATION', msg);
};

// ═══════════ Обзор ═══════════
financeRoutes.get('/overview', async (c) => {
  perm(c, 'finance.read');
  const db = c.get('db');
  const today = await tenantToday(db, T(c));
  const from = date.safeParse(c.req.query('from')).data ?? `${today.slice(0, 7)}-01`;
  const to = date.safeParse(c.req.query('to')).data ?? today;
  const P = [T(c), from, to];
  const [charged, invoiced, received, open, problems, debts] = await Promise.all([
    db.one<any>(`SELECT coalesce(sum(total_minor),0)::text AS s, count(*)::int AS n FROM fin_charges WHERE tenant_id=$1 AND status IN ('APPROVED','INVOICED') AND occurred_on BETWEEN $2::date AND $3::date`, P),
    db.one<any>(`SELECT coalesce(sum(total_minor),0)::text AS s, count(*)::int AS n FROM fin_invoices WHERE tenant_id=$1 AND status='ISSUED' AND issued_on BETWEEN $2::date AND $3::date`, P),
    db.one<any>(`SELECT coalesce(sum(amount_minor),0)::text AS s, count(*)::int AS n FROM fin_payments WHERE tenant_id=$1 AND status='CONFIRMED' AND received_on BETWEEN $2::date AND $3::date`, P),
    db.one<any>(`SELECT coalesce(sum(total_minor) FILTER (WHERE status='APPROVED'),0)::text AS uninvoiced, count(*) FILTER (WHERE status='PENDING_APPROVAL')::int AS pending,
                        count(*) FILTER (WHERE status='ESTIMATED')::int AS estimated FROM fin_charges WHERE tenant_id=$1`, [T(c)]),
    db.one<any>(`SELECT (SELECT count(*)::int FROM fin_penalties WHERE tenant_id=$1 AND status='PROPOSED') AS penalties,
                        (SELECT count(*)::int FROM fin_payments WHERE tenant_id=$1 AND status='PENDING') AS payments_pending,
                        (SELECT count(*)::int FROM fin_reconciliations WHERE tenant_id=$1 AND status NOT IN ('CLOSED')) AS reconciliations_open`, [T(c)]),
    debtRows(db, T(c), today),
  ]);
  const sum = (k: string) => debts.reduce((s, d) => s + BigInt(d[k]), 0n).toString();
  return c.json({
    from, to, today,
    period: { charged: charged.s, chargedCount: charged.n, invoiced: invoiced.s, invoicedCount: invoiced.n, received: received.s, receivedCount: received.n },
    now: { debt: sum('balance'), overdue: sum('overdue'), advance: sum('advance'), uninvoiced: open.uninvoiced, noDueDate: debts.reduce((s, d) => s + d.no_due_invoices, 0) },
    queue: { pendingApproval: open.pending, estimated: open.estimated, ...problems },
    debtors: debts.filter((d) => BigInt(d.balance) > 0n || BigInt(d.uninvoiced) > 0n).slice(0, 10),
  });
});

export async function debtRows(q: Q, tenantId: string, today: string) {
  return q.query<any>(
    `WITH inv AS (SELECT i.client_id, i.total_minor, i.due_on, ${INVOICE_PAID_SQL} AS paid FROM fin_invoices i WHERE i.tenant_id=$1 AND i.status='ISSUED'),
          adv AS (SELECT p.client_id, sum(p.amount_minor - ${PAYMENT_ALLOCATED_SQL}) AS a FROM fin_payments p WHERE p.tenant_id=$1 AND p.status='CONFIRMED' GROUP BY p.client_id),
          unb AS (SELECT client_id, sum(total_minor) AS u FROM fin_charges WHERE tenant_id=$1 AND status='APPROVED' GROUP BY client_id)
     SELECT cl.id AS client_id, cl.legal_name AS client,
            coalesce((SELECT sum(total_minor) FROM inv WHERE inv.client_id=cl.id),0)::text AS invoiced,
            coalesce((SELECT sum(paid) FROM inv WHERE inv.client_id=cl.id),0)::text AS paid,
            coalesce((SELECT sum(total_minor - paid) FROM inv WHERE inv.client_id=cl.id),0)::text AS balance,
            coalesce((SELECT sum(total_minor - paid) FROM inv WHERE inv.client_id=cl.id AND inv.due_on < $2::date AND total_minor > paid),0)::text AS overdue,
            (SELECT count(*)::int FROM inv WHERE inv.client_id=cl.id AND inv.due_on IS NULL AND total_minor > paid) AS no_due_invoices,
            coalesce((SELECT u FROM unb WHERE unb.client_id=cl.id),0)::text AS uninvoiced,
            coalesce((SELECT a FROM adv WHERE adv.client_id=cl.id),0)::text AS advance
       FROM clients cl WHERE cl.tenant_id=$1
        AND (EXISTS (SELECT 1 FROM inv WHERE inv.client_id=cl.id) OR EXISTS (SELECT 1 FROM unb WHERE unb.client_id=cl.id) OR EXISTS (SELECT 1 FROM adv WHERE adv.client_id=cl.id))
      ORDER BY 5 DESC, cl.legal_name`, [tenantId, today]);
}

financeRoutes.get('/debts', async (c) => {
  perm(c, 'finance.read');
  const db = c.get('db');
  return c.json({ items: await debtRows(db, T(c), await tenantToday(db, T(c))) });
});

// ═══════════ FIN-02. Услуги и тарифы ═══════════
financeRoutes.get('/services', async (c) => {
  perm(c, 'finance.read', 'tariff.manage');
  const db = c.get('db');
  const today = await tenantToday(db, T(c));
  const services = await db.query<any>('SELECT * FROM fin_services WHERE tenant_id=$1 ORDER BY sort_order, name', [T(c)]);
  const tariffs = await db.query<any>(
    `SELECT t.*, to_char(t.valid_from,'YYYY-MM-DD') AS valid_from, to_char(t.valid_to,'YYYY-MM-DD') AS valid_to, le.name AS legal_entity_name, s.name AS site_name, k.number AS contract_number, cl.legal_name AS contract_client,
            (t.valid_from <= $2::date AND (t.valid_to IS NULL OR t.valid_to >= $2::date)) AS current
       FROM fin_tariffs t JOIN legal_entities le ON le.id=t.legal_entity_id LEFT JOIN sites s ON s.id=t.site_id LEFT JOIN fin_contracts k ON k.id=t.contract_id LEFT JOIN clients cl ON cl.id=k.client_id
      WHERE t.tenant_id=$1 ORDER BY t.valid_from DESC, t.created_at DESC`, [T(c), today]);
  return c.json({ items: services.map((s) => ({ ...s, unit_label: UNIT_LABEL[s.unit], tariffs: tariffs.filter((t) => t.service_id === s.id) })), units: UNIT_LABEL });
});

financeRoutes.put('/services/:id', async (c) => {
  perm(c, 'tariff.manage');
  const id = uuid.parse(c.req.param('id'));
  const b = z.object({ name: z.string().trim().min(2).max(200), isActive: z.boolean() }).parse(await c.req.json());
  await c.get('db').tx(async (q) => {
    await own(q, 'fin_services', T(c), id);
    await q.query('UPDATE fin_services SET name=$2, is_active=$3 WHERE id=$1', [id, b.name, b.isActive]);
    await log(c, q, { action: 'finance.service_updated', entityType: 'fin_service', entityId: id, changes: b });
  });
  return c.json({ ok: true });
});

/** Новая версия тарифа. Предыдущая версия той же области закрывается днём раньше; прошлые начисления не меняются (QA-25). */
financeRoutes.post('/tariffs', async (c) => {
  perm(c, 'tariff.manage');
  const b = z.object({
    serviceId: uuid, legalEntityId: uuid, siteId: uuid.nullish(), contractId: uuid.nullish(), rate: money, vatMode: z.enum(['INCLUDED', 'EXCLUDED', 'NONE']),
    vatRate: z.number().min(0).max(100).default(12), freeUnits: z.number().min(0).max(1e6).default(0), minAmount: money.nullish(), validFrom: date, validTo: date.nullish(), note: opt(500),
  }).parse(await c.req.json());
  if (BigInt(b.rate) <= 0n) throw bad('VALIDATION', 'Ставка должна быть больше нуля', [{ path: 'rate', message: 'Больше нуля' }]);
  if (b.validTo && b.validTo < b.validFrom) throw bad('VALIDATION', 'Окончание раньше начала');
  const id = await c.get('db').tx(async (q) => {
    await refCheck(q, 'fin_services', T(c), b.serviceId, 'Услуга не найдена');
    await refCheck(q, 'legal_entities', T(c), b.legalEntityId, 'Юрлицо не найдено');
    await refCheck(q, 'sites', T(c), b.siteId, 'Объект не найден');
    if (b.contractId) {
      const k = await own(q, 'fin_contracts', T(c), b.contractId);
      if (k.legal_entity_id !== b.legalEntityId) throw bad('VALIDATION', 'Юрлицо тарифа должно совпадать с юрлицом договора');
    }
    await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`tariff:${b.serviceId}`]);
    const scope = `tenant_id=$1 AND service_id=$2 AND legal_entity_id=$3 AND site_id IS NOT DISTINCT FROM $4::uuid AND contract_id IS NOT DISTINCT FROM $5::uuid`;
    const params = [T(c), b.serviceId, b.legalEntityId, b.siteId ?? null, b.contractId ?? null];
    if (await q.one(`SELECT 1 FROM fin_tariffs WHERE ${scope} AND valid_from >= $6::date`, [...params, b.validFrom])) {
      throw conflict('TARIFF_VERSION_CONFLICT', 'Есть версия тарифа с той же или более поздней датой начала. Новая версия должна начинаться позже действующей.');
    }
    await q.query(`UPDATE fin_tariffs SET valid_to = $6::date - 1 WHERE ${scope} AND valid_from < $6::date AND (valid_to IS NULL OR valid_to >= $6::date)`, [...params, b.validFrom]);
    const t = await q.one<any>(
      `INSERT INTO fin_tariffs (tenant_id, service_id, legal_entity_id, site_id, contract_id, rate_minor, vat_mode, vat_rate, free_units, min_amount_minor, valid_from, valid_to, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [...params, b.rate, b.vatMode, b.vatRate, b.freeUnits, b.minAmount ?? null, b.validFrom, b.validTo ?? null, b.note, ctxOf(c).userId]);
    await log(c, q, { action: 'finance.tariff_created', entityType: 'fin_tariff', entityId: t.id, changes: b });
    return t.id;
  });
  return c.json({ id }, 201);
});

// ═══════════ FIN-01. Договоры ═══════════
const contractSchema = z.object({
  legalEntityId: uuid, clientId: uuid, number: z.string().trim().min(1, 'Номер договора').max(60), kind: z.enum(['SERVICE_CONTRACT', 'OTHER']).default('SERVICE_CONTRACT'),
  siteId: uuid.nullish(), servicesNote: opt(500), signedOn: date.nullish(), validFrom: date, validTo: date.nullish(), settlement: z.enum(['PREPAY', 'POSTPAY']),
  paymentTermsDays: z.number().int().min(0).max(365).nullish(), reconciliation: z.enum(['ONE_OFF', 'SEMI_MONTHLY', 'MONTHLY']), originalLocation: opt(200), note: opt(1000),
});

financeRoutes.get('/contracts', async (c) => {
  perm(c, 'finance.read', 'contract.manage');
  const db = c.get('db');
  const today = await tenantToday(db, T(c));
  const items = await db.query<any>(
    `SELECT k.*, to_char(k.valid_from,'YYYY-MM-DD') AS valid_from, to_char(k.valid_to,'YYYY-MM-DD') AS valid_to, to_char(k.signed_on,'YYYY-MM-DD') AS signed_on,
            to_char(k.signed_client_on,'YYYY-MM-DD') AS signed_client_on, to_char(k.signed_provider_on,'YYYY-MM-DD') AS signed_provider_on,
            cl.legal_name AS client_name, le.name AS legal_entity_name, s.name AS site_name,
            CASE WHEN k.status='ACTIVE' AND k.valid_to < $2::date THEN 'EXPIRED' ELSE k.status END AS effective_status,
            (k.status='ACTIVE' AND k.valid_to BETWEEN $2::date AND $2::date + 30) AS expiring
       FROM fin_contracts k JOIN clients cl ON cl.id=k.client_id JOIN legal_entities le ON le.id=k.legal_entity_id LEFT JOIN sites s ON s.id=k.site_id
      WHERE k.tenant_id=$1 ORDER BY k.status='TERMINATED', k.valid_from DESC`, [T(c), today]);
  return c.json({ items });
});

async function checkContract(c: C, q: Q, b: z.infer<typeof contractSchema>) {
  await refCheck(q, 'legal_entities', T(c), b.legalEntityId, 'Юрлицо не найдено');
  await refCheck(q, 'clients', T(c), b.clientId, 'Клиент не найден');
  await refCheck(q, 'sites', T(c), b.siteId, 'Объект не найден');
  if (b.validTo && b.validTo < b.validFrom) throw bad('VALIDATION', 'Окончание раньше начала', [{ path: 'validTo', message: 'Раньше начала' }]);
  if (b.settlement === 'POSTPAY' && b.paymentTermsDays == null) throw bad('VALIDATION', 'Для постоплаты укажите срок оплаты, дней', [{ path: 'paymentTermsDays', message: 'Нужен срок' }]);
}

financeRoutes.post('/contracts', async (c) => {
  perm(c, 'contract.manage');
  const b = contractSchema.parse(await c.req.json());
  const id = await c.get('db').tx(async (q) => {
    await checkContract(c, q, b);
    if (await q.one('SELECT 1 FROM fin_contracts WHERE legal_entity_id=$1 AND number=$2', [b.legalEntityId, b.number])) throw conflict('DUPLICATE', 'Договор с таким номером у этого юрлица уже есть');
    const k = await q.one<any>(
      `INSERT INTO fin_contracts (tenant_id, legal_entity_id, client_id, number, kind, site_id, services_note, signed_on, valid_from, valid_to, settlement, payment_terms_days, reconciliation, original_location, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
      [T(c), b.legalEntityId, b.clientId, b.number, b.kind, b.siteId ?? null, b.servicesNote, b.signedOn ?? null, b.validFrom, b.validTo ?? null, b.settlement, b.paymentTermsDays ?? null, b.reconciliation, b.originalLocation, b.note, ctxOf(c).userId]);
    await log(c, q, { action: 'finance.contract_created', entityType: 'fin_contract', entityId: k.id, changes: b });
    return k.id;
  });
  return c.json({ id }, 201);
});

financeRoutes.put('/contracts/:id', async (c) => {
  perm(c, 'contract.manage');
  const id = uuid.parse(c.req.param('id'));
  const b = contractSchema.extend({ version: z.number().int() }).parse(await c.req.json());
  await c.get('db').tx(async (q) => {
    const k = await own(q, 'fin_contracts', T(c), id, true);
    if (k.status === 'TERMINATED') throw bad('CONTRACT_CLOSED', 'Расторгнутый договор не редактируется');
    if (k.version !== b.version) throw conflict('VERSION_CONFLICT', 'Договор изменил другой сотрудник — обновите страницу');
    await checkContract(c, q, b);
    if (await q.one('SELECT 1 FROM fin_contracts WHERE legal_entity_id=$1 AND number=$2 AND id<>$3', [b.legalEntityId, b.number, id])) throw conflict('DUPLICATE', 'Договор с таким номером у этого юрлица уже есть');
    await q.query(
      `UPDATE fin_contracts SET legal_entity_id=$2, client_id=$3, number=$4, kind=$5, site_id=$6, services_note=$7, signed_on=$8, valid_from=$9, valid_to=$10, settlement=$11, payment_terms_days=$12,
              reconciliation=$13, original_location=$14, note=$15, version=version+1, updated_at=now() WHERE id=$1`,
      [id, b.legalEntityId, b.clientId, b.number, b.kind, b.siteId ?? null, b.servicesNote, b.signedOn ?? null, b.validFrom, b.validTo ?? null, b.settlement, b.paymentTermsDays ?? null, b.reconciliation, b.originalLocation, b.note]);
    await log(c, q, { action: 'finance.contract_updated', entityType: 'fin_contract', entityId: id, changes: { before: k, after: b } });
  });
  return c.json({ ok: true });
});

financeRoutes.post('/contracts/:id/:cmd', async (c) => {
  perm(c, 'contract.manage');
  const id = uuid.parse(c.req.param('id'));
  const cmd = c.req.param('cmd');
  const body: any = await c.req.json().catch(() => ({}));
  await c.get('db').tx(async (q) => {
    const k = await own(q, 'fin_contracts', T(c), id, true);
    if (k.status === 'TERMINATED') throw bad('CONTRACT_CLOSED', 'Договор расторгнут');
    if (cmd === 'send') {
      if (k.status !== 'DRAFT') throw bad('INVALID_TRANSITION', 'Отправить на подпись можно только черновик');
      await q.query(`UPDATE fin_contracts SET status='AWAITING_SIGNATURES', updated_at=now() WHERE id=$1`, [id]);
    } else if (cmd === 'sign') {
      const b = z.object({ party: z.enum(['CLIENT', 'PROVIDER']), on: date, scan: z.boolean().optional() }).parse(body);
      await q.query(`UPDATE fin_contracts SET ${b.party === 'CLIENT' ? 'signed_client_on' : 'signed_provider_on'}=$2, scan_received = scan_received OR $3, updated_at=now() WHERE id=$1`, [id, b.on, !!b.scan]);
    } else if (cmd === 'activate') {
      if (!k.signed_client_on || !k.signed_provider_on) throw bad('SIGNATURES_REQUIRED', 'Нужны подписи обеих сторон');
      await q.query(`UPDATE fin_contracts SET status='ACTIVE', signed_on=coalesce(signed_on, greatest(signed_client_on, signed_provider_on)), updated_at=now() WHERE id=$1`, [id]);
    } else if (cmd === 'terminate') {
      const b = z.object({ reason }).parse(body);
      await q.query(`UPDATE fin_contracts SET status='TERMINATED', terminated_reason=$2, updated_at=now() WHERE id=$1`, [id, b.reason]);
    } else throw notFound();
    await log(c, q, { action: `finance.contract_${cmd}`, entityType: 'fin_contract', entityId: id, changes: body, reason: body.reason });
  });
  return c.json({ ok: true });
});

// ═══════════ FIN-03. Журнал услуг ═══════════
financeRoutes.get('/events', async (c) => {
  perm(c, 'finance.read');
  const status = c.req.query('status') ?? '';
  const items = await c.get('db').query<any>(
    `SELECT e.*, to_char(e.occurred_on,'YYYY-MM-DD') AS occurred_on, s.name AS service_name, s.unit, st.name AS site_name,
            (SELECT string_agg(cl.legal_name || CASE WHEN p.share < 1 THEN ' (' || round(p.share*100) || '%)' ELSE '' END, ', ') FROM fin_event_payers p JOIN clients cl ON cl.id=p.client_id WHERE p.event_id=e.id) AS payers,
            (SELECT coalesce(sum(total_minor),0)::text FROM fin_charges ch WHERE ch.event_id=e.id AND ch.status<>'VOIDED') AS total_minor,
            (SELECT bool_or(ch.status='ESTIMATED') FROM fin_charges ch WHERE ch.event_id=e.id) AS needs_tariff
       FROM fin_service_events e JOIN fin_services s ON s.id=e.service_id LEFT JOIN sites st ON st.id=e.site_id
      WHERE e.tenant_id=$1 AND ($2='' OR e.status=$2) ORDER BY e.occurred_on DESC, e.created_at DESC LIMIT 300`, [T(c), status]);
  return c.json({ items: items.map((e) => ({ ...e, unit_label: UNIT_LABEL[e.unit] })) });
});

/** Ручная услуга (погрузчик, кран и т. п.) — черновик с основанием; подтверждает уполномоченный. */
financeRoutes.post('/events', async (c) => {
  perm(c, 'charge.approve', 'svh.handling.execute', 'rail.confirm_event');
  const b = z.object({ serviceId: uuid, siteId: uuid.nullish(), occurredOn: date, quantity: z.number().positive().max(1e7), clientId: uuid, basis: z.string().trim().min(3, 'Укажите основание').max(500) }).parse(await c.req.json());
  if (b.siteId) requireSite(ctxOf(c), b.siteId);
  const id = await c.get('db').tx(async (q) => {
    await refCheck(q, 'fin_services', T(c), b.serviceId, 'Услуга не найдена');
    await refCheck(q, 'clients', T(c), b.clientId, 'Клиент не найден');
    const e = await q.one<any>(
      `INSERT INTO fin_service_events (tenant_id, site_id, service_id, occurred_on, quantity, source_type, idempotency_key, basis, created_by)
       VALUES ($1,$2,$3,$4,$5,'MANUAL','MANUAL:' || gen_random_uuid(),$6,$7) RETURNING id`, [T(c), b.siteId ?? null, b.serviceId, b.occurredOn, b.quantity, b.basis, ctxOf(c).userId]);
    await q.query('INSERT INTO fin_event_payers (event_id, client_id, share) VALUES ($1,$2,1)', [e.id, b.clientId]);
    await log(c, q, { action: 'finance.event_created', entityType: 'fin_service_event', entityId: e.id, changes: b });
    return e.id;
  });
  return c.json({ id }, 201);
});

financeRoutes.post('/events/:id/:cmd', async (c) => {
  perm(c, 'charge.approve');
  const id = uuid.parse(c.req.param('id'));
  const cmd = c.req.param('cmd');
  const body: any = await c.req.json().catch(() => ({}));
  await c.get('db').tx(async (q) => {
    const e = await own(q, 'fin_service_events', T(c), id, true);
    if (cmd === 'confirm') {
      if (e.status !== 'DRAFT') throw bad('INVALID_TRANSITION', 'Подтвердить можно только черновик');
      await q.query(`UPDATE fin_service_events SET status='CONFIRMED', confirmed_by=$2, confirmed_at=now() WHERE id=$1`, [id, ctxOf(c).userId]);
      await chargeEvent(q, id, ctxOf(c).userId);
    } else if (cmd === 'not-billable' || cmd === 'void') {
      const b = z.object({ reason }).parse(body);
      const locked = await q.one(`SELECT 1 FROM fin_charges WHERE event_id=$1 AND status IN ('APPROVED','INVOICED')`, [id]);
      if (locked) throw bad('CHARGE_LOCKED', 'По услуге есть утверждённые или выставленные начисления — сначала аннулируйте их с корректировкой');
      await q.query(`UPDATE fin_charges SET status='VOIDED', reason=$2 WHERE event_id=$1 AND status IN ('ESTIMATED','PENDING_APPROVAL')`, [id, b.reason]);
      // Факт не удаляется: фиксируется основание (ТЗ FIN-03)
      if (cmd === 'void') await q.query(`UPDATE fin_service_events SET status='VOIDED', void_reason=$2 WHERE id=$1`, [id, b.reason]);
      else await q.query(`UPDATE fin_service_events SET not_billable_reason=$2 WHERE id=$1`, [id, b.reason]);
    } else throw notFound();
    await log(c, q, { action: `finance.event_${cmd}`, entityType: 'fin_service_event', entityId: id, reason: body.reason });
  });
  return c.json({ ok: true });
});

financeRoutes.post('/collect', async (c) => {
  perm(c, 'charge.approve', 'tariff.manage');
  const b = z.object({ from: date, to: date }).parse(await c.req.json());
  if (b.to < b.from) throw bad('VALIDATION', 'Конец периода раньше начала');
  const r = await c.get('db').tx(async (q) => {
    const res = await collectServices(q, T(c), b.from, b.to, ctxOf(c).userId);
    await log(c, q, { action: 'finance.collected', changes: { ...b, ...res } });
    return res;
  });
  return c.json(r);
});

// ═══════════ FIN-04. Начисления ═══════════
financeRoutes.get('/charges', async (c) => {
  perm(c, 'finance.read');
  const status = c.req.query('status') ?? '';
  const clientId = c.req.query('clientId') ?? '';
  const items = await c.get('db').query<any>(
    `SELECT ch.*, to_char(ch.occurred_on,'YYYY-MM-DD') AS occurred_on, ch.total_minor::text, ch.net_minor::text, ch.vat_minor::text, ch.rate_minor::text,
            s.name AS service_name, s.unit, cl.legal_name AS client_name, k.number AS contract_number, e.source_label, r.number AS reconciliation_number, i.external_number AS invoice_number,
            t.is_demo AS tariff_demo
       FROM fin_charges ch JOIN fin_services s ON s.id=ch.service_id JOIN clients cl ON cl.id=ch.client_id LEFT JOIN fin_contracts k ON k.id=ch.contract_id
       LEFT JOIN fin_service_events e ON e.id=ch.event_id LEFT JOIN fin_reconciliations r ON r.id=ch.reconciliation_id LEFT JOIN fin_invoices i ON i.id=ch.invoice_id LEFT JOIN fin_tariffs t ON t.id=ch.tariff_id
      WHERE ch.tenant_id=$1 AND ($2='' OR ch.status=$2) AND ($3='' OR ch.client_id::text=$3) ORDER BY ch.occurred_on DESC, ch.created_at DESC LIMIT 500`, [T(c), status, clientId]);
  return c.json({ items: items.map((x) => ({ ...x, unit_label: UNIT_LABEL[x.unit] })) });
});

financeRoutes.post('/charges/approve', async (c) => {
  perm(c, 'charge.approve');
  const b = z.object({ ids: z.array(uuid).min(1).max(500) }).parse(await c.req.json());
  const n = await c.get('db').tx(async (q) => {
    const rows = await q.query<any>(`UPDATE fin_charges SET status='APPROVED', approved_by=$3, approved_at=now() WHERE tenant_id=$1 AND id = ANY($2::uuid[]) AND status='PENDING_APPROVAL' RETURNING id`, [T(c), b.ids, ctxOf(c).userId]);
    if (rows.length !== b.ids.length) throw bad('INVALID_TRANSITION', 'Утвердить можно только начисления «на утверждении». Без тарифа начисление не утверждается.');
    await log(c, q, { action: 'finance.charges_approved', changes: { ids: b.ids } });
    return rows.length;
  });
  return c.json({ approved: n });
});

financeRoutes.post('/charges/recalculate', async (c) => {
  perm(c, 'charge.approve', 'tariff.manage');
  const n = await c.get('db').tx(async (q) => {
    const r = await recalcEstimated(q, T(c), ctxOf(c).userId);
    await log(c, q, { action: 'finance.charges_recalculated', changes: { events: r } });
    return r;
  });
  return c.json({ events: n });
});

financeRoutes.post('/charges/:id/:cmd', async (c) => {
  perm(c, 'charge.approve');
  const id = uuid.parse(c.req.param('id'));
  const cmd = c.req.param('cmd');
  const body: any = await c.req.json().catch(() => ({}));
  const res = await c.get('db').tx(async (q) => {
    const ch = await own(q, 'fin_charges', T(c), id, true);
    if (cmd === 'void') {
      const b = z.object({ reason }).parse(body);
      if (ch.status === 'INVOICED') throw bad('CHARGE_LOCKED', 'Начисление выставлено в счёт — отмените счёт или оформите корректировку');
      if (ch.reconciliation_id) {
        const r = await q.one<any>('SELECT status FROM fin_reconciliations WHERE id=$1', [ch.reconciliation_id]);
        if (!['DRAFT', 'DISPUTED'].includes(r.status)) throw bad('CHARGE_LOCKED', 'Начисление в согласованной сверке — оформите корректировку');
      }
      await q.query(`UPDATE fin_charges SET status='VOIDED', reason=$2, reconciliation_id=NULL WHERE id=$1`, [id, b.reason]);
      if (ch.reconciliation_id) await q.query(`UPDATE fin_reconciliations SET total_minor=coalesce((SELECT sum(total_minor) FROM fin_charges WHERE reconciliation_id=$1),0) WHERE id=$1`, [ch.reconciliation_id]);
    } else if (cmd === 'adjust') {
      // Корректировка — отдельная строка с основанием; исходное начисление не переписывается
      const b = z.object({ amount: money, reason }).parse(body);
      if (BigInt(b.amount) === 0n) throw bad('VALIDATION', 'Сумма корректировки не может быть нулевой');
      if (!['APPROVED', 'INVOICED'].includes(ch.status)) throw bad('INVALID_TRANSITION', 'Корректируются утверждённые или выставленные начисления; черновое можно аннулировать');
      const adj = await q.one<any>(
        `INSERT INTO fin_charges (tenant_id, service_id, client_id, contract_id, legal_entity_id, site_id, kind, occurred_on, quantity, net_minor, vat_minor, total_minor, status, adjusts_charge_id, reason, calc, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,'ADJUSTMENT',CURRENT_DATE,0,$7,0,$7,'PENDING_APPROVAL',$8,$9,$10,$11) RETURNING id`,
        [T(c), ch.service_id, ch.client_id, ch.contract_id, ch.legal_entity_id, ch.site_id, b.amount, id, b.reason, JSON.stringify({ formula: 'Ручная корректировка', base_charge: id }), ctxOf(c).userId]);
      return { id: adj.id };
    } else throw notFound();
    await log(c, q, { action: `finance.charge_${cmd}`, entityType: 'fin_charge', entityId: id, reason: body.reason, changes: body });
    return { ok: true };
  });
  return c.json(res);
});

// ── Неустойки (QA-30): без основания и суммы — только предложение, не предъявляется ──
financeRoutes.get('/penalties', async (c) => {
  perm(c, 'finance.read');
  const items = await c.get('db').query<any>(
    `SELECT p.*, p.amount_minor::text, p.base_minor::text, to_char(p.period_from,'YYYY-MM-DD') AS period_from, to_char(p.period_to,'YYYY-MM-DD') AS period_to, cl.legal_name AS client_name, k.number AS contract_number
       FROM fin_penalties p JOIN clients cl ON cl.id=p.client_id LEFT JOIN fin_contracts k ON k.id=p.contract_id WHERE p.tenant_id=$1 ORDER BY p.created_at DESC`, [T(c)]);
  return c.json({ items });
});

financeRoutes.post('/penalties', async (c) => {
  perm(c, 'charge.approve', 'contract.manage');
  const b = z.object({ clientId: uuid, contractId: uuid.nullish(), basis: opt(500), periodFrom: date.nullish(), periodTo: date.nullish(), base: money.nullish(), rateNote: opt(200), amount: money.nullish(), note: opt(1000) }).parse(await c.req.json());
  const id = await c.get('db').tx(async (q) => {
    await refCheck(q, 'clients', T(c), b.clientId, 'Клиент не найден');
    await refCheck(q, 'fin_contracts', T(c), b.contractId, 'Договор не найден');
    const p = await q.one<any>(
      `INSERT INTO fin_penalties (tenant_id, client_id, contract_id, basis, period_from, period_to, base_minor, rate_note, amount_minor, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [T(c), b.clientId, b.contractId ?? null, b.basis, b.periodFrom ?? null, b.periodTo ?? null, b.base ?? null, b.rateNote, b.amount ?? null, b.note, ctxOf(c).userId]);
    await log(c, q, { action: 'finance.penalty_proposed', entityType: 'fin_penalty', entityId: p.id, changes: b });
    return p.id;
  });
  return c.json({ id }, 201);
});

financeRoutes.post('/penalties/:id/:cmd', async (c) => {
  perm(c, 'charge.approve');
  const id = uuid.parse(c.req.param('id'));
  const cmd = c.req.param('cmd');
  const body: any = await c.req.json().catch(() => ({}));
  await c.get('db').tx(async (q) => {
    const p = await own(q, 'fin_penalties', T(c), id, true);
    const to = (s: string) => q.query(`UPDATE fin_penalties SET status=$2, decided_by=$3, decided_at=now(), note=coalesce($4, note) WHERE id=$1`, [id, s, ctxOf(c).userId, body.reason ?? null]);
    if (cmd === 'approve') {
      if (p.status !== 'PROPOSED') throw bad('INVALID_TRANSITION', 'Утвердить можно только предложенную неустойку');
      if (!p.basis || !p.contract_id || p.amount_minor == null) throw bad('PENALTY_BASIS_REQUIRED', 'Без договора, пункта-основания и суммы неустойка остаётся предупреждением');
      await to('APPROVED');
    } else if (cmd === 'present') {
      if (p.status !== 'APPROVED') throw bad('INVALID_TRANSITION', 'Предъявить можно только утверждённую неустойку');
      const svc = await q.one<any>(`SELECT id FROM fin_services WHERE tenant_id=$1 AND code='OTHER'`, [T(c)]);
      const k = await own(q, 'fin_contracts', T(c), p.contract_id);
      const ch = await q.one<any>(
        `INSERT INTO fin_charges (tenant_id, service_id, client_id, contract_id, legal_entity_id, kind, occurred_on, quantity, net_minor, vat_minor, total_minor, status, reason, calc, approved_by, approved_at, created_by)
         VALUES ($1,$2,$3,$4,$5,'PENALTY',CURRENT_DATE,1,$6,0,$6,'APPROVED',$7,$8,$9,now(),$9) RETURNING id`,
        [T(c), svc.id, p.client_id, p.contract_id, k.legal_entity_id, p.amount_minor, p.basis, JSON.stringify({ formula: 'Неустойка', rate: p.rate_note, base_minor: p.base_minor }), ctxOf(c).userId]);
      await q.query('UPDATE fin_penalties SET charge_id=$2 WHERE id=$1', [id, ch.id]);
      await to('PRESENTED');
    } else if (cmd === 'dispute' || cmd === 'waive') {
      z.object({ reason }).parse(body);
      if (cmd === 'waive' && p.charge_id) {
        const ch = await q.one<any>('SELECT status FROM fin_charges WHERE id=$1', [p.charge_id]);
        if (ch.status === 'INVOICED') throw bad('CHARGE_LOCKED', 'Неустойка выставлена в счёт — сначала корректировка');
        await q.query(`UPDATE fin_charges SET status='VOIDED', reason=$2 WHERE id=$1`, [p.charge_id, body.reason]);
      }
      await to(cmd === 'waive' ? 'WAIVED' : 'DISPUTED');
    } else throw notFound();
    await log(c, q, { action: `finance.penalty_${cmd}`, entityType: 'fin_penalty', entityId: id, reason: body.reason });
  });
  return c.json({ ok: true });
});

// ═══════════ FIN-05. Сверки ═══════════
const REC_COLS = `r.*, to_char(r.period_from,'YYYY-MM-DD') AS period_from, to_char(r.period_to,'YYYY-MM-DD') AS period_to, r.total_minor::text, cl.legal_name AS client_name, k.number AS contract_number, le.name AS legal_entity_name,
  (SELECT i.id FROM fin_invoices i WHERE i.reconciliation_id=r.id AND i.status<>'CANCELLED' LIMIT 1) AS invoice_id`;
const REC_FROM = `FROM fin_reconciliations r JOIN clients cl ON cl.id=r.client_id LEFT JOIN fin_contracts k ON k.id=r.contract_id JOIN legal_entities le ON le.id=r.legal_entity_id`;

financeRoutes.get('/reconciliations', async (c) => {
  perm(c, 'finance.read');
  const items = await c.get('db').query<any>(`SELECT ${REC_COLS} ${REC_FROM} WHERE r.tenant_id=$1 ORDER BY r.created_at DESC LIMIT 300`, [T(c)]);
  return c.json({ items });
});

financeRoutes.get('/reconciliations/:id', async (c) => {
  perm(c, 'finance.read');
  const id = uuid.parse(c.req.param('id'));
  const db = c.get('db');
  const r = await db.one<any>(`SELECT ${REC_COLS} ${REC_FROM} WHERE r.tenant_id=$1 AND r.id=$2`, [T(c), id]);
  if (!r) throw notFound();
  const lines = await db.query<any>(
    `SELECT ch.id, ch.kind, to_char(ch.occurred_on,'YYYY-MM-DD') AS occurred_on, ch.quantity, ch.share, ch.total_minor::text, ch.status, s.name AS service_name, s.unit, e.source_label
       FROM fin_charges ch JOIN fin_services s ON s.id=ch.service_id LEFT JOIN fin_service_events e ON e.id=ch.event_id WHERE ch.reconciliation_id=$1 ORDER BY ch.occurred_on, s.name`, [id]);
  const pending = await db.one<any>(`SELECT count(*)::int AS n FROM fin_charges WHERE tenant_id=$1 AND client_id=$2 AND status IN ('ESTIMATED','PENDING_APPROVAL') AND occurred_on BETWEEN $3::date AND $4::date`, [T(c), r.client_id, r.period_from, r.period_to]);
  return c.json({ ...r, lines: lines.map((l) => ({ ...l, unit_label: UNIT_LABEL[l.unit] })), notApprovedInPeriod: pending.n });
});

financeRoutes.post('/reconciliations/run', async (c) => {
  perm(c, 'charge.approve', 'invoice.record');
  const db = c.get('db');
  const b = z.object({ on: date.optional() }).parse(await c.req.json().catch(() => ({})));
  const on = b.on ?? await tenantToday(db, T(c));
  const ids = await db.tx(async (q) => {
    const r = await runReconciliations(q, T(c), on, ctxOf(c).userId);
    await log(c, q, { action: 'finance.reconciliations_run', changes: { on, created: r.length } });
    return r;
  });
  return c.json({ created: ids.length, ids });
});

financeRoutes.post('/reconciliations', async (c) => {
  perm(c, 'charge.approve', 'invoice.record');
  const b = z.object({ clientId: uuid, legalEntityId: uuid, contractId: uuid.nullish(), from: date, to: date }).parse(await c.req.json());
  const id = await c.get('db').tx(async (q) => {
    await refCheck(q, 'clients', T(c), b.clientId, 'Клиент не найден');
    const closed = await q.one(`SELECT 1 FROM fin_reconciliations WHERE tenant_id=$1 AND client_id=$2 AND status='CLOSED' AND period_from <= $4::date AND period_to >= $3::date`, [T(c), b.clientId, b.from, b.to]);
    const r = await createReconciliation(q, T(c), { clientId: b.clientId, contractId: b.contractId ?? null, legalEntityId: b.legalEntityId, kind: closed ? 'ADDITIONAL' : 'ONE_OFF', from: b.from, to: b.to,
      dedupe: `MANUAL:${crypto.randomUUID()}`, chargeFilter: `legal_entity_id=$3 AND occurred_on BETWEEN $4::date AND $5::date ${b.contractId ? 'AND contract_id=$6' : ''}`,
      params: b.contractId ? [b.legalEntityId, b.from, b.to, b.contractId] : [b.legalEntityId, b.from, b.to] }, ctxOf(c).userId);
    if (!r) throw bad('NOTHING_TO_RECONCILE', 'Нет утверждённых начислений клиента за период, не включённых в другие сверки');
    await log(c, q, { action: 'finance.reconciliation_created', entityType: 'fin_reconciliation', entityId: r, changes: b });
    return r;
  });
  return c.json({ id }, 201);
});

const REC_FLOW: Record<string, { from: string[]; to: string; note?: boolean }> = {
  send: { from: ['DRAFT', 'DISPUTED'], to: 'SENT_FOR_REVIEW' },
  agree: { from: ['SENT_FOR_REVIEW'], to: 'AGREED', note: true },
  dispute: { from: ['SENT_FOR_REVIEW'], to: 'DISPUTED', note: true },
  'hand-over': { from: ['AGREED'], to: 'HANDED_TO_ACCOUNTING' },
  close: { from: ['HANDED_TO_ACCOUNTING'], to: 'CLOSED' },
};

financeRoutes.post('/reconciliations/:id/:cmd', async (c) => {
  perm(c, 'charge.approve', 'invoice.record');
  const id = uuid.parse(c.req.param('id'));
  const cmd = c.req.param('cmd');
  const body: any = await c.req.json().catch(() => ({}));
  await c.get('db').tx(async (q) => {
    const r = await own(q, 'fin_reconciliations', T(c), id, true);
    if (cmd === 'remove-charge') {
      if (!['DRAFT', 'DISPUTED'].includes(r.status)) throw bad('INVALID_TRANSITION', 'Строки меняются только в черновике или спорной сверке');
      const chId = uuid.parse(body.chargeId);
      await q.query('UPDATE fin_charges SET reconciliation_id=NULL WHERE id=$1 AND reconciliation_id=$2', [chId, id]);
    } else {
      const f = REC_FLOW[cmd];
      if (!f) throw notFound();
      if (!f.from.includes(r.status)) throw bad('INVALID_TRANSITION', 'Этот шаг сейчас недоступен');
      // Согласование фиксируется фактическим ответом клиента, а не отправкой (ТЗ FIN-05)
      const note = f.note ? z.object({ note: z.string().trim().min(3, 'Опишите ответ клиента: кто, когда, как').max(1000) }).parse(body).note : null;
      if (cmd === 'close' && !(await q.one(`SELECT 1 FROM fin_invoices WHERE reconciliation_id=$1 AND status='ISSUED'`, [id]))) {
        throw bad('INVOICE_REQUIRED', 'Закрыть сверку можно после регистрации выставленного бухгалтерией счёта');
      }
      await q.query(`UPDATE fin_reconciliations SET status=$2, response_note=coalesce($3, response_note), updated_at=now() WHERE id=$1`, [id, f.to, note]);
    }
    await q.query(`UPDATE fin_reconciliations SET total_minor=coalesce((SELECT sum(total_minor) FROM fin_charges WHERE reconciliation_id=$1),0) WHERE id=$1`, [id]);
    await log(c, q, { action: `finance.reconciliation_${cmd}`, entityType: 'fin_reconciliation', entityId: id, changes: body });
  });
  return c.json({ ok: true });
});

// ═══════════ FIN-06. Счета ═══════════
const INV_COLS = `i.*, to_char(i.issued_on,'YYYY-MM-DD') AS issued_on, to_char(i.due_on,'YYYY-MM-DD') AS due_on, i.total_minor::text, (${INVOICE_PAID_SQL})::text AS paid_minor,
  cl.legal_name AS client_name, le.name AS legal_entity_name, k.number AS contract_number, r.number AS reconciliation_number`;
const INV_FROM = `FROM fin_invoices i JOIN clients cl ON cl.id=i.client_id JOIN legal_entities le ON le.id=i.legal_entity_id LEFT JOIN fin_contracts k ON k.id=i.contract_id LEFT JOIN fin_reconciliations r ON r.id=i.reconciliation_id`;
const decorateInvoice = (i: any, today: string) => ({
  ...i, pay_status: i.status === 'ISSUED' ? invoicePayStatus(BigInt(i.total_minor), BigInt(i.paid_minor)) : null,
  outstanding_minor: (BigInt(i.total_minor) - BigInt(i.paid_minor)).toString(),
  overdue: i.status === 'ISSUED' && i.due_on && i.due_on < today && BigInt(i.total_minor) > BigInt(i.paid_minor),
});

financeRoutes.get('/invoices', async (c) => {
  perm(c, 'finance.read');
  const db = c.get('db');
  const today = await tenantToday(db, T(c));
  const items = await db.query<any>(`SELECT ${INV_COLS} ${INV_FROM} WHERE i.tenant_id=$1 ORDER BY i.created_at DESC LIMIT 300`, [T(c)]);
  return c.json({ items: items.map((i) => decorateInvoice(i, today)) });
});

financeRoutes.get('/invoices/:id', async (c) => {
  perm(c, 'finance.read');
  const id = uuid.parse(c.req.param('id'));
  const db = c.get('db');
  const i = await db.one<any>(`SELECT ${INV_COLS} ${INV_FROM} WHERE i.tenant_id=$1 AND i.id=$2`, [T(c), id]);
  if (!i) throw notFound();
  const lines = await db.query<any>(
    `SELECT ch.id, ch.kind, to_char(ch.occurred_on,'YYYY-MM-DD') AS occurred_on, ch.quantity, ch.total_minor::text, ch.net_minor::text, ch.vat_minor::text, s.name AS service_name, e.source_label
       FROM fin_charges ch JOIN fin_services s ON s.id=ch.service_id LEFT JOIN fin_service_events e ON e.id=ch.event_id WHERE ch.invoice_id=$1 ORDER BY ch.occurred_on`, [id]);
  const allocations = await db.query<any>(
    `SELECT al.id, al.amount_minor::text, al.created_at, al.reversed_at, p.reference, to_char(p.received_on,'YYYY-MM-DD') AS received_on, p.status AS payment_status
       FROM fin_allocations al JOIN fin_payments p ON p.id=al.payment_id WHERE al.invoice_id=$1 ORDER BY al.created_at`, [id]);
  return c.json({ ...decorateInvoice(i, await tenantToday(db, T(c))), lines, allocations });
});

/** Черновик счёта из сверки или из выбранных утверждённых начислений. Черновик помечен «Не выставлен» (ТЗ FIN-06). */
financeRoutes.post('/invoices', async (c) => {
  perm(c, 'invoice.record');
  const b = z.object({ reconciliationId: uuid.nullish(), chargeIds: z.array(uuid).max(500).nullish() }).parse(await c.req.json());
  const id = await c.get('db').tx(async (q) => {
    let charges: any[];
    let rec: any = null;
    if (b.reconciliationId) {
      rec = await own(q, 'fin_reconciliations', T(c), b.reconciliationId, true);
      if (!['AGREED', 'HANDED_TO_ACCOUNTING'].includes(rec.status)) throw bad('RECONCILIATION_NOT_AGREED', 'Счёт по сверке — только после согласования клиентом');
      if (await q.one(`SELECT 1 FROM fin_invoices WHERE reconciliation_id=$1 AND status<>'CANCELLED'`, [rec.id])) throw conflict('DUPLICATE', 'Счёт по этой сверке уже есть');
      charges = await q.query<any>(`SELECT * FROM fin_charges WHERE reconciliation_id=$1 AND status='APPROVED' FOR UPDATE`, [rec.id]);
    } else {
      if (!b.chargeIds?.length) throw bad('VALIDATION', 'Выберите начисления или сверку');
      charges = await q.query<any>(`SELECT * FROM fin_charges WHERE tenant_id=$1 AND id = ANY($2::uuid[]) FOR UPDATE`, [T(c), b.chargeIds]);
      if (charges.length !== b.chargeIds.length) throw notFound('Начисление не найдено');
    }
    if (!charges.length) throw bad('VALIDATION', 'Нет утверждённых начислений для счёта');
    if (charges.some((x) => x.status !== 'APPROVED' || x.invoice_id)) throw bad('INVALID_TRANSITION', 'В счёт попадают только утверждённые и ещё не выставленные начисления');
    const one = (k: string) => new Set(charges.map((x) => x[k])).size === 1;
    if (!one('client_id') || !one('legal_entity_id')) throw bad('VALIDATION', 'В одном счёте — один плательщик и одно юрлицо');
    const total = charges.reduce((s, x) => s + BigInt(x.total_minor), 0n);
    const inv = await q.one<any>(
      `INSERT INTO fin_invoices (tenant_id, legal_entity_id, client_id, contract_id, reconciliation_id, total_minor, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [T(c), charges[0].legal_entity_id, charges[0].client_id, rec?.contract_id ?? (one('contract_id') ? charges[0].contract_id : null), rec?.id ?? null, total.toString(), ctxOf(c).userId]);
    await q.query('UPDATE fin_charges SET invoice_id=$1 WHERE id = ANY($2::uuid[])', [inv.id, charges.map((x) => x.id)]);
    await log(c, q, { action: 'finance.invoice_drafted', entityType: 'fin_invoice', entityId: inv.id, changes: { total: total.toString(), charges: charges.length } });
    return inv.id;
  });
  return c.json({ id }, 201);
});

financeRoutes.post('/invoices/:id/:cmd', async (c) => {
  perm(c, 'invoice.record');
  const id = uuid.parse(c.req.param('id'));
  const cmd = c.req.param('cmd');
  const body: any = await c.req.json().catch(() => ({}));
  await c.get('db').tx(async (q) => {
    const i = await own(q, 'fin_invoices', T(c), id, true);
    if (cmd === 'issue') {
      // Регистрация реально выставленного бухгалтерией счёта: внешний номер и дата
      const b = z.object({ externalNumber: z.string().trim().min(1, 'Номер счёта из бухгалтерии').max(60), issuedOn: date, dueOn: date.nullish() }).parse(body);
      if (i.status !== 'DRAFT') throw bad('INVALID_TRANSITION', 'Выставить можно только черновик');
      if (await q.one(`SELECT 1 FROM fin_invoices WHERE legal_entity_id=$1 AND external_number=$2 AND status<>'CANCELLED' AND id<>$3`, [i.legal_entity_id, b.externalNumber, id])) throw conflict('DUPLICATE', 'Счёт с таким номером у юрлица уже зарегистрирован');
      let due = b.dueOn ?? null;
      if (!due && i.contract_id) {
        const k = await q.one<any>('SELECT payment_terms_days FROM fin_contracts WHERE id=$1', [i.contract_id]);
        if (k?.payment_terms_days != null) due = (await q.one<any>(`SELECT to_char($1::date + $2::int,'YYYY-MM-DD') AS d`, [b.issuedOn, k.payment_terms_days])).d;
      }
      await q.query(`UPDATE fin_invoices SET status='ISSUED', external_number=$2, issued_on=$3, due_on=$4, updated_at=now() WHERE id=$1`, [id, b.externalNumber, b.issuedOn, due]);
      await q.query(`UPDATE fin_charges SET status='INVOICED' WHERE invoice_id=$1`, [id]);
      if (i.reconciliation_id) await q.query(`UPDATE fin_reconciliations SET status='CLOSED', updated_at=now() WHERE id=$1 AND status IN ('AGREED','HANDED_TO_ACCOUNTING')`, [i.reconciliation_id]);
    } else if (cmd === 'cancel') {
      const b = z.object({ reason }).parse(body);
      if (i.status === 'CANCELLED') throw bad('INVALID_TRANSITION', 'Счёт уже отменён');
      if (await q.one('SELECT 1 FROM fin_allocations WHERE invoice_id=$1 AND reversed_at IS NULL', [id])) throw bad('INVOICE_HAS_PAYMENTS', 'По счёту есть разнесённые оплаты — сначала отмените распределение');
      await q.query(`UPDATE fin_invoices SET status='CANCELLED', cancel_reason=$2, updated_at=now() WHERE id=$1`, [id, b.reason]);
      await q.query(`UPDATE fin_charges SET status='APPROVED', invoice_id=NULL WHERE invoice_id=$1`, [id]);
    } else throw notFound();
    await log(c, q, { action: `finance.invoice_${cmd}`, entityType: 'fin_invoice', entityId: id, changes: body, reason: body.reason });
  });
  return c.json({ ok: true });
});

// ═══════════ FIN-06. Оплаты и распределение ═══════════
financeRoutes.get('/payments', async (c) => {
  perm(c, 'finance.read');
  const items = await c.get('db').query<any>(
    `SELECT p.*, to_char(p.received_on,'YYYY-MM-DD') AS received_on, p.amount_minor::text, (${PAYMENT_ALLOCATED_SQL})::text AS allocated_minor,
            cl.legal_name AS client_name, le.name AS legal_entity_name, cu.name AS created_by_name, cf.name AS confirmed_by_name
       FROM fin_payments p JOIN clients cl ON cl.id=p.client_id JOIN legal_entities le ON le.id=p.legal_entity_id LEFT JOIN users cu ON cu.id=p.created_by LEFT JOIN users cf ON cf.id=p.confirmed_by
      WHERE p.tenant_id=$1 ORDER BY p.received_on DESC, p.created_at DESC LIMIT 300`, [T(c)]);
  return c.json({ items });
});

financeRoutes.post('/payments', async (c) => {
  perm(c, 'invoice.record', 'payment.confirm');
  const b = z.object({ legalEntityId: uuid, clientId: uuid, receivedOn: date, amount: money, method: z.enum(['BANK', 'CASH']), reference: z.string().trim().min(1, 'Номер платёжки или чека').max(100), note: opt(500) }).parse(await c.req.json());
  if (BigInt(b.amount) <= 0n) throw bad('VALIDATION', 'Сумма должна быть больше нуля', [{ path: 'amount', message: 'Больше нуля' }]);
  const id = await c.get('db').tx(async (q) => {
    await refCheck(q, 'legal_entities', T(c), b.legalEntityId, 'Юрлицо не найдено');
    await refCheck(q, 'clients', T(c), b.clientId, 'Клиент не найден');
    if (await q.one(`SELECT 1 FROM fin_payments WHERE legal_entity_id=$1 AND lower(reference)=lower($2) AND status<>'REVERSED'`, [b.legalEntityId, b.reference])) {
      throw conflict('DUPLICATE_PAYMENT', 'Платёж с таким номером уже зарегистрирован');
    }
    const p = await q.one<any>(`INSERT INTO fin_payments (tenant_id, legal_entity_id, client_id, received_on, amount_minor, method, reference, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [T(c), b.legalEntityId, b.clientId, b.receivedOn, b.amount, b.method, b.reference, b.note, ctxOf(c).userId]);
    await log(c, q, { action: 'finance.payment_registered', entityType: 'fin_payment', entityId: p.id, changes: b });
    return p.id;
  });
  return c.json({ id }, 201);
});

financeRoutes.post('/payments/:id/:cmd', async (c) => {
  perm(c, 'payment.confirm');
  const id = uuid.parse(c.req.param('id'));
  const cmd = c.req.param('cmd');
  const body: any = await c.req.json().catch(() => ({}));
  await c.get('db').tx(async (q) => {
    const p = await own(q, 'fin_payments', T(c), id, true);
    if (cmd === 'confirm') {
      if (p.status !== 'PENDING') throw bad('INVALID_TRANSITION', 'Подтвердить можно только ожидающий платёж');
      await q.query(`UPDATE fin_payments SET status='CONFIRMED', confirmed_by=$2, confirmed_at=now() WHERE id=$1`, [id, ctxOf(c).userId]);
    } else if (cmd === 'reverse') {
      const b = z.object({ reason }).parse(body);
      if (p.status === 'REVERSED') throw bad('INVALID_TRANSITION', 'Платёж уже сторнирован');
      await q.query(`UPDATE fin_allocations SET reversed_at=now() WHERE payment_id=$1 AND reversed_at IS NULL`, [id]);
      await q.query(`UPDATE fin_payments SET status='REVERSED', reversed_reason=$2 WHERE id=$1`, [id, b.reason]);
    } else if (cmd === 'allocate') {
      // Распределение не больше свободного остатка платежа и долга по счёту; одно юрлицо, плательщик, валюта (QA-29)
      const b = z.object({ invoiceId: uuid, amount: money }).parse(body);
      const amount = BigInt(b.amount);
      if (amount <= 0n) throw bad('VALIDATION', 'Сумма больше нуля');
      if (p.status !== 'CONFIRMED') throw bad('PAYMENT_NOT_CONFIRMED', 'Распределять можно только подтверждённый платёж');
      const i = await own(q, 'fin_invoices', T(c), b.invoiceId, true);
      if (i.status !== 'ISSUED') throw bad('INVALID_TRANSITION', 'Оплату можно разнести только на выставленный счёт');
      if (i.client_id !== p.client_id || i.legal_entity_id !== p.legal_entity_id || i.currency !== p.currency) throw forbidden('Счёт другого плательщика, юрлица или валюты');
      const free = BigInt(p.amount_minor) - BigInt((await q.one<any>(`SELECT coalesce(sum(amount_minor),0)::text AS s FROM fin_allocations WHERE payment_id=$1 AND reversed_at IS NULL`, [id])).s);
      const paid = BigInt((await q.one<any>(`SELECT (${INVOICE_PAID_SQL})::text AS s FROM fin_invoices i WHERE i.id=$1`, [i.id])).s);
      if (amount > free) throw bad('ALLOCATION_EXCEEDS_PAYMENT', 'Сумма больше нераспределённого остатка платежа');
      if (amount > BigInt(i.total_minor) - paid) throw bad('ALLOCATION_EXCEEDS_INVOICE', 'Сумма больше остатка по счёту');
      await q.query('INSERT INTO fin_allocations (tenant_id, payment_id, invoice_id, amount_minor, created_by) VALUES ($1,$2,$3,$4,$5)', [T(c), id, i.id, amount.toString(), ctxOf(c).userId]);
    } else throw notFound();
    await log(c, q, { action: `finance.payment_${cmd}`, entityType: 'fin_payment', entityId: id, changes: body, reason: body.reason });
  });
  return c.json({ ok: true });
});

financeRoutes.post('/allocations/:id/reverse', async (c) => {
  perm(c, 'payment.confirm');
  const id = uuid.parse(c.req.param('id'));
  const b = z.object({ reason }).parse(await c.req.json());
  await c.get('db').tx(async (q) => {
    const a = await own(q, 'fin_allocations', T(c), id, true);
    if (a.reversed_at) throw bad('INVALID_TRANSITION', 'Распределение уже отменено');
    await q.query('UPDATE fin_allocations SET reversed_at=now() WHERE id=$1', [id]);
    await log(c, q, { action: 'finance.allocation_reversed', entityType: 'fin_allocation', entityId: id, reason: b.reason });
  });
  return c.json({ ok: true });
});

/** Подсказки для форм: юрлица, клиенты, договоры. */
financeRoutes.get('/lookups', async (c) => {
  perm(c, 'finance.read', 'contract.manage', 'tariff.manage', 'charge.approve');
  const db = c.get('db');
  const [legal, clients, contracts, sites] = await Promise.all([
    db.query('SELECT id, name FROM legal_entities WHERE tenant_id=$1 AND is_active ORDER BY name', [T(c)]),
    db.query('SELECT id, legal_name AS name FROM clients WHERE tenant_id=$1 AND is_active ORDER BY legal_name', [T(c)]),
    db.query(`SELECT k.id, k.number, k.client_id, k.legal_entity_id, cl.legal_name AS client_name FROM fin_contracts k JOIN clients cl ON cl.id=k.client_id WHERE k.tenant_id=$1 AND k.status<>'TERMINATED' ORDER BY k.number`, [T(c)]),
    db.query('SELECT id, name FROM sites WHERE tenant_id=$1 AND id = ANY($2::uuid[]) ORDER BY name', [T(c), ctxOf(c).siteIds]),
  ]);
  return c.json({ legal, clients, contracts, sites });
});

export { activeContract };
