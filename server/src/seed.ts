/**
 * Демо-данные: синтетические, не копии реальных документов и компаний.
 * Три предприятия из ТЗ: «только тупик», «только СВХ», «комбинированный объект».
 *
 * Тестовые учётки (только для dev/staging):
 *   пароль у всех: Demo-pass-2026
 *   admin@platform.test      — администратор платформы (MFA настраивается при первом входе)
 *   owner.rail@demo.test     — владелец «Тупик Северный» (MFA при первом входе)
 *   owner.svh@demo.test      — владелец «СВХ Восток» (MFA при первом входе)
 *   owner.combo@demo.test    — владелец «Терминал Павлодар» (MFA при первом входе)
 *   director@demo.test       — руководитель «Терминал Павлодар» (без MFA: нет полномочий высокого риска)
 *   operator@demo.test       — оператор СВХ в двух предприятиях (проверка выбора рабочего пространства)
 *   dispatcher@demo.test     — диспетчер тупика в «Тупик Северный» и «Терминал Павлодар» (основная база)
 *   manager@demo.test        — менеджер клиентов
 *   svh.lead@demo.test       — оператор + старший смены СВХ (MFA при первом входе: подтверждения инспектора, выдача)
 *   buh@demo.test            — бухгалтер «СВХ Восток» (MFA: подтверждение оплаты перед выдачей)
 *   client@demo.test         — кабинет клиента /portal: «Агро-Экспорт» у «Терминал Павлодар» (руководитель клиента)
 *   client2@demo.test        — кабинет клиента: «Строймаш» у «Терминал Павлодар» (логист; проверка изоляции QA-35)
 */
import path from 'node:path';
import { ensureFinanceDefaults, collectServices } from './finance.ts';
import type { Db, Q } from './db.ts';
import { hashPassword, setAppSecret, normIdent } from './lib.ts';
import { createTenant, roleIdByKey, createInvitation, audit } from './services.ts';
import { wagonNumberIssue } from './routes/rail.ts';
import { config } from './config.ts';

/** Пароль демо-учёток. В production задаётся SEED_DEMO_PASSWORD — пароль из репозитория там не используется. */
export const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD ?? 'Demo-pass-2026';

async function user(q: Q, email: string, name: string, hash: string, admin = false) {
  return (await q.one<{ id: string }>(
    `INSERT INTO users (email, name, password_hash, email_verified_at, is_platform_admin) VALUES ($1,$2,$3, now(), $4) RETURNING id`,
    [email, name, hash, admin],
  ))!.id;
}
async function member(q: Q, tenantId: string, userId: string, roleKeys: string[], siteIds?: string[]) {
  const m = (await q.one<{ id: string }>('INSERT INTO memberships (tenant_id, user_id, all_sites) VALUES ($1,$2,$3) RETURNING id', [tenantId, userId, !siteIds]))!.id;
  for (const k of roleKeys) await q.query('INSERT INTO membership_roles (membership_id, role_id) VALUES ($1,$2)', [m, await roleIdByKey(q, tenantId, k)]);
  for (const s of siteIds ?? []) await q.query('INSERT INTO membership_sites (membership_id, site_id) VALUES ($1,$2)', [m, s]);
  return m;
}
async function site(q: Q, tenantId: string, name: string, code: string, address: string, modules: string[]) {
  return (await q.one<{ id: string }>('INSERT INTO sites (tenant_id, name, code, address, modules) VALUES ($1,$2,$3,$4,$5) RETURNING id', [tenantId, name, code, address, modules]))!.id;
}
async function res(q: Q, tenantId: string, siteId: string, type: string, code: string, name: string, unit: string | null, value: number | null, sort: number, note?: string) {
  await q.query(
    `INSERT INTO resources (tenant_id, site_id, type, code, name, capacity_unit, capacity_value, sort_order, constraints_note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [tenantId, siteId, type, code, name, unit, value, sort, note ?? null],
  );
}
async function legal(q: Q, tenantId: string, name: string, bin: string, address: string) {
  await q.query('INSERT INTO legal_entities (tenant_id, name, identifier, identifier_norm, address) VALUES ($1,$2,$3,$4,$5)', [tenantId, name, bin, normIdent(bin), address]);
}
async function client(q: Q, tenantId: string, name: string, bin: string | null, contact: string, phone: string, country = 'KZ', party = 'LEGAL') {
  return (await q.one<{ id: string }>(
    `INSERT INTO clients (tenant_id, party_type, country, legal_name, identifier, identifier_norm, contact_name, contact_phone) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [tenantId, party, country, name, bin, normIdent(bin), contact, phone],
  ))!.id;
}


/** Синтетический номер вагона с правильной контрольной цифрой. */
export function demoWagon(prefix7: string) {
  for (let d = 0; d <= 9; d++) if (!wagonNumberIssue(prefix7 + d)) return prefix7 + d;
  throw new Error('no check digit');
}
const todayAlmaty = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date());
const shift = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

async function agreement(q: Q, t: string, site: string, client: string, number: string, from: string, to: string, stay: number | null, station: string) {
  return (await q.one<any>(
    `INSERT INTO rail_agreements (tenant_id, site_id, client_id, number, station, valid_from, valid_to, stay_limit_days, status, signed_provider_on, signed_client_on, signed_station_on, handed_to_dispatcher_on)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ACTIVE',$6,$6,$6,$6) RETURNING id`, [t, site, client, number, station, from, to, stay]))!.id as string;
}
async function visit(q: Q, t: string, site: string, number: string, track: string | null, client: string | null, agreementId: string | null, status: string, on: string, by: string, incident?: string) {
  const w = await q.one<any>(`INSERT INTO wagons (tenant_id, number) VALUES ($1,$2) ON CONFLICT (tenant_id, number) DO UPDATE SET number=EXCLUDED.number RETURNING id`, [t, number]);
  const v = await q.one<any>(
    `INSERT INTO wagon_visits (tenant_id, site_id, wagon_id, track_id, client_id, agreement_id, status, planned_supply_on, supplied_on, supplied_precision, incident, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [t, site, w.id, track, client, agreementId, status, status === 'EXPECTED' ? on : null, status === 'ON_SITE' ? on : null, status === 'ON_SITE' ? 'DATE_ONLY' : null, incident ?? null, by]);
  if (status === 'ON_SITE') await q.query(`INSERT INTO rail_events (tenant_id, visit_id, type, occurred_on, precision, source, to_track_id, created_by) VALUES ($1,$2,'SUPPLIED',$3,'DATE_ONLY','STATION',$4,$5)`, [t, v.id, on, track, by]);
  return v.id as string;
}
const trackIds = async (q: Q, site: string) => (await q.query<any>(`SELECT id FROM resources WHERE site_id=$1 AND type='TRACK' ORDER BY sort_order`, [site])).map((r) => r.id as string);

/** Демо-данные этапа B: соглашения, вагоны на путях, заявки, перепись, взвешивание, брони. */
async function seedRail(q: Q, t: string, site: string, by: string, station: string, clients: [string, string], prefix: string) {
  const today = todayAlmaty();
  const year = today.slice(0, 4);
  await q.query('UPDATE sites SET station=$2 WHERE id=$1', [site, station]);
  const tr = await trackIds(q, site);
  const a1 = await agreement(q, t, site, clients[0], `ТС-${year}/01`, `${year}-01-01`, `${year}-12-31`, 5, station);
  await agreement(q, t, site, clients[1], `ТС-${Number(year) - 1}/07`, `${Number(year) - 1}-01-01`, `${Number(year) - 1}-12-31`, 3, station); // истёкшее
  const n = (i: number) => demoWagon(`${prefix}${String(i).padStart(3, '0')}`);
  await visit(q, t, site, n(1), tr[0], clients[0], a1, 'ON_SITE', shift(today, -7), by);
  await visit(q, t, site, n(2), tr[0], clients[0], a1, 'ON_SITE', shift(today, -2), by);
  await visit(q, t, site, n(3), tr[0], clients[0], a1, 'ON_SITE', shift(today, -1), by);
  await visit(q, t, site, n(4), tr[1], clients[1], null, 'ON_SITE', shift(today, -3), by, 'Нет действующего трёхстороннего соглашения');
  const v5 = await visit(q, t, site, n(5), tr[1], clients[1], null, 'ON_SITE', shift(today, -3), by, 'Нет действующего трёхстороннего соглашения');
  await visit(q, t, site, n(6), null, clients[0], null, 'EXPECTED', shift(today, 1), by);
  // История за две недели: поданные и убранные вагоны — чтобы график занятости путей был не пустым
  for (let i = 0; i < 10; i++) {
    const on = shift(today, -(14 - i));
    const off = shift(on, 2 + (i % 4));
    if (off >= today) continue;
    const w = await q.one<any>(`INSERT INTO wagons (tenant_id, number) VALUES ($1,$2) ON CONFLICT (tenant_id, number) DO UPDATE SET number=EXCLUDED.number RETURNING id`, [t, n(20 + i)]);
    await q.query(
      `INSERT INTO wagon_visits (tenant_id, site_id, wagon_id, track_id, client_id, agreement_id, status, supplied_on, supplied_precision, removed_on, removed_precision, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,'REMOVED',$7,'DATE_ONLY',$8,'DATE_ONLY',$9)`,
      [t, site, w.id, tr[i % tr.length], clients[i % 2], i % 2 === 0 ? a1 : null, on, off, by]);
  }
  await q.query(
    `INSERT INTO rail_requests (tenant_id, site_id, number, type, client_id, agreement_id, station, expected_count, wagon_numbers, desired_on, agreed_on, source, station_confirmation, status, created_by)
     VALUES ($1,$2,'З-00001','SUPPLY',$3,$4,$5,1,$6,$7,$7,'CLIENT','Приёмосдатчик станции, по телефону','COORDINATED',$8)`,
    [t, site, clients[0], a1, station, [n(6)], shift(today, 1), by]);
  await q.query(
    `INSERT INTO rail_requests (tenant_id, site_id, number, type, client_id, station, expected_count, wagon_numbers, desired_on, source, status, created_by)
     VALUES ($1,$2,'З-00002','REMOVAL',$3,$4,2,$5,$6,'CLIENT','RECEIVED',$7)`,
    [t, site, clients[1], station, [n(4), n(5)], today, by]);
  // Вчерашняя перепись: все пути проверены и применены
  const sn = await q.one<any>(`INSERT INTO track_snapshots (tenant_id, site_id, snapshot_on, status, applied_at, applied_by, summary, created_by) VALUES ($1,$2,$3,'APPLIED', now() - interval '1 day', $4, '{"applied":0}', $4) RETURNING id`,
    [t, site, shift(today, -1), by]);
  for (const [i, id] of tr.entries()) {
    const nums = i === 0 ? [n(1), n(2), n(3)] : i === 1 ? [n(4), n(5)] : [];
    await q.query('INSERT INTO track_observations (snapshot_id, track_id, checked, numbers, checked_at, checked_by) VALUES ($1,$2,true,$3, now() - interval \'1 day\', $4)', [sn.id, id, nums, by]);
  }
  await q.query(`INSERT INTO rail_weighings (tenant_id, visit_id, weighed_on, kind, gross, tare, net, allowed, act_number, performer, created_by)
                 VALUES ($1,$2,$3,'ARRIVAL',89.4,24.1,65.3,69,'АВ-117','Весовщик (демо)',$4)`, [t, v5, shift(today, -3), by]);
}

/** Демо-данные этапа C: прибытия, партии в разных состояниях оформления, хранения и выпуска. */
async function seedSvh(q: Q, t: string, site: string, by: { operator: string; lead: string }, clients: string[]) {
  const res = async (type: string) => (await q.one<any>(`SELECT id FROM resources WHERE site_id=$1 AND type=$2 ORDER BY sort_order LIMIT 1`, [site, type]))?.id as string;
  const zone = await res('CUSTOMS_ZONE');
  const wh = (await res('COVERED_WAREHOUSE')) ?? zone;
  const gate = await res('GATE');
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  let an = (await q.one<any>('SELECT count(*)::int AS n FROM svh_arrivals WHERE tenant_id=$1', [t])).n;
  let kn = (await q.one<any>('SELECT count(*)::int AS n FROM svh_consignments WHERE tenant_id=$1', [t])).n;
  const arrival = async (truck: string, arrivedMin: number, zoneMin: number | null, opts: { left?: boolean; reseal?: boolean; registered?: boolean } = {}) =>
    (await q.one<any>(
      `INSERT INTO svh_arrivals (tenant_id, site_id, number, kind, truck_number, trailer_number, driver_name, arrived_at, placement, zone_resource_id, gate_resource_id, zone_entered_at, zone_confirmed_by,
                                 registration_confirmed_at, seal_number, reseal_required, left_at, created_by)
       VALUES ($1,$2,$3,'TRUCK',$4,$5,'Водитель (демо)',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$11) RETURNING id`,
      [t, site, `Т-${String(++an).padStart(5, '0')}`, truck, `${truck.slice(3, 6)}77`, ago(arrivedMin), opts.left ? 'LEFT_SITE' : zoneMin != null ? 'IN_CUSTOMS_ZONE' : 'ON_SITE_OUTSIDE_CUSTOMS_ZONE',
        zoneMin != null ? zone : null, opts.left ? null : gate, zoneMin != null ? ago(zoneMin) : null, by.operator, opts.registered ? ago(Math.max(0, (zoneMin ?? 0) - 40)) : null, `ПЛ-${an}0${an}`, !!opts.reseal, opts.left ? ago(arrivedMin - 120) : null]))!.id as string;
  const consignment = async (arrivalId: string, client: string, kind: string, goods: string, w: number, p: number, extra: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = {
      tenant_id: t, site_id: site, arrival_id: arrivalId, number: `П-${String(++kn).padStart(5, '0')}`, kind, client_id: client, goods, hs_codes: ['8471300000'],
      declared_weight_kg: w, packages: p, placement: kind === 'ONWARD_TRANSIT' ? 'ONWARD_TRANSIT' : 'IN_TRANSPORT', created_by: by.operator, ...extra,
    };
    const cols = Object.keys(row);
    const vals = Object.values(row);
    return (await q.one<any>(`INSERT INTO svh_consignments (${cols.join(',')}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(',')}) RETURNING id`, vals))!.id as string;
  };
  const confirm = (k: string, type: string, status = 'CONFIRMED') => q.query(
    `INSERT INTO svh_customs_confirmations (tenant_id, consignment_id, type, status, inspector, evidence, decided_at, recorded_by) VALUES ($1,$2,$3,$4,'Инспектор ДГД (демо)','Звонок инспектора, подтверждено устно и в мессенджере', now(), $5)`,
    [t, k, type, status, by.lead]);
  const check = (k: string, item: string) => q.query('INSERT INTO svh_checks (tenant_id, consignment_id, item, done_by) VALUES ($1,$2,$3,$4)', [t, k, item, by.operator]);

  // 1. Машина в зоне 35 минут: две партии разных клиентов, одна едет дальше транзитом
  const a1 = await arrival('123ABC02', 50, 35, { reseal: true });
  const k1 = await consignment(a1, clients[0], 'FOR_SVH', 'Ноутбуки и комплектующие (демо)', 4200, 120, { transit_status: 'OPEN' });
  await check(k1, 'SCAN_BEFORE_PRINT');
  await consignment(a1, clients[1], 'ONWARD_TRANSIT', 'Оборудование, следует в Астану (демо)', 3100, 40);
  // 2. Машина в зоне 3 часа без регистрации: таймер просрочен, сейф-пакет закрыт
  const a2 = await arrival('456KZX02', 200, 185);
  await consignment(a2, clients[0], 'FOR_SVH', 'Бытовая техника (демо)', 8000, 64, { clearance_status: 'WAITING_DOCUMENTS', missing_documents: ['Инвойс', 'Упаковочный лист'], safe_package: 'SEALED' });
  // 3. Вчерашняя машина уехала пустой: груз на складе, выпуск подтверждён, ждёт оплаты
  const a3 = await arrival('789PVL14', 1500, 1490, { left: true, registered: true });
  const k3 = await consignment(a3, clients[0], 'FOR_SVH', 'Строительные материалы (демо)', 12000, 24, {
    clearance_status: 'KEDEN_RECORDED', short_decl_number: '50101/151226/0000101', short_decl_date: new Date().toISOString().slice(0, 10), keden_recorded_at: ago(1450), keden_source: 'Оператор, Кеден',
    transit_status: 'CLOSED_CONFIRMED', transit_closed_at: ago(1440), placement: 'STORED', storage_resource_id: wh, actual_weight_kg: 12000, actual_packages: 24, stored_weight_kg: 12000, stored_packages: 24, stored_at: ago(1400), stored_area_m2: 96,
    dt_check: 'MATCHED', keden_release_mark_at: ago(60), recipient_check: 'NOT_REQUIRED' });
  for (const it of ['SCAN_BEFORE_PRINT', 'REQUISITES_VERIFIED', 'COPIES_PREPARED', 'PRINT_MARKS']) await check(k3, it);
  await confirm(k3, 'UNLOAD');
  await confirm(k3, 'RELEASE');
  await q.query(`INSERT INTO svh_movements (tenant_id, consignment_id, kind, to_resource_id, weight_kg, packages, created_by) VALUES ($1,$2,'IN',$3,12000,24,$4)`, [t, k3, wh, by.operator]);
  // 4. Партия на складе с расхождением ДТ — выдача заблокирована
  const a4 = await arrival('321AAA02', 3000, 2990, { left: true, registered: true });
  const k4 = await consignment(a4, clients[1] ?? clients[0], 'FOR_SVH', 'Запчасти (демо)', 2500, 50, {
    clearance_status: 'KEDEN_RECORDED', short_decl_number: '50101/141226/0000077', transit_status: 'CLOSED_CONFIRMED', placement: 'STORED', storage_resource_id: wh,
    actual_weight_kg: 2500, actual_packages: 50, stored_weight_kg: 2500, stored_packages: 50, stored_at: ago(2900), stored_area_m2: 60, dt_check: 'MISMATCH' });
  await confirm(k4, 'UNLOAD');
  await q.query(`INSERT INTO svh_incidents (tenant_id, site_id, consignment_id, arrival_id, kind, description, created_by) VALUES ($1,$2,$3,$4,'DT_MISMATCH','ДТ: 48 мест, по партии 50 мест — запрошено уточнение у брокера',$5)`, [t, site, k4, a4, by.operator]);
}

export async function seed(db: Db) {
  const hash = await hashPassword(DEMO_PASSWORD);
  await db.tx(async (q) => {
    const admin = await user(q, 'admin@platform.test', 'Администратор платформы', hash, true);
    const ownerRail = await user(q, 'owner.rail@demo.test', 'Ерлан Сагинтаев', hash);
    const ownerSvh = await user(q, 'owner.svh@demo.test', 'Мария Ковалёва', hash);
    const ownerCombo = await user(q, 'owner.combo@demo.test', 'Нурлан Абенов', hash);
    const director = await user(q, 'director@demo.test', 'Алия Жумабекова', hash);
    const operator = await user(q, 'operator@demo.test', 'Денис Ким', hash);
    const dispatcher = await user(q, 'dispatcher@demo.test', 'Сергей Литвинов', hash);
    const manager = await user(q, 'manager@demo.test', 'Айгерим Оспанова', hash);
    const lead = await user(q, 'svh.lead@demo.test', 'Олжас Сейткали', hash);
    const buh = await user(q, 'buh@demo.test', 'Гульнара Ахметова', hash);

    // 1. Только тупик
    const t1 = await createTenant(q, { name: 'Тупик Северный (демо)', city: 'Павлодар', email: 'office@rail.demo.test', phone: '+7 700 000 00 01' });
    await legal(q, t1, 'ТОО «Северный путь (демо)»', '000000000101', 'Павлодар, Северная промзона, 1');
    const s1 = await site(q, t1, 'Тупик №1', 'NORTH-1', 'Павлодар, Северная промзона', ['RAIL']);
    for (let i = 1; i <= 4; i++) await res(q, t1, s1, 'TRACK', `П-${i}`, `Путь ${i}`, 'вагон', [6, 8, 8, 5][i - 1], i, 'Условная ёмкость; полезную длину уточнить у ответственного');
    await res(q, t1, s1, 'OPEN_YARD', 'ПЛ-1', 'Площадка выгрузки', 'м²', 1200, 10);
    await member(q, t1, ownerRail, ['owner']);
    await member(q, t1, dispatcher, ['rail_dispatcher']);
    await q.query('UPDATE tenants SET onboarding_step=5, onboarding_completed_at=now() WHERE id=$1', [t1]);
    const t1c1 = await client(q, t1, 'ТОО «Агро-Экспорт (демо)»', '000000000201', 'Бекзат', '+7 700 000 10 01');
    const t1c2 = await client(q, t1, 'ТОО «УгольТранс (демо)»', '000000000202', 'Ольга', '+7 700 000 10 02');
    await seedRail(q, t1, s1, dispatcher, 'Павлодар-Северный (демо)', [t1c1, t1c2], '5100');

    // 2. Только СВХ
    const t2 = await createTenant(q, { name: 'СВХ Восток (демо)', city: 'Павлодар', email: 'office@svh.demo.test', phone: '+7 700 000 00 02' });
    await legal(q, t2, 'ТОО «Восток СВХ (демо)»', '000000000102', 'Павлодар, Восточная промзона, 7');
    const s2 = await site(q, t2, 'СВХ Восток', 'EAST', 'Павлодар, Восточная промзона', ['SVH']);
    await res(q, t2, s2, 'CUSTOMS_ZONE', 'СС-1', 'Зона таможенного хранения («синяя сетка»)', 'машиномест', 12, 1);
    await res(q, t2, s2, 'COVERED_WAREHOUSE', 'СК-1', 'Крытый склад', 'м²', 900, 2);
    for (let i = 1; i <= 3; i++) await res(q, t2, s2, 'GATE', `В-${i}`, `Ворота №${i}`, null, null, 10 + i);
    await member(q, t2, ownerSvh, ['owner']);
    await member(q, t2, operator, ['svh_operator']);
    await q.query('UPDATE tenants SET onboarding_step=5, onboarding_completed_at=now() WHERE id=$1', [t2]);
    const t2c1 = await client(q, t2, 'ТОО «ТехИмпорт (демо)»', '000000000203', 'Ринат', '+7 700 000 10 03');
    const t2c2 = await client(q, t2, 'ООО «Сибирские поставки (демо)»', '0000000000', 'Павел', '+7 900 000 10 04', 'RU');
    await member(q, t2, lead, ['svh_operator', 'svh_supervisor']);
    await member(q, t2, buh, ['accountant']);
    await seedSvh(q, t2, s2, { operator, lead }, [t2c1, t2c2]);

    // 3. Комбинированный объект
    const t3 = await createTenant(q, { name: 'Терминал Павлодар (демо)', city: 'Павлодар', email: 'office@terminal.demo.test', phone: '+7 700 000 00 03' });
    await legal(q, t3, 'ТОО «Терминал (демо)»', '000000000103', 'Павлодар, промзона, 12');
    await legal(q, t3, 'ИП «Логистика (демо)»', '000000000104', 'Павлодар, ул. Примерная, 5');
    const s3 = await site(q, t3, 'Терминал — основная база', 'MAIN', 'Павлодар, промзона', ['SVH', 'RAIL', 'PLACES']);
    const s3b = await site(q, t3, 'Площадка Южная', 'SOUTH', 'Павлодар, Южная промзона', ['PLACES']);
    for (let i = 1; i <= 3; i++) await res(q, t3, s3, 'TRACK', `П-${i}`, `Путь ${i}`, 'вагон', [7, 7, 4][i - 1], i);
    await res(q, t3, s3, 'CUSTOMS_ZONE', 'СС-1', 'Зона таможенного хранения («синяя сетка»)', 'машиномест', 10, 10);
    await res(q, t3, s3, 'COVERED_WAREHOUSE', 'СК-1', 'Крытый склад', 'м²', 1500, 11);
    await res(q, t3, s3, 'OPEN_YARD', 'ОП-1', 'Открытая площадка', 'м²', 3000, 12);
    for (let i = 1; i <= 5; i++) await res(q, t3, s3, 'GATE', `В-${i}`, `Ворота №${i}`, null, null, 20 + i, i === 1 ? 'Пилот: выгрузка' : i >= 4 ? 'Пилот: несколько машин одной фирмы' : undefined);
    for (let i = 1; i <= 6; i++) await res(q, t3, s3b, 'PLACE', `М-${i}`, `Место ${i}`, 'м²', 200, i);
    await member(q, t3, ownerCombo, ['owner']);
    await member(q, t3, director, ['manager']);
    await member(q, t3, operator, ['svh_operator'], [s3]);
    await member(q, t3, manager, ['client_manager']);
    await member(q, t3, dispatcher, ['rail_dispatcher'], [s3]);
    await member(q, t3, lead, ['svh_operator', 'svh_supervisor'], [s3]);
    await q.query('UPDATE tenants SET onboarding_step=5, onboarding_completed_at=now() WHERE id=$1', [t3]);
    const c1 = await client(q, t3, 'ТОО «Агро-Экспорт (демо)»', '000000000201', 'Бекзат', '+7 700 000 10 01');
    const c2 = await client(q, t3, 'ТОО «Строймаш (демо)»', '000000000205', 'Арман', '+7 700 000 10 05');
    await client(q, t3, 'ИП Иванов (демо)', '000000000306', 'Иванов И.', '+7 700 000 10 06', 'KZ', 'SOLE_PROPRIETOR');
    const b1 = (await q.one<any>(`INSERT INTO brokers (tenant_id, name, organization, phone, zone) VALUES ($1,'Бауыржан Т.','ТОО «Брокер-Сервис (демо)»','+7 700 000 20 01','Павлодар') RETURNING id`, [t3])).id;
    await q.query(`INSERT INTO brokers (tenant_id, name, organization, phone, zone) VALUES ($1,'Екатерина Л.','ИП «Декларант (демо)»','+7 700 000 20 02','Павлодар')`, [t3]);
    await q.query('INSERT INTO client_brokers (client_id, broker_id) VALUES ($1,$2)', [c1, b1]);
    await seedRail(q, t3, s3, dispatcher, 'Павлодар-Сортировочная (демо)', [c1, c2], '6200');
    await seedSvh(q, t3, s3, { operator, lead }, [c1, c2]);
    // Брони мест на Южной площадке: подтверждённая, предварительный резерв, запрос
    const places = (await q.query<any>(`SELECT id FROM resources WHERE site_id=$1 AND type='PLACE' ORDER BY sort_order`, [s3b])).map((r) => r.id);
    const day = (n: number, h = 9) => `${shift(todayAlmaty(), n)}T${String(h).padStart(2, '0')}:00:00+05:00`;
    await q.query(`INSERT INTO bookings (tenant_id, site_id, resource_id, client_id, start_at, end_at, status, service, created_by) VALUES ($1,$2,$3,$4,$5,$6,'CONFIRMED','Аренда места',$7)`, [t3, s3b, places[0], c1, day(-1), day(3, 18), manager]);
    await q.query(`INSERT INTO bookings (tenant_id, site_id, resource_id, client_id, start_at, end_at, status, hold_until, service, created_by) VALUES ($1,$2,$3,$4,$5,$6,'HOLD',$7,'Аренда места',$8)`, [t3, s3b, places[1], c2, day(1), day(5, 18), day(1, 12), manager]);
    await q.query(`INSERT INTO bookings (tenant_id, site_id, resource_id, client_id, start_at, end_at, status, service, created_by) VALUES ($1,$2,$3,$4,$5,$6,'REQUESTED','Аренда места',$7)`, [t3, s3b, places[0], c2, day(2), day(4, 18), manager]);
    await createInvitation(q, { tenantId: t3, email: 'accountant@demo.test', name: 'Гульнара (бухгалтер)', roleIds: [await roleIdByKey(q, t3, 'accountant')], allSites: true, siteIds: [], invitedBy: ownerCombo });
    for (const [t, u] of [[t1, ownerRail], [t2, ownerSvh], [t3, ownerCombo]]) await audit(q, { tenantId: t, actor: u, action: 'tenant.seeded', reason: 'Демо-данные' });

    // Заявка на подключение — чтобы показать путь «заявка → одобрение → приглашение владельцу → мастер настройки»
    await q.query(
      `INSERT INTO connect_requests (company_name, party_type, identifier, city, contact_name, email, phone, modules, comment, consent_at)
       VALUES ('ТОО «Новый терминал (демо)»','LEGAL','000000000999','Экибастуз','Тимур','new.owner@demo.test','+7 700 000 30 01', ARRAY['RAIL']::text[], 'Хотим вести только тупик', now())`,
    );
    void admin;
  });
  // Финансы: справочник, демо-прайс, демо-договор и услуги из фактов за 30 дней
  await ensureFinanceDefaults(db, { demo: true });
  for (const t of await db.query<{ id: string }>('SELECT id FROM tenants')) {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date());
    const from = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    await db.tx((q) => collectServices(q, t.id, from, today, null));
  }
}

/**
 * Учебное предприятие: копия комбинированного демо-объекта для тренировки сотрудника.
 * Один на пользователя, помечено is_training; данные синтетические. Роли — владелец + выбранные рабочие.
 */
export async function createTrainingTenant(q: Q, userId: string, userName: string, roleKeys: string[]) {
  const t = await createTenant(q, { name: `Учебный объект (${userName.split(' ')[0]})`, city: 'Павлодар' });
  await q.query('UPDATE tenants SET is_training=true, training_owner_id=$2, onboarding_step=5, onboarding_completed_at=now() WHERE id=$1', [t, userId]);
  await legal(q, t, 'ТОО «Учебный терминал»', '000000000900', 'Павлодар, учебная площадка');
  const s = await site(q, t, 'Учебная база', 'TRAIN', 'Павлодар', ['SVH', 'RAIL', 'PLACES']);
  for (let i = 1; i <= 3; i++) await res(q, t, s, 'TRACK', `П-${i}`, `Путь ${i}`, 'вагон', [7, 7, 4][i - 1], i);
  await res(q, t, s, 'CUSTOMS_ZONE', 'СС-1', 'Зона таможенного хранения', 'машиномест', 10, 10);
  await res(q, t, s, 'COVERED_WAREHOUSE', 'СК-1', 'Крытый склад', 'м²', 1500, 11);
  await res(q, t, s, 'OPEN_YARD', 'ОП-1', 'Открытая площадка', 'м²', 3000, 12);
  for (let i = 1; i <= 3; i++) await res(q, t, s, 'GATE', `В-${i}`, `Ворота №${i}`, null, null, 20 + i);
  for (let i = 1; i <= 4; i++) await res(q, t, s, 'PLACE', `М-${i}`, `Место ${i}`, 'м²', 200, 30 + i);
  await member(q, t, userId, ['owner', ...roleKeys.filter((k) => k !== 'owner')]);
  const c1 = await client(q, t, 'ТОО «Учебный клиент 1»', '000000000901', 'Иван', '+7 700 000 90 01');
  const c2 = await client(q, t, 'ТОО «Учебный клиент 2»', '000000000902', 'Асель', '+7 700 000 90 02');
  await seedRail(q, t, s, userId, 'Учебная станция', [c1, c2], '7300');
  await seedSvh(q, t, s, { operator: userId, lead: userId }, [c1, c2]);
  await audit(q, { tenantId: t, actor: userId, action: 'tenant.training_created', reason: 'Учебное предприятие' });
  return t;
}

/**
 * Демо кабинета клиента (этап F). Идемпотентно и только для предприятий «(демо)»: на проде база уже заполнена,
 * поэтому учётки клиентов создаются отдельно от seed() при первом запуске новой версии.
 */
export async function ensurePortalDemo(db: Db) {
  if (config.isProd && !(process.env.SEED_DEMO === '1' && process.env.SEED_DEMO_PASSWORD && process.env.SEED_DEMO_PASSWORD.length >= 12)) return;
  const t = await db.one<any>(`SELECT id FROM tenants WHERE name='Терминал Павлодар (демо)'`);
  if (!t) return;
  if (await db.one(`SELECT 1 FROM users WHERE lower(email)='client@demo.test'`)) return;
  const hash = await hashPassword(DEMO_PASSWORD);
  await db.tx(async (q) => {
    await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['portal-demo']);
    if (await q.one(`SELECT 1 FROM users WHERE lower(email)='client@demo.test'`)) return;
    const c1 = await q.one<any>(`SELECT id FROM clients WHERE tenant_id=$1 AND legal_name LIKE '%Агро-Экспорт%'`, [t.id]);
    const c2 = await q.one<any>(`SELECT id FROM clients WHERE tenant_id=$1 AND legal_name LIKE '%Строймаш%'`, [t.id]);
    if (!c1 || !c2) return;
    const u1 = await user(q, 'client@demo.test', 'Бекзат Омаров (Агро-Экспорт)', hash);
    const u2 = await user(q, 'client2@demo.test', 'Арман Сейтов (Строймаш)', hash);
    await q.query(`INSERT INTO client_members (tenant_id, client_id, user_id, perms) VALUES ($1,$2,$3,$4)`,
      [t.id, c1.id, u1, ['portal.cargo', 'portal.requests', 'portal.documents', 'portal.finance', 'portal.team']]);
    await q.query(`INSERT INTO client_members (tenant_id, client_id, user_id, perms) VALUES ($1,$2,$3,$4)`,
      [t.id, c2.id, u2, ['portal.cargo', 'portal.requests', 'portal.documents']]);
    const site = await q.one<any>(`SELECT id FROM sites WHERE tenant_id=$1 AND 'PLACES' = ANY(modules) ORDER BY code DESC LIMIT 1`, [t.id]);
    const author = u1;
    const today = todayAlmaty();
    await q.query(
      `INSERT INTO portal_requests (tenant_id, client_id, site_id, number, kind, details, desired_from, desired_to, comment, created_by)
       VALUES ($1,$2,$3,'К-00001','BOOKING',$4,$5,$6,'Под зерно в биг-бэгах, нужен подъезд для фуры',$7)`,
      [t.id, c1.id, site?.id ?? null, JSON.stringify({ area: 150 }), shift(today, 3), shift(today, 6), author]);
    await audit(q, { tenantId: t.id, actor: null, action: 'tenant.seeded', reason: 'Демо кабинета клиента' });
  });
}

export async function seedIfEmpty(db: Db) {
  if (config.isProd && !(process.env.SEED_DEMO === '1' && process.env.SEED_DEMO_PASSWORD && process.env.SEED_DEMO_PASSWORD.length >= 12)) return;
  const n = await db.one<{ n: number }>('SELECT count(*)::int AS n FROM users');
  if (!n || n.n === 0) {
    await seed(db);
    console.log('Демо-данные созданы. Учётки — в server/src/seed.ts');
  }
}

// Запуск напрямую: `npm run seed` (только на пустой dev-базе)
if (import.meta.url === `file://${process.argv[1]}`) {
  const { openDb } = await import('./db.ts');
  setAppSecret(config.appSecret);
  const db = await openDb({ url: config.databaseUrl, dataDir: path.join(config.dataDir, 'pglite') });
  await seedIfEmpty(db);
  await db.close();
}

/**
 * Демо-схема тупика по устройству реального объекта (со слов владельца 19.12.2026, числа уточняются):
 * путь 1 — 2 места, весы, зона СВХ 5, пандус 1, стрелка, контейнерная площадка 1, ещё 16; путь 2 отходит от стрелки — 20 мест.
 * Только для «Терминал Павлодар (демо)» и только если разметка ещё не задана. Агро-Экспорт — постоянный клиент.
 */
export async function ensureRailLayoutDemo(db: Db) {
  if (config.isProd && process.env.SEED_DEMO !== '1') return;
  const t = await db.one<any>(`SELECT id FROM tenants WHERE name='Терминал Павлодар (демо)'`);
  if (!t) return;
  const p1 = await db.one<any>(`SELECT r.id, r.site_id, r.layout FROM resources r JOIN sites s ON s.id=r.site_id WHERE r.tenant_id=$1 AND s.code='MAIN' AND r.type='TRACK' AND r.code='П-1'`, [t.id]);
  const p2 = await db.one<any>(`SELECT r.id FROM resources r JOIN sites s ON s.id=r.site_id WHERE r.tenant_id=$1 AND s.code='MAIN' AND r.type='TRACK' AND r.code='П-2'`, [t.id]);
  if (!p1 || !p2 || p1.layout) return;
  await db.tx(async (q) => {
    await q.query(`UPDATE resources SET layout=$2, capacity_value=25, capacity_unit='вагон', name='Путь 1 (от захода)', updated_at=now(), version=version+1 WHERE id=$1`,
      [p1.id, '2 Заход; весы; 5 Зона СВХ; 1 Пандус; стрелка; 1 Контейнерная площадка; 16 За стрелкой']);
    await q.query(`UPDATE resources SET layout='20 Второй путь', branch_of_id=$2, capacity_value=20, capacity_unit='вагон', name='Путь 2 (за стрелкой)', updated_at=now(), version=version+1 WHERE id=$1`, [p2.id, p1.id]);
    await q.query(`UPDATE clients SET is_regular=true WHERE tenant_id=$1 AND legal_name LIKE '%Агро-Экспорт%'`, [t.id]);
  });
}
