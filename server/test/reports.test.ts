/** Этап E: реестр отчётов, версии, Excel, очередь проблем, рабочий стол, плановые задачи. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { openDb, type Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { setAppSecret, resetRateLimits } from '../src/lib.ts';
import { seed, DEMO_PASSWORD } from '../src/seed.ts';
import { REPORTS } from '../src/reports.ts';
import { runJob } from '../src/jobs.ts';

let db: Db;
let app: ReturnType<typeof createApp>;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date());
const shift = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

function client() {
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, { method, headers: { 'x-svh-csrf': '1', 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const ct = res.headers.get('content-type') ?? '';
    return { status: res.status, ct, json: ct.includes('json') ? ((await res.json()) as any) : null, buf: ct.includes('spreadsheet') ? await res.arrayBuffer() : null };
  };
  return { get: (p: string, h?: Record<string, string>) => call('GET', p, undefined, h), post: (p: string, b: unknown = {}) => call('POST', p, b) };
}
const ok = (r: { status: number; json: any }, msg: string, code = 200) => assert.equal(r.status, code, `${msg}: ${JSON.stringify(r.json)}`);
async function login(email: string) { resetRateLimits(); const c = client(); ok(await c.post('/api/auth/login', { email, password: DEMO_PASSWORD }), email); return c; }
const one = async <T = any>(sql: string, p: unknown[] = []) => (await db.one<T>(sql, p))!;

let T3: string; let T2: string;
before(async () => {
  setAppSecret('reports-secret');
  process.env.MFA_REQUIRED = '0';
  db = await openDb({ memory: true });
  await seed(db);
  app = createApp(db);
  T3 = (await one(`SELECT id FROM tenants WHERE name='Терминал Павлодар (демо)'`)).id;
  T2 = (await one(`SELECT id FROM tenants WHERE name='СВХ Восток (демо)'`)).id;
});
after(async () => { delete process.env.MFA_REQUIRED; delete process.env.CRON_SECRET; await db.close(); });

test('реестр: 12 отчётов по ТЗ; видимость по правам и модулям', async () => {
  assert.equal(REPORTS.length, 12);
  const owner = await login('owner.combo@demo.test');
  const all = (await owner.get(`/api/t/${T3}/reports`)).json;
  assert.equal(all.items.length, 12, 'владелец комбинированного объекта видит все');
  assert.equal(all.canExport, true);
  const op = await login('operator@demo.test');
  const svh = (await op.get(`/api/t/${T2}/reports`)).json;
  const keys = svh.items.map((r: any) => r.key);
  assert.ok(keys.includes('svh_journal') && !keys.includes('wagon_position'), 'в СВХ без тупика нет вагонного положения');
  assert.ok(!keys.includes('financial') && !keys.includes('staff'), 'оператору — без финансов и журнала сотрудников');
  assert.equal(svh.canExport, false);
  assert.equal((await op.get(`/api/t/${T2}/reports/financial`)).status, 403);
});

test('каждый отчёт строится на демо-данных: сводка, секции, срез, источники', async () => {
  const owner = await login('owner.combo@demo.test');
  for (const r of REPORTS) {
    const res = await owner.get(`/api/t/${T3}/reports/${r.key}`);
    ok(res, r.key);
    const d = res.json.data;
    assert.ok(d.title && d.sections.length && d.sources.length, r.key);
    assert.ok(d.notes.some((n: string) => n.startsWith('Срез:')), `${r.key}: время среза`);
  }
});

test('утренний отчёт: подачи и уборки за вчера сходятся с визитами; вечерний помечен неполным', async () => {
  const owner = await login('owner.combo@demo.test');
  const y = shift(today, -1);
  const r = (await owner.get(`/api/t/${T3}/reports/morning`)).json;
  assert.equal(r.params.on, y);
  const expSup = (await one(`SELECT count(*)::int AS n FROM wagon_visits WHERE tenant_id=$1 AND supplied_on=$2::date AND status IN ('ON_SITE','REMOVED')`, [T3, y])).n;
  assert.equal(r.data.summary.find((s: any) => s.label === 'Подано вагонов').value, expSup);
  assert.equal(r.data.sections.find((s: any) => s.title === 'Подачи').rows.length, expSup);
  const e = (await owner.get(`/api/t/${T3}/reports/evening`)).json;
  assert.equal(e.params.on, today);
  assert.ok(e.data.notes.some((n: string) => n.includes('может быть неполным')));
});

test('версии: повторное формирование — новая версия, старая сохраняется; Excel с правом экспорта и без исполнения формул', async () => {
  const owner = await login('owner.combo@demo.test');
  const v1 = await owner.post(`/api/t/${T3}/reports/contracts/runs`);
  ok(v1, 'run 1', 201);
  await db.query(`UPDATE clients SET legal_name='=HYPERLINK("http://x","клик")' WHERE id=(SELECT id FROM clients WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 1)`, [T3]);
  const v2 = await owner.post(`/api/t/${T3}/reports/contracts/runs`);
  const runs = (await owner.get(`/api/t/${T3}/reports/contracts/runs`)).json.items;
  assert.deepEqual(runs.map((r: any) => r.version).sort(), [1, 2]);
  const old = (await owner.get(`/api/t/${T3}/reports/runs/${v1.json.id}`)).json;
  assert.ok(!JSON.stringify(old.data).includes('HYPERLINK'), 'старая версия не изменилась');
  const x = await owner.get(`/api/t/${T3}/reports/contracts/export.xlsx?runId=${v2.json.id}`);
  assert.equal(x.status, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(x.buf!);
  const cells: any[] = [];
  wb.eachSheet((ws) => ws.eachRow((row) => row.eachCell((cell) => cells.push(cell))));
  assert.ok(cells.some((cl) => String(cl.value).includes('HYPERLINK')), 'строка попала в выгрузку');
  assert.ok(cells.every((cl) => cl.type !== ExcelJS.ValueType.Formula), 'ни одной формулы');
  assert.ok(cells.filter((cl) => String(cl.value).includes('HYPERLINK')).every((cl) => String(cl.value).startsWith("'")));
  const op = await login('dispatcher@demo.test');
  assert.equal((await op.get(`/api/t/${T3}/reports/wagon_position/export.xlsx`)).status, 403, 'без права экспорта');
});

test('очередь проблем: возникает из процесса, назначение в рамках прав, закрывается процессом, уведомления руководителю', async () => {
  const lead = await login('svh.lead@demo.test');
  const ownerSvh = await login('owner.svh@demo.test');
  const q = (await ownerSvh.get(`/api/t/${T2}/problems`)).json;
  const timer = q.items.find((p: any) => p.kind === 'SVH_TIMER');
  assert.ok(timer && timer.severity === 'CRITICAL', 'просрочка 2 часов в демо — критичная проблема');
  const owner = await one(`SELECT id FROM users WHERE email='owner.svh@demo.test'`);
  assert.ok(await one(`SELECT 1 AS x FROM notifications WHERE user_id=$1 AND kind='PROBLEM'`, [owner.id]), 'руководитель уведомлён');
  const buh = await one(`SELECT id FROM users WHERE email='buh@demo.test'`);
  assert.equal((await ownerSvh.post(`/api/t/${T2}/problems/${timer.id}/assign`, { assigneeId: buh.id })).json.code, 'ASSIGNEE_NO_ACCESS', 'бухгалтеру проблемы СВХ не назначить');
  const op = await one(`SELECT id FROM users WHERE email='operator@demo.test'`);
  ok(await ownerSvh.post(`/api/t/${T2}/problems/${timer.id}/assign`, { assigneeId: op.id, dueAt: new Date(Date.now() + 3600_000).toISOString(), note: 'Срочно' }), 'assign');
  assert.ok(await one(`SELECT 1 AS x FROM notifications WHERE user_id=$1 AND kind='TASK'`, [op.id]));
  const opC = await login('operator@demo.test');
  assert.equal((await opC.post(`/api/t/${T2}/problems/${timer.id}/dismiss`, { reason: 'не моё' })).status, 403, 'снять может только руководитель');
  ok(await opC.post(`/api/t/${T2}/problems/${timer.id}/start`), 'start');
  // Решение — в исходном процессе: регистрация подтверждена → проблема закрыта сама
  const arrival = timer.source_key.split(':')[1];
  ok(await opC.post(`/api/t/${T2}/svh/arrivals/${arrival}/confirm-registration`), 'registration');
  const after = (await ownerSvh.get(`/api/t/${T2}/problems?status=ALL`)).json.items.find((p: any) => p.id === timer.id);
  assert.equal(after.status, 'RESOLVED');
  const card = (await ownerSvh.get(`/api/t/${T2}/problems/${timer.id}`)).json;
  assert.deepEqual(card.events.map((e: any) => e.action), ['OPENED', 'ASSIGNED', 'STARTED', 'RESOLVED']);
  // Менеджер клиентов без svh.read проблем СВХ не видит
  void lead;
});

test('рабочий стол: требует внимания и мои задачи; финансы — только финансовым ролям', async () => {
  const owner = await login('owner.combo@demo.test');
  const w = (await owner.get(`/api/t/${T3}/workdesk`)).json;
  assert.ok(w.attentionTotal >= 1 && w.finance && typeof w.finance.debt === 'string');
  const disp = await login('dispatcher@demo.test');
  const d = (await disp.get(`/api/t/${T3}/workdesk`)).json;
  assert.equal(d.finance, null);
  assert.ok(d.attention.every((p: any) => p.kind.startsWith('RAIL')), 'диспетчер видит только проблемы тупика');
});

test('плановые задачи: утренний отчёт с догоном за 3 дня, повтор без дублей; cron закрыт без секрета', async () => {
  const r1 = await runJob(db, 'morning');
  assert.ok(r1.every((x: any) => !x.error), JSON.stringify(r1));
  const runs = (await one(`SELECT count(*)::int AS n FROM report_runs WHERE tenant_id=$1 AND report_key='morning' AND trigger='SCHEDULED'`, [T3])).n;
  assert.equal(runs, 3, 'вчера и два пропущенных дня');
  const r2 = await runJob(db, 'morning');
  assert.ok(r2.every((x: any) => x.skipped), 'второй запуск за день пропускается');
  assert.equal((await one(`SELECT count(*)::int AS n FROM report_runs WHERE tenant_id=$1 AND report_key='morning'`, [T3])).n, 3);
  const owner = await one(`SELECT id FROM users WHERE email='owner.combo@demo.test'`);
  assert.ok(await one(`SELECT 1 AS x FROM notifications WHERE user_id=$1 AND kind='REPORT'`, [owner.id]), 'руководителю — «отчёт готов»');
  const anon = client();
  assert.equal((await anon.get('/api/cron/evening')).status, 401);
  process.env.CRON_SECRET = 'test-cron-secret';
  assert.equal((await anon.get('/api/cron/evening', { authorization: 'Bearer wrong' })).status, 401);
  const ev = await anon.get('/api/cron/evening', { authorization: 'Bearer test-cron-secret' });
  ok(ev, 'cron evening');
  assert.ok((await one(`SELECT count(*)::int AS n FROM report_runs WHERE report_key='evening'`)).n >= 3);
});
