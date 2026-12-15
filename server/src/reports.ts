import type { Q } from './db.ts';
import type { Permission } from './rbac.ts';
import { tenantToday } from './routes/rail.ts';
import { listConsignments } from './routes/svh.ts';
import { debtRows } from './routes/finance.ts';
import { buildAnalytics } from './analytics.ts';
import { detectProblems, KIND_LABEL, KIND_PERM } from './problems.ts';
import { UNIT_LABEL } from './finance.ts';

/**
 * Реестр отчётов (ТЗ REPORT-01). Отчёт — функция от (предприятие, объекты, права, параметры) → секции таблиц.
 * Источники, период и срез пишутся в каждый отчёт; сохранённая версия не меняется (новые данные → новая версия).
 */
export interface Col { key: string; label: string; type?: 'text' | 'num' | 'money' | 'date' }
export interface Section { title: string; columns: Col[]; rows: Record<string, unknown>[]; empty?: string }
export interface ReportData { title: string; subtitle: string; periodLabel: string; summary: { label: string; value: string | number; tone?: 'warn' | 'err' }[]; sections: Section[]; notes: string[]; sources: string[] }
export interface ReportParams { on?: string; from?: string; to?: string; siteId?: string | null }
interface Ctx { q: Q; tenantId: string; siteIds: string[]; perms: Set<string>; today: string; tz: string; nowLabel: string }

export const REPORTS: { key: string; title: string; description: string; perm: Permission[]; params: 'day' | 'period' | 'now'; scheduled?: 'morning' | 'evening'; module?: string }[] = [
  { key: 'morning', title: 'Утренний отчёт за вчера', description: 'Подачи, уборки, остаток вагонов, грузы СВХ, техника и услуги, исключения', perm: ['report.read'], params: 'day', scheduled: 'morning' },
  { key: 'evening', title: 'Вечерний отчёт за сегодня', description: 'То же на момент среза; текущий день может быть неполным', perm: ['report.read'], params: 'day', scheduled: 'evening' },
  { key: 'wagon_position', title: 'Вагонное положение', description: 'По путям: номера, клиенты, сутки на объекте, проверка переписью', perm: ['report.read'], params: 'now', module: 'RAIL' },
  { key: 'rail_journal', title: 'Разноска вагонов', description: 'Подача, уборка, перестановки, исправления, источники; взвешивания', perm: ['report.read'], params: 'period', module: 'RAIL' },
  { key: 'svh_journal', title: 'СВХ — журнал', description: 'Прибытия, партии, краткие декларации, остатки, выдачи', perm: ['report.read'], params: 'period', module: 'SVH' },
  { key: 'services', title: 'Выполненные услуги', description: 'По виду услуги, клиенту, договору и объекту', perm: ['report.read'], params: 'period' },
  { key: 'load_bookings', title: 'Загрузка и брони', description: 'Ёмкость и факт по ресурсам, брони за период (план отдельно от факта)', perm: ['report.read'], params: 'period' },
  { key: 'reconciliations', title: 'Сверки', description: 'Разовые и периодические, спорные, ожидающие бухгалтера', perm: ['report.finance.read'], params: 'period' },
  { key: 'financial', title: 'Финансовый отчёт', description: 'Начислено, выставлено, получено, сторно, остатки по клиентам', perm: ['report.finance.read'], params: 'period' },
  { key: 'debtors', title: 'Должники и неустойки', description: 'Просроченные остатки, счета без срока, неустойки с основаниями', perm: ['report.finance.read'], params: 'now' },
  { key: 'contracts', title: 'Договоры', description: 'Действующие и истекающие договоры и соглашения; клиенты с операциями без договора', perm: ['report.read'], params: 'now' },
  { key: 'staff', title: 'Работа сотрудников', description: 'Действия по сотрудникам и дням из журнала (без скрытого мониторинга)', perm: ['audit.read'], params: 'period' },
];

const d = (s: string | null | undefined) => (s ? s.split('-').reverse().join('.') : '');
const mny = (minor: string | number | bigint | null | undefined) => (minor == null ? '' : (Number(BigInt(minor)) / 100));
const addDays = (s: string, n: number) => { const x = new Date(`${s}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const SRC: Record<string, string> = { MANUAL: 'вручную', STATION: 'станция', INFERRED_FROM_SNAPSHOT: 'по переписи', REQUEST: 'заявка' };
const EVT: Record<string, string> = { SUPPLIED: 'Подача', REMOVED: 'Уборка', TRACK_CHANGED: 'Перестановка', REMOVAL_REQUESTED: 'Запрос уборки', CORRECTED: 'Исправление', CANCELLED: 'Отмена' };

export function resolveParams(def: (typeof REPORTS)[number], p: ReportParams, today: string) {
  if (def.params === 'day') return { on: p.on ?? (def.key === 'morning' ? addDays(today, -1) : today) };
  if (def.params === 'period') return { from: p.from ?? `${today.slice(0, 7)}-01`, to: p.to ?? today };
  return {};
}

export async function buildReport(q: Q, tenantId: string, siteIdsAll: string[], perms: Set<string>, key: string, raw: ReportParams): Promise<{ params: Record<string, string>; data: ReportData }> {
  const def = REPORTS.find((r) => r.key === key)!;
  const today = await tenantToday(q, tenantId);
  const t = (await q.one<{ timezone: string; name: string; now: string }>(`SELECT timezone, name, to_char(now() AT TIME ZONE timezone,'DD.MM.YYYY HH24:MI') AS now FROM tenants WHERE id=$1`, [tenantId]))!;
  const siteIds = raw.siteId && siteIdsAll.includes(raw.siteId) ? [raw.siteId] : siteIdsAll;
  const params = { ...resolveParams(def, raw, today), ...(raw.siteId ? { siteId: raw.siteId } : {}) } as Record<string, string>;
  const c: Ctx = { q, tenantId, siteIds, perms, today, tz: t.timezone, nowLabel: t.now };
  const data = await BUILDERS[key](c, params);
  data.notes.push(`Срез: ${t.now} (${t.timezone}). ${t.name}.`);
  return { params, data };
}

// ── Утренний / вечерний ──
async function daily(c: Ctx, p: Record<string, string>, evening: boolean): Promise<ReportData> {
  const on = p.on;
  const { q, tenantId: T, siteIds: S } = c;
  const supplied = await q.query<any>(
    `SELECT w.number, r.code AS track, cl.legal_name AS client, v.supplied_precision, (SELECT source FROM rail_events e WHERE e.visit_id=v.id AND e.type='SUPPLIED' ORDER BY e.created_at DESC LIMIT 1) AS source
       FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id LEFT JOIN resources r ON r.id=v.track_id LEFT JOIN clients cl ON cl.id=v.client_id
      WHERE v.tenant_id=$1 AND v.site_id = ANY($2::uuid[]) AND v.supplied_on=$3::date AND v.status IN ('ON_SITE','REMOVED') ORDER BY r.code, w.number`, [T, S, on]);
  const removed = await q.query<any>(
    `SELECT w.number, r.code AS track, cl.legal_name AS client, to_char(v.supplied_on,'YYYY-MM-DD') AS s
       FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id LEFT JOIN resources r ON r.id=v.track_id LEFT JOIN clients cl ON cl.id=v.client_id
      WHERE v.tenant_id=$1 AND v.site_id = ANY($2::uuid[]) AND v.removed_on=$3::date ORDER BY r.code, w.number`, [T, S, on]);
  const remaining = await q.query<any>(
    `SELECT coalesce(r.code,'без пути') AS track, count(*)::int AS n, string_agg(w.number, ', ' ORDER BY w.number) AS numbers
       FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id LEFT JOIN resources r ON r.id=v.track_id
      WHERE v.tenant_id=$1 AND v.site_id = ANY($2::uuid[]) AND v.status IN ('ON_SITE','REMOVED') AND v.supplied_on <= $3::date AND (v.removed_on IS NULL OR v.removed_on > $3::date)
      GROUP BY 1 ORDER BY 1`, [T, S, on]);
  const arrivals = await q.query<any>(
    `SELECT a.number, coalesce(a.truck_number, 'посылка/вагон') AS transport, to_char(a.arrived_at AT TIME ZONE $4,'HH24:MI') AS at,
            (SELECT string_agg(DISTINCT cl.legal_name, ', ') FROM svh_consignments k JOIN clients cl ON cl.id=k.client_id WHERE k.arrival_id=a.id) AS clients,
            (SELECT count(*)::int FROM svh_consignments k WHERE k.arrival_id=a.id) AS consignments
       FROM svh_arrivals a WHERE a.tenant_id=$1 AND a.site_id = ANY($2::uuid[]) AND (a.arrived_at AT TIME ZONE $4)::date=$3::date ORDER BY a.arrived_at`, [T, S, on, c.tz]);
  const issues = await q.query<any>(
    `SELECT k.number, cl.legal_name AS client, i.weight_kg, i.packages, i.recipient_name FROM svh_issues i JOIN svh_consignments k ON k.id=i.consignment_id JOIN clients cl ON cl.id=k.client_id
      WHERE i.tenant_id=$1 AND k.site_id = ANY($2::uuid[]) AND (i.issued_at AT TIME ZONE $4)::date=$3::date ORDER BY i.issued_at`, [T, S, on, c.tz]);
  const stored = await q.one<any>(`SELECT count(*)::int AS n, coalesce(sum(stored_weight_kg),0) AS w FROM svh_consignments WHERE tenant_id=$1 AND site_id = ANY($2::uuid[]) AND placement='STORED'`, [T, S]);
  const services = await q.query<any>(
    `SELECT s.name AS service, s.unit, sum(e.quantity) AS qty, count(*)::int AS n,
            string_agg(DISTINCT cl.legal_name, ', ') AS clients
       FROM fin_service_events e JOIN fin_services s ON s.id=e.service_id LEFT JOIN fin_event_payers p ON p.event_id=e.id LEFT JOIN clients cl ON cl.id=p.client_id
      WHERE e.tenant_id=$1 AND e.occurred_on=$2::date AND e.status<>'VOIDED' AND (e.site_id IS NULL OR e.site_id = ANY($3::uuid[])) GROUP BY s.name, s.unit, s.sort_order ORDER BY s.sort_order`, [T, on, S]);
  const problems = (await detectProblems(q, T)).filter((x) => c.perms.has(KIND_PERM[x.kind]) && (!x.siteId || S.includes(x.siteId)));
  const openRecs = c.perms.has('finance.read') ? (await q.one<any>(`SELECT count(*)::int AS n FROM fin_reconciliations WHERE tenant_id=$1 AND status NOT IN ('CLOSED')`, [T])).n : 0;
  const notes: string[] = [];
  if (evening) notes.push('Текущий день может быть неполным: факты, внесённые после среза, войдут в следующую версию или утренний отчёт.');
  if (openRecs) notes.push(`Незавершённых сверок: ${openRecs} — финансовые итоги по ним предварительные.`);
  const onSite = remaining.reduce((s, r) => s + r.n, 0);
  return {
    title: evening ? 'Вечерний отчёт' : 'Утренний отчёт', subtitle: evening ? `За ${d(on)} на момент среза` : `За ${d(on)}`, periodLabel: d(on),
    summary: [
      { label: 'Подано вагонов', value: supplied.length }, { label: 'Убрано вагонов', value: removed.length }, { label: 'Остаток на объекте', value: onSite },
      { label: 'Прибытий СВХ', value: arrivals.length }, { label: 'Выдано партий', value: issues.length }, { label: 'Партий на хранении', value: `${stored.n} · ${(Number(stored.w) / 1000).toLocaleString('ru-RU')} т` },
      { label: 'Исключений', value: problems.length, tone: problems.some((x) => x.severity === 'CRITICAL') ? 'err' : problems.length ? 'warn' : undefined },
    ],
    sections: [
      { title: 'Подачи', columns: [{ key: 'number', label: 'Вагон' }, { key: 'track', label: 'Путь' }, { key: 'client', label: 'Клиент' }, { key: 'source', label: 'Источник' }],
        rows: supplied.map((r) => ({ ...r, source: `${SRC[r.source] ?? r.source ?? ''}${r.supplied_precision === 'DATE_ONLY' ? ', только дата' : ''}` })), empty: 'Подач не было' },
      { title: 'Уборки', columns: [{ key: 'number', label: 'Вагон' }, { key: 'track', label: 'Путь' }, { key: 'client', label: 'Клиент' }, { key: 's', label: 'Подан', type: 'date' }], rows: removed, empty: 'Уборок не было' },
      { title: 'Остаток вагонов по путям', columns: [{ key: 'track', label: 'Путь' }, { key: 'n', label: 'Вагонов', type: 'num' }, { key: 'numbers', label: 'Номера' }], rows: remaining, empty: 'Вагонов нет' },
      { title: 'СВХ: прибытия', columns: [{ key: 'number', label: 'Прибытие' }, { key: 'at', label: 'Время' }, { key: 'transport', label: 'Транспорт' }, { key: 'clients', label: 'Клиенты' }, { key: 'consignments', label: 'Партий', type: 'num' }], rows: arrivals, empty: 'Прибытий не было' },
      { title: 'СВХ: выдачи', columns: [{ key: 'number', label: 'Партия' }, { key: 'client', label: 'Клиент' }, { key: 'recipient_name', label: 'Получатель' }, { key: 'weight_kg', label: 'Вес, кг', type: 'num' }, { key: 'packages', label: 'Мест', type: 'num' }], rows: issues, empty: 'Выдач не было' },
      { title: 'Техника и другие услуги', columns: [{ key: 'service', label: 'Услуга' }, { key: 'qty', label: 'Объём', type: 'num' }, { key: 'unit', label: 'Ед.' }, { key: 'clients', label: 'Клиенты' }],
        rows: services.map((s) => ({ ...s, qty: Number(s.qty), unit: UNIT_LABEL[s.unit] })), empty: 'Услуги за день не собраны (Финансы → Журнал услуг)' },
      { title: 'Исключения', columns: [{ key: 'kind', label: 'Тип' }, { key: 'severity', label: 'Важность' }, { key: 'title', label: 'Что' }, { key: 'next', label: 'Следующее действие' }],
        rows: problems.map((x) => ({ kind: KIND_LABEL[x.kind], severity: SEV[x.severity], title: x.title, next: x.nextAction })), empty: 'Исключений нет' },
    ],
    notes, sources: ['Визиты и события вагонов', 'Прибытия, партии и выдачи СВХ', 'Журнал услуг', 'Очередь проблем на момент среза'],
  };
}
const SEV: Record<string, string> = { CRITICAL: 'Критично', HIGH: 'Высокая', MEDIUM: 'Средняя', LOW: 'Низкая' };

const BUILDERS: Record<string, (c: Ctx, p: Record<string, string>) => Promise<ReportData>> = {
  morning: (c, p) => daily(c, p, false),
  evening: (c, p) => daily(c, p, true),

  async wagon_position(c) {
    const rows = await c.q.query<any>(
      `SELECT r.code AS track, w.number, cl.legal_name AS client, to_char(v.supplied_on,'YYYY-MM-DD') AS supplied, a.stay_limit_days, v.removal_requested, v.incident,
              (SELECT to_char(max(sn.snapshot_on),'YYYY-MM-DD') FROM track_observations o JOIN track_snapshots sn ON sn.id=o.snapshot_id WHERE o.track_id=v.track_id AND o.checked AND sn.status='APPLIED') AS checked
         FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id LEFT JOIN resources r ON r.id=v.track_id LEFT JOIN clients cl ON cl.id=v.client_id LEFT JOIN rail_agreements a ON a.id=v.agreement_id
        WHERE v.tenant_id=$1 AND v.site_id = ANY($2::uuid[]) AND v.status='ON_SITE' ORDER BY r.code, w.number`, [c.tenantId, c.siteIds]);
    const out = rows.map((r) => {
      const days = r.supplied ? Math.round((Date.parse(c.today) - Date.parse(r.supplied)) / 86_400_000) + 1 : null;
      const state = r.incident ? `Инцидент: ${r.incident}` : r.stay_limit_days != null && days != null && days > r.stay_limit_days ? `Сверх нормы (${r.stay_limit_days})` : r.removal_requested ? 'Запрошена уборка' : 'В норме';
      return { track: r.track ?? 'без пути', number: r.number, client: r.client ?? '—', supplied: r.supplied, days, state, checked: r.checked ? (r.checked === c.today ? 'сегодня' : d(r.checked)) : 'не проверялся' };
    });
    return {
      title: 'Вагонное положение', subtitle: 'На момент среза', periodLabel: 'сейчас',
      summary: [{ label: 'Вагонов на объекте', value: out.length }, { label: 'Сверх нормы', value: out.filter((r) => r.state.startsWith('Сверх')).length, tone: 'warn' }, { label: 'Не проверены сегодня', value: out.filter((r) => r.checked !== 'сегодня').length }],
      sections: [{ title: 'Вагоны по путям', columns: [{ key: 'track', label: 'Путь' }, { key: 'number', label: 'Вагон' }, { key: 'client', label: 'Клиент' }, { key: 'supplied', label: 'Подан', type: 'date' }, { key: 'days', label: 'Суток', type: 'num' }, { key: 'state', label: 'Состояние' }, { key: 'checked', label: 'Проверен переписью' }], rows: out, empty: 'Вагонов нет' }],
      notes: ['Положение — по подтверждённым фактам; дата проверки показывает актуальность по каждому пути.'], sources: ['Визиты вагонов', 'Переписи путей'],
    };
  },

  async rail_journal(c, p) {
    const ev = await c.q.query<any>(
      `SELECT to_char(e.occurred_on,'YYYY-MM-DD') AS on, to_char(e.occurred_time,'HH24:MI') AS at, w.number, e.type, e.source, e.precision, fr.code AS from_t, tr.code AS to_t, cl.legal_name AS client, e.note AS reason
         FROM rail_events e JOIN wagon_visits v ON v.id=e.visit_id JOIN wagons w ON w.id=v.wagon_id LEFT JOIN resources fr ON fr.id=e.from_track_id LEFT JOIN resources tr ON tr.id=e.to_track_id LEFT JOIN clients cl ON cl.id=v.client_id
        WHERE e.tenant_id=$1 AND v.site_id = ANY($2::uuid[]) AND e.occurred_on BETWEEN $3::date AND $4::date ORDER BY e.occurred_on, w.number`, [c.tenantId, c.siteIds, p.from, p.to]);
    const wg = await c.q.query<any>(
      `SELECT to_char(x.weighed_on,'YYYY-MM-DD') AS on, w.number, x.kind, x.gross AS gross_t, x.tare AS tare_t, x.net AS net_t, x.check_status FROM rail_weighings x JOIN wagon_visits v ON v.id=x.visit_id JOIN wagons w ON w.id=v.wagon_id
        WHERE x.tenant_id=$1 AND v.site_id = ANY($2::uuid[]) AND x.weighed_on BETWEEN $3::date AND $4::date ORDER BY x.weighed_on`, [c.tenantId, c.siteIds, p.from, p.to]);
    return {
      title: 'Разноска вагонов', subtitle: `${d(p.from)} — ${d(p.to)}`, periodLabel: `${d(p.from)} — ${d(p.to)}`,
      summary: [{ label: 'Подач', value: ev.filter((e) => e.type === 'SUPPLIED').length }, { label: 'Уборок', value: ev.filter((e) => e.type === 'REMOVED').length }, { label: 'Исправлений', value: ev.filter((e) => e.type === 'CORRECTED').length }, { label: 'Взвешиваний', value: wg.length }],
      sections: [
        { title: 'События', columns: [{ key: 'on', label: 'Дата', type: 'date' }, { key: 'at', label: 'Время' }, { key: 'number', label: 'Вагон' }, { key: 'type', label: 'Событие' }, { key: 'tracks', label: 'Путь' }, { key: 'client', label: 'Клиент' }, { key: 'source', label: 'Источник' }],
          rows: ev.map((e) => ({ ...e, at: e.precision === 'EXACT' ? e.at : 'только дата', type: EVT[e.type] ?? e.type, tracks: [e.from_t, e.to_t].filter(Boolean).join(' → '), source: `${SRC[e.source] ?? e.source}${e.reason ? ` · ${e.reason}` : ''}` })), empty: 'Событий нет' },
        { title: 'Взвешивания', columns: [{ key: 'on', label: 'Дата', type: 'date' }, { key: 'number', label: 'Вагон' }, { key: 'gross_t', label: 'Брутто, т', type: 'num' }, { key: 'tare_t', label: 'Тара, т', type: 'num' }, { key: 'net_t', label: 'Нетто, т', type: 'num' }, { key: 'check_status', label: 'Проверка' }],
          rows: wg.map((x) => ({ ...x, check_status: x.check_status === 'DEVIATION' ? 'Отклонение' : 'Норма' })), empty: 'Взвешиваний нет' },
      ],
      notes: [], sources: ['События визитов вагонов', 'Взвешивания'],
    };
  },

  async svh_journal(c, p) {
    const ks = c.siteIds.length ? await listConsignments(c.q, c.tenantId, c.siteIds) : [];
    const inPeriod = ks.filter((k) => { const x = new Date(k.created_at).toISOString().slice(0, 10); return x >= p.from && x <= p.to; });
    const issues = await c.q.query<any>(
      `SELECT to_char(i.issued_at AT TIME ZONE $5,'YYYY-MM-DD') AS on, k.number, cl.legal_name AS client, i.recipient_name, i.weight_kg, i.packages FROM svh_issues i JOIN svh_consignments k ON k.id=i.consignment_id JOIN clients cl ON cl.id=k.client_id
        WHERE i.tenant_id=$1 AND k.site_id = ANY($2::uuid[]) AND (i.issued_at AT TIME ZONE $5)::date BETWEEN $3::date AND $4::date ORDER BY i.issued_at`, [c.tenantId, c.siteIds, p.from, p.to, c.tz]);
    const stored = ks.filter((k) => k.placement === 'STORED');
    const ST: Record<string, string> = { WAITING_DOCUMENTS: 'ждёт документов', WAITING_UNLOAD: 'ждёт выгрузки', WAITING_RELEASE: 'ждёт выпуска', WAITING_PAYMENT: 'ждёт оплаты', READY: 'готова к выдаче', PROBLEM: 'проблема', ISSUED: 'выдана', ONWARD: 'транзит дальше' };
    return {
      title: 'СВХ — журнал', subtitle: `${d(p.from)} — ${d(p.to)}`, periodLabel: `${d(p.from)} — ${d(p.to)}`,
      summary: [{ label: 'Партий принято', value: inPeriod.length }, { label: 'Выдано', value: issues.length }, { label: 'На хранении сейчас', value: stored.length }, { label: 'Проблемных', value: ks.filter((k) => k.state === 'PROBLEM').length, tone: 'warn' }],
      sections: [
        { title: 'Партии за период', columns: [{ key: 'number', label: 'Партия' }, { key: 'arrival_number', label: 'Прибытие' }, { key: 'client_name', label: 'Клиент' }, { key: 'short_decl_number', label: 'Краткая декларация' }, { key: 'goods', label: 'Товар' }, { key: 'state', label: 'Состояние' }],
          rows: inPeriod.map((k) => ({ ...k, state: ST[k.state] ?? k.state })), empty: 'Партий не было' },
        { title: 'Остатки на хранении', columns: [{ key: 'number', label: 'Партия' }, { key: 'client_name', label: 'Клиент' }, { key: 'storage_code', label: 'Место' }, { key: 'stored_weight_kg', label: 'Вес, кг', type: 'num' }, { key: 'stored_packages', label: 'Мест', type: 'num' }, { key: 'stored_area_m2', label: 'Площадь, м²', type: 'num' }],
          rows: stored, empty: 'На складе пусто' },
        { title: 'Выдачи', columns: [{ key: 'on', label: 'Дата', type: 'date' }, { key: 'number', label: 'Партия' }, { key: 'client', label: 'Клиент' }, { key: 'recipient_name', label: 'Получатель' }, { key: 'weight_kg', label: 'Вес, кг', type: 'num' }, { key: 'packages', label: 'Мест', type: 'num' }], rows: issues, empty: 'Выдач не было' },
      ],
      notes: [], sources: ['Прибытия и партии СВХ', 'Выдачи'],
    };
  },

  async services(c, p) {
    const fin = c.perms.has('report.finance.read');
    const rows = await c.q.query<any>(
      `SELECT s.name AS service, s.unit, cl.legal_name AS client, k.number AS contract, st.name AS site, count(DISTINCT e.id)::int AS n, sum(e.quantity * p.share) AS qty,
              (SELECT coalesce(sum(ch.total_minor),0)::text FROM fin_charges ch JOIN fin_service_events e2 ON e2.id=ch.event_id WHERE e2.service_id=s.id AND ch.client_id=cl.id AND ch.status NOT IN ('VOIDED','ESTIMATED') AND e2.occurred_on BETWEEN $2::date AND $3::date) AS total
         FROM fin_service_events e JOIN fin_services s ON s.id=e.service_id JOIN fin_event_payers p ON p.event_id=e.id JOIN clients cl ON cl.id=p.client_id
         LEFT JOIN LATERAL (SELECT number FROM fin_contracts WHERE client_id=cl.id AND status='ACTIVE' LIMIT 1) k ON true LEFT JOIN sites st ON st.id=e.site_id
        WHERE e.tenant_id=$1 AND e.occurred_on BETWEEN $2::date AND $3::date AND e.status<>'VOIDED' AND (e.site_id IS NULL OR e.site_id = ANY($4::uuid[]))
        GROUP BY s.id, s.name, s.unit, s.sort_order, cl.id, cl.legal_name, k.number, st.name ORDER BY s.sort_order, cl.legal_name`, [c.tenantId, p.from, p.to, c.siteIds]);
    const cols: Col[] = [{ key: 'service', label: 'Услуга' }, { key: 'client', label: 'Клиент' }, { key: 'contract', label: 'Договор' }, { key: 'site', label: 'Объект' }, { key: 'n', label: 'Фактов', type: 'num' }, { key: 'qty', label: 'Объём', type: 'num' }, { key: 'unit', label: 'Ед.' }];
    if (fin) cols.push({ key: 'total', label: 'Начислено, ₸', type: 'money' });
    return {
      title: 'Выполненные услуги', subtitle: `${d(p.from)} — ${d(p.to)}`, periodLabel: `${d(p.from)} — ${d(p.to)}`,
      summary: [{ label: 'Строк', value: rows.length }, ...(fin ? [{ label: 'Начислено (без черновиков)', value: `${(rows.reduce((s, r) => s + Number(r.total), 0) / 100).toLocaleString('ru-RU')} ₸` }] : [])],
      sections: [{ title: 'Услуги', columns: cols, rows: rows.map((r) => ({ ...r, contract: r.contract ?? 'без договора', site: r.site ?? '—', qty: Math.round(Number(r.qty) * 1000) / 1000, unit: UNIT_LABEL[r.unit], total: mny(r.total) })), empty: 'Услуг за период нет — соберите их в «Финансы → Журнал услуг»' }],
      notes: fin ? ['Суммы — утверждённые и рассчитанные начисления; «ожидающие тарифа» не включены.'] : ['Суммы доступны с правом на финансовые отчёты.'], sources: ['Журнал услуг', 'Начисления'],
    };
  },

  async load_bookings(c, p) {
    const a = await buildAnalytics(c.q, c.tenantId, c.siteIds, { rail: true, svh: true, places: false }, 14);
    const fact: any[] = [];
    if (a.rail) for (const t of a.rail.tracks) fact.push({ resource: `Путь ${t.code}`, capacity: t.capacity, used: t.wagons.length, unit: 'вагон' });
    if (a.svh) for (const z of a.svh.zones) fact.push({ resource: `${z.code} · ${z.name}`, capacity: z.capacity, used: z.used, unit: z.measure === 'VEHICLES' ? 'машиномест' : z.unit });
    const bk = await c.q.query<any>(
      `SELECT r.code AS resource, b.status, cl.legal_name AS client, to_char(b.start_at AT TIME ZONE $5,'DD.MM HH24:MI') AS s, to_char(b.end_at AT TIME ZONE $5,'DD.MM HH24:MI') AS e, b.quantity
         FROM bookings b JOIN resources r ON r.id=b.resource_id JOIN clients cl ON cl.id=b.client_id
        WHERE b.tenant_id=$1 AND r.site_id = ANY($2::uuid[]) AND b.start_at < ($4::date + 1)::timestamp AT TIME ZONE $5 AND b.end_at > $3::date::timestamp AT TIME ZONE $5 ORDER BY b.start_at`, [c.tenantId, c.siteIds, p.from, p.to, c.tz]);
    const BS: Record<string, string> = { REQUESTED: 'запрос', HOLD: 'резерв', CONFIRMED: 'подтверждена', IN_USE: 'используется', COMPLETED: 'завершена', CANCELLED: 'отменена', EXPIRED: 'истекла' };
    return {
      title: 'Загрузка и брони', subtitle: `Факт на сейчас; брони за ${d(p.from)} — ${d(p.to)}`, periodLabel: `${d(p.from)} — ${d(p.to)}`,
      summary: [{ label: 'Ресурсов с фактом', value: fact.length }, { label: 'Броней за период', value: bk.length }, { label: 'Активных', value: bk.filter((b) => ['HOLD', 'CONFIRMED', 'IN_USE'].includes(b.status)).length }],
      sections: [
        { title: 'Факт: занятость сейчас', columns: [{ key: 'resource', label: 'Ресурс' }, { key: 'used', label: 'Занято', type: 'num' }, { key: 'capacity', label: 'Ёмкость', type: 'num' }, { key: 'unit', label: 'Ед.' }, { key: 'free', label: 'Свободно', type: 'num' }],
          rows: fact.map((f) => ({ ...f, free: f.capacity != null ? Math.max(0, f.capacity - f.used) : 'нет данных' })), empty: 'Нет ресурсов с ёмкостью' },
        { title: 'План: брони за период', columns: [{ key: 'resource', label: 'Ресурс' }, { key: 'client', label: 'Клиент' }, { key: 's', label: 'С' }, { key: 'e', label: 'По' }, { key: 'status', label: 'Статус' }, { key: 'quantity', label: 'Объём', type: 'num' }],
          rows: bk.map((b) => ({ ...b, status: BS[b.status] ?? b.status })), empty: 'Броней нет' },
      ],
      notes: ['Брони — план, занятость — подтверждённый факт; они не сравниваются как одно и то же. Пересечения броней система не допускает при подтверждении.'], sources: ['Ресурсы и ёмкость', 'Визиты вагонов, партии СВХ', 'Брони'],
    };
  },

  async reconciliations(c, p) {
    const rows = await c.q.query<any>(
      `SELECT r.number, r.kind, r.status, to_char(r.period_from,'YYYY-MM-DD') AS f, to_char(r.period_to,'YYYY-MM-DD') AS t, r.total_minor::text AS total, cl.legal_name AS client, k.number AS contract, r.response_note
         FROM fin_reconciliations r JOIN clients cl ON cl.id=r.client_id LEFT JOIN fin_contracts k ON k.id=r.contract_id
        WHERE r.tenant_id=$1 AND r.period_to >= $2::date AND r.period_from <= $3::date ORDER BY r.created_at`, [c.tenantId, p.from, p.to]);
    const RS: Record<string, string> = { DRAFT: 'черновик', SENT_FOR_REVIEW: 'у клиента', AGREED: 'согласована', DISPUTED: 'спор', HANDED_TO_ACCOUNTING: 'у бухгалтера', CLOSED: 'закрыта' };
    return {
      title: 'Сверки', subtitle: `${d(p.from)} — ${d(p.to)}`, periodLabel: `${d(p.from)} — ${d(p.to)}`,
      summary: [{ label: 'Всего', value: rows.length }, { label: 'Спорных', value: rows.filter((r) => r.status === 'DISPUTED').length, tone: 'warn' }, { label: 'Ждут бухгалтера', value: rows.filter((r) => r.status === 'HANDED_TO_ACCOUNTING').length }, { label: 'Закрыто', value: rows.filter((r) => r.status === 'CLOSED').length }],
      sections: [{ title: 'Сверки', columns: [{ key: 'number', label: 'Сверка' }, { key: 'kind', label: 'Вид' }, { key: 'client', label: 'Клиент' }, { key: 'contract', label: 'Договор' }, { key: 'period', label: 'Период' }, { key: 'total', label: 'Сумма, ₸', type: 'money' }, { key: 'status', label: 'Статус' }, { key: 'response_note', label: 'Ответ клиента' }],
        rows: rows.map((r) => ({ ...r, kind: r.kind === 'PERIODIC' ? 'периодическая' : r.kind === 'ADDITIONAL' ? 'дополнительная' : 'разовая', period: `${d(r.f)} — ${d(r.t)}`, total: mny(r.total), status: RS[r.status] })), empty: 'Сверок нет' }],
      notes: [], sources: ['Сверки'],
    };
  },

  async financial(c, p) {
    const rows = await c.q.query<any>(
      `SELECT cl.legal_name AS client,
              coalesce((SELECT sum(total_minor) FROM fin_charges ch WHERE ch.client_id=cl.id AND ch.status IN ('APPROVED','INVOICED') AND ch.occurred_on BETWEEN $2::date AND $3::date),0)::text AS charged,
              coalesce((SELECT sum(total_minor) FROM fin_invoices i WHERE i.client_id=cl.id AND i.status='ISSUED' AND i.issued_on BETWEEN $2::date AND $3::date),0)::text AS invoiced,
              coalesce((SELECT sum(amount_minor) FROM fin_payments p WHERE p.client_id=cl.id AND p.status='CONFIRMED' AND p.received_on BETWEEN $2::date AND $3::date),0)::text AS received,
              coalesce((SELECT sum(amount_minor) FROM fin_payments p WHERE p.client_id=cl.id AND p.status='REVERSED' AND p.received_on BETWEEN $2::date AND $3::date),0)::text AS reversed
         FROM clients cl WHERE cl.tenant_id=$1 ORDER BY cl.legal_name`, [c.tenantId, p.from, p.to]);
    const debts = await debtRows(c.q, c.tenantId, c.today);
    const merged = rows.map((r) => ({ ...r, balance: debts.find((x: any) => x.client === r.client)?.balance ?? '0' })).filter((r) => [r.charged, r.invoiced, r.received, r.reversed, r.balance].some((v) => v !== '0'));
    const sum = (k: string) => merged.reduce((s, r) => s + BigInt(r[k]), 0n);
    const f = (v: bigint) => `${(Number(v) / 100).toLocaleString('ru-RU')} ₸`;
    return {
      title: 'Финансовый отчёт', subtitle: `${d(p.from)} — ${d(p.to)}`, periodLabel: `${d(p.from)} — ${d(p.to)}`,
      summary: [{ label: 'Начислено', value: f(sum('charged')) }, { label: 'Выставлено', value: f(sum('invoiced')) }, { label: 'Получено', value: f(sum('received')) }, { label: 'Сторно', value: f(sum('reversed')) }, { label: 'Остаток долга на срез', value: f(sum('balance')) }],
      sections: [{ title: 'По клиентам', columns: [{ key: 'client', label: 'Клиент' }, { key: 'charged', label: 'Начислено', type: 'money' }, { key: 'invoiced', label: 'Выставлено', type: 'money' }, { key: 'received', label: 'Получено', type: 'money' }, { key: 'reversed', label: 'Сторно', type: 'money' }, { key: 'balance', label: 'Долг на срез', type: 'money' }],
        rows: merged.map((r) => ({ ...r, charged: mny(r.charged), invoiced: mny(r.invoiced), received: mny(r.received), reversed: mny(r.reversed), balance: mny(r.balance) })), empty: 'Финансовых движений нет' }],
      notes: ['Начислено — по дате оказания; выставлено — по дате счёта; получено — по дате платежа. Поступления не являются прибылью.'], sources: ['Начисления', 'Счета', 'Платежи и распределения'],
    };
  },

  async debtors(c) {
    const debts = (await debtRows(c.q, c.tenantId, c.today)).filter((x: any) => BigInt(x.balance) > 0n || BigInt(x.uninvoiced) > 0n);
    const pen = await c.q.query<any>(
      `SELECT cl.legal_name AS client, k.number AS contract, p.basis, p.amount_minor::text AS amount, p.status, p.rate_note FROM fin_penalties p JOIN clients cl ON cl.id=p.client_id LEFT JOIN fin_contracts k ON k.id=p.contract_id WHERE p.tenant_id=$1 AND p.status<>'WAIVED' ORDER BY p.created_at`, [c.tenantId]);
    const PS: Record<string, string> = { PROPOSED: 'предложена (не предъявлена)', APPROVED: 'утверждена', PRESENTED: 'предъявлена', DISPUTED: 'оспорена' };
    return {
      title: 'Должники и неустойки', subtitle: 'На момент среза', periodLabel: 'сейчас',
      summary: [{ label: 'Должников', value: debts.filter((x: any) => BigInt(x.balance) > 0n).length }, { label: 'С просрочкой', value: debts.filter((x: any) => BigInt(x.overdue) > 0n).length, tone: 'err' }, { label: 'Неустоек', value: pen.length }],
      sections: [
        { title: 'Должники', columns: [{ key: 'client', label: 'Клиент' }, { key: 'balance', label: 'Долг', type: 'money' }, { key: 'overdue', label: 'Просрочено', type: 'money' }, { key: 'no_due_invoices', label: 'Счетов без срока', type: 'num' }, { key: 'uninvoiced', label: 'Не выставлено', type: 'money' }, { key: 'advance', label: 'Аванс', type: 'money' }],
          rows: debts.map((x: any) => ({ ...x, balance: mny(x.balance), overdue: mny(x.overdue), uninvoiced: mny(x.uninvoiced), advance: mny(x.advance) })), empty: 'Долгов нет' },
        { title: 'Неустойки', columns: [{ key: 'client', label: 'Клиент' }, { key: 'contract', label: 'Договор' }, { key: 'basis', label: 'Основание' }, { key: 'rate_note', label: 'Ставка' }, { key: 'amount', label: 'Сумма', type: 'money' }, { key: 'status', label: 'Статус' }],
          rows: pen.map((x) => ({ ...x, amount: mny(x.amount), status: PS[x.status] })), empty: 'Неустоек нет' },
      ],
      notes: ['Счёт без срока оплаты — проблема данных, а не просрочка. Предложенная неустойка без основания не предъявляется.'], sources: ['Счета', 'Платежи', 'Неустойки'],
    };
  },

  async contracts(c) {
    const k = await c.q.query<any>(
      `SELECT 'Договор' AS kind, k.number, cl.legal_name AS client, to_char(k.valid_from,'YYYY-MM-DD') AS f, to_char(k.valid_to,'YYYY-MM-DD') AS t, k.status, k.settlement AS extra FROM fin_contracts k JOIN clients cl ON cl.id=k.client_id WHERE k.tenant_id=$1 AND k.status<>'TERMINATED'
       UNION ALL
       SELECT 'Трёхстороннее соглашение', a.number, cl.legal_name, to_char(a.valid_from,'YYYY-MM-DD'), to_char(a.valid_to,'YYYY-MM-DD'), a.status, a.station FROM rail_agreements a JOIN clients cl ON cl.id=a.client_id WHERE a.tenant_id=$1 AND a.status<>'TERMINATED'
       ORDER BY 5 NULLS LAST`, [c.tenantId]);
    const missing = await c.q.query<any>(
      `SELECT cl.legal_name AS client,
              (SELECT count(*)::int FROM wagon_visits v WHERE v.client_id=cl.id AND v.status IN ('ON_SITE','REMOVED') AND coalesce(v.removed_on, $2::date) >= $2::date - 30) AS wagons,
              (SELECT count(*)::int FROM svh_consignments s WHERE s.client_id=cl.id AND s.created_at >= now() - interval '30 days') AS consignments
         FROM clients cl WHERE cl.tenant_id=$1
          AND NOT EXISTS (SELECT 1 FROM fin_contracts k WHERE k.client_id=cl.id AND k.status='ACTIVE')
          AND NOT EXISTS (SELECT 1 FROM rail_agreements a WHERE a.client_id=cl.id AND a.status='ACTIVE' AND a.valid_to >= $2::date)`, [c.tenantId, c.today]);
    const active = (x: any) => x.status === 'ACTIVE' && (!x.t || x.t >= c.today);
    const ST: Record<string, string> = { DRAFT: 'черновик', AWAITING_SIGNATURES: 'ждёт подписей', AWAITING_CLIENT: 'ждёт клиента', AWAITING_STATION: 'ждёт станцию', SIGNED_PENDING_CHECK: 'подписано, проверка', ACTIVE: 'действует' };
    return {
      title: 'Договоры', subtitle: 'На момент среза', periodLabel: 'сейчас',
      summary: [{ label: 'Действуют', value: k.filter(active).length }, { label: 'Истекают за 30 дней', value: k.filter((x) => active(x) && x.t && x.t <= addDays(c.today, 30)).length, tone: 'warn' }, { label: 'Клиенты с операциями без договора', value: missing.filter((m) => m.wagons + m.consignments > 0).length, tone: 'warn' }],
      sections: [
        { title: 'Договоры и соглашения', columns: [{ key: 'kind', label: 'Вид' }, { key: 'number', label: 'Номер' }, { key: 'client', label: 'Клиент' }, { key: 'period', label: 'Срок' }, { key: 'status', label: 'Статус' }, { key: 'extra', label: 'Условия' }],
          rows: k.map((x) => ({ ...x, period: `${d(x.f)} — ${x.t ? d(x.t) : 'бессрочно'}`, status: x.status === 'ACTIVE' && x.t && x.t < c.today ? 'истёк' : (ST[x.status] ?? x.status), extra: x.extra === 'POSTPAY' ? 'постоплата' : x.extra === 'PREPAY' ? 'предоплата' : x.extra })), empty: 'Договоров нет' },
        { title: 'Клиенты без действующего договора', columns: [{ key: 'client', label: 'Клиент' }, { key: 'wagons', label: 'Вагонов за 30 дн.', type: 'num' }, { key: 'consignments', label: 'Партий за 30 дн.', type: 'num' }], rows: missing, empty: 'У всех клиентов есть договор' },
      ],
      notes: [], sources: ['Договоры', 'Трёхсторонние соглашения', 'Визиты и партии'],
    };
  },

  async staff(c, p) {
    const rows = await c.q.query<any>(
      `SELECT u.name, to_char(e.created_at AT TIME ZONE $4,'YYYY-MM-DD') AS day, count(*)::int AS n,
              count(*) FILTER (WHERE e.action LIKE 'rail%' OR e.action LIKE 'wagon%' OR e.action LIKE 'census%')::int AS rail,
              count(*) FILTER (WHERE e.action LIKE 'svh%')::int AS svh, count(*) FILTER (WHERE e.action LIKE 'finance%')::int AS fin,
              count(*) FILTER (WHERE e.outcome='DENIED')::int AS denied, min(to_char(e.created_at AT TIME ZONE $4,'HH24:MI')) AS first, max(to_char(e.created_at AT TIME ZONE $4,'HH24:MI')) AS last
         FROM audit_events e JOIN users u ON u.id=e.actor_user_id
        WHERE e.tenant_id=$1 AND (e.created_at AT TIME ZONE $4)::date BETWEEN $2::date AND $3::date AND e.action NOT IN ('auth.login')
        GROUP BY u.name, 2 ORDER BY 2, u.name`, [c.tenantId, p.from, p.to, c.tz]);
    const tasks = await c.q.query<any>(
      `SELECT u.name, count(*) FILTER (WHERE p.status IN ('OPEN','IN_PROGRESS'))::int AS open, count(*) FILTER (WHERE p.status IN ('OPEN','IN_PROGRESS') AND p.due_at < now())::int AS overdue,
              count(*) FILTER (WHERE p.status='RESOLVED' AND p.resolved_at::date BETWEEN $2::date AND $3::date)::int AS resolved
         FROM problems p JOIN users u ON u.id=p.assignee_id WHERE p.tenant_id=$1 GROUP BY u.name ORDER BY u.name`, [c.tenantId, p.from, p.to]);
    return {
      title: 'Работа сотрудников', subtitle: `${d(p.from)} — ${d(p.to)}`, periodLabel: `${d(p.from)} — ${d(p.to)}`,
      summary: [{ label: 'Сотрудников с действиями', value: new Set(rows.map((r) => r.name)).size }, { label: 'Действий', value: rows.reduce((s, r) => s + r.n, 0) }, { label: 'Отказов в правах', value: rows.reduce((s, r) => s + r.denied, 0) }],
      sections: [
        { title: 'Действия по дням', columns: [{ key: 'day', label: 'День', type: 'date' }, { key: 'name', label: 'Сотрудник' }, { key: 'n', label: 'Действий', type: 'num' }, { key: 'rail', label: 'Тупик', type: 'num' }, { key: 'svh', label: 'СВХ', type: 'num' }, { key: 'fin', label: 'Финансы', type: 'num' }, { key: 'first', label: 'Первое' }, { key: 'last', label: 'Последнее' }], rows, empty: 'Действий нет' },
        { title: 'Задачи из очереди проблем', columns: [{ key: 'name', label: 'Ответственный' }, { key: 'open', label: 'В работе', type: 'num' }, { key: 'overdue', label: 'Просрочено', type: 'num' }, { key: 'resolved', label: 'Решено за период', type: 'num' }], rows: tasks, empty: 'Задач не назначалось' },
      ],
      notes: ['Только действия, записанные в журнал системы. Скрытого наблюдения нет.'], sources: ['Журнал действий', 'Очередь проблем'],
    };
  },
};
