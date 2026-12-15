import type { Q } from './db.ts';
import { notify } from './services.ts';
import type { Permission } from './rbac.ts';
import { tenantToday } from './routes/rail.ts';
import { listConsignments, timerOf } from './routes/svh.ts';
import { INVOICE_PAID_SQL } from './finance.ts';

/**
 * Очередь проблем (ТЗ DASH-02). Проблема возникает из исходного процесса и закрывается сама, когда процесс доведён
 * (решение — действие в исходном процессе, а не скрытие бейджа). Директор назначает ответственного и срок.
 */
export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
export interface Detected { key: string; kind: string; severity: Severity; siteId: string | null; title: string; detail?: string; link: string; nextAction: string }

/** Какое право нужно, чтобы видеть проблему этого вида. */
export const KIND_PERM: Record<string, Permission> = {
  RAIL_OVERDUE: 'rail.observe', RAIL_INCIDENT: 'rail.observe', RAIL_DISCREPANCY: 'rail.observe', RAIL_CENSUS_STALE: 'rail.observe', RAIL_AGREEMENT_EXPIRING: 'rail.observe',
  SVH_TIMER: 'svh.read', SVH_PROBLEM: 'svh.read', SVH_INSPECTOR_WAIT: 'svh.read',
  FIN_OVERDUE: 'finance.read', FIN_NO_DUE: 'finance.read', FIN_NO_TARIFF: 'finance.read', FIN_PENDING_APPROVAL: 'finance.read', FIN_PAYMENT_PENDING: 'finance.read',
  FIN_RECON_DISPUTED: 'finance.read', FIN_CONTRACT_EXPIRING: 'finance.read',
};
export const KIND_LABEL: Record<string, string> = {
  RAIL_OVERDUE: 'Простой сверх нормы', RAIL_INCIDENT: 'Инцидент вагона', RAIL_DISCREPANCY: 'Расхождение переписи', RAIL_CENSUS_STALE: 'Перепись не проведена',
  RAIL_AGREEMENT_EXPIRING: 'Соглашение истекает', SVH_TIMER: 'Превышение 2 часов', SVH_PROBLEM: 'Проблема партии СВХ', SVH_INSPECTOR_WAIT: 'Ожидание инспектора',
  FIN_OVERDUE: 'Просрочка оплаты', FIN_NO_DUE: 'Счёт без срока оплаты', FIN_NO_TARIFF: 'Услуги без тарифа', FIN_PENDING_APPROVAL: 'Начисления ждут утверждения',
  FIN_PAYMENT_PENDING: 'Платёж не подтверждён', FIN_RECON_DISPUTED: 'Спорная сверка', FIN_CONTRACT_EXPIRING: 'Договор истекает',
};

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const money = (minor: bigint) => `${new Intl.NumberFormat('ru-RU').format(Number(minor / 100n))} ₸`;

export async function detectProblems(q: Q, tenantId: string): Promise<Detected[]> {
  const today = await tenantToday(q, tenantId);
  const out: Detected[] = [];
  const hour = Number((await q.one<{ h: string }>(`SELECT to_char(now() AT TIME ZONE timezone,'HH24') AS h FROM tenants WHERE id=$1`, [tenantId]))!.h);

  // ── Тупик ──
  const visits = await q.query<any>(
    `SELECT v.id, v.site_id, w.number, v.incident, to_char(v.supplied_on,'YYYY-MM-DD') AS s, a.stay_limit_days, cl.legal_name AS client, r.code AS track
       FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id LEFT JOIN rail_agreements a ON a.id=v.agreement_id LEFT JOIN clients cl ON cl.id=v.client_id LEFT JOIN resources r ON r.id=v.track_id
      WHERE v.tenant_id=$1 AND v.status='ON_SITE'`, [tenantId]);
  for (const v of visits) {
    if (v.incident) out.push({ key: `RAIL_INCIDENT:${v.id}`, kind: 'RAIL_INCIDENT', severity: 'HIGH', siteId: v.site_id, title: `Вагон ${v.number}: ${v.incident}`, detail: v.track ? `Путь ${v.track}` : 'Путь не указан', link: `/rail/wagons/${v.id}`, nextAction: 'Установить клиента и соглашение, разобрать инцидент' });
    if (v.s && v.stay_limit_days != null) {
      const d = daysBetween(v.s, today) + 1;
      if (d > v.stay_limit_days) out.push({ key: `RAIL_OVERDUE:${v.id}`, kind: 'RAIL_OVERDUE', severity: d - v.stay_limit_days >= 3 ? 'HIGH' : 'MEDIUM', siteId: v.site_id, title: `Вагон ${v.number}: ${d} сут. при норме ${v.stay_limit_days}`, detail: v.client ?? undefined, link: `/rail/wagons/${v.id}`, nextAction: 'Согласовать уборку со станцией и клиентом' });
    }
  }
  const disc = await q.query<any>(`SELECT d.id, d.site_id, d.description, d.wagon_number AS number FROM rail_discrepancies d WHERE d.tenant_id=$1 AND d.status='OPEN'`, [tenantId]);
  for (const d of disc) out.push({ key: `RAIL_DISCREPANCY:${d.id}`, kind: 'RAIL_DISCREPANCY', severity: 'MEDIUM', siteId: d.site_id, title: `Расхождение переписи${d.number ? `: ${d.number}` : ''}`, detail: d.description, link: '/rail', nextAction: 'Сверить с данными станции и закрыть расхождение' });
  if (hour >= 10) {
    const stale = await q.query<any>(
      `SELECT s.id, s.name FROM sites s WHERE s.tenant_id=$1 AND s.is_active AND 'RAIL' = ANY(s.modules)
         AND EXISTS (SELECT 1 FROM resources r WHERE r.site_id=s.id AND r.type='TRACK' AND r.is_active)
         AND NOT EXISTS (SELECT 1 FROM track_snapshots sn WHERE sn.site_id=s.id AND sn.snapshot_on=$2::date AND sn.status='APPLIED')`, [tenantId, today]);
    for (const s of stale) out.push({ key: `RAIL_CENSUS_STALE:${s.id}:${today}`, kind: 'RAIL_CENSUS_STALE', severity: 'MEDIUM', siteId: s.id, title: `Перепись за сегодня не применена: ${s.name}`, link: '/rail/reconciliation?new=1', nextAction: 'Провести перепись путей' });
  }
  const agr = await q.query<any>(
    `SELECT a.id, a.site_id, a.number, to_char(a.valid_to,'YYYY-MM-DD') AS t, cl.legal_name AS client FROM rail_agreements a JOIN clients cl ON cl.id=a.client_id
      WHERE a.tenant_id=$1 AND a.status='ACTIVE' AND a.valid_to BETWEEN $2::date AND $2::date + 30`, [tenantId, today]);
  for (const a of agr) out.push({ key: `RAIL_AGREEMENT_EXPIRING:${a.id}`, kind: 'RAIL_AGREEMENT_EXPIRING', severity: 'LOW', siteId: a.site_id, title: `Соглашение ${a.number} истекает ${a.t.split('-').reverse().join('.')}`, detail: a.client, link: '/rail/agreements', nextAction: 'Продлить трёхстороннее соглашение' });

  // ── СВХ ──
  const arrivals = await q.query<any>(`SELECT id, site_id, number, truck_number, zone_entered_at, registration_confirmed_at FROM svh_arrivals WHERE tenant_id=$1 AND placement<>'LEFT_SITE' AND zone_entered_at IS NOT NULL AND registration_confirmed_at IS NULL`, [tenantId]);
  for (const a of arrivals) {
    const t = timerOf(a);
    if (t.state === 'OVERDUE') out.push({ key: `SVH_TIMER:${a.id}`, kind: 'SVH_TIMER', severity: 'CRITICAL', siteId: a.site_id, title: `${a.number} (${a.truck_number ?? 'транспорт'}): 2 часа истекли без регистрации`, link: `/svh/arrivals/${a.id}`, nextAction: 'Подтвердить регистрацию у инспектора' });
  }
  const sites = (await q.query<{ id: string }>('SELECT id FROM sites WHERE tenant_id=$1', [tenantId])).map((s) => s.id);
  const ks = sites.length ? await listConsignments(q, tenantId, sites) : [];
  for (const k of ks.filter((x) => x.state === 'PROBLEM')) {
    out.push({ key: `SVH_PROBLEM:${k.id}`, kind: 'SVH_PROBLEM', severity: 'HIGH', siteId: k.site_id, title: `Партия ${k.number}: ${k.dt_check === 'MISMATCH' ? 'ДТ не совпадает' : 'блокирующий инцидент'}`, detail: k.client_name, link: `/svh/consignments/${k.id}`, nextAction: k.dt_check === 'MISMATCH' ? 'Уточнить ДТ у брокера, повторить сверку' : 'Разобрать инцидент' });
  }
  const waits = await q.query<any>(
    `SELECT x.id, x.type, k.id AS kid, k.number, k.site_id FROM svh_customs_confirmations x JOIN svh_consignments k ON k.id=x.consignment_id
      WHERE x.tenant_id=$1 AND x.status='PENDING' AND x.requested_at < now() - interval '2 hours'
        AND x.id = (SELECT y.id FROM svh_customs_confirmations y WHERE y.consignment_id=x.consignment_id AND y.type=x.type ORDER BY y.created_at DESC, y.id DESC LIMIT 1)`, [tenantId]);
  for (const w of waits) out.push({ key: `SVH_INSPECTOR_WAIT:${w.id}`, kind: 'SVH_INSPECTOR_WAIT', severity: 'MEDIUM', siteId: w.site_id, title: `Партия ${w.number}: ${w.type === 'UNLOAD' ? 'выгрузка' : 'выпуск'} ждёт инспектора больше 2 часов`, link: `/svh/consignments/${w.kid}`, nextAction: 'Связаться с инспектором, внести решение' });

  // ── Финансы ──
  const inv = await q.query<any>(
    `SELECT i.id, i.external_number, to_char(i.due_on,'YYYY-MM-DD') AS due, (i.total_minor - ${INVOICE_PAID_SQL})::text AS rest, cl.legal_name AS client
       FROM fin_invoices i JOIN clients cl ON cl.id=i.client_id WHERE i.tenant_id=$1 AND i.status='ISSUED' AND i.total_minor > ${INVOICE_PAID_SQL}`, [tenantId]);
  for (const i of inv) {
    if (!i.due) out.push({ key: `FIN_NO_DUE:${i.id}`, kind: 'FIN_NO_DUE', severity: 'MEDIUM', siteId: null, title: `Счёт ${i.external_number} без срока оплаты`, detail: i.client, link: '/finance?tab=invoices', nextAction: 'Уточнить срок оплаты по договору' });
    else if (i.due < today) out.push({ key: `FIN_OVERDUE:${i.id}`, kind: 'FIN_OVERDUE', severity: daysBetween(i.due, today) > 14 ? 'HIGH' : 'MEDIUM', siteId: null, title: `Просрочен счёт ${i.external_number}: ${money(BigInt(i.rest))}`, detail: `${i.client}, срок был ${i.due.split('-').reverse().join('.')}`, link: '/finance?tab=invoices', nextAction: 'Связаться с плательщиком; при основании — неустойка по договору' });
  }
  const fin = await q.one<any>(
    `SELECT count(*) FILTER (WHERE status='ESTIMATED')::int AS est, count(*) FILTER (WHERE status='PENDING_APPROVAL' AND created_at < now() - interval '2 days')::int AS pend,
            (SELECT count(*)::int FROM fin_payments WHERE tenant_id=$1 AND status='PENDING') AS pay FROM fin_charges WHERE tenant_id=$1`, [tenantId]);
  if (fin.est) out.push({ key: 'FIN_NO_TARIFF', kind: 'FIN_NO_TARIFF', severity: 'MEDIUM', siteId: null, title: `Начислений без тарифа: ${fin.est}`, link: '/finance?tab=charges', nextAction: 'Задать цены в «Услуги и тарифы» и пересчитать' });
  if (fin.pend) out.push({ key: 'FIN_PENDING_APPROVAL', kind: 'FIN_PENDING_APPROVAL', severity: 'LOW', siteId: null, title: `Начисления ждут утверждения больше 2 дней: ${fin.pend}`, link: '/finance?tab=charges', nextAction: 'Проверить и утвердить начисления' });
  if (fin.pay) out.push({ key: 'FIN_PAYMENT_PENDING', kind: 'FIN_PAYMENT_PENDING', severity: 'MEDIUM', siteId: null, title: `Платежей на подтверждении: ${fin.pay}`, link: '/finance?tab=payments', nextAction: 'Сверить с выпиской банка и подтвердить' });
  const recs = await q.query<any>(`SELECT r.id, r.number, cl.legal_name AS client FROM fin_reconciliations r JOIN clients cl ON cl.id=r.client_id WHERE r.tenant_id=$1 AND r.status='DISPUTED'`, [tenantId]);
  for (const r of recs) out.push({ key: `FIN_RECON_DISPUTED:${r.id}`, kind: 'FIN_RECON_DISPUTED', severity: 'MEDIUM', siteId: null, title: `Сверка ${r.number} оспорена`, detail: r.client, link: '/finance?tab=reconciliations', nextAction: 'Разобрать спорные строки и отправить снова' });
  const ctr = await q.query<any>(
    `SELECT k.id, k.number, to_char(k.valid_to,'YYYY-MM-DD') AS t, cl.legal_name AS client FROM fin_contracts k JOIN clients cl ON cl.id=k.client_id
      WHERE k.tenant_id=$1 AND k.status='ACTIVE' AND k.valid_to BETWEEN $2::date AND $2::date + 30`, [tenantId, today]);
  for (const k of ctr) out.push({ key: `FIN_CONTRACT_EXPIRING:${k.id}`, kind: 'FIN_CONTRACT_EXPIRING', severity: 'LOW', siteId: null, title: `Договор ${k.number} истекает ${k.t.split('-').reverse().join('.')}`, detail: k.client, link: '/finance?tab=contracts', nextAction: 'Продлить или перезаключить договор' });
  return out;
}

/** Руководители, которым уходят уведомления о критичных проблемах и готовых отчётах. */
export async function managersOf(q: Q, tenantId: string) {
  return (await q.query<{ user_id: string }>(
    `SELECT DISTINCT m.user_id FROM memberships m JOIN membership_roles mr ON mr.membership_id=m.id JOIN roles r ON r.id=mr.role_id
      WHERE m.tenant_id=$1 AND m.status='ACTIVE' AND r.key IN ('owner','manager')`, [tenantId])).map((r) => r.user_id);
}

/** Синхронизация очереди с исходными процессами. Идемпотентно; новые критичные проблемы — уведомление руководителю. */
export async function syncProblems(q: Q, tenantId: string) {
  await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`problems:${tenantId}`]);
  const current = await detectProblems(q, tenantId);
  const existing = await q.query<any>('SELECT id, source_key, status FROM problems WHERE tenant_id=$1 AND status IN (\'OPEN\',\'IN_PROGRESS\',\'DISMISSED\') OR (tenant_id=$1 AND resolved_at > now() - interval \'1 day\')', [tenantId]);
  const byKey = new Map(existing.map((e) => [e.source_key, e]));
  const seen = new Set<string>();
  const managers = await managersOf(q, tenantId);
  let created = 0;
  for (const p of current) {
    seen.add(p.key);
    const e = byKey.get(p.key);
    if (e && e.status !== 'RESOLVED') {
      await q.query('UPDATE problems SET title=$2, detail=$3, severity=$4, last_seen_at=now() WHERE id=$1', [e.id, p.title, p.detail ?? null, p.severity]);
      continue;
    }
    const row = await q.one<any>(
      `INSERT INTO problems (tenant_id, site_id, kind, severity, source_key, title, detail, link, next_action) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (tenant_id, source_key) DO UPDATE SET status='OPEN', resolved_at=NULL, resolution=NULL, title=EXCLUDED.title, detail=EXCLUDED.detail, severity=EXCLUDED.severity, last_seen_at=now()
       RETURNING id, (xmax = 0) AS inserted`,
      [tenantId, p.siteId, p.kind, p.severity, p.key, p.title, p.detail ?? null, p.link, p.nextAction]);
    await q.query('INSERT INTO problem_events (problem_id, action, note) VALUES ($1,$2,$3)', [row.id, row.inserted ? 'OPENED' : 'REOPENED', p.title]);
    created++;
    if (p.severity === 'CRITICAL' || p.severity === 'HIGH') {
      for (const u of managers) await notify(q, { tenantId, userId: u, kind: 'PROBLEM', title: `${KIND_LABEL[p.kind]}: ${p.title}`, body: p.nextAction, link: '/problems', dedupeKey: `problem:${row.id}:${p.severity}` });
    }
  }
  // Исчезло в исходном процессе — закрывается автоматически
  const gone = existing.filter((e) => ['OPEN', 'IN_PROGRESS'].includes(e.status) && !seen.has(e.source_key));
  for (const e of gone) {
    await q.query(`UPDATE problems SET status='RESOLVED', resolved_at=now(), resolution='Решено в исходном процессе' WHERE id=$1`, [e.id]);
    await q.query(`INSERT INTO problem_events (problem_id, action, note) VALUES ($1,'RESOLVED','Решено в исходном процессе')`, [e.id]);
  }
  return { open: current.length, created, resolved: gone.length };
}
