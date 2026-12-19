import type { Q } from './db.ts';
import { tenantToday } from './routes/rail.ts';
import { listConsignments } from './routes/svh.ts';
import { parseLayout } from './rail-layout.ts';

/**
 * Визуальная занятость: схема путей, заполненность зон и складов, ряды по дням, сетка мест на неделю.
 * Одна функция для кабинета предприятия (с учётом прав и объектов) и для админки платформы (все объекты).
 * Только реальные данные: где данных нет (не указана ёмкость или площадь) — это возвращается явно, а не подменяется.
 */
export interface AnalyticsScope { rail: boolean; svh: boolean; places: boolean }

const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const num = (v: unknown) => (v == null ? null : Number(v));

export async function buildAnalytics(q: Q, tenantId: string, siteIds: string[], scope: AnalyticsScope, days = 14) {
  const today = await tenantToday(q, tenantId);
  const tz = (await q.one<{ timezone: string }>('SELECT timezone FROM tenants WHERE id=$1', [tenantId]))!.timezone;
  const from = addDays(today, -(days - 1));
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
  const sites = await q.query<any>('SELECT id, modules FROM sites WHERE tenant_id=$1 AND id = ANY($2::uuid[]) AND is_active', [tenantId, siteIds]);
  const has = (m: string) => sites.some((s) => s.modules.includes(m));
  const out: any = { today, days, dates };

  // ── Ж/д тупик ──
  if (scope.rail && has('RAIL')) {
    const tracks = await q.query<any>(
      `SELECT r.id, r.code, r.name, r.capacity_value, r.layout, r.branch_of_id, s.name AS site_name FROM resources r JOIN sites s ON s.id=r.site_id
        WHERE r.tenant_id=$1 AND r.site_id = ANY($2::uuid[]) AND r.type='TRACK' AND r.is_active ORDER BY s.name, r.sort_order, r.code`, [tenantId, siteIds]);
    const onSite = await q.query<any>(
      `SELECT v.id, v.track_id, w.number, v.client_id, cl.legal_name AS client, coalesce(cl.is_regular,false) AS regular, to_char(v.supplied_on,'YYYY-MM-DD') AS supplied_on, v.removal_requested, v.incident
         FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id LEFT JOIN clients cl ON cl.id=v.client_id
        WHERE v.tenant_id=$1 AND v.site_id = ANY($2::uuid[]) AND v.status='ON_SITE' ORDER BY v.supplied_on, w.number`, [tenantId, siteIds]);
    // Цвет вагона — по клиенту и закреплён за клиентом (порядок заведения карточки), а не по месту в списке:
    // фильтр по объекту не перекрашивает вагоны.
    const allClients = await q.query<any>('SELECT id FROM clients WHERE tenant_id=$1 ORDER BY created_at, id', [tenantId]);
    const colorIdx = new Map(allClients.map((c: any, i: number) => [c.id, i]));
    const wagon = (v: any) => {
      const d = v.supplied_on ? daysBetween(v.supplied_on, today) + 1 : null;
      return { visitId: v.id, number: v.number, client: v.client, clientId: v.client_id, color: v.client_id ? colorIdx.get(v.client_id) ?? null : null, regular: !!v.regular,
        daysOnSite: d, state: v.incident ? 'INCIDENT' : v.removal_requested ? 'REMOVAL' : 'OK' };
    };
    const legend = new Map<string, any>();
    for (const v of onSite) if (v.client_id && !legend.has(v.client_id)) legend.set(v.client_id, { id: v.client_id, name: v.client, color: colorIdx.get(v.client_id) ?? 0, regular: !!v.regular, n: 0 });
    for (const v of onSite) if (v.client_id) legend.get(v.client_id).n++;
    const history = await q.query<any>(
      `SELECT to_char(supplied_on,'YYYY-MM-DD') AS s, to_char(removed_on,'YYYY-MM-DD') AS r FROM wagon_visits
        WHERE tenant_id=$1 AND site_id = ANY($2::uuid[]) AND status IN ('ON_SITE','REMOVED') AND supplied_on IS NOT NULL AND supplied_on <= $3::date
          AND (removed_on IS NULL OR removed_on >= $4::date)`, [tenantId, siteIds, today, from]);
    const capacity = tracks.reduce((s, t) => s + (num(t.capacity_value) ?? 0), 0);
    out.rail = {
      capacity: tracks.every((t) => t.capacity_value != null) ? capacity : null,
      tracks: tracks.map((t) => {
        let layout = null;
        try { layout = parseLayout(t.layout); } catch { layout = null; }
        return { id: t.id, code: t.code, name: t.name, site: t.site_name, capacity: num(t.capacity_value), layout, branchOf: t.branch_of_id, wagons: onSite.filter((v) => v.track_id === t.id).map(wagon) };
      }),
      clients: [...legend.values()].sort((a, b) => Number(b.regular) - Number(a.regular) || b.n - a.n),
      noClient: onSite.filter((v) => !v.client_id).length,
      unplaced: onSite.filter((v) => !v.track_id).map(wagon),
      series: dates.map((d) => ({
        date: d,
        onSite: history.filter((h) => h.s <= d && (!h.r || h.r > d)).length,
        supplied: history.filter((h) => h.s === d).length,
        removed: history.filter((h) => h.r === d).length,
      })),
    };
  }

  // ── СВХ ──
  if (scope.svh && has('SVH')) {
    const res = await q.query<any>(
      `SELECT r.id, r.type, r.code, r.name, r.capacity_value, r.capacity_unit FROM resources r
        WHERE r.tenant_id=$1 AND r.site_id = ANY($2::uuid[]) AND r.is_active AND r.type IN ('CUSTOMS_ZONE','COVERED_WAREHOUSE','OPEN_YARD','GATE')
        ORDER BY CASE r.type WHEN 'CUSTOMS_ZONE' THEN 1 WHEN 'COVERED_WAREHOUSE' THEN 2 WHEN 'OPEN_YARD' THEN 3 ELSE 4 END, r.sort_order, r.code`, [tenantId, siteIds]);
    const arrivals = await q.query<any>(
      `SELECT zone_resource_id, gate_resource_id, placement FROM svh_arrivals WHERE tenant_id=$1 AND site_id = ANY($2::uuid[]) AND placement<>'LEFT_SITE'`, [tenantId, siteIds]);
    const stored = await q.query<any>(
      `SELECT storage_resource_id, stored_area_m2, stored_weight_kg FROM svh_consignments WHERE tenant_id=$1 AND site_id = ANY($2::uuid[]) AND placement='STORED'`, [tenantId, siteIds]);
    const area = (rows: any[]) => rows.reduce((s, k) => s + (num(k.stored_area_m2) ?? 0), 0);
    const zones = res.filter((r) => r.type !== 'GATE').map((r) => {
      const here = stored.filter((k) => k.storage_resource_id === r.id);
      const vehicles = r.type === 'CUSTOMS_ZONE' ? arrivals.filter((a) => a.placement === 'IN_CUSTOMS_ZONE' && a.zone_resource_id === r.id).length : null;
      const byArea = r.capacity_unit === 'м²';
      return {
        id: r.id, type: r.type, code: r.code, name: r.name, unit: r.capacity_unit, capacity: num(r.capacity_value),
        used: byArea ? Math.round(area(here) * 10) / 10 : r.type === 'CUSTOMS_ZONE' ? vehicles : here.length,
        measure: byArea ? 'AREA' : r.type === 'CUSTOMS_ZONE' ? 'VEHICLES' : 'CONSIGNMENTS',
        consignments: here.length, weightKg: here.reduce((s, k) => s + (num(k.stored_weight_kg) ?? 0), 0),
        withoutArea: byArea ? here.filter((k) => k.stored_area_m2 == null).length : 0,
      };
    });
    const gates = res.filter((r) => r.type === 'GATE').map((r) => ({ id: r.id, code: r.code, name: r.name, busy: arrivals.some((a) => a.gate_resource_id === r.id) }));
    const perDay = async (sql: string) => Object.fromEntries((await q.query<any>(sql, [tenantId, siteIds, from, tz])).map((r) => [r.d, r.n]));
    const arr = await perDay(`SELECT to_char((arrived_at AT TIME ZONE $4)::date,'YYYY-MM-DD') AS d, count(*)::int AS n FROM svh_arrivals
      WHERE tenant_id=$1 AND site_id = ANY($2::uuid[]) AND (arrived_at AT TIME ZONE $4)::date >= $3::date GROUP BY 1`);
    const iss = await perDay(`SELECT to_char((m.moved_at AT TIME ZONE $4)::date,'YYYY-MM-DD') AS d, count(*)::int AS n FROM svh_movements m JOIN svh_consignments k ON k.id=m.consignment_id
      WHERE m.tenant_id=$1 AND k.site_id = ANY($2::uuid[]) AND m.kind='OUT' AND (m.moved_at AT TIME ZONE $4)::date >= $3::date GROUP BY 1`);
    const ks = await listConsignments(q, tenantId, siteIds);
    const STAGES = ['WAITING_DOCUMENTS', 'WAITING_UNLOAD', 'WAITING_RELEASE', 'WAITING_PAYMENT', 'READY', 'PROBLEM'];
    out.svh = {
      zones, gates,
      series: dates.map((d) => ({ date: d, arrivals: arr[d] ?? 0, issued: iss[d] ?? 0 })),
      stages: STAGES.map((s) => ({ stage: s, count: ks.filter((k) => k.state === s && k.kind === 'FOR_SVH').length })),
      onwardTransit: ks.filter((k) => k.state === 'ONWARD').length,
    };
  }

  // ── Места и брони: сетка ресурс × день на неделю вперёд ──
  if (scope.places && (has('PLACES') || has('RAIL'))) {
    const week = Array.from({ length: 7 }, (_, i) => addDays(today, i));
    const resources = await q.query<any>(
      `SELECT r.id, r.type, r.code, r.name, r.capacity_value FROM resources r
        WHERE r.tenant_id=$1 AND r.site_id = ANY($2::uuid[]) AND r.is_active
          AND (r.type IN ('PLACE','HANDLING_SLOT') OR EXISTS (SELECT 1 FROM bookings b WHERE b.resource_id=r.id AND b.status IN ('HOLD','CONFIRMED','IN_USE')))
        ORDER BY r.type, r.sort_order, r.code LIMIT 40`, [tenantId, siteIds]);
    const bookings = await q.query<any>(
      `SELECT b.resource_id, b.status, b.quantity, cl.legal_name AS client,
              to_char((b.start_at AT TIME ZONE $4)::date,'YYYY-MM-DD') AS s, to_char((b.end_at AT TIME ZONE $4)::date,'YYYY-MM-DD') AS e
         FROM bookings b LEFT JOIN clients cl ON cl.id=b.client_id
        WHERE b.tenant_id=$1 AND b.resource_id = ANY($2::uuid[]) AND (b.status IN ('CONFIRMED','IN_USE') OR (b.status='HOLD' AND (b.hold_until IS NULL OR b.hold_until > now())))
          AND (b.end_at AT TIME ZONE $4)::date >= $3::date`, [tenantId, resources.map((r) => r.id), today, tz]);
    const rank: Record<string, number> = { HOLD: 1, CONFIRMED: 2, IN_USE: 3 };
    out.places = {
      week,
      resources: resources.map((r) => ({
        id: r.id, code: r.code, name: r.name, type: r.type,
        days: week.map((d) => {
          const bs = bookings.filter((b) => b.resource_id === r.id && b.s <= d && b.e >= d);
          if (!bs.length) return null;
          const top = bs.sort((a, b) => rank[b.status] - rank[a.status])[0];
          const cap = num(r.capacity_value);
          const qty = bs.reduce((s, b) => s + (num(b.quantity) ?? cap ?? 0), 0);
          return { status: top.status, client: top.client, count: bs.length, share: cap ? Math.min(1, qty / cap) : 1 };
        }),
      })),
    };
  }
  return out;
}
