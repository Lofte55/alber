/** Онбординг: задачи дня по роли, первые шаги, тур, «Пройти вместе», учебный объект. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { setAppSecret, resetRateLimits } from '../src/lib.ts';
import { seed, DEMO_PASSWORD } from '../src/seed.ts';
import { runJob } from '../src/jobs.ts';

let db: Db;
let app: ReturnType<typeof createApp>;
function client() {
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { 'x-svh-csrf': '1', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, json: (await res.json().catch(() => null)) as any };
  };
  return { get: (p: string) => call('GET', p), post: (p: string, b: unknown = {}) => call('POST', p, b) };
}
const ok = (r: { status: number; json: any }, msg: string, code = 200) => assert.equal(r.status, code, `${msg}: ${JSON.stringify(r.json)}`);
async function login(email: string) { resetRateLimits(); const c = client(); ok(await c.post('/api/auth/login', { email, password: DEMO_PASSWORD }), email); return c; }
const one = async <T = any>(sql: string, p: unknown[] = []) => (await db.one<T>(sql, p))!;
let T3: string;

before(async () => {
  setAppSecret('guide-secret');
  process.env.MFA_REQUIRED = '0';
  db = await openDb({ memory: true });
  await seed(db);
  app = createApp(db);
  T3 = (await one(`SELECT id FROM tenants WHERE name='Терминал Павлодар (демо)'`)).id;
});
after(async () => { delete process.env.MFA_REQUIRED; await db.close(); });

test('задачи дня — по роли и из фактов', async () => {
  const disp = await login('dispatcher@demo.test');
  const d = (await disp.get(`/api/t/${T3}/guide`)).json;
  const keys = d.tasks.map((t: any) => t.key);
  assert.ok(keys.includes('rail.census') && keys.includes('rail.requests'), 'диспетчеру — тупик');
  assert.ok(!keys.some((k: string) => k.startsWith('svh.') || k.startsWith('fin.')), 'без СВХ и финансов');
  const census = d.tasks.find((t: any) => t.key === 'rail.census');
  assert.equal(census.done, false, 'переписи сегодня ещё не было');
  const op = await login('svh.lead@demo.test');
  const o = (await op.get(`/api/t/${(await one(`SELECT id FROM tenants WHERE name='СВХ Восток (демо)'`)).id}/guide`)).json;
  const reg = o.tasks.find((t: any) => t.key === 'svh.register');
  assert.ok(reg && reg.count >= 1 && reg.urgent, 'машина в зоне без регистрации > 2 ч — срочно');
  assert.ok(o.tasks.some((t: any) => t.key === 'svh.issue'));
  // Руководитель: ручная отметка «утренний отчёт»
  const dir = await login('director@demo.test');
  let g = (await dir.get(`/api/t/${T3}/guide`)).json;
  assert.equal(g.tasks.find((t: any) => t.key === 'rep.morning').done, false);
  ok(await dir.post(`/api/t/${T3}/guide/mark`, { key: 'rep.morning' }), 'mark');
  g = (await dir.get(`/api/t/${T3}/guide`)).json;
  assert.equal(g.tasks.find((t: any) => t.key === 'rep.morning').done, true);
  assert.equal((await dir.post(`/api/t/${T3}/guide/mark`, { key: 'svh.register' })).status, 400, 'вручную отмечаются только задачи без факта');
});

test('первые шаги и тур: отмечаются сами, скрываются', async () => {
  const own = await login('owner.combo@demo.test');
  let g = (await own.get(`/api/t/${T3}/guide`)).json;
  const keys = g.firstSteps.map((s: any) => s.key);
  assert.deepEqual(keys.slice(0, 4), ['tour', 'setup', 'team', 'base']);
  assert.equal(g.firstSteps.find((s: any) => s.key === 'team').done, true, 'команда уже есть');
  assert.equal(g.firstSteps.find((s: any) => s.key === 'base').done, true, 'демо-база загружена');
  assert.equal(g.tourDone, false);
  ok(await own.post(`/api/t/${T3}/guide/tour-done`), 'tour');
  g = (await own.get(`/api/t/${T3}/guide`)).json;
  assert.equal(g.tourDone, true);
  assert.equal(g.firstSteps[0].done, true);
  ok(await own.post(`/api/t/${T3}/guide/hide-first-steps`), 'hide');
  assert.equal((await own.get(`/api/t/${T3}/guide`)).json.firstStepsHidden, true);
  // Отметка тура — своя у каждого человека
  const op = await login('operator@demo.test');
  const og = (await op.get(`/api/t/${T3}/guide`)).json;
  assert.equal(og.tourDone, false);
  assert.ok(og.firstSteps.some((s: any) => s.key === 'first_arrival' && s.walkthrough === 'svh_arrival'));
});

test('«Пройти вместе»: шаги закрываются фактами после старта', async () => {
  const op = await login('svh.lead@demo.test');
  const since = new Date(Date.now() - 1000).toISOString();
  let w = (await op.get(`/api/t/${T3}/guide/walkthrough/svh_arrival?since=${encodeURIComponent(since)}`)).json;
  assert.deepEqual(w.done, { open: true, created: false, zone: false, registered: false }, 'старые прибытия не считаются');
  const site = await one(`SELECT id FROM sites WHERE tenant_id=$1 AND 'SVH' = ANY(modules)`, [T3]);
  const cl = await one(`SELECT id FROM clients WHERE tenant_id=$1 LIMIT 1`, [T3]);
  const a = await op.post(`/api/t/${T3}/svh/arrivals`, { siteId: site.id, kind: 'TRUCK', truckNumber: '777GDE02', sealNumber: 'ПЛ-1', placement: 'ON_SITE_OUTSIDE_CUSTOMS_ZONE', arrivedAt: new Date().toISOString(),
    consignments: [{ kind: 'FOR_SVH', clientId: cl.id, goods: 'Учебный груз', declaredWeightKg: 100, packages: 2 }] });
  ok(a, 'arrival', 201);
  w = (await op.get(`/api/t/${T3}/guide/walkthrough/svh_arrival?since=${encodeURIComponent(since)}`)).json;
  assert.equal(w.done.created, true);
  assert.equal(w.done.zone, false);
  assert.ok(w.ref);
  ok(await op.post(`/api/t/${T3}/guide/walkthrough/svh_arrival/done`), 'done');
  assert.ok((await op.get(`/api/t/${T3}/guide`)).json.walkthroughsDone.includes('svh_arrival'));
  // Сценарий не своей роли
  const disp = await login('dispatcher@demo.test');
  assert.equal((await disp.get(`/api/t/${T3}/guide/walkthrough/svh_arrival?since=${encodeURIComponent(since)}`)).status, 400);
});

test('учебный объект: один на человека, отдельно от рабочих, не в расписании', async () => {
  const op = await login('operator@demo.test');
  const r = await op.post('/api/auth/training', { role: 'all' });
  ok(r, 'training', 201);
  const again = await op.post('/api/auth/training', { role: 'all' });
  assert.equal(again.json.tenantId, r.json.tenantId);
  assert.equal(again.json.created, false);
  const t = await one(`SELECT is_training, name FROM tenants WHERE id=$1`, [r.json.tenantId]);
  assert.equal(t.is_training, true);
  const ctx = (await op.get(`/api/t/${r.json.tenantId}/context`)).json;
  assert.equal(ctx.tenant.is_training, true);
  assert.ok(ctx.permissions.includes('svh.receive') && ctx.permissions.includes('rail.reconcile'), 'все рабочие роли для тренировки');
  // MFA в учебном объекте не требуется (синтетические данные), в рабочем — требуется
  process.env.MFA_REQUIRED = '1';
  ok(await op.get(`/api/t/${r.json.tenantId}/context`), 'training without MFA');
  const meMfa = (await op.get('/api/auth/me')).json;
  assert.equal(meMfa.workspaces.find((w: any) => w.id === r.json.tenantId).mfaRequired, false);
  process.env.MFA_REQUIRED = '0';
  const me = (await op.get('/api/auth/me')).json;
  assert.ok(me.workspaces.some((w: any) => w.id === r.json.tenantId && w.isTraining));
  // Есть данные для тренировки
  assert.ok((await one(`SELECT count(*)::int AS n FROM svh_arrivals WHERE tenant_id=$1`, [r.json.tenantId])).n > 0);
  assert.ok((await one(`SELECT count(*)::int AS n FROM wagon_visits WHERE tenant_id=$1`, [r.json.tenantId])).n > 0);
  // В вечерний отчёт расписания не попадает
  const res = await runJob(db, 'evening');
  assert.ok(!JSON.stringify(res).includes(r.json.tenantId));
  // Начать заново: старый закрыт, создаётся новый
  ok(await op.post('/api/auth/training/reset'), 'reset');
  assert.equal((await op.get(`/api/t/${r.json.tenantId}/context`)).status, 403);
  const fresh = await op.post('/api/auth/training', {});
  ok(fresh, 'fresh', 201);
  assert.notEqual(fresh.json.tenantId, r.json.tenantId);
  // Клиенту учебный объект не положен
  const anon = client();
  assert.equal((await anon.post('/api/auth/training', {})).status, 401);
});
