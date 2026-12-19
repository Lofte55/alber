import type { Db, Q } from './db.ts';
import { config } from './config.ts';
import { tenantToday } from './routes/rail.ts';
import { demoWagon } from './seed.ts';
import { normIdent } from './lib.ts';

/**
 * Демо всегда «в сегодняшнем дне» (просьба владельца 19.12.2026: «весь контент заполнен, чтобы понять, что всё работает»).
 *
 * 1. Сдвиг дат: все даты бизнес-данных демо-предприятия переносятся вперёд на число дней с прошлого обновления
 *    (`tenants.demo_anchor`). Машина, приехавшая «сегодня в 10:00» в день создания демо, и через неделю приехала сегодня в 10:00.
 *    Сроки годовых договоров, тарифов и соглашений не трогаем; журнал действий тоже (он должен оставаться правдивым).
 * 2. Дозаполнение (один раз, `demo_version`): «Терминал Павлодар (демо)» — бухгалтер, 4 склада с клиентами,
 *    ~24 вагона пяти клиентов на путях, подачи и уборки за месяц, перепись за сегодня, счета и оплаты в разных состояниях.
 *
 * Только предприятия с «(демо)» в названии и только в демо-режиме. Реальные предприятия не затрагиваются.
 */
const SHIFT_TABLES = [
  'bookings', 'documents', 'fin_allocations', 'fin_charges', 'fin_invoices', 'fin_payments', 'fin_penalties', 'fin_reconciliations', 'fin_service_events',
  'notifications', 'portal_requests', 'problems', 'rail_discrepancies', 'rail_events', 'rail_requests', 'rail_weighings',
  'svh_arrivals', 'svh_checks', 'svh_consignments', 'svh_customs_confirmations', 'svh_declarations', 'svh_incidents', 'svh_issues', 'svh_movements', 'svh_operations',
  'track_snapshots', 'wagon_visits',
];
export const DEMO_VERSION = 1;

const demoEnabled = () => !config.isProd || process.env.SEED_DEMO === '1';
const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

let columnsCache: Map<string, string[]> | null = null;
async function dateColumns(q: Q) {
  if (columnsCache) return columnsCache;
  const rows = await q.query<{ t: string; c: string }>(
    `SELECT table_name AS t, column_name AS c FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = ANY($1::text[])
        AND data_type IN ('date','timestamp with time zone','timestamp without time zone')`, [SHIFT_TABLES]);
  const m = new Map<string, string[]>();
  for (const r of rows) m.set(r.t, [...(m.get(r.t) ?? []), r.c]);
  columnsCache = m;
  return m;
}

/** Сдвинуть даты демо-предприятия на n дней вперёд. */
export async function shiftTenantDates(q: Q, tenantId: string, n: number) {
  if (!n) return;
  const cols = await dateColumns(q);
  for (const [table, cs] of cols) {
    const set = cs.map((c) => `"${c}" = "${c}" + make_interval(days => $2::int)`).join(', ');
    await q.query(`UPDATE ${table} SET ${set} WHERE tenant_id=$1`, [tenantId, n]);
  }
  await q.query(`UPDATE track_observations o SET checked_at = checked_at + make_interval(days => $2::int) FROM track_snapshots s WHERE s.id=o.snapshot_id AND s.tenant_id=$1 AND o.checked_at IS NOT NULL`, [tenantId, n]);
}

/** Обновить все демо-предприятия: сдвиг дат к сегодняшнему дню и разовое дозаполнение. Быстро выходит, если делать нечего. */
export async function refreshDemo(db: Db) {
  if (!demoEnabled()) return { skipped: 'не демо-режим' };
  const tenants = await db.query<any>(
    `SELECT id, name, to_char(demo_anchor,'YYYY-MM-DD') AS anchor, demo_version, to_char(created_at AT TIME ZONE timezone,'YYYY-MM-DD') AS created
       FROM tenants WHERE name LIKE '%(демо)%' AND NOT is_training`);
  const out: any[] = [];
  for (const t of tenants) {
    const today = await tenantToday(db, t.id);
    const needEnrich = t.name === 'Терминал Павлодар (демо)' && t.demo_version < DEMO_VERSION;
    if (t.anchor === today && !needEnrich) continue;
    const r = await db.tx(async (q) => {
      await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`demo-refresh:${t.id}`]);
      const cur = await q.one<any>(`SELECT to_char(demo_anchor,'YYYY-MM-DD') AS anchor, demo_version FROM tenants WHERE id=$1 FOR UPDATE`, [t.id]);
      const anchor = cur.anchor ?? t.created;
      const n = Math.max(0, daysBetween(anchor, today));
      await shiftTenantDates(q, t.id, n);
      let enriched = false;
      if (t.name === 'Терминал Павлодар (демо)' && cur.demo_version < DEMO_VERSION) { await enrichTerminal(q, t.id, today); enriched = true; }
      await q.query(`UPDATE tenants SET demo_anchor=$2, demo_version=GREATEST(demo_version, $3) WHERE id=$1`, [t.id, today, enriched ? DEMO_VERSION : cur.demo_version]);
      return { tenant: t.name, shiftedDays: n, enriched };
    });
    out.push(r);
  }
  return { tenants: out };
}

const userId = async (q: Q, email: string) => (await q.one<any>('SELECT id FROM users WHERE lower(email)=$1', [email]))?.id as string | undefined;

/** Разовое дозаполнение «Терминал Павлодар (демо)», чтобы каждый экран показывал работу на данных. */
async function enrichTerminal(q: Q, t: string, today: string) {
  const site = await q.one<any>(`SELECT id FROM sites WHERE tenant_id=$1 AND code='MAIN'`, [t]);
  const south = await q.one<any>(`SELECT id FROM sites WHERE tenant_id=$1 AND code='SOUTH'`, [t]);
  if (!site) return;
  const disp = await userId(q, 'dispatcher@demo.test');
  const mgr = await userId(q, 'manager@demo.test');
  const buh = await userId(q, 'buh@demo.test');
  const op = await userId(q, 'operator@demo.test');

  // ── Бухгалтер в Терминале: без него некому выставлять счета ──
  if (buh && !(await q.one(`SELECT 1 FROM memberships WHERE tenant_id=$1 AND user_id=$2`, [t, buh]))) {
    const m = await q.one<any>(`INSERT INTO memberships (tenant_id, user_id, all_sites) VALUES ($1,$2,true) RETURNING id`, [t, buh]);
    const role = await q.one<any>(`SELECT id FROM roles WHERE tenant_id=$1 AND key='accountant'`, [t]);
    if (role) await q.query('INSERT INTO membership_roles (membership_id, role_id) VALUES ($1,$2)', [m.id, role.id]);
    await q.query(`UPDATE invitations SET revoked_at=now() WHERE tenant_id=$1 AND lower(email)='accountant@demo.test' AND accepted_at IS NULL AND revoked_at IS NULL`, [t]);
  }

  // ── Клиенты: постоянные по грузам (картошка, металл) и залётные ──
  const clientId = async (name: string, bin: string, contact: string, phone: string, regular: boolean, party = 'LEGAL') => {
    const ex = await q.one<any>('SELECT id FROM clients WHERE tenant_id=$1 AND legal_name=$2', [t, name]);
    if (ex) { await q.query('UPDATE clients SET is_regular=$2 WHERE id=$1', [ex.id, regular]); return ex.id as string; }
    return (await q.one<any>(
      `INSERT INTO clients (tenant_id, party_type, legal_name, identifier, identifier_norm, contact_name, contact_phone, is_regular, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [t, party, name, bin, normIdent(bin), contact, phone, regular, mgr ?? null]))!.id as string;
  };
  const agro = await clientId('ТОО «Агро-Экспорт (демо)»', '000000000201', 'Бекзат', '+7 700 000 10 01', true);
  const stroy = await clientId('ТОО «Строймаш (демо)»', '000000000205', 'Арман', '+7 700 000 10 05', false);
  const ivanov = await clientId('ИП Иванов (демо)', '000000000306', 'Иванов И.', '+7 700 000 10 06', false, 'SOLE_PROPRIETOR');
  const potato = await clientId('ТОО «КартофельАгро (демо)»', '000000000207', 'Виктор', '+7 700 000 10 07', true);
  const metal = await clientId('ТОО «МеталлСнаб (демо)»', '000000000208', 'Руслан', '+7 700 000 10 08', true);
  const chem = await clientId('ТОО «ХимПром (демо)»', '000000000209', 'Асель', '+7 700 000 10 09', false);

  // ── Вагоны: на путях ~24, подачи и уборки по дням месяца, в том числе сегодня ──
  const tracks = await q.query<any>(`SELECT id, code FROM resources WHERE site_id=$1 AND type='TRACK' AND is_active ORDER BY sort_order, code`, [site.id]);
  const p1 = tracks.find((x) => x.code === 'П-1')?.id ?? tracks[0]?.id;
  const p2 = tracks.find((x) => x.code === 'П-2')?.id ?? tracks[1]?.id ?? p1;
  const monthStart = `${today.slice(0, 7)}-01`;
  const day = (n: number) => { const d = addDays(today, n); return d < monthStart ? monthStart : d; };
  let seq = 0;
  const wagon = async () => {
    for (;;) {
      const num = demoWagon(`6301${String(100 + seq++).padStart(3, '0')}`);
      const w = await q.one<any>(`INSERT INTO wagons (tenant_id, number) VALUES ($1,$2) ON CONFLICT (tenant_id, number) DO NOTHING RETURNING id, number`, [t, num]);
      if (w) return w as { id: string; number: string };
    }
  };
  const onSite = async (track: string, client: string, supplied: string) => {
    const w = await wagon();
    const v = await q.one<any>(
      `INSERT INTO wagon_visits (tenant_id, site_id, wagon_id, track_id, client_id, status, supplied_on, supplied_precision, created_by) VALUES ($1,$2,$3,$4,$5,'ON_SITE',$6,'DATE_ONLY',$7) RETURNING id`,
      [t, site.id, w.id, track, client, supplied, disp ?? null]);
    await q.query(`INSERT INTO rail_events (tenant_id, visit_id, type, occurred_on, precision, source, to_track_id, created_by) VALUES ($1,$2,'SUPPLIED',$3,'DATE_ONLY','STATION',$4,$5)`, [t, v.id, supplied, track, disp ?? null]);
  };
  const removed = async (track: string, client: string, supplied: string, off: string) => {
    const w = await wagon();
    const v = await q.one<any>(
      `INSERT INTO wagon_visits (tenant_id, site_id, wagon_id, track_id, client_id, status, supplied_on, supplied_precision, removed_on, removed_precision, created_by)
       VALUES ($1,$2,$3,$4,$5,'REMOVED',$6,'DATE_ONLY',$7,'DATE_ONLY',$8) RETURNING id`, [t, site.id, w.id, track, client, supplied, off, disp ?? null]);
    await q.query(`INSERT INTO rail_events (tenant_id, visit_id, type, occurred_on, precision, source, to_track_id, created_by) VALUES ($1,$2,'SUPPLIED',$3,'DATE_ONLY','STATION',$4,$5)`, [t, v.id, supplied, track, disp ?? null]);
    await q.query(`INSERT INTO rail_events (tenant_id, visit_id, type, occurred_on, precision, source, from_track_id, created_by) VALUES ($1,$2,'REMOVED',$3,'DATE_ONLY','STATION',$4,$5)`, [t, v.id, off, track, disp ?? null]);
  };
  // Путь 1 (25 мест): к трём вагонам Агро-Экспорт добавляем 13 → 16
  const plan1: [string, number][] = [[potato, -6], [potato, -4], [potato, -1], [potato, 0], [potato, 0], [metal, -5], [metal, -2], [metal, 0], [chem, -3], [chem, 0], [ivanov, -1], [agro, -2], [agro, 0]];
  for (const [c, d] of plan1) await onSite(p1, c, day(d));
  // Путь 2 (20 мест): к двум вагонам Строймаш добавляем 6 → 8
  const plan2: [string, number][] = [[potato, -3], [potato, -1], [metal, -4], [metal, -1], [chem, -2], [stroy, -1]];
  for (const [c, d] of plan2) await onSite(p2, c, day(d));
  // Убраны в этом месяце: 12 вагонов, из них 4 — сегодня
  const gone: [string, number, number][] = [[potato, -9, -6], [potato, -7, -4], [potato, -4, 0], [potato, -3, 0], [metal, -8, -5], [metal, -5, -2], [metal, -3, 0],
    [agro, -10, -7], [agro, -6, -3], [chem, -5, -1], [ivanov, -4, 0], [stroy, -7, -2]];
  for (const [i, [c, s, r]] of gone.entries()) await removed(i % 2 ? p2 : p1, c, day(s), day(r));

  // Перепись за сегодня: вагоноположение актуализировано диспетчером 30 минут назад
  if (!(await q.one(`SELECT 1 FROM track_snapshots WHERE site_id=$1 AND snapshot_on=$2 AND shift='DAY'`, [site.id, today]))) {
    const sn = await q.one<any>(`INSERT INTO track_snapshots (tenant_id, site_id, snapshot_on, status, applied_at, applied_by, summary, created_by)
      VALUES ($1,$2,$3,'APPLIED', now() - interval '30 minutes', $4, '{"applied":0}', $4) RETURNING id`, [t, site.id, today, disp ?? null]);
    for (const tr of tracks) {
      const nums = (await q.query<any>(`SELECT w.number FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id WHERE v.track_id=$1 AND v.status='ON_SITE' ORDER BY v.supplied_on, w.number`, [tr.id])).map((r) => r.number);
      await q.query(`INSERT INTO track_observations (snapshot_id, track_id, checked, numbers, checked_at, checked_by) VALUES ($1,$2,true,$3, now() - interval '35 minutes', $4)`, [sn.id, tr.id, nums, disp ?? null]);
    }
  }

  // ── Склады: 4 склада на Южной площадке, три заняты ──
  if (south) {
    const places = await q.query<any>(`SELECT id FROM resources WHERE site_id=$1 AND type='PLACE' ORDER BY sort_order, code`, [south.id]);
    for (const [i, p] of places.entries()) {
      if (i < 4) await q.query(`UPDATE resources SET code=$2, name=$3, updated_at=now(), version=version+1 WHERE id=$1`, [p.id, `С-${i + 1}`, `Склад ${i + 1}`]);
      else await q.query(`UPDATE resources SET is_active=false, updated_at=now(), version=version+1 WHERE id=$1`, [p.id]);
    }
    const ts = (n: number, h = 9) => `${addDays(today, n)}T${String(h).padStart(2, '0')}:00:00+05:00`;
    const book = async (place: string | undefined, client: string, from: number, to: number, status: string) => {
      if (!place) return;
      await q.query(
        `INSERT INTO bookings (tenant_id, site_id, resource_id, client_id, start_at, end_at, status, actual_start_at, hold_until, service, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Аренда склада',$10)`,
        [t, south.id, place, client, ts(from), ts(to, 18), status, status === 'IN_USE' ? ts(from) : null, status === 'HOLD' ? ts(from - 1, 18) : null, mgr ?? null]);
    };
    await book(places[0]?.id, agro, -5, 10, 'IN_USE');
    await book(places[1]?.id, ivanov, -2, 5, 'CONFIRMED');
    await book(places[2]?.id, stroy, -10, 20, 'IN_USE');
    await book(places[3]?.id, chem, 3, 7, 'HOLD');
  }

  // ── Деньги: оплачено / долг / просрочка / счёт не выставлен ──
  const le = await q.one<any>(`SELECT id FROM legal_entities WHERE tenant_id=$1 ORDER BY created_at LIMIT 1`, [t]);
  const svc = async (code: string) => (await q.one<any>(`SELECT id FROM fin_services WHERE tenant_id=$1 AND code=$2`, [t, code]))?.id as string | undefined;
  const sSupply = await svc('RAIL_SUPPLY'), sRent = await svc('PLACE_RENT'), sUnload = await svc('SVH_UNLOAD');
  if (!le || !sSupply) return;
  let invNo = (await q.one<any>(`SELECT count(*)::int AS n FROM fin_invoices WHERE tenant_id=$1`, [t])).n;
  let payNo = (await q.one<any>(`SELECT count(*)::int AS n FROM fin_payments WHERE tenant_id=$1`, [t])).n;
  const charge = (client: string, service: string, on: string, tenge: number, status: string, invoiceId: string | null) => {
    const total = BigInt(tenge) * 100n;
    const net = (total * 100n) / 112n;
    return q.query(
      `INSERT INTO fin_charges (tenant_id, service_id, client_id, legal_entity_id, site_id, kind, occurred_on, quantity, rate_minor, net_minor, vat_minor, total_minor, status, invoice_id, approved_by, approved_at, created_by, calc)
       VALUES ($1,$2,$3,$4,$5,'SERVICE',$6,1,$7,$7,$8,$9,$10,$11,$12,now(),$12,'{"demo":true}')`,
      [t, service, client, le.id, site.id, on, net.toString(), (total - net).toString(), total.toString(), status, invoiceId, buh ?? null]);
  };
  const invoice = async (client: string, service: string, issuedAgo: number, dueIn: number, tenge: number, paid: { tenge: number; ago: number }[] = []) => {
    const inv = await q.one<any>(
      `INSERT INTO fin_invoices (tenant_id, legal_entity_id, client_id, external_number, issued_on, due_on, status, total_minor, created_by) VALUES ($1,$2,$3,$4,$5,$6,'ISSUED',$7,$8) RETURNING id`,
      [t, le.id, client, `СФ-${String(++invNo).padStart(4, '0')}`, addDays(today, -issuedAgo), addDays(today, dueIn), (BigInt(tenge) * 100n).toString(), buh ?? null]);
    await charge(client, service, addDays(today, -issuedAgo - 1), tenge, 'INVOICED', inv.id);
    for (const p of paid) {
      const pay = await q.one<any>(
        `INSERT INTO fin_payments (tenant_id, legal_entity_id, client_id, received_on, amount_minor, method, reference, status, confirmed_by, confirmed_at, created_by)
         VALUES ($1,$2,$3,$4,$5,'BANK',$6,'CONFIRMED',$7,now(),$7) RETURNING id`,
        [t, le.id, client, addDays(today, -p.ago), (BigInt(p.tenge) * 100n).toString(), `ПП-${String(++payNo).padStart(5, '0')} (демо)`, buh ?? null]);
      await q.query(`INSERT INTO fin_allocations (tenant_id, payment_id, invoice_id, amount_minor, created_by) VALUES ($1,$2,$3,$4,$5)`, [t, pay.id, inv.id, (BigInt(p.tenge) * 100n).toString(), buh ?? null]);
    }
  };
  await invoice(agro, sSupply, 25, -10, 1_840_000, [{ tenge: 1_840_000, ago: 12 }]);              // оплачено
  await invoice(agro, sRent ?? sSupply, 3, 12, 620_000, [{ tenge: 620_000, ago: 1 }]);              // оплачено вчера
  await invoice(potato, sSupply, 18, -3, 2_150_000, [{ tenge: 2_150_000, ago: 4 }]);               // оплачено
  await invoice(stroy, sRent ?? sSupply, 4, 11, 950_000);                                           // долг, срок не вышел
  await invoice(metal, sSupply, 9, 6, 1_200_000, [{ tenge: 700_000, ago: 2 }]);                     // частично оплачено — долг
  await invoice(ivanov, sUnload ?? sSupply, 30, -15, 280_000, [{ tenge: 80_000, ago: 14 }]);        // просрочка
  await charge(chem, sSupply, addDays(today, -2), 360_000, 'APPROVED', null);                       // счёт не выставлен
  // Сверка за прошлый месяц с Агро-Экспорт — согласована клиентом
  const prevFrom = `${addDays(monthStart, -1).slice(0, 7)}-01`;
  await q.query(
    `INSERT INTO fin_reconciliations (tenant_id, number, legal_entity_id, client_id, kind, period_from, period_to, status, total_minor, response_note, dedupe_key, created_by)
     VALUES ($1,'СВ-ДЕМО-1',$2,$3,'PERIODIC',$4,$5,'AGREED',184000000,'Согласовано клиентом в кабинете (демо)',$6,$7) ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`,
    [t, le.id, agro, prevFrom, addDays(monthStart, -1), `demo:${agro}:${prevFrom}`, buh ?? null]);

  // ── СВХ: свежая машина 40 минут назад — таймер 2 часа идёт по-настоящему ──
  const zone = await q.one<any>(`SELECT id FROM resources WHERE site_id=$1 AND type='CUSTOMS_ZONE' ORDER BY sort_order LIMIT 1`, [site.id]);
  const gate = await q.one<any>(`SELECT id FROM resources WHERE site_id=$1 AND type='GATE' ORDER BY sort_order LIMIT 1`, [site.id]);
  const an = (await q.one<any>('SELECT count(*)::int AS n FROM svh_arrivals WHERE tenant_id=$1', [t])).n + 1;
  if (zone) {
    await q.query(
      `INSERT INTO svh_arrivals (tenant_id, site_id, number, kind, truck_number, trailer_number, driver_name, arrived_at, placement, zone_resource_id, gate_resource_id, zone_entered_at, zone_confirmed_by, seal_number, created_by)
       VALUES ($1,$2,$3,'TRUCK','777KZA14','14KZ77','Водитель (демо)', now() - interval '40 minutes','IN_CUSTOMS_ZONE',$4,$5, now() - interval '30 minutes',$6,$7,$6)`,
      [t, site.id, `Т-${String(an).padStart(5, '0')}`, zone.id, gate?.id ?? null, op ?? null, `ПЛ-${an}0${an}`]);
  }
}
