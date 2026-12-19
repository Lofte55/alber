/** Визуальная занятость: схема путей, заполненность СВХ по м², ряды по дням, сетка мест, права. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { setAppSecret, resetRateLimits } from '../src/lib.ts';
import { seed, DEMO_PASSWORD } from '../src/seed.ts';

let db: Db;
let app: ReturnType<typeof createApp>;

function client() {
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { 'x-svh-csrf': '1', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, json: (res.headers.get('content-type') ?? '').includes('json') ? ((await res.json()) as any) : null };
  };
  return { get: (p: string) => call('GET', p), post: (p: string, b: unknown = {}) => call('POST', p, b) };
}
async function login(email: string) {
  resetRateLimits();
  const c = client();
  assert.equal((await c.post('/api/auth/login', { email, password: DEMO_PASSWORD })).status, 200);
  return c;
}
const tenantId = async (name: string) => (await db.one<any>('SELECT id FROM tenants WHERE name=$1', [name])).id as string;

before(async () => {
  setAppSecret('analytics-secret');
  process.env.MFA_REQUIRED = '0'; // тест про данные, не про MFA
  db = await openDb({ memory: true });
  await seed(db);
  app = createApp(db);
});
after(async () => { delete process.env.MFA_REQUIRED; await db.close(); });

test('тупик: схема путей с состояниями вагонов и ряд занятости за 14 дней', async () => {
  const c = await login('dispatcher@demo.test');
  const T = await tenantId('Тупик Северный (демо)');
  const a = (await c.get(`/api/t/${T}/analytics`)).json;
  assert.equal(a.dates.length, 14);
  assert.equal(a.rail.tracks.length, 4);
  assert.equal(a.rail.capacity, 6 + 8 + 8 + 5);
  const wagons = a.rail.tracks.flatMap((t: any) => t.wagons);
  assert.equal(wagons.length, 5);
  assert.ok(!wagons.some((w: any) => w.state === 'OVERDUE'), 'простой сверх нормы на схеме больше не выделяется (решение 19.12.2026)');
  assert.ok(wagons.filter((w: any) => w.clientId).every((w: any) => Number.isInteger(w.color)), 'вагоны с клиентом раскрашены по клиенту');
  assert.ok(a.rail.clients.length >= 1, 'легенда клиентов');
  assert.ok(wagons.some((w: any) => w.state === 'INCIDENT'), 'вагон без соглашения');
  const last = a.rail.series.at(-1);
  assert.equal(last.date, a.today);
  assert.equal(last.onSite, 5, 'сегодня на объекте = вагоны на путях');
  assert.ok(a.rail.series.some((d: any) => d.removed > 0), 'история уборок за период');
  assert.equal(a.svh, undefined, 'СВХ в тупике нет');
});

test('СВХ: заполненность зоны машиноместами, склада — по м²; площадь обязательна при выгрузке на склад', async () => {
  const op = await login('operator@demo.test');
  const lead = await login('svh.lead@demo.test');
  const T = await tenantId('СВХ Восток (демо)');
  const a = (await op.get(`/api/t/${T}/analytics`)).json;
  const zone = a.svh.zones.find((z: any) => z.type === 'CUSTOMS_ZONE');
  const wh = a.svh.zones.find((z: any) => z.type === 'COVERED_WAREHOUSE');
  assert.equal(zone.measure, 'VEHICLES');
  assert.equal(zone.capacity, 12);
  assert.equal(wh.measure, 'AREA');
  assert.equal(wh.used, 156, '96 + 60 м² демо-партий');
  assert.equal(wh.withoutArea, 0);
  assert.equal(a.svh.series.length, 14);
  assert.ok(a.svh.stages.find((s: any) => s.stage === 'PROBLEM').count >= 1);

  // Выгрузка на склад без площади — отказ; с площадью — склад заполняется
  const k = (await db.one<any>(`SELECT k.id FROM svh_consignments k JOIN tenants t ON t.id=k.tenant_id WHERE t.name='СВХ Восток (демо)' AND k.placement='IN_TRANSPORT' AND k.kind='FOR_SVH' AND k.transit_status='OPEN' LIMIT 1`)).id;
  const K = (cmd: string) => `/api/t/${T}/svh/consignments/${k}/${cmd}`;
  const leadId = (await db.one<any>(`SELECT id FROM users WHERE email='svh.lead@demo.test'`)).id;
  assert.equal((await op.post(K('transit-close'), { source: 'Кеден' })).status, 200);
  assert.equal((await op.post(K('customs-request'), { type: 'UNLOAD' })).status, 200);
  assert.equal((await lead.post(K('customs-decision'), { type: 'UNLOAD', status: 'CONFIRMED', inspector: 'Инспектор', evidence: 'Звонок' })).status, 200);
  assert.equal((await op.post(K('operation-start'), { kind: 'UNLOAD', svhRepresentativeId: leadId, clientRepPresence: 'ABSENT', toResourceId: wh.id })).status, 200);
  const noArea = await op.post(K('operation-finish'), { weightKg: 4200, packages: 120, condition: 'OK' });
  assert.equal(noArea.status, 400);
  assert.match(noArea.json.message, /площадь/);
  assert.equal((await op.post(K('operation-finish'), { weightKg: 4200, packages: 120, condition: 'OK', areaM2: 44 })).status, 200);
  const b = (await op.get(`/api/t/${T}/analytics`)).json;
  assert.equal(b.svh.zones.find((z: any) => z.id === wh.id).used, 200);
});

test('места: сетка на неделю по броням; права режут модули; админка видит без номеров и клиентов', async () => {
  const T = await tenantId('Терминал Павлодар (демо)');
  const dir = await login('director@demo.test');
  const a = (await dir.get(`/api/t/${T}/analytics`)).json;
  assert.ok(a.rail && a.svh && a.places, 'комбинированный объект: все три блока');
  assert.equal(a.places.week.length, 7);
  assert.ok(a.places.resources.length >= 1);

  const mgr = await login('manager@demo.test');
  const m = (await mgr.get(`/api/t/${T}/analytics`)).json;
  assert.equal(m.rail, undefined, 'у менеджера нет rail.observe');
  assert.equal(m.svh, undefined);
  assert.ok(m.places);

  const admin = await login('admin@platform.test');
  const p = (await admin.get(`/api/platform/tenants/${T}/analytics`)).json;
  const w = p.rail.tracks.flatMap((t: any) => t.wagons)[0];
  assert.ok(w && w.state && w.number === undefined && w.client === undefined, 'номера вагонов и клиенты скрыты');
  assert.equal((await dir.get(`/api/platform/tenants/${T}/analytics`)).status, 403);
});
