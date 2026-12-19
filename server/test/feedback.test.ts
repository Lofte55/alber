/** Правки по замечаниям владельца 19.12.2026: схема путей по участкам, постоянные клиенты, подано/убрано, склады, оплаты на главной, права владельцу. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { setAppSecret, resetRateLimits } from '../src/lib.ts';
import { seed, ensureRailLayoutDemo, DEMO_PASSWORD } from '../src/seed.ts';
import { parseLayout, layoutSlots } from '../src/rail-layout.ts';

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
  return { get: (p: string) => call('GET', p), post: (p: string, b: unknown = {}) => call('POST', p, b), put: (p: string, b: unknown = {}) => call('PUT', p, b) };
}
async function login(email: string) {
  resetRateLimits();
  const c = client();
  assert.equal((await c.post('/api/auth/login', { email, password: DEMO_PASSWORD })).status, 200);
  return c;
}
let T = '';

before(async () => {
  setAppSecret('feedback-secret');
  process.env.MFA_REQUIRED = '0';
  db = await openDb({ memory: true });
  await seed(db);
  await ensureRailLayoutDemo(db);
  app = createApp(db);
  T = (await db.one<any>(`SELECT id FROM tenants WHERE name='Терминал Павлодар (демо)'`)).id;
});
after(async () => { delete process.env.MFA_REQUIRED; await db.close(); });

test('разметка пути: места, весы, стрелка; ошибки понятны', () => {
  const segs = parseLayout('2 Заход; весы; 5 Зона СВХ; 1 Пандус; стрелка; 1 Контейнерная площадка; 16')!;
  assert.equal(layoutSlots(segs), 25);
  assert.equal(segs.filter((s) => s.kind === 'SWITCH').length, 1);
  assert.equal(segs[1].kind, 'SCALE');
  assert.equal(parseLayout(''), null);
  assert.throws(() => parseLayout('весы; стрелка'), /ни одного места/);
  assert.throws(() => parseLayout('2; стрелка; 3; стрелка'), /одной стрелки/);
});

test('схема тупика: путь 2 отходит от стрелки пути 1, ёмкость = сумме мест, постоянный клиент отмечен', async () => {
  const c = await login('dispatcher@demo.test');
  const a = (await c.get(`/api/t/${T}/analytics`)).json;
  const p1 = a.rail.tracks.find((t: any) => t.code === 'П-1');
  const p2 = a.rail.tracks.find((t: any) => t.code === 'П-2');
  assert.equal(p1.capacity, 25);
  assert.equal(p1.layout.length, 7);
  assert.equal(p2.branchOf, p1.id);
  assert.equal(p2.capacity, 20);
  const agro = a.rail.clients.find((x: any) => x.name.includes('Агро-Экспорт'));
  assert.ok(agro?.regular, 'Агро-Экспорт — постоянный');
  const own = await login('owner.combo@demo.test');
  // Разметку правит владелец: неверная разметка — понятная ошибка по полю
  const r = (await own.get(`/api/t/${T}/resources`)).json.items.find((x: any) => x.code === 'П-1');
  const body = { siteId: r.site_id, type: 'TRACK', code: r.code, name: r.name, capacityUnit: 'вагон', capacityValue: 1, sortOrder: 1, isActive: true, version: r.version };
  const bad = await own.put(`/api/t/${T}/resources/${r.id}`, { ...body, layout: 'весы' });
  assert.equal(bad.status, 400);
  const ok = await own.put(`/api/t/${T}/resources/${r.id}`, { ...body, layout: '3 Заход; стрелка; 4' });
  assert.equal(ok.status, 200);
  assert.equal(Number(ok.json.capacity_value), 7, 'ёмкость пересчитана из разметки');
  // Ответвление на самого себя — нельзя
  const self = await own.put(`/api/t/${T}/resources/${r.id}`, { ...body, version: ok.json.version, layout: '3', branchOfId: r.id });
  assert.equal(self.status, 400);
});

test('тупик: подано/убрано по клиентам, вагоноположение с ответственным, без срока стоянки', async () => {
  const c = await login('dispatcher@demo.test');
  const o = (await c.get(`/api/t/${T}/rail/overview`)).json;
  assert.equal(o.kpi.overdue, undefined);
  assert.equal(o.kpi.agreementsExpiring, undefined);
  assert.equal(typeof o.kpi.suppliedMonth, 'number');
  const month = o.supplied.month;
  assert.equal(month.reduce((s: number, g: any) => s + g.n, 0), o.kpi.suppliedMonth);
  for (const g of month) assert.ok(g.regular ? !g.label.includes('Залётные') : ['Залётные', 'Клиент не указан'].includes(g.label));
  if (o.lastSnapshot) assert.ok('applied_by_name' in o.lastSnapshot);
});

test('главная: оплаты клиентов, без «простоя» и «нет соглашения»; склады — кто занял и оплачено ли', async () => {
  const own = await login('owner.combo@demo.test');
  const w = (await own.get(`/api/t/${T}/workdesk`)).json;
  assert.ok(Array.isArray(w.finance.clients));
  for (const r of w.finance.clients) assert.ok(['OVERDUE', 'DEBT', 'UNBILLED', 'PAID'].includes(r.status));
  assert.ok(!w.attention.some((p: any) => ['RAIL_OVERDUE', 'RAIL_INCIDENT', 'RAIL_AGREEMENT_EXPIRING'].includes(p.kind)));
  const wh = (await own.get(`/api/t/${T}/bookings/warehouses`)).json;
  assert.equal(wh.canSeePayments, true);
  const busy = wh.items.find((x: any) => x.busy);
  assert.ok(busy?.client, 'занятый склад показывает клиента');
  assert.ok(busy.payment, 'и статус оплаты');
  // Менеджер клиентов видит занятость, но не оплату
  const mgr = await login('manager@demo.test');
  const wm = (await mgr.get(`/api/t/${T}/bookings/warehouses`)).json;
  assert.equal(wm.canSeePayments, false);
  assert.ok(wm.items.every((x: any) => x.payment === null));
});

test('владелец одной кнопкой берёт себе рабочие роли; не владелец — нет', async () => {
  const own = await login('owner.combo@demo.test');
  let ctx = (await own.get(`/api/t/${T}/context`)).json;
  assert.ok(!ctx.permissions.includes('rail.reconcile'));
  const r = await own.post(`/api/t/${T}/me/work-roles`, { roles: ['rail_dispatcher', 'svh_operator'] });
  assert.equal(r.status, 200);
  ctx = (await own.get(`/api/t/${T}/context`)).json;
  assert.ok(ctx.permissions.includes('rail.reconcile') && ctx.permissions.includes('svh.receive'));
  assert.ok(ctx.isOwner, 'роль владельца на месте');
  const dir = await login('director@demo.test');
  assert.equal((await dir.post(`/api/t/${T}/me/work-roles`, { roles: ['rail_dispatcher'] })).status, 403);
  assert.equal((await own.post(`/api/t/${T}/me/work-roles`, { roles: ['owner'] })).status, 400, 'роль владельца так не выдаётся');
});
