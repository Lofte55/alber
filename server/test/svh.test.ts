import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { setAppSecret, resetRateLimits, totpFor, decrypt } from '../src/lib.ts';
import { seed, DEMO_PASSWORD } from '../src/seed.ts';

let db: Db;
let app: ReturnType<typeof createApp>;
let T = '';          // «СВХ Восток (демо)»
let SITE = '', ZONE = '', WH = '';
let C1 = '', C2 = '';
let LEAD_ID = '';
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date());

function client() {
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-svh-csrf': '1', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, json: (await res.json().catch(() => null)) as any };
  };
  return { get: (p: string) => call('GET', p), post: (p: string, b: unknown = {}) => call('POST', p, b), call };
}
async function login(email: string) {
  resetRateLimits();
  const c = client();
  const r = await c.post('/api/auth/login', { email, password: DEMO_PASSWORD });
  assert.equal(r.status, 200);
  const me = await c.get('/api/auth/me');
  if (me.json.mfaSetupRequired) {
    const s = await c.post('/api/auth/mfa/setup');
    assert.equal((await c.post('/api/auth/mfa/enable', { code: totpFor(s.json.secret, email).generate() })).status, 200);
  } else if (me.json.mfaPending) {
    const row = await db.one<any>('SELECT mfa_secret FROM users WHERE email=$1', [email]);
    assert.equal((await c.post('/api/auth/mfa/verify', { code: totpFor(decrypt(row.mfa_secret), email).generate() })).status, 200);
  }
  return c;
}

let lead: ReturnType<typeof client>, buh: ReturnType<typeof client>, operator: ReturnType<typeof client>;
const P = (p: string) => `/api/t/${T}/svh${p}`;
const cmd = (c: ReturnType<typeof client>, k: string, name: string, body: unknown = {}) => c.post(P(`/consignments/${k}/${name}`), body);

before(async () => {
  setAppSecret('test-secret');
  db = await openDb({ memory: true });
  await seed(db);
  app = createApp(db);
  T = (await db.one<any>(`SELECT id FROM tenants WHERE name='СВХ Восток (демо)'`)).id;
  SITE = (await db.one<any>('SELECT id FROM sites WHERE tenant_id=$1', [T])).id;
  ZONE = (await db.one<any>(`SELECT id FROM resources WHERE site_id=$1 AND type='CUSTOMS_ZONE'`, [SITE])).id;
  WH = (await db.one<any>(`SELECT id FROM resources WHERE site_id=$1 AND type='COVERED_WAREHOUSE'`, [SITE])).id;
  [C1, C2] = (await db.query<any>('SELECT id FROM clients WHERE tenant_id=$1 ORDER BY legal_name DESC', [T])).map((r) => r.id);
  LEAD_ID = (await db.one<any>(`SELECT id FROM users WHERE email='svh.lead@demo.test'`)).id;
  lead = await login('svh.lead@demo.test');
  buh = await login('buh@demo.test');
  operator = await login('operator@demo.test');
});
after(async () => db.close());

async function newArrival(c: ReturnType<typeof client>, placement = 'ON_SITE_OUTSIDE_CUSTOMS_ZONE', consignments?: any[]) {
  const r = await c.post(P('/arrivals'), {
    siteId: SITE, kind: 'TRUCK', truckNumber: '777TST02', arrivedAt: new Date(Date.now() - 60_000).toISOString(), placement, zoneResourceId: placement === 'IN_CUSTOMS_ZONE' ? ZONE : null,
    sealNumber: 'ПЛ-1', consignments: consignments ?? [{ clientId: C1, kind: 'FOR_SVH', goods: 'Тестовый груз', weightKg: 1000, packages: 10 }],
  });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json as { id: string; consignmentIds: string[] };
}

/** Проводит партию до готовности к выдаче, кроме указанных шагов. */
async function prepare(k: string, skip: string[] = []) {
  for (const it of ['SCAN_BEFORE_PRINT', 'REQUISITES_VERIFIED']) await cmd(operator, k, 'check', { item: it });
  assert.equal((await cmd(operator, k, 'documents-checked')).status, 200);
  assert.equal((await cmd(operator, k, 'keden-record', { shortNumber: `TEST/${k.slice(0, 8)}`, shortDate: today, source: 'Оператор в Кеден' })).status, 200);
  await cmd(operator, k, 'transit-close', { source: 'Кеден, оператор' });
  await cmd(operator, k, 'customs-request', { type: 'UNLOAD' });
  assert.equal((await cmd(lead, k, 'customs-decision', { type: 'UNLOAD', status: 'CONFIRMED', inspector: 'Инспектор А.', evidence: 'Звонок инспектора' })).status, 200);
  assert.equal((await cmd(operator, k, 'operation-start', { kind: 'UNLOAD', svhRepresentativeId: LEAD_ID, clientRepPresence: 'PRESENT', toResourceId: WH, equipment: ['погрузчик'] })).status, 200);
  assert.equal((await cmd(operator, k, 'operation-finish', { weightKg: 1000, packages: 10, areaM2: 12, condition: 'OK' })).status, 200);
  if (!skip.includes('dt')) assert.equal((await cmd(operator, k, 'dt-check', { number: `ДТ-${k.slice(0, 6)}`, docDate: today, weightKg: 1000, packages: 10 })).json.result, 'MATCHED');
  if (!skip.includes('release')) {
    await cmd(operator, k, 'customs-request', { type: 'RELEASE' });
    assert.equal((await cmd(lead, k, 'customs-decision', { type: 'RELEASE', status: 'CONFIRMED', inspector: 'Инспектор А.', evidence: 'Подтверждение инспектора в мессенджере' })).status, 200);
    assert.equal((await cmd(lead, k, 'keden-release-mark')).status, 200);
  }
  if (!skip.includes('recipient')) await cmd(lead, k, 'recipient', { check: 'NOT_REQUIRED' });
  if (!skip.includes('finance')) assert.equal((await cmd(buh, k, 'finance-check', { status: 'PAID_CONFIRMED', basis: 'Счёт 15, платёж подтверждён бухгалтером' })).status, 200);
}
const issue = (k: string) => cmd(lead, k, 'issue', { recipientName: 'Водитель клиента', svhRepresentativeId: LEAD_ID });

test('QA-12: заехал на территорию, но не в зону — таймер не запущен; запуск только с подтверждённого размещения', async () => {
  const a = await newArrival(operator);
  const card = await lead.get(P(`/arrivals/${a.id}`));
  assert.equal(card.json.timer.state, 'NOT_STARTED');
  assert.equal((await lead.post(P(`/arrivals/${a.id}/confirm-registration`))).status, 400);
  assert.equal((await operator.post(P(`/arrivals/${a.id}/enter-zone`), { zoneResourceId: ZONE })).status, 200);
  const after = await lead.get(P(`/arrivals/${a.id}`));
  assert.equal(after.json.timer.state, 'RUNNING');
  assert.ok(after.json.timer.minutesLeft > 110);
  // Демо: машина в зоне 3 часа без регистрации — просрочка
  const ov = await lead.get(P('/overview'));
  assert.ok(ov.json.kpi.over2h >= 1);
});

test('QA-13: одна машина, два клиента, три декларации, транзитный остаток не считается грузом СВХ', async () => {
  const a = await newArrival(operator, 'IN_CUSTOMS_ZONE', [
    { clientId: C1, kind: 'FOR_SVH', goods: 'Груз 1', weightKg: 500, packages: 5 },
    { clientId: C1, kind: 'FOR_SVH', goods: 'Груз 2', weightKg: 300, packages: 3 },
    { clientId: C2, kind: 'ONWARD_TRANSIT', goods: 'Транзит дальше', weightKg: 900, packages: 9 },
  ]);
  const [k1, k2, k3] = a.consignmentIds;
  // Одна транзитная декларация на две партии клиента — одна запись со связями
  assert.equal((await cmd(operator, k1, 'declaration', { kind: 'TRANSIT', number: 'TD-555', alsoConsignmentIds: [k2] })).status, 200);
  assert.equal((await cmd(operator, k3, 'declaration', { kind: 'CMR', number: 'CMR-1' })).status, 200);
  assert.equal((await cmd(operator, k1, 'declaration', { kind: 'INVOICE', number: 'INV-1' })).status, 200);
  assert.equal((await db.one<any>(`SELECT count(*)::int AS n FROM svh_declarations WHERE number='TD-555'`)).n, 1);
  assert.equal((await db.one<any>(`SELECT count(*)::int AS n FROM svh_declaration_links l JOIN svh_declarations d ON d.id=l.declaration_id WHERE d.number='TD-555'`)).n, 2);
  const k3row = await lead.get(P(`/consignments/${k3}`));
  assert.equal(k3row.json.placement, 'ONWARD_TRANSIT');
  assert.equal(k3row.json.unloadChecks.find((x: any) => x.key === 'kind').ok, false);
  const arrival = await lead.get(P(`/arrivals/${a.id}`));
  assert.equal(arrival.json.reseal_required, true);
});

test('QA-14: сейф-пакет закрыт — оформление не завершается; открыть может только инспектор', async () => {
  const a = await newArrival(operator);
  const k = a.consignmentIds[0];
  await cmd(operator, k, 'safe-package', { to: 'SEALED' });
  for (const it of ['SCAN_BEFORE_PRINT', 'REQUISITES_VERIFIED']) await cmd(operator, k, 'check', { item: it });
  assert.equal((await cmd(operator, k, 'documents-checked')).json.code, 'SAFE_PACKAGE_OPEN');
  assert.equal((await cmd(operator, k, 'safe-package', { to: 'OPENED_BY_INSPECTOR_CONFIRMED', who: 'Сотрудник' })).json.code, 'INVALID_TRANSITION', 'минуя передачу уполномоченному — нельзя');
  await cmd(operator, k, 'safe-package', { to: 'TRANSFERRED_TO_AUTHORIZED_PERSON', who: 'Представитель клиента по доверенности №12' });
  await cmd(operator, k, 'safe-package', { to: 'OPENED_BY_INSPECTOR_CONFIRMED', who: 'Инспектор Б.' });
  assert.equal((await cmd(operator, k, 'documents-checked')).json.code, 'SAFE_PACKAGE_OPEN', 'документы ещё не возвращены');
  await cmd(operator, k, 'safe-package', { to: 'RETURNED_DOCUMENTS' });
  assert.equal((await cmd(operator, k, 'documents-checked')).status, 200);
});

test('QA-15/16: транзит закрыт, клиент сообщил — выгрузка заблокирована; после инспектора выгрузка можно, выдача нельзя', async () => {
  const a = await newArrival(operator, 'IN_CUSTOMS_ZONE');
  const k = a.consignmentIds[0];
  await cmd(operator, k, 'transit-close', { source: 'Кеден' });
  await cmd(operator, k, 'customs-request', { type: 'UNLOAD' });
  const fake = await cmd(lead, k, 'customs-decision', { type: 'UNLOAD', status: 'CONFIRMED', inspector: 'неизвестно', evidence: 'Клиент сообщил, что можно' });
  assert.equal(fake.status, 400);
  const start = await cmd(operator, k, 'operation-start', { kind: 'UNLOAD', svhRepresentativeId: LEAD_ID, clientRepPresence: 'UNKNOWN', toResourceId: WH });
  assert.equal(start.json.code, 'CUSTOMS_CONFIRMATION_REQUIRED');
  // Оператор без права проверки не может записать подтверждение инспектора
  assert.equal((await cmd(operator, k, 'customs-decision', { type: 'UNLOAD', status: 'CONFIRMED', inspector: 'И.', evidence: 'Звонок инспектора' })).status, 403);
  assert.equal((await cmd(lead, k, 'customs-decision', { type: 'UNLOAD', status: 'CONFIRMED', inspector: 'Инспектор В.', evidence: 'Звонок инспектора' })).status, 200);
  assert.equal((await cmd(operator, k, 'operation-start', { kind: 'UNLOAD', svhRepresentativeId: LEAD_ID, clientRepPresence: 'ABSENT', toResourceId: WH })).status, 200);
  assert.equal((await cmd(operator, k, 'operation-finish', { weightKg: 1000, packages: 10, areaM2: 12, condition: 'OK' })).status, 200);
  const card = await lead.get(P(`/consignments/${k}`));
  assert.equal(card.json.placement, 'STORED');
  assert.equal(card.json.issueChecks.find((x: any) => x.key === 'customs').ok, false);
  assert.equal((await issue(k)).json.code, 'CUSTOMS_CONFIRMATION_REQUIRED');
  // Подтверждение выгрузки не годится для выпуска; отметка Кеден раньше выпуска — нельзя
  assert.equal((await cmd(lead, k, 'keden-release-mark')).json.code, 'CUSTOMS_CONFIRMATION_REQUIRED');
});

test('QA-17/18: транзитный остаток требует новой пломбы; пустая машина уезжает — груз остаётся на складе', async () => {
  const a = await newArrival(operator, 'IN_CUSTOMS_ZONE', [
    { clientId: C1, kind: 'FOR_SVH', goods: 'Выгружается', weightKg: 1000, packages: 10 },
    { clientId: C2, kind: 'ONWARD_TRANSIT', goods: 'Едет дальше', weightKg: 400, packages: 4 },
  ]);
  const [k] = a.consignmentIds;
  // Груз для СВХ ещё в машине — выезд заблокирован
  assert.equal((await operator.post(P(`/arrivals/${a.id}/leave`))).json.code, 'EXIT_BLOCKED');
  await cmd(operator, k, 'transit-close', { source: 'Кеден' });
  await cmd(operator, k, 'customs-request', { type: 'UNLOAD' });
  await cmd(lead, k, 'customs-decision', { type: 'UNLOAD', status: 'CONFIRMED', inspector: 'Инспектор Г.', evidence: 'Звонок инспектора' });
  await cmd(operator, k, 'operation-start', { kind: 'UNLOAD', svhRepresentativeId: LEAD_ID, clientRepPresence: 'PRESENT', toResourceId: WH });
  await cmd(operator, k, 'operation-finish', { weightKg: 1000, packages: 10, areaM2: 12, condition: 'OK' });
  const blocked = await operator.post(P(`/arrivals/${a.id}/leave`));
  assert.equal(blocked.json.code, 'EXIT_BLOCKED', 'без повторного пломбирования не уезжает');
  assert.equal((await operator.post(P(`/arrivals/${a.id}/reseal-photo-sent`))).status, 400, 'фото раньше пломбы нельзя');
  await operator.post(P(`/arrivals/${a.id}/reseal-seal`), { newSealNumber: 'НП-777' });
  await operator.post(P(`/arrivals/${a.id}/reseal-photo-sent`));
  await operator.post(P(`/arrivals/${a.id}/reseal-registered`));
  await operator.post(P(`/arrivals/${a.id}/docs-to-driver`));
  assert.equal((await operator.post(P(`/arrivals/${a.id}/leave`))).status, 200);
  const card = await lead.get(P(`/consignments/${k}`));
  assert.equal(card.json.placement, 'STORED', 'выезд транспорта не равен выдаче');
  assert.equal(Number(card.json.stored_weight_kg), 1000);
});

test('QA-19: ДТ не совпадает — инцидент и блокировка выдачи', async () => {
  const a = await newArrival(operator, 'IN_CUSTOMS_ZONE');
  const k = a.consignmentIds[0];
  await prepare(k, ['dt']);
  const r = await cmd(operator, k, 'dt-check', { number: 'ДТ-ПЛОХАЯ', docDate: today, weightKg: 1000, packages: 9 });
  assert.equal(r.json.result, 'MISMATCH');
  assert.equal((await issue(k)).json.code, 'DOCUMENT_MISMATCH');
  assert.ok((await db.one<any>(`SELECT count(*)::int AS n FROM svh_incidents WHERE consignment_id=$1 AND kind='DT_MISMATCH' AND status='OPEN'`, [k])).n === 1);
  // Исправленная ДТ совпала, но инцидент ещё открыт — выдача по-прежнему заблокирована
  await cmd(operator, k, 'dt-check', { number: 'ДТ-ИСПР', docDate: today, weightKg: 1000, packages: 10 });
  assert.equal((await issue(k)).json.code, 'DOCUMENT_MISMATCH');
  const inc = await db.one<any>(`SELECT id FROM svh_incidents WHERE consignment_id=$1 AND status='OPEN'`, [k]);
  assert.equal((await lead.post(P(`/incidents/${inc.id}/resolve`), { resolution: 'Брокер подал исправленную ДТ' })).status, 200);
  assert.equal((await issue(k)).status, 200);
});

test('QA-20/21: выпуск подтверждён, оплата не подтверждена — блок; постоплата по договору — выдача допустима', async () => {
  const a = await newArrival(operator, 'IN_CUSTOMS_ZONE');
  const k = a.consignmentIds[0];
  await prepare(k, ['finance']);
  assert.equal((await issue(k)).json.code, 'PAYMENT_REQUIRED');
  // Подтвердить оплату может только сотрудник с правом payment.confirm
  assert.equal((await cmd(lead, k, 'finance-check', { status: 'PAID_CONFIRMED', basis: 'фото платёжки от клиента' })).status, 403);
  assert.equal((await cmd(buh, k, 'finance-check', { status: 'POSTPAY_CONTRACT', basis: 'Договор №7 от 01.02, постоплата 10 дней' })).status, 200);
  const r = await issue(k);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const card = await lead.get(P(`/consignments/${k}`));
  assert.equal(card.json.placement, 'ISSUED');
  assert.equal(card.json.stored_packages, 0);
  assert.equal(card.json.issue.act_status, 'PENDING');
});

test('QA-22: подтверждение выпуска отозвано перед выдачей — сервер отклоняет', async () => {
  const a = await newArrival(operator, 'IN_CUSTOMS_ZONE');
  const k = a.consignmentIds[0];
  await prepare(k);
  assert.equal((await cmd(lead, k, 'customs-decision', { type: 'RELEASE', status: 'REVOKED', inspector: 'Инспектор А.', evidence: 'Инспектор отозвал по телефону' })).status, 200);
  assert.equal((await issue(k)).json.code, 'CUSTOMS_CONFIRMATION_REQUIRED');
  const denied = await db.one<any>(`SELECT count(*)::int AS n FROM audit_events WHERE entity_id=$1 AND action='svh_consignment.issue_denied' AND outcome='DENIED'`, [k]);
  assert.equal(denied.n, 1);
});

test('QA-23: два сотрудника одновременно подтверждают одну выдачу — один факт, остаток не отрицательный', async () => {
  const a = await newArrival(operator, 'IN_CUSTOMS_ZONE');
  const k = a.consignmentIds[0];
  await prepare(k);
  const lead2 = await login('svh.lead@demo.test');
  const res = await Promise.all([issue(k), cmd(lead2, k, 'issue', { recipientName: 'Другой', svhRepresentativeId: LEAD_ID })]);
  assert.deepEqual(res.map((r) => r.status).sort(), [200, 400]);
  assert.equal((await db.one<any>('SELECT count(*)::int AS n FROM svh_issues WHERE consignment_id=$1', [k])).n, 1);
  assert.equal((await db.one<any>('SELECT stored_packages FROM svh_consignments WHERE id=$1', [k])).stored_packages, 0);
});

test('QA-24: повреждённая упаковка — инцидент, уведомление, блокировка выдачи', async () => {
  const a = await newArrival(operator, 'IN_CUSTOMS_ZONE');
  const k = a.consignmentIds[0];
  await cmd(operator, k, 'transit-close', { source: 'Кеден' });
  await cmd(operator, k, 'customs-request', { type: 'UNLOAD' });
  await cmd(lead, k, 'customs-decision', { type: 'UNLOAD', status: 'CONFIRMED', inspector: 'Инспектор Д.', evidence: 'Звонок инспектора' });
  await cmd(operator, k, 'operation-start', { kind: 'UNLOAD', svhRepresentativeId: LEAD_ID, clientRepPresence: 'PRESENT', toResourceId: WH });
  assert.equal((await cmd(operator, k, 'operation-finish', { weightKg: 980, packages: 10, areaM2: 12, condition: 'DAMAGED' })).status, 400, 'без описания повреждения нельзя');
  assert.equal((await cmd(operator, k, 'operation-finish', { weightKg: 980, packages: 10, areaM2: 12, condition: 'DAMAGED', conditionNote: 'Разорвана плёнка на 2 паллетах' })).status, 200);
  const kinds = (await db.query<any>(`SELECT kind FROM svh_incidents WHERE consignment_id=$1 ORDER BY kind`, [k])).map((r) => r.kind);
  assert.deepEqual(kinds, ['DAMAGE', 'WEIGHT_MISMATCH']);
  assert.ok((await db.one<any>(`SELECT count(*)::int AS n FROM notifications WHERE kind='SVH_INCIDENT' AND link LIKE $1`, [`%${k}`])).n >= 1);
  const card = await lead.get(P(`/consignments/${k}`));
  assert.equal(card.json.state, 'PROBLEM');
});

test('права: владелец видит СВХ, но не выдаёт; без svh.read — нет доступа; дубль номера краткой предупреждает', async () => {
  const owner = await login('owner.svh@demo.test');
  const ov = await owner.get(P('/overview'));
  assert.equal(ov.status, 200);
  const k = (await db.one<any>(`SELECT id FROM svh_consignments WHERE tenant_id=$1 AND placement='STORED' LIMIT 1`, [T])).id;
  assert.equal((await cmd(owner, k, 'issue', { recipientName: 'X', svhRepresentativeId: LEAD_ID })).status, 403);
  const a = await newArrival(operator);
  const k2 = a.consignmentIds[0];
  for (const it of ['SCAN_BEFORE_PRINT', 'REQUISITES_VERIFIED']) await cmd(operator, k2, 'check', { item: it });
  await cmd(operator, k2, 'documents-checked');
  const dup = await cmd(operator, k2, 'keden-record', { shortNumber: '50101/151226/0000101', shortDate: today, source: 'Кеден' });
  assert.equal(dup.json.code, 'DUPLICATE_SUSPECTED');
  assert.equal((await cmd(operator, k2, 'keden-record', { shortNumber: '50101/151226/0000101', shortDate: today, source: 'Кеден', confirmDuplicate: true })).status, 200);
  for (const tab of ['clearance', 'unload', 'stored', 'release', 'issued', 'problems', 'transit']) assert.equal((await lead.get(P(`/consignments?tab=${tab}`))).status, 200, tab);
});
