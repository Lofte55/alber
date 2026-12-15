import type { Db, Q } from './db.ts';
import { AppError } from './lib.ts';

/**
 * Этап D — ядро финансов (ТЗ §9). Деньги — целые тиыны (BigInt в расчёте), количество — decimal.
 * Цена: индивидуальный тариф договора → прайс юрлица/объекта. Нет тарифа — начисление «ожидает тарифа», не ноль.
 * Тариф — неизменяемая версия; начисление хранит ссылку и формулу, смена прайса прошлое не меняет (QA-25).
 */

// ── FIN-02. Типовой справочник услуг (без цен). Предприятие включает/выключает услуги, цены задаёт само. ──
export const SERVICE_CATALOG: { code: string; name: string; category: string; unit: string; auto?: string }[] = [
  { code: 'RAIL_SUPPLY', name: 'Подача вагона', category: 'Ж/д тупик', unit: 'PER_WAGON', auto: 'RAIL_SUPPLY' },
  { code: 'RAIL_REMOVAL', name: 'Уборка вагона', category: 'Ж/д тупик', unit: 'PER_WAGON', auto: 'RAIL_REMOVAL' },
  { code: 'RAIL_DEMURRAGE', name: 'Простой вагона сверх нормы', category: 'Ж/д тупик', unit: 'PER_DAY', auto: 'RAIL_DEMURRAGE' },
  { code: 'WEIGHING', name: 'Взвешивание', category: 'Ж/д тупик', unit: 'PER_OPERATION', auto: 'WEIGHING' },
  { code: 'SVH_ENTRY', name: 'Въезд и размещение транспорта', category: 'СВХ', unit: 'PER_VEHICLE', auto: 'SVH_ENTRY' },
  { code: 'SVH_UNLOAD', name: 'Выгрузка груза', category: 'СВХ', unit: 'PER_TON', auto: 'SVH_UNLOAD' },
  { code: 'SVH_STORAGE', name: 'Хранение груза', category: 'СВХ', unit: 'PER_SQM_DAY', auto: 'SVH_STORAGE' },
  { code: 'PLACE_RENT', name: 'Аренда места', category: 'Места', unit: 'PER_DAY', auto: 'BOOKING' },
  { code: 'FORKLIFT', name: 'Погрузчик', category: 'Техника', unit: 'PER_HOUR' },
  { code: 'LOADERS', name: 'Грузчики', category: 'Техника', unit: 'PER_HOUR' },
  { code: 'CRANE', name: 'Кран', category: 'Техника', unit: 'PER_HOUR' },
  { code: 'KAMAZ', name: 'КамАЗ', category: 'Техника', unit: 'PER_HOUR' },
  { code: 'REPRESENTATION', name: 'Представительские услуги', category: 'Прочее', unit: 'PER_OPERATION' },
  { code: 'OTHER', name: 'Прочая услуга', category: 'Прочее', unit: 'FIXED' },
];
export const UNIT_LABEL: Record<string, string> = {
  PER_OPERATION: 'за операцию', PER_WAGON: 'за вагон', PER_VEHICLE: 'за машину', PER_TON: 'за тонну', PER_HOUR: 'за час',
  PER_DAY: 'за сутки', PER_SQM_DAY: 'за м²·сутки', FIXED: 'фиксированно',
};

/** Демо-прайс (тиыны) — только для предприятий «(демо)». В рабочих предприятиях цены задаёт владелец (ТЗ: не закладывать демо-цены). */
const DEMO_RATES: Record<string, number> = {
  RAIL_SUPPLY: 15_000_00, RAIL_REMOVAL: 15_000_00, RAIL_DEMURRAGE: 8_000_00, WEIGHING: 3_000_00, SVH_ENTRY: 5_000_00,
  SVH_UNLOAD: 2_500_00, SVH_STORAGE: 150_00, PLACE_RENT: 20_000_00, FORKLIFT: 12_000_00, LOADERS: 6_000_00,
};

/** Справочник услуг для каждого предприятия + демо-прайс и договор для демо-предприятий. Идемпотентно — вызывается при старте. */
export async function ensureFinanceDefaults(db: Db, opts: { demo?: boolean } = {}) {
  const tenants = await db.query<{ id: string; name: string }>('SELECT id, name FROM tenants');
  for (const t of tenants) {
    await db.tx(async (q) => {
      await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`fin-defaults:${t.id}`]);
      for (const [i, s] of SERVICE_CATALOG.entries()) {
        await q.query(`INSERT INTO fin_services (tenant_id, code, name, category, unit, auto_source, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id, code) DO NOTHING`,
          [t.id, s.code, s.name, s.category, s.unit, s.auto ?? null, i]);
      }
      if (!opts.demo || !t.name.endsWith('(демо)')) return;
      if (await q.one('SELECT 1 FROM fin_tariffs WHERE tenant_id=$1 LIMIT 1', [t.id])) return;
      const le = await q.one<{ id: string }>('SELECT id FROM legal_entities WHERE tenant_id=$1 AND is_active ORDER BY created_at LIMIT 1', [t.id]);
      if (!le) return;
      const year = new Date().getUTCFullYear();
      const services = await q.query<any>('SELECT id, code FROM fin_services WHERE tenant_id=$1', [t.id]);
      for (const s of services) {
        if (!DEMO_RATES[s.code]) continue;
        await q.query(`INSERT INTO fin_tariffs (tenant_id, service_id, legal_entity_id, rate_minor, vat_mode, vat_rate, free_units, valid_from, is_demo, note)
          VALUES ($1,$2,$3,$4,'EXCLUDED',12,$5,$6,true,'Демо-прайс для показа, не для реальных расчётов')`,
          [t.id, s.id, le.id, DEMO_RATES[s.code], s.code === 'SVH_STORAGE' ? 0 : 0, `${year - 1}-01-01`]);
      }
      // Демо-договор постоплаты с полумесячной сверкой для первого клиента; второй — разовый (без договора)
      const client = await q.one<{ id: string }>('SELECT id FROM clients WHERE tenant_id=$1 ORDER BY created_at LIMIT 1', [t.id]);
      if (client) {
        await q.query(`INSERT INTO fin_contracts (tenant_id, legal_entity_id, client_id, number, valid_from, valid_to, settlement, payment_terms_days, reconciliation, status, signed_on, signed_client_on, signed_provider_on, scan_received, note)
          VALUES ($1,$2,$3,$4,$5,$6,'POSTPAY',10,'SEMI_MONTHLY','ACTIVE',$5,$5,$5,true,'Демо-договор') ON CONFLICT DO NOTHING`,
          [t.id, le.id, client.id, `Д-${year}/001`, `${year}-01-01`, `${year}-12-31`]);
      }
    });
  }
}

// ── Поиск договора и тарифа ──
export async function activeContract(q: Q, tenantId: string, clientId: string, on: string, siteId?: string | null) {
  return q.one<any>(
    `SELECT * FROM fin_contracts WHERE tenant_id=$1 AND client_id=$2 AND status='ACTIVE' AND valid_from <= $3::date AND (valid_to IS NULL OR valid_to >= $3::date)
       AND (site_id IS NULL OR $4::uuid IS NULL OR site_id=$4::uuid) ORDER BY site_id IS NULL, valid_from DESC LIMIT 1`, [tenantId, clientId, on, siteId ?? null]);
}

async function defaultLegalEntity(q: Q, tenantId: string) {
  return (await q.one<{ id: string }>('SELECT id FROM legal_entities WHERE tenant_id=$1 AND is_active ORDER BY created_at LIMIT 1', [tenantId]))?.id ?? null;
}

/** Тариф на дату: сначала индивидуальный по договору, затем прайс юрлица (объектный важнее общего). Несколько равных — неоднозначность. */
export async function findTariff(q: Q, tenantId: string, serviceId: string, on: string, legalEntityId: string, siteId: string | null, contractId: string | null) {
  const valid = `valid_from <= $3::date AND (valid_to IS NULL OR valid_to >= $3::date)`;
  if (contractId) {
    const t = await q.query<any>(`SELECT * FROM fin_tariffs WHERE tenant_id=$1 AND service_id=$2 AND ${valid} AND contract_id=$4 ORDER BY valid_from DESC, created_at DESC`, [tenantId, serviceId, on, contractId]);
    if (t.length) return { tariff: t[0], ambiguous: false };
  }
  const t = await q.query<any>(
    `SELECT * FROM fin_tariffs WHERE tenant_id=$1 AND service_id=$2 AND ${valid} AND contract_id IS NULL AND legal_entity_id=$4 AND (site_id IS NULL OR site_id=$5::uuid)
      ORDER BY site_id IS NULL, valid_from DESC, created_at DESC`, [tenantId, serviceId, on, legalEntityId, siteId]);
  if (!t.length) return { tariff: null, ambiguous: false };
  const top = t.filter((x) => (x.site_id === null) === (t[0].site_id === null) && x.valid_from === t[0].valid_from);
  return { tariff: t[0], ambiguous: top.length > 1 };
}

// ── Расчёт суммы в тиынах (BigInt), НДС и минимум — по версии тарифа ──
const milli = (v: string | number) => BigInt(Math.round(Number(v) * 1000));
const divRound = (a: bigint, b: bigint) => (a >= 0n ? (a + b / 2n) / b : -((-a + b / 2n) / b));
export function priceLine(t: any, quantity: string | number, shareTotal = 1) {
  const free = Number(t.free_units ?? 0);
  const billable = Math.max(0, Number(quantity) - free);
  let net = divRound(BigInt(t.rate_minor) * milli(billable) * milli(shareTotal), 1_000_000n);
  const min = t.min_amount_minor != null ? BigInt(t.min_amount_minor) : null;
  const minApplied = min != null && billable > 0 && net < divRound(min * milli(shareTotal), 1000n);
  if (minApplied) net = divRound(min! * milli(shareTotal), 1000n);
  const bp = BigInt(Math.round(Number(t.vat_rate) * 100)); // базисные пункты
  let vat = 0n; let total = net;
  if (t.vat_mode === 'EXCLUDED') { vat = divRound(net * bp, 10_000n); total = net + vat; }
  else if (t.vat_mode === 'INCLUDED') { vat = divRound(net * bp, 10_000n + bp); net = total - vat; }
  return { net, vat, total, calc: { quantity: Number(quantity), free_units: free, billable, rate_minor: Number(t.rate_minor), share: shareTotal, vat_mode: t.vat_mode, vat_rate: Number(t.vat_rate), min_applied: minApplied, formula: 'v1: round(rate × max(0, qty − free) × share), min, VAT' } };
}

/** Делит целое число тиынов по долям так, что сумма частей равна целому (метод наибольших остатков). */
export function splitByShares(total: bigint, shares: number[]) {
  const scaled = shares.map((s) => BigInt(Math.round(s * 1_000_000)));
  const sum = scaled.reduce((a, b) => a + b, 0n);
  const raw = scaled.map((s) => (total * s) / sum);
  let rest = total - raw.reduce((a, b) => a + b, 0n);
  const order = scaled.map((s, i) => ({ i, r: (total * s) % sum })).sort((a, b) => (a.r > b.r ? -1 : a.r < b.r ? 1 : a.i - b.i));
  for (const o of order) { if (rest <= 0n) break; raw[o.i] += 1n; rest -= 1n; }
  return raw;
}

const KIND_BY_SOURCE: Record<string, string> = { RAIL_DEMURRAGE: 'DEMURRAGE' };

/** Начисления по подтверждённому факту: по каждому плательщику; общий факт делится с сохранением суммы (QA-26). */
export async function chargeEvent(q: Q, eventId: string, actor: string | null) {
  const e = await q.one<any>(`SELECT e.*, to_char(e.occurred_on,'YYYY-MM-DD') AS on_date, s.auto_source FROM fin_service_events e JOIN fin_services s ON s.id=e.service_id WHERE e.id=$1 FOR UPDATE OF e`, [eventId]);
  if (!e || e.status !== 'CONFIRMED') return;
  const payers = await q.query<any>('SELECT client_id, share FROM fin_event_payers WHERE event_id=$1 ORDER BY client_id', [eventId]);
  if (e.not_billable_reason || !payers.length) { await q.query(`UPDATE fin_service_events SET status='CHARGED' WHERE id=$1`, [eventId]); return; }
  const leDefault = await defaultLegalEntity(q, e.tenant_id);
  // Группы плательщиков с одинаковым тарифом — делим общую сумму группы
  const groups = new Map<string, { tariff: any; contract: any; le: string | null; problem: string | null; payers: any[] }>();
  for (const p of payers) {
    const contract = await activeContract(q, e.tenant_id, p.client_id, e.on_date, e.site_id);
    const le = contract?.legal_entity_id ?? leDefault;
    let tariff = null; let problem: string | null = le ? null : 'NO_LEGAL_ENTITY';
    if (le) {
      const f = await findTariff(q, e.tenant_id, e.service_id, e.on_date, le, e.site_id, contract?.id ?? null);
      tariff = f.ambiguous ? null : f.tariff;
      problem = f.ambiguous ? 'AMBIGUOUS_TARIFF' : f.tariff ? null : 'NO_TARIFF';
    }
    const key = `${tariff?.id ?? problem}|${contract?.id ?? ''}`;
    if (!groups.has(key)) groups.set(key, { tariff, contract, le, problem, payers: [] });
    groups.get(key)!.payers.push(p);
  }
  for (const g of groups.values()) {
    const shareSum = g.payers.reduce((s, p) => s + Number(p.share), 0);
    const priced = g.tariff ? priceLine(g.tariff, e.quantity, shareSum) : null;
    const parts = priced ? { net: splitByShares(priced.net, g.payers.map((p) => Number(p.share))), vat: splitByShares(priced.vat, g.payers.map((p) => Number(p.share))) } : null;
    for (const [i, p] of g.payers.entries()) {
      const net = parts ? parts.net[i] : null;
      const vat = parts ? parts.vat[i] : null;
      await q.query(
        `INSERT INTO fin_charges (tenant_id, event_id, service_id, client_id, contract_id, legal_entity_id, site_id, kind, occurred_on, quantity, share, tariff_id, rate_minor, net_minor, vat_minor, total_minor, calc, problem, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) ON CONFLICT DO NOTHING`,
        [e.tenant_id, e.id, e.service_id, p.client_id, g.contract?.id ?? null, g.le, e.site_id, KIND_BY_SOURCE[e.auto_source] ?? 'SERVICE', e.on_date, e.quantity, p.share,
          g.tariff?.id ?? null, g.tariff?.rate_minor ?? null, net?.toString() ?? null, vat?.toString() ?? null, net != null && vat != null ? (net + vat).toString() : null,
          priced ? JSON.stringify(priced.calc) : null, g.problem, g.tariff ? 'PENDING_APPROVAL' : 'ESTIMATED', actor]);
    }
  }
  await q.query(`UPDATE fin_service_events SET status='CHARGED' WHERE id=$1`, [eventId]);
}

/** Пересчёт начислений «ожидает тарифа» после появления тарифа. Утверждённые и выставленные не трогаются. */
export async function recalcEstimated(q: Q, tenantId: string, actor: string | null) {
  const events = await q.query<{ event_id: string }>(`SELECT DISTINCT event_id FROM fin_charges WHERE tenant_id=$1 AND status='ESTIMATED' AND event_id IS NOT NULL`, [tenantId]);
  for (const { event_id } of events) {
    await q.query(`DELETE FROM fin_charges WHERE event_id=$1 AND status='ESTIMATED'`, [event_id]);
    const left = await q.one('SELECT 1 FROM fin_charges WHERE event_id=$1 AND status<>\'VOIDED\' LIMIT 1', [event_id]);
    if (left) continue; // часть плательщиков уже утверждена — пересчёт вручную
    await q.query(`UPDATE fin_service_events SET status='CONFIRMED' WHERE id=$1`, [event_id]);
    await chargeEvent(q, event_id, actor);
  }
  return events.length;
}

// ── FIN-03. Сбор услуг из подтверждённых фактов. Идемпотентно: повтор не создаёт дублей (QA-09, QA-28). ──
interface Fact { key: string; source: string; sourceId: string; label: string; siteId: string | null; on: string; quantity: number; payers: { clientId: string; share: number }[] }

export async function collectServices(q: Q, tenantId: string, from: string, to: string, actor: string | null) {
  const services = await q.query<any>('SELECT id, auto_source, unit FROM fin_services WHERE tenant_id=$1 AND is_active AND auto_source IS NOT NULL', [tenantId]);
  const svc = (src: string) => services.find((s) => s.auto_source === src);
  const tz = (await q.one<{ timezone: string }>('SELECT timezone FROM tenants WHERE id=$1', [tenantId]))!.timezone;
  const facts: (Fact & { serviceId: string })[] = [];
  const add = (src: string, f: Fact) => { const s = svc(src); if (s && f.payers.length && f.quantity > 0) facts.push({ ...f, serviceId: s.id }); };
  const P = [tenantId, from, to];

  // Тупик: подача, уборка, простой сверх нормы (только по факту уборки — закрытый период не пересчитывается ежедневно)
  const visits = await q.query<any>(
    `SELECT v.id, v.site_id, v.client_id, w.number, to_char(v.supplied_on,'YYYY-MM-DD') AS s, to_char(v.removed_on,'YYYY-MM-DD') AS r, a.stay_limit_days
       FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id LEFT JOIN rail_agreements a ON a.id=v.agreement_id
      WHERE v.tenant_id=$1 AND v.client_id IS NOT NULL AND v.status IN ('ON_SITE','REMOVED')
        AND ((v.supplied_on BETWEEN $2::date AND $3::date) OR (v.removed_on BETWEEN $2::date AND $3::date))`, P);
  for (const v of visits) {
    const payers = [{ clientId: v.client_id, share: 1 }];
    if (v.s && v.s >= from && v.s <= to) add('RAIL_SUPPLY', { key: `RAIL_SUPPLY:${v.id}`, source: 'RAIL_VISIT', sourceId: v.id, label: `Вагон ${v.number}`, siteId: v.site_id, on: v.s, quantity: 1, payers });
    if (v.r && v.r >= from && v.r <= to) {
      add('RAIL_REMOVAL', { key: `RAIL_REMOVAL:${v.id}`, source: 'RAIL_VISIT', sourceId: v.id, label: `Вагон ${v.number}`, siteId: v.site_id, on: v.r, quantity: 1, payers });
      if (v.s && v.stay_limit_days != null) {
        const days = Math.round((Date.parse(v.r) - Date.parse(v.s)) / 86_400_000) + 1;
        const over = days - v.stay_limit_days;
        if (over > 0) add('RAIL_DEMURRAGE', { key: `RAIL_DEMURRAGE:${v.id}`, source: 'RAIL_VISIT', sourceId: v.id, label: `Вагон ${v.number}: ${days} сут. при норме ${v.stay_limit_days}`, siteId: v.site_id, on: v.r, quantity: over, payers });
      }
    }
  }
  const weighings = await q.query<any>(
    `SELECT x.id, v.site_id, v.client_id, w.number, to_char(x.weighed_on,'YYYY-MM-DD') AS d FROM rail_weighings x JOIN wagon_visits v ON v.id=x.visit_id JOIN wagons w ON w.id=v.wagon_id
      WHERE x.tenant_id=$1 AND v.client_id IS NOT NULL AND x.weighed_on BETWEEN $2::date AND $3::date`, P);
  for (const x of weighings) add('WEIGHING', { key: `WEIGHING:${x.id}`, source: 'WEIGHING', sourceId: x.id, label: `Вагон ${x.number}`, siteId: x.site_id, on: x.d, quantity: 1, payers: [{ clientId: x.client_id, share: 1 }] });

  // СВХ: въезд — один факт на машину, доли по числу партий клиентов (QA-26)
  const arrivals = await q.query<any>(
    `SELECT a.id, a.site_id, a.number, to_char((a.arrived_at AT TIME ZONE $4)::date,'YYYY-MM-DD') AS d FROM svh_arrivals a
      WHERE a.tenant_id=$1 AND (a.arrived_at AT TIME ZONE $4)::date BETWEEN $2::date AND $3::date`, [...P, tz]);
  for (const a of arrivals) {
    const ks = await q.query<any>('SELECT coalesce(payer_client_id, client_id) AS c FROM svh_consignments WHERE arrival_id=$1', [a.id]);
    const by = new Map<string, number>();
    for (const k of ks) by.set(k.c, (by.get(k.c) ?? 0) + 1);
    add('SVH_ENTRY', { key: `SVH_ENTRY:${a.id}`, source: 'SVH_ARRIVAL', sourceId: a.id, label: `Прибытие ${a.number}`, siteId: a.site_id, on: a.d, quantity: 1,
      payers: [...by].map(([clientId, n]) => ({ clientId, share: n / ks.length })) });
  }
  const unloads = await q.query<any>(
    `SELECT o.id, k.id AS kid, k.site_id, k.number, coalesce(k.payer_client_id, k.client_id) AS c, o.weight_kg, to_char((o.finished_at AT TIME ZONE $4)::date,'YYYY-MM-DD') AS d
       FROM svh_operations o JOIN svh_consignments k ON k.id=o.consignment_id
      WHERE o.tenant_id=$1 AND o.kind='UNLOAD' AND o.status='FINISHED' AND (o.finished_at AT TIME ZONE $4)::date BETWEEN $2::date AND $3::date`, [...P, tz]);
  const unitOf = (src: string) => svc(src)?.unit;
  for (const o of unloads) {
    const qty = unitOf('SVH_UNLOAD') === 'PER_TON' ? Math.round(Number(o.weight_kg ?? 0)) / 1000 : 1;
    add('SVH_UNLOAD', { key: `SVH_UNLOAD:${o.id}`, source: 'SVH_CONSIGNMENT', sourceId: o.kid, label: `Партия ${o.number}`, siteId: o.site_id, on: o.d, quantity: qty, payers: [{ clientId: o.c, share: 1 }] });
  }
  // Хранение — по факту выдачи: сутки × площадь (или сутки)
  const issued = await q.query<any>(
    `SELECT k.id, k.site_id, k.number, coalesce(k.payer_client_id, k.client_id) AS c, k.stored_area_m2, to_char((k.stored_at AT TIME ZONE $4)::date,'YYYY-MM-DD') AS s,
            to_char((i.issued_at AT TIME ZONE $4)::date,'YYYY-MM-DD') AS d
       FROM svh_issues i JOIN svh_consignments k ON k.id=i.consignment_id
      WHERE i.tenant_id=$1 AND k.stored_at IS NOT NULL AND (i.issued_at AT TIME ZONE $4)::date BETWEEN $2::date AND $3::date`, [...P, tz]);
  for (const k of issued) {
    const days = Math.round((Date.parse(k.d) - Date.parse(k.s)) / 86_400_000) + 1;
    const perArea = unitOf('SVH_STORAGE') === 'PER_SQM_DAY';
    if (perArea && k.stored_area_m2 == null) continue; // без площади хранение не посчитать — видно в журнале партий
    add('SVH_STORAGE', { key: `SVH_STORAGE:${k.id}`, source: 'SVH_CONSIGNMENT', sourceId: k.id, label: `Партия ${k.number}: ${days} сут.${perArea ? ` × ${Number(k.stored_area_m2)} м²` : ''}`,
      siteId: k.site_id, on: k.d, quantity: perArea ? days * Number(k.stored_area_m2) : days, payers: [{ clientId: k.c, share: 1 }] });
  }
  // Брони — по завершении
  const bookings = await q.query<any>(
    `SELECT b.id, r.site_id, r.code, b.client_id, b.start_at, b.end_at, to_char((b.end_at AT TIME ZONE $4)::date,'YYYY-MM-DD') AS d FROM bookings b JOIN resources r ON r.id=b.resource_id
      WHERE b.tenant_id=$1 AND b.status='COMPLETED' AND (b.end_at AT TIME ZONE $4)::date BETWEEN $2::date AND $3::date`, [...P, tz]);
  for (const b of bookings) {
    const hours = (new Date(b.end_at).getTime() - new Date(b.start_at).getTime()) / 3_600_000;
    const qty = unitOf('BOOKING') === 'PER_HOUR' ? Math.ceil(hours) : Math.max(1, Math.ceil(hours / 24));
    add('BOOKING', { key: `BOOKING:${b.id}`, source: 'BOOKING', sourceId: b.id, label: `Бронь ${b.code}`, siteId: b.site_id, on: b.d, quantity: qty, payers: [{ clientId: b.client_id, share: 1 }] });
  }

  let created = 0;
  for (const f of facts) {
    const e = await q.one<any>(
      `INSERT INTO fin_service_events (tenant_id, site_id, service_id, occurred_on, quantity, source_type, source_id, source_label, idempotency_key, status, basis, created_by, confirmed_by, confirmed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'CONFIRMED','Подтверждённый факт операции',$10,$10,now()) ON CONFLICT (tenant_id, idempotency_key) DO NOTHING RETURNING id`,
      [tenantId, f.siteId, f.serviceId, f.on, f.quantity, f.source, f.sourceId, f.label, f.key, actor]);
    if (!e) continue;
    for (const p of f.payers) await q.query('INSERT INTO fin_event_payers (event_id, client_id, share) VALUES ($1,$2,$3)', [e.id, p.clientId, p.share]);
    await chargeEvent(q, e.id, actor);
    created++;
  }
  return { found: facts.length, created };
}

// ── FIN-05. Сверки: разовым — по готовым начислениям, постоянным — 15-го и в последний день месяца (QA-27, QA-28) ──
const lastDay = (d: string) => { const x = new Date(`${d.slice(0, 7)}-01T00:00:00Z`); x.setUTCMonth(x.getUTCMonth() + 1); x.setUTCDate(0); return x.toISOString().slice(0, 10); };

async function nextReconNumber(q: Q, tenantId: string) {
  await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${tenantId}:fin_reconciliations`]);
  const r = await q.one<{ n: number }>('SELECT count(*)::int + 1 AS n FROM fin_reconciliations WHERE tenant_id=$1', [tenantId]);
  return `С-${String(r!.n).padStart(5, '0')}`;
}

export async function createReconciliation(q: Q, tenantId: string, r: { clientId: string; contractId: string | null; legalEntityId: string; kind: string; from: string; to: string; dedupe: string; chargeFilter: string; params: unknown[] }, actor: string | null) {
  const charges = await q.query<any>(`SELECT id, total_minor FROM fin_charges WHERE tenant_id=$1 AND client_id=$2 AND status='APPROVED' AND reconciliation_id IS NULL AND ${r.chargeFilter} FOR UPDATE`, [tenantId, r.clientId, ...r.params]);
  if (!charges.length) return null;
  const number = await nextReconNumber(q, tenantId);
  const rec = await q.one<any>(
    `INSERT INTO fin_reconciliations (tenant_id, number, legal_entity_id, client_id, contract_id, kind, period_from, period_to, total_minor, dedupe_key, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (tenant_id, dedupe_key) DO NOTHING RETURNING id`,
    [tenantId, number, r.legalEntityId, r.clientId, r.contractId, r.kind, r.from, r.to, charges.reduce((s, c) => s + BigInt(c.total_minor), 0n).toString(), r.dedupe, actor]);
  if (!rec) return null;
  await q.query(`UPDATE fin_charges SET reconciliation_id=$1 WHERE id = ANY($2::uuid[])`, [rec.id, charges.map((c) => c.id)]);
  return rec.id as string;
}

/** Плановый прогон сверок на дату (идемпотентно). */
export async function runReconciliations(q: Q, tenantId: string, on: string, actor: string | null) {
  const created: string[] = [];
  const clients = await q.query<any>(`SELECT DISTINCT client_id, legal_entity_id FROM fin_charges WHERE tenant_id=$1 AND status='APPROVED' AND reconciliation_id IS NULL AND legal_entity_id IS NOT NULL`, [tenantId]);
  for (const c of clients) {
    const contract = await activeContract(q, tenantId, c.client_id, on);
    if (!contract || contract.reconciliation === 'ONE_OFF') {
      // Разовый клиент: сверка по всем готовым начислениям до даты включительно
      const id = await createReconciliation(q, tenantId, { clientId: c.client_id, contractId: contract?.id ?? null, legalEntityId: c.legal_entity_id, kind: 'ONE_OFF', from: on, to: on,
        dedupe: `ONE_OFF:${c.client_id}:${c.legal_entity_id}:${on}`, chargeFilter: 'legal_entity_id=$3 AND occurred_on <= $4::date', params: [c.legal_entity_id, on] }, actor);
      if (id) { await q.query(`UPDATE fin_reconciliations SET period_from=(SELECT min(occurred_on) FROM fin_charges WHERE reconciliation_id=$1) WHERE id=$1`, [id]); created.push(id); }
      continue;
    }
    const last = lastDay(on);
    let from: string | null = null;
    if (contract.reconciliation === 'SEMI_MONTHLY' && on.endsWith('-15')) from = `${on.slice(0, 7)}-01`;
    else if (contract.reconciliation === 'SEMI_MONTHLY' && on === last) from = `${on.slice(0, 7)}-16`;
    else if (contract.reconciliation === 'MONTHLY' && on === last) from = `${on.slice(0, 7)}-01`;
    if (!from) continue; // постоянный клиент: накопление до конца периода
    const id = await createReconciliation(q, tenantId, { clientId: c.client_id, contractId: contract.id, legalEntityId: contract.legal_entity_id, kind: 'PERIODIC', from, to: on,
      dedupe: `PERIODIC:${contract.id}:${from}:${on}`, chargeFilter: 'contract_id=$3 AND occurred_on BETWEEN $4::date AND $5::date', params: [contract.id, from, on] }, actor);
    if (id) created.push(id);
  }
  return created;
}

// ── FIN-06. Остатки ──
export const INVOICE_PAID_SQL = `coalesce((SELECT sum(al.amount_minor) FROM fin_allocations al JOIN fin_payments p ON p.id=al.payment_id WHERE al.invoice_id=i.id AND al.reversed_at IS NULL AND p.status='CONFIRMED'),0)`;
export const PAYMENT_ALLOCATED_SQL = `coalesce((SELECT sum(al.amount_minor) FROM fin_allocations al WHERE al.payment_id=p.id AND al.reversed_at IS NULL),0)`;

export function invoicePayStatus(total: bigint, paid: bigint) {
  if (paid <= 0n) return 'UNPAID';
  if (paid < total) return 'PARTIALLY_PAID';
  return 'PAID';
}

/**
 * Финансовая готовность выдачи партии СВХ (SVH-06, QA-20/21): ручное подтверждение уполномоченным лицом,
 * или действующий договор постоплаты плательщика, или все начисления по партии выставлены и оплачены.
 */
export async function svhFinanceReadiness(q: Q, k: any): Promise<{ ok: boolean; reason?: string; basis?: string }> {
  if (k.finance_status === 'BLOCKED') return { ok: false, reason: 'Выдача заблокирована по финансам' };
  if (k.finance_status === 'PAID_CONFIRMED') return { ok: true, basis: 'Оплата подтверждена вручную' };
  if (k.finance_status === 'POSTPAY_CONTRACT') return { ok: true, basis: 'Постоплата подтверждена вручную' };
  const payer = k.payer_client_id ?? k.client_id;
  const today = (await q.one<{ d: string }>(`SELECT to_char((now() AT TIME ZONE timezone)::date,'YYYY-MM-DD') AS d FROM tenants WHERE id=$1`, [k.tenant_id]))!.d;
  const contract = await activeContract(q, k.tenant_id, payer, today, k.site_id);
  if (contract?.settlement === 'POSTPAY') return { ok: true, basis: `Постоплата по договору ${contract.number}` };
  const charges = await q.query<any>(
    `SELECT c.status, c.invoice_id, c.total_minor FROM fin_charges c JOIN fin_service_events e ON e.id=c.event_id
      WHERE c.client_id=$1 AND c.status NOT IN ('VOIDED') AND c.kind<>'ADJUSTMENT'
        AND ((e.source_type='SVH_CONSIGNMENT' AND e.source_id=$2) OR (e.source_type='SVH_ARRIVAL' AND e.source_id=$3))`, [payer, k.id, k.arrival_id]);
  if (!charges.length) return { ok: false, reason: 'Оплата не подтверждена: нет договора постоплаты и нет оплаченных счетов по партии' };
  if (charges.some((c) => c.status !== 'INVOICED')) return { ok: false, reason: 'Не все услуги по партии выставлены в счёт' };
  const inv = [...new Set(charges.map((c) => c.invoice_id))];
  const unpaid = await q.one<{ n: number }>(`SELECT count(*)::int AS n FROM fin_invoices i WHERE i.id = ANY($1::uuid[]) AND (i.status<>'ISSUED' OR i.total_minor > ${INVOICE_PAID_SQL})`, [inv]);
  if (unpaid!.n) return { ok: false, reason: 'Счёт по партии не оплачен полностью (нужен подтверждённый платёж)' };
  return { ok: true, basis: 'Счета по партии оплачены' };
}

export const finErr = (code: string, msg: string, status = 400) => new AppError(status, code, msg);
