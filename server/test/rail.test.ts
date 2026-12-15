import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { setAppSecret, resetRateLimits } from '../src/lib.ts';
import { seed, DEMO_PASSWORD, demoWagon } from '../src/seed.ts';
import { wagonNumberIssue } from '../src/routes/rail.ts';

let db: Db;
let app: ReturnType<typeof createApp>;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date());
const shift = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

before(async () => {
  setAppSecret('test-secret');
  db = await openDb({ memory: true });
  await seed(db);
  app = createApp(db);
});
after(async () => db.close());

function client() {
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-svh-csrf': '1', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, json: (await res.json().catch(() => null)) as any };
  };
  return {
    get: (p: string) => call('GET', p),
    post: (p: string, b: unknown = {}) => call('POST', p, b),
    put: (p: string, b: unknown) => call('PUT', p, b),
    async login(email: string) { resetRateLimits(); assert.equal((await call('POST', '/api/auth/login', { email, password: DEMO_PASSWORD })).status, 200); },
  };
}
const tenant = async (name: string) => (await db.one<any>('SELECT id FROM tenants WHERE name=$1', [name])).id as string;
const site = async (t: string, code: string) => (await db.one<any>('SELECT id FROM sites WHERE tenant_id=$1 AND code=$2', [t, code])).id as string;
const track = async (s: string, code: string) => (await db.one<any>(`SELECT id FROM resources WHERE site_id=$1 AND code=$2`, [s, code])).id as string;
const W1 = (i: number) => demoWagon(`5100${String(i).padStart(3, '0')}`);
const W3 = (i: number) => demoWagon(`6200${String(i).padStart(3, '0')}`);

test('номер вагона: контрольная цифра', () => {
  assert.equal(wagonNumberIssue(W1(1)), null);
  assert.ok(wagonNumberIssue('1234567'));
  const bad = W1(1).slice(0, 7) + ((Number(W1(1)[7]) + 1) % 10);
  assert.ok(wagonNumberIssue(bad));
});

test('QA-07/09: перепись — новый, отсутствующий, перемещённый, без изменений; повторное применение без дублей', async () => {
  const c = client();
  await c.login('dispatcher@demo.test');
  const t1 = await tenant('Тупик Северный (демо)');
  const s1 = await site(t1, 'NORTH-1');
  const [p1, p2, p3] = [await track(s1, 'П-1'), await track(s1, 'П-2'), await track(s1, 'П-3')];
  const snap = await c.post(`/api/t/${t1}/rail/snapshots`, { siteId: s1, on: today });
  assert.equal(snap.status, 201);
  const id = snap.json.id;
  const fresh = demoWagon('5199001');
  await c.put(`/api/t/${t1}/rail/snapshots/${id}/tracks/${p1}`, { checked: true, numbers: [W1(1), W1(2)] });
  await c.put(`/api/t/${t1}/rail/snapshots/${id}/tracks/${p2}`, { checked: true, numbers: [W1(4)] });
  await c.put(`/api/t/${t1}/rail/snapshots/${id}/tracks/${p3}`, { checked: true, numbers: [W1(5), fresh] });
  const view = await c.get(`/api/t/${t1}/rail/snapshots/${id}`);
  const kinds = Object.fromEntries(view.json.diff.items.map((i: any) => [i.number, i.kind]));
  assert.equal(kinds[W1(1)], 'UNCHANGED');
  assert.equal(kinds[W1(3)], 'MISSING');
  assert.equal(kinds[W1(5)], 'MOVED');
  assert.equal(kinds[fresh], 'NEW');
  const missing = view.json.diff.items.find((i: any) => i.number === W1(3));
  assert.equal(missing.proposedOn, shift(today, -1), 'отсутствующий сегодня — уборка вчера');

  const before = await db.one<any>('SELECT count(*)::int AS n FROM wagon_visits WHERE tenant_id=$1', [t1]);
  const ap = await c.post(`/api/t/${t1}/rail/snapshots/${id}/apply`, { decisions: [] });
  assert.equal(ap.status, 200);
  assert.equal(ap.json.alreadyApplied, false);
  const again = await c.post(`/api/t/${t1}/rail/snapshots/${id}/apply`, { decisions: [] });
  assert.equal(again.json.alreadyApplied, true);
  const afterN = await db.one<any>('SELECT count(*)::int AS n FROM wagon_visits WHERE tenant_id=$1', [t1]);
  assert.equal(afterN.n, before.n + 1, 'только один новый визит');
  const removed = await db.one<any>(`SELECT v.status, v.removed_on, v.removed_precision FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id WHERE w.number=$1 AND v.tenant_id=$2`, [W1(3), t1]);
  assert.equal(removed.status, 'REMOVED');
  assert.equal(removed.removed_on, shift(today, -1));
  assert.equal(removed.removed_precision, 'DATE_ONLY');
  const moved = await db.one<any>(`SELECT v.track_id FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id WHERE w.number=$1 AND v.status='ON_SITE'`, [W1(5)]);
  assert.equal(moved.track_id, p3);
  const ev = await db.one<any>(`SELECT source, precision FROM rail_events e JOIN wagon_visits v ON v.id=e.visit_id JOIN wagons w ON w.id=v.wagon_id WHERE w.number=$1 AND e.type='SUPPLIED'`, [fresh]);
  assert.equal(ev.source, 'INFERRED_FROM_SNAPSHOT');
  assert.equal(ev.precision, 'DATE_ONLY');
  // После применения редактировать перепись нельзя
  const edit = await c.put(`/api/t/${t1}/rail/snapshots/${id}/tracks/${p1}`, { checked: true, numbers: [] });
  assert.equal(edit.json.code, 'SNAPSHOT_APPLIED');
});

test('QA-08: непроверенный путь — вагоны с него не становятся убранными', async () => {
  const c = client();
  await c.login('dispatcher@demo.test');
  const t3 = await tenant('Терминал Павлодар (демо)');
  const s3 = await site(t3, 'MAIN');
  const p1 = await track(s3, 'П-1');
  const snap = await c.post(`/api/t/${t3}/rail/snapshots`, { siteId: s3, on: today });
  await c.put(`/api/t/${t3}/rail/snapshots/${snap.json.id}/tracks/${p1}`, { checked: true, numbers: [W3(1), W3(2), W3(3)] });
  const view = await c.get(`/api/t/${t3}/rail/snapshots/${snap.json.id}`);
  assert.equal(view.json.diff.summary.MISSING, 0);
  assert.equal(view.json.diff.summary.NOT_CHECKED, 2);
  await c.post(`/api/t/${t3}/rail/snapshots/${snap.json.id}/apply`, {});
  const onSite = await db.one<any>(`SELECT count(*)::int AS n FROM wagon_visits WHERE tenant_id=$1 AND status='ON_SITE'`, [t3]);
  assert.equal(onSite.n, 5);
});

test('дубль номера на двух путях — конфликт, ни один путь не занят автоматически', async () => {
  const c = client();
  await c.login('dispatcher@demo.test');
  const t3 = await tenant('Терминал Павлодар (демо)');
  const s3 = await site(t3, 'MAIN');
  const snap = await c.post(`/api/t/${t3}/rail/snapshots`, { siteId: s3, on: today, shift: 'NIGHT' });
  const dup = demoWagon('6299001');
  await c.put(`/api/t/${t3}/rail/snapshots/${snap.json.id}/tracks/${await track(s3, 'П-1')}`, { checked: true, numbers: [W3(1), W3(2), W3(3), dup] });
  await c.put(`/api/t/${t3}/rail/snapshots/${snap.json.id}/tracks/${await track(s3, 'П-3')}`, { checked: true, numbers: [dup] });
  const r = await c.post(`/api/t/${t3}/rail/snapshots/${snap.json.id}/apply`, {});
  assert.equal(r.json.summary.conflicts, 1);
  assert.equal((await db.one<any>(`SELECT count(*)::int AS n FROM wagons WHERE number=$1`, [dup])).n, 0);
  assert.ok((await db.one<any>(`SELECT count(*)::int AS n FROM rail_discrepancies WHERE wagon_number=$1 AND status='OPEN'`, [dup])).n >= 1);
});

test('QA-10: вагон вернулся — новый визит, старая история сохранена', async () => {
  const c = client();
  await c.login('dispatcher@demo.test');
  const t1 = await tenant('Тупик Северный (демо)');
  const s1 = await site(t1, 'NORTH-1');
  const p4 = await track(s1, 'П-4');
  const agro = (await db.one<any>(`SELECT id FROM clients WHERE tenant_id=$1 AND legal_name LIKE '%Агро%'`, [t1])).id;
  // W1(3) убран переписью выше; повторная регистрация того же номера
  const again = await c.post(`/api/t/${t1}/rail/visits`, { siteId: s1, number: W1(3), status: 'ON_SITE', trackId: p4, clientId: agro, on: today });
  assert.equal(again.status, 201, JSON.stringify(again.json));
  const visits = await db.query<any>(`SELECT v.status FROM wagon_visits v JOIN wagons w ON w.id=v.wagon_id WHERE w.number=$1 AND v.tenant_id=$2 ORDER BY v.created_at`, [W1(3), t1]);
  assert.deepEqual(visits.map((v) => v.status), ['REMOVED', 'ON_SITE']);
  // Второй активный визит того же вагона — конфликт
  const dup = await c.post(`/api/t/${t1}/rail/visits`, { siteId: s1, number: W1(3), status: 'ON_SITE', trackId: p4, clientId: agro, on: today });
  assert.equal(dup.json.code, 'ACTIVE_VISIT_EXISTS');
  // Уборка раньше подачи — ошибка
  const rm = await c.post(`/api/t/${t1}/rail/visits/${again.json.id}/remove`, { on: shift(today, -5) });
  assert.equal(rm.status, 400);
});

test('QA-11: без действующего соглашения заявку подачи не согласовать, а фактический вагон фиксируется с инцидентом', async () => {
  const c = client();
  await c.login('dispatcher@demo.test');
  const t1 = await tenant('Тупик Северный (демо)');
  const s1 = await site(t1, 'NORTH-1');
  const ugol = (await db.one<any>(`SELECT id FROM clients WHERE tenant_id=$1 AND legal_name LIKE '%УгольТранс%'`, [t1])).id;
  const req = await c.post(`/api/t/${t1}/rail/requests`, { siteId: s1, type: 'SUPPLY', clientId: ugol, expectedCount: 2, source: 'CLIENT', desiredOn: today });
  assert.equal(req.status, 201);
  assert.equal(req.json.agreementFound, false);
  await c.post(`/api/t/${t1}/rail/requests/${req.json.id}/transition`, { to: 'CHECKING' });
  const noSrc = await c.post(`/api/t/${t1}/rail/requests/${req.json.id}/transition`, { to: 'COORDINATED', agreedOn: today });
  assert.equal(noSrc.status, 400, 'без источника подтверждения станции нельзя');
  const co = await c.post(`/api/t/${t1}/rail/requests/${req.json.id}/transition`, { to: 'COORDINATED', agreedOn: today, stationConfirmation: 'Станция, телефон' });
  assert.equal(co.json.code, 'AGREEMENT_REQUIRED');
  const v = await c.post(`/api/t/${t1}/rail/visits`, { siteId: s1, number: demoWagon('5188001'), status: 'ON_SITE', trackId: await track(s1, 'П-4'), clientId: ugol, on: today });
  assert.equal(v.status, 201);
  assert.match(v.json.incident, /соглашения/);
  // Неверный номер без пояснения не принимается; с пояснением — регистрируется как исключение
  const badNum = await c.post(`/api/t/${t1}/rail/visits`, { siteId: s1, number: '1234', status: 'ON_SITE', trackId: await track(s1, 'П-4'), clientId: ugol, on: today });
  assert.equal(badNum.json.code, 'WAGON_NUMBER');
  const exc = await c.post(`/api/t/${t1}/rail/visits`, { siteId: s1, number: '1234', status: 'ON_SITE', trackId: await track(s1, 'П-4'), clientId: ugol, on: today, numberIssue: 'Номер стёрт, видны 4 цифры' });
  assert.equal(exc.status, 201);
});

test('соглашение: активация только после подписей трёх сторон', async () => {
  const c = client();
  await c.login('dispatcher@demo.test');
  const t1 = await tenant('Тупик Северный (демо)');
  const s1 = await site(t1, 'NORTH-1');
  const ugol = (await db.one<any>(`SELECT id FROM clients WHERE tenant_id=$1 AND legal_name LIKE '%УгольТранс%'`, [t1])).id;
  const a = await c.post(`/api/t/${t1}/rail/agreements`, { siteId: s1, clientId: ugol, number: 'ТС-тест', station: 'Ст. тест', validFrom: `${today.slice(0, 4)}-01-01`, validTo: `${today.slice(0, 4)}-12-31` });
  assert.equal(a.status, 201);
  assert.equal((await c.post(`/api/t/${t1}/rail/agreements/${a.json.id}/activate`)).json.code, 'SIGNATURES_REQUIRED');
  for (const party of ['PROVIDER', 'CLIENT', 'STATION']) assert.equal((await c.post(`/api/t/${t1}/rail/agreements/${a.json.id}/sign`, { party, on: today })).status, 200);
  assert.equal((await db.one<any>('SELECT status FROM rail_agreements WHERE id=$1', [a.json.id])).status, 'SIGNED_PENDING_CHECK');
  assert.equal((await c.post(`/api/t/${t1}/rail/agreements/${a.json.id}/activate`)).status, 200);
  // Теперь заявку подачи УгольТранс можно согласовать
  const req = await c.post(`/api/t/${t1}/rail/requests`, { siteId: s1, type: 'SUPPLY', clientId: ugol, expectedCount: 1, source: 'STAFF', desiredOn: today });
  await c.post(`/api/t/${t1}/rail/requests/${req.json.id}/transition`, { to: 'CHECKING' });
  assert.equal((await c.post(`/api/t/${t1}/rail/requests/${req.json.id}/transition`, { to: 'COORDINATED', agreedOn: today, stationConfirmation: 'Станция' })).status, 200);
});

test('взвешивание: арифметика, зимний режим, отклонение', async () => {
  const c = client();
  await c.login('dispatcher@demo.test');
  const t1 = await tenant('Тупик Северный (демо)');
  const v = (await db.one<any>(`SELECT v.id FROM wagon_visits v WHERE v.tenant_id=$1 AND v.status='ON_SITE' LIMIT 1`, [t1])).id;
  const wrong = await c.post(`/api/t/${t1}/rail/weighings`, { visitId: v, weighedOn: today, kind: 'CONTROL', gross: 80, tare: 20, net: 61 });
  assert.equal(wrong.json.code, 'WEIGHT_ARITHMETIC');
  const winter = await c.post(`/api/t/${t1}/rail/weighings`, { visitId: v, weighedOn: today, kind: 'CONTROL', gross: 80, winterMode: true });
  assert.equal(winter.status, 400);
  const dev = await c.post(`/api/t/${t1}/rail/weighings`, { visitId: v, weighedOn: today, kind: 'CONTROL', gross: 95, tare: 24, allowed: 69 });
  assert.equal(dev.json.check_status, 'DEVIATION');
  // Карточка визита: события, взвешивания, предыдущие визиты; дата — строкой без сдвига пояса
  const card = await c.get(`/api/t/${t1}/rail/visits/${v}`);
  assert.equal(card.status, 200, JSON.stringify(card.json));
  assert.ok(card.json.weighings.length >= 1);
  assert.equal(card.json.weighings[0].weighed_on, today);
  assert.ok(card.json.events.length >= 1);
  for (const path of ['requests', 'agreements', 'snapshots', 'weighings', 'discrepancies', 'visits?status=ALL']) {
    assert.equal((await c.get(`/api/t/${t1}/rail/${path}`)).status, 200, path);
  }
  const req = (await c.get(`/api/t/${t1}/rail/requests`)).json.items[0];
  assert.equal((await c.get(`/api/t/${t1}/rail/requests/${req.id}`)).status, 200);
});

test('QA-05: две брони одного эксклюзивного места подтверждаются одновременно — проходит одна', async () => {
  const c = client();
  await c.login('manager@demo.test');
  const t3 = await tenant('Терминал Павлодар (демо)');
  const south = await site(t3, 'SOUTH');
  const place = await track(south, 'М-5');
  const clientId = (await db.one<any>(`SELECT id FROM clients WHERE tenant_id=$1 LIMIT 1`, [t3])).id;
  const mk = () => c.post(`/api/t/${t3}/bookings`, { resourceId: place, clientId, startAt: '2030-01-10T09:00:00+05:00', endAt: '2030-01-12T18:00:00+05:00' });
  const [a, b] = [await mk(), await mk()];
  assert.equal(a.status, 201);
  assert.equal(b.status, 201, 'запрос не занимает ресурс');
  const res = await Promise.all([c.post(`/api/t/${t3}/bookings/${a.json.id}/confirm`), c.post(`/api/t/${t3}/bookings/${b.json.id}/confirm`)]);
  assert.deepEqual(res.map((r) => r.status).sort(), [200, 409]);
  assert.equal(res.find((r) => r.status === 409)!.json.code, 'CAPACITY_CONFLICT');
  // QA-06: фактическое использование не удваивает ёмкость; снять бронь «в использовании» нельзя
  const ok = res[0].status === 200 ? a : b;
  assert.equal((await c.post(`/api/t/${t3}/bookings/${ok.json.id}/start`)).status, 200);
  const third = await c.post(`/api/t/${t3}/bookings`, { resourceId: place, clientId, startAt: '2030-01-11T09:00:00+05:00', endAt: '2030-01-11T18:00:00+05:00', status: 'CONFIRMED' });
  assert.equal(third.json.code, 'CAPACITY_CONFLICT');
  assert.equal((await c.post(`/api/t/${t3}/bookings/${ok.json.id}/cancel`, { reason: 'тест' })).json.code, 'INVALID_TRANSITION');
});

test('делимая ёмкость: сумма на каждом участке времени; истёкший резерв не держит ёмкость', async () => {
  const c = client();
  await c.login('manager@demo.test');
  const t3 = await tenant('Терминал Павлодар (демо)');
  const main = await site(t3, 'MAIN');
  const yard = await track(main, 'ОП-1'); // 3000 м²
  const clientId = (await db.one<any>(`SELECT id FROM clients WHERE tenant_id=$1 LIMIT 1`, [t3])).id;
  const at = (d: number, h: number) => `2030-02-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00+05:00`;
  assert.equal((await c.post(`/api/t/${t3}/bookings`, { resourceId: yard, clientId, startAt: at(1, 9), endAt: at(5, 9), quantity: 2000, status: 'CONFIRMED' })).status, 201);
  // Не пересекается во времени с первой — помещается
  assert.equal((await c.post(`/api/t/${t3}/bookings`, { resourceId: yard, clientId, startAt: at(5, 9), endAt: at(8, 9), quantity: 2500, status: 'CONFIRMED' })).status, 201);
  // Пересекается с обеими → пик 2000+1500 на 1–5 → конфликт
  const over = await c.post(`/api/t/${t3}/bookings`, { resourceId: yard, clientId, startAt: at(4, 9), endAt: at(6, 9), quantity: 1500, status: 'CONFIRMED' });
  assert.equal(over.json.code, 'CAPACITY_CONFLICT');
  assert.equal((await c.post(`/api/t/${t3}/bookings`, { resourceId: yard, clientId, startAt: at(4, 9), endAt: at(6, 9), quantity: 500, status: 'CONFIRMED' })).status, 201);
  // Истёкший HOLD
  const place = await track(await site(t3, 'SOUTH'), 'М-6');
  const h = await c.post(`/api/t/${t3}/bookings`, { resourceId: place, clientId, startAt: at(10, 9), endAt: at(11, 9), status: 'HOLD', holdUntil: '2026-01-01T00:00:00+05:00' });
  assert.equal(h.status, 201);
  assert.equal((await c.post(`/api/t/${t3}/bookings`, { resourceId: place, clientId, startAt: at(10, 9), endAt: at(11, 9), status: 'CONFIRMED' })).status, 201);
});

test('обзор тупика: показатели из реальных данных и права', async () => {
  const c = client();
  await c.login('dispatcher@demo.test');
  const t1 = await tenant('Тупик Северный (демо)');
  const o = await c.get(`/api/t/${t1}/rail/overview`);
  assert.equal(o.status, 200);
  assert.equal(o.json.kpi.tracks, 4);
  assert.ok(o.json.kpi.incidents >= 1);
  // Бухгалтер/менеджер без rail.observe не видит тупик
  const m = client();
  await m.login('manager@demo.test');
  const t3 = await tenant('Терминал Павлодар (демо)');
  assert.equal((await m.get(`/api/t/${t3}/rail/overview`)).status, 403);
});
