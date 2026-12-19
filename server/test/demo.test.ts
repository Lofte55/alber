/** Демо «в сегодняшнем дне»: дозаполнение Терминала и ежедневный сдвиг дат (просьба владельца 19.12.2026). */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { setAppSecret, resetRateLimits } from '../src/lib.ts';
import { seed, ensureRailLayoutDemo, DEMO_PASSWORD } from '../src/seed.ts';
import { refreshDemo } from '../src/demo-refresh.ts';

let db: Db;
let app: ReturnType<typeof createApp>;
let T = '';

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

before(async () => {
  setAppSecret('demo-secret');
  process.env.MFA_REQUIRED = '0';
  db = await openDb({ memory: true });
  await seed(db);
  await ensureRailLayoutDemo(db);
  app = createApp(db);
  T = (await db.one<any>(`SELECT id FROM tenants WHERE name='Терминал Павлодар (демо)'`)).id;
});
after(async () => { delete process.env.MFA_REQUIRED; await db.close(); });

test('дозаполнение Терминала: каждый экран показывает работу на данных', async () => {
  const r = await refreshDemo(db);
  assert.ok(r.tenants!.some((x: any) => x.tenant === 'Терминал Павлодар (демо)' && x.enriched));
  const own = await login('owner.combo@demo.test');
  // Тупик: вагоны пяти и более клиентов, подано и убрано сегодня, перепись сегодня
  const o = (await own.get(`/api/t/${T}/rail/overview`)).json;
  assert.ok(o.kpi.wagonsOnSite >= 20, `на путях ${o.kpi.wagonsOnSite}`);
  assert.ok(o.kpi.suppliedToday >= 1 && o.kpi.removedToday >= 1);
  assert.equal(o.lastSnapshot.on, o.today, 'вагоноположение актуализировано сегодня');
  assert.ok(o.supplied.month.some((g: any) => g.label === 'Залётные'));
  const a = (await own.get(`/api/t/${T}/analytics`)).json;
  assert.ok(a.rail.clients.length >= 5);
  for (const t of a.rail.tracks) if (t.capacity != null) assert.ok(t.wagons.length <= t.capacity, `${t.code}: вагоны в пределах ёмкости`);
  // Деньги: все четыре состояния оплаты
  const w = (await own.get(`/api/t/${T}/workdesk`)).json;
  const st = new Set(w.finance.clients.map((x: any) => x.status));
  for (const s of ['PAID', 'DEBT', 'OVERDUE', 'UNBILLED']) assert.ok(st.has(s), `есть состояние ${s}`);
  // Склады: 4 склада, 3 заняты, у занятых видна оплата
  const wh = (await own.get(`/api/t/${T}/bookings/warehouses`)).json;
  const south = wh.items.filter((x: any) => x.name.startsWith('Склад'));
  assert.equal(south.length, 4);
  assert.equal(south.filter((x: any) => x.busy).length, 3);
  assert.ok(south.filter((x: any) => x.busy).every((x: any) => x.payment && x.payment.status !== 'NONE'));
  // Бухгалтер теперь в Терминале
  const buh = await login('buh@demo.test');
  const me = (await buh.get('/api/auth/me')).json;
  assert.ok(me.workspaces.some((x: any) => x.name === 'Терминал Павлодар (демо)'));
  // Повторный запуск в тот же день ничего не делает
  const again = await refreshDemo(db);
  assert.equal(again.tenants!.length, 0);
});

test('сдвиг дат: через 3 дня демо снова «сегодня», реальные предприятия не трогаются', async () => {
  await db.query(`INSERT INTO tenants (name, city) VALUES ('Реальное ТОО', 'Павлодар')`);
  const before = await db.one<any>(`SELECT to_char(max(supplied_on),'YYYY-MM-DD') AS d, to_char(max(removed_on),'YYYY-MM-DD') AS r FROM wagon_visits WHERE tenant_id=$1`, [T]);
  const snap = await db.one<any>(`SELECT to_char(max(snapshot_on),'YYYY-MM-DD') AS d FROM track_snapshots WHERE tenant_id=$1`, [T]);
  // Делаем вид, что последнее обновление было 3 дня назад
  await db.query(`UPDATE tenants SET demo_anchor = demo_anchor - 3 WHERE name LIKE '%(демо)%'`);
  const r = await refreshDemo(db);
  assert.ok(r.tenants!.every((x: any) => x.shiftedDays === 3));
  assert.ok(!r.tenants!.some((x: any) => x.tenant === 'Реальное ТОО'));
  const after = await db.one<any>(`SELECT to_char(max(supplied_on),'YYYY-MM-DD') AS d, to_char(max(removed_on),'YYYY-MM-DD') AS r FROM wagon_visits WHERE tenant_id=$1`, [T]);
  const add3 = (d: string) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + 3); return x.toISOString().slice(0, 10); };
  assert.equal(after.d, add3(before.d));
  assert.equal(after.r, add3(before.r));
  const snap2 = await db.one<any>(`SELECT to_char(max(snapshot_on),'YYYY-MM-DD') AS d FROM track_snapshots WHERE tenant_id=$1`, [T]);
  assert.equal(snap2.d, add3(snap.d));
  // Экран после сдвига работает и показывает «сегодня» как раньше
  const own = await login('owner.combo@demo.test');
  assert.equal((await own.get(`/api/t/${T}/rail/overview`)).status, 200);
});
