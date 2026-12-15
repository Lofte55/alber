/** Этап D — финансы: приёмочные сценарии ТЗ QA-20/21, QA-25…30 и инварианты денег. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { setAppSecret, resetRateLimits } from '../src/lib.ts';
import { seed, DEMO_PASSWORD, demoWagon } from '../src/seed.ts';
import { priceLine, splitByShares, collectServices, runReconciliations } from '../src/finance.ts';

let db: Db;
let app: ReturnType<typeof createApp>;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date());
const shift = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

function client() {
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { 'x-svh-csrf': '1', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, json: (res.headers.get('content-type') ?? '').includes('json') ? ((await res.json()) as any) : null };
  };
  return { get: (p: string) => call('GET', p), post: (p: string, b: unknown = {}) => call('POST', p, b), put: (p: string, b: unknown) => call('PUT', p, b) };
}
type Cl = ReturnType<typeof client>;
const ok = (r: { status: number; json: any }, msg: string, code = 200) => assert.equal(r.status, code, `${msg}: ${JSON.stringify(r.json)}`);
async function login(email: string) {
  resetRateLimits();
  const c = client();
  ok(await c.post('/api/auth/login', { email, password: DEMO_PASSWORD }), `login ${email}`);
  return c;
}
const one = async <T = any>(sql: string, p: unknown[] = []) => (await db.one<T>(sql, p))!;

let T3: string; let owner: Cl; let buh: Cl; let F: (p: string) => string;
before(async () => {
  setAppSecret('finance-secret');
  process.env.MFA_REQUIRED = '0';
  db = await openDb({ memory: true });
  await seed(db);
  app = createApp(db);
  T3 = (await one<{ id: string }>(`SELECT id FROM tenants WHERE name='Терминал Павлодар (демо)'`)).id;
  F = (p: string) => `/api/t/${T3}/finance${p}`;
  owner = await login('owner.combo@demo.test');
  // Бухгалтер терминала: приглашение из демо-данных — назначим роль напрямую существующему бухгалтеру
  const buhUser = await one<{ id: string }>(`SELECT id FROM users WHERE email='buh@demo.test'`);
  const m = await one<{ id: string }>(`INSERT INTO memberships (tenant_id, user_id, all_sites) VALUES ($1,$2,true) RETURNING id`, [T3, buhUser.id]);
  await db.query(`INSERT INTO membership_roles (membership_id, role_id) SELECT $1, id FROM roles WHERE tenant_id=$2 AND key='accountant'`, [m.id, T3]);
  buh = await login('buh@demo.test');
});
after(async () => { delete process.env.MFA_REQUIRED; await db.close(); });

test('деньги: расчёт в тиынах без float, НДС сверху и внутри, льгота, минимум; деление долей сохраняет сумму', () => {
  const t = { rate_minor: 150_00, free_units: 0, vat_mode: 'EXCLUDED', vat_rate: 12, min_amount_minor: null };
  const a = priceLine(t, '2.5');
  assert.equal(a.net, 375_00n); assert.equal(a.vat, 45_00n); assert.equal(a.total, 420_00n);
  const b = priceLine({ ...t, vat_mode: 'INCLUDED' }, 1);
  assert.equal(b.total, 150_00n); assert.equal(b.net + b.vat, 150_00n);
  assert.equal(priceLine({ ...t, free_units: 3 }, 2).total, 0n, 'внутри льготного срока');
  assert.equal(priceLine({ ...t, vat_mode: 'NONE', min_amount_minor: 1000_00 }, 1).total, 1000_00n, 'минимальная сумма');
  const parts = splitByShares(100_01n, [1 / 3, 1 / 3, 1 / 3]);
  assert.equal(parts.reduce((s, x) => s + x, 0n), 100_01n);
});

test('сбор услуг из фактов идемпотентен; общий въезд делится между клиентами без двойного начисления (QA-26, QA-09)', async () => {
  const before = await one<{ n: number }>(`SELECT count(*)::int AS n FROM fin_service_events WHERE tenant_id=$1`, [T3]);
  ok(await owner.post(F('/collect'), { from: shift(today, -30), to: today }), 'collect again');
  const after = await one<{ n: number }>(`SELECT count(*)::int AS n FROM fin_service_events WHERE tenant_id=$1`, [T3]);
  assert.equal(after.n, before.n, 'повторный сбор не создаёт дублей');
  // Въезд машины с партиями двух клиентов: один факт, две доли, сумма = тариф
  const e = await one<any>(`SELECT e.id FROM fin_service_events e JOIN fin_services s ON s.id=e.service_id WHERE e.tenant_id=$1 AND s.code='SVH_ENTRY' AND (SELECT count(*) FROM fin_event_payers p WHERE p.event_id=e.id) = 2 LIMIT 1`, [T3]);
  const ch = await db.query<any>(`SELECT total_minor, share FROM fin_charges WHERE event_id=$1`, [e.id]);
  assert.equal(ch.length, 2);
  assert.equal(ch.reduce((s, x) => s + BigInt(x.total_minor), 0n), 5_600_00n, '5000 ₸ + 12% НДС = 5600 ₸ на машину, поделено');
  const ev = await owner.get(F('/events'));
  assert.ok(ev.json.items.some((x: any) => x.payers?.includes('%')));
});

test('без тарифа — «ожидает тарифа», не ноль и не утверждается; после тарифа — пересчёт', async () => {
  const svc = await one<any>(`SELECT id FROM fin_services WHERE tenant_id=$1 AND code='CRANE'`, [T3]);
  const cl = await one<any>(`SELECT id FROM clients WHERE tenant_id=$1 ORDER BY created_at OFFSET 1 LIMIT 1`, [T3]);
  const e = await buh.post(F('/events'), { serviceId: svc.id, occurredOn: today, quantity: 3, clientId: cl.id, basis: 'Наряд №12, кран 3 часа' });
  ok(e, 'manual event', 201);
  ok(await buh.post(F(`/events/${e.json.id}/confirm`)), 'confirm');
  const ch = await one<any>(`SELECT id, status, total_minor, problem FROM fin_charges WHERE event_id=$1`, [e.json.id]);
  assert.equal(ch.status, 'ESTIMATED'); assert.equal(ch.total_minor, null); assert.equal(ch.problem, 'NO_TARIFF');
  assert.equal((await buh.post(F('/charges/approve'), { ids: [ch.id] })).status, 400);
  const le = await one<any>(`SELECT id FROM legal_entities WHERE tenant_id=$1 ORDER BY created_at LIMIT 1`, [T3]);
  assert.equal((await buh.post(F('/tariffs'), { serviceId: svc.id, legalEntityId: le.id, rate: '20000', vatMode: 'EXCLUDED', vatRate: 12, validFrom: shift(today, -1) })).status, 403, 'тарифы ведёт владелец');
  ok(await owner.post(F('/tariffs'), { serviceId: svc.id, legalEntityId: le.id, rate: '20 000', vatMode: 'EXCLUDED', vatRate: 12, validFrom: shift(today, -1) }), 'tariff', 201);
  ok(await buh.post(F('/charges/recalculate')), 'recalc');
  const re = await one<any>(`SELECT status, total_minor FROM fin_charges WHERE event_id=$1 AND status<>'VOIDED'`, [e.json.id]);
  assert.equal(re.status, 'PENDING_APPROVAL'); assert.equal(re.total_minor, String(3 * 20_000_00 * 112 / 100));
});

test('QA-25: смена прайса не меняет прошлое начисление; версия с той же датой — конфликт', async () => {
  const svc = await one<any>(`SELECT id FROM fin_services WHERE tenant_id=$1 AND code='WEIGHING'`, [T3]);
  const le = await one<any>(`SELECT id FROM legal_entities WHERE tenant_id=$1 ORDER BY created_at LIMIT 1`, [T3]);
  const old = await one<any>(`SELECT ch.id, ch.total_minor, ch.tariff_id FROM fin_charges ch WHERE ch.tenant_id=$1 AND ch.service_id=$2 LIMIT 1`, [T3, svc.id]);
  ok(await owner.post(F('/tariffs'), { serviceId: svc.id, legalEntityId: le.id, rate: '9999', vatMode: 'NONE', vatRate: 0, validFrom: shift(today, 1) }), 'new price', 201);
  const same = await one<any>(`SELECT total_minor, tariff_id FROM fin_charges WHERE id=$1`, [old.id]);
  assert.deepEqual(same, { total_minor: old.total_minor, tariff_id: old.tariff_id });
  const prev = await one<any>(`SELECT to_char(valid_to,'YYYY-MM-DD') AS v FROM fin_tariffs WHERE id=$1`, [old.tariff_id]);
  assert.equal(prev.v, today, 'прежняя версия закрыта днём раньше новой');
  assert.equal((await owner.post(F('/tariffs'), { serviceId: svc.id, legalEntityId: le.id, rate: '1', vatMode: 'NONE', vatRate: 0, validFrom: shift(today, 1) })).json.code, 'TARIFF_VERSION_CONFLICT');
});

test('QA-27/28: разовому клиенту — сверка сразу, постоянному — накопление до 15-го/конца месяца; повтор без дублей', async () => {
  const pending = await db.query<any>(`SELECT id FROM fin_charges WHERE tenant_id=$1 AND status='PENDING_APPROVAL'`, [T3]);
  ok(await buh.post(F('/charges/approve'), { ids: pending.map((x) => x.id) }), 'approve all');
  const regular = await one<any>(`SELECT client_id FROM fin_contracts WHERE tenant_id=$1 AND reconciliation='SEMI_MONTHLY'`, [T3]);
  const ordinary = today.endsWith('-15') ? shift(today, 1) : today; // обычный день — не 15-е и не конец месяца
  const lastDay = (d: string) => { const x = new Date(`${d.slice(0, 7)}-01T00:00:00Z`); x.setUTCMonth(x.getUTCMonth() + 1); x.setUTCDate(0); return x.toISOString().slice(0, 10); };
  const day = ordinary === lastDay(ordinary) ? shift(ordinary, -1) : ordinary;
  const r1 = await db.tx((q) => runReconciliations(q, T3, day, null));
  const recs = await db.query<any>(`SELECT client_id, kind FROM fin_reconciliations WHERE id = ANY($1::uuid[])`, [r1]);
  assert.ok(recs.length >= 1 && recs.every((r) => r.kind === 'ONE_OFF' && r.client_id !== regular.client_id), 'постоянный клиент копит до периода');
  const r2 = await db.tx((q) => runReconciliations(q, T3, day, null));
  assert.equal(r2.length, 0, 'повтор прогона — без дублей');
  // Конец периода, в который попадает начисление постоянного клиента: 15-е (за 1–15) или последний день (за 16–конец)
  const first = await one<any>(`SELECT to_char(min(occurred_on),'YYYY-MM-DD') AS d FROM fin_charges WHERE tenant_id=$1 AND client_id=$2 AND status='APPROVED' AND reconciliation_id IS NULL`, [T3, regular.client_id]);
  const end = Number(first.d.slice(8)) <= 15 ? `${first.d.slice(0, 7)}-15` : lastDay(first.d);
  const r3 = await db.tx((q) => runReconciliations(q, T3, end, null));
  const periodic = await db.query<any>(`SELECT kind, client_id FROM fin_reconciliations WHERE id = ANY($1::uuid[])`, [r3]);
  assert.ok(periodic.some((r) => r.kind === 'PERIODIC' && r.client_id === regular.client_id), `${end} — периодическая сверка`);
  assert.equal((await db.tx((q) => runReconciliations(q, T3, end, null))).length, 0);
});

test('сверка → ответ клиента → счёт → частичная оплата → сторно (QA-29); запреты распределения', async () => {
  const rec = await one<any>(`SELECT id, client_id, legal_entity_id, total_minor FROM fin_reconciliations WHERE tenant_id=$1 AND kind='ONE_OFF' ORDER BY created_at LIMIT 1`, [T3]);
  const R = (cmd: string) => F(`/reconciliations/${rec.id}/${cmd}`);
  assert.equal((await buh.post(F('/invoices'), { reconciliationId: rec.id })).json.code, 'RECONCILIATION_NOT_AGREED');
  ok(await buh.post(R('send')), 'send');
  assert.equal((await buh.post(R('agree'), {})).status, 400, 'согласование — только с ответом клиента');
  ok(await buh.post(R('agree'), { note: 'Клиент подтвердил по телефону, менеджер Айгерим' }), 'agree');
  const inv = await buh.post(F('/invoices'), { reconciliationId: rec.id });
  ok(inv, 'invoice draft', 201);
  const I = (cmd: string) => F(`/invoices/${inv.json.id}/${cmd}`);
  ok(await buh.post(I('issue'), { externalNumber: 'СФ-0001', issuedOn: today, dueOn: shift(today, 10) }), 'issue');
  const total = BigInt(rec.total_minor);
  assert.ok(total > 0n);
  const pay = await buh.post(F('/payments'), { legalEntityId: rec.legal_entity_id, clientId: rec.client_id, receivedOn: today, amount: ((total / 2n) / 100n).toString(), method: 'BANK', reference: 'ПП-100' });
  ok(pay, 'payment', 201);
  assert.equal((await buh.post(F('/payments'), { legalEntityId: rec.legal_entity_id, clientId: rec.client_id, receivedOn: today, amount: '1', method: 'BANK', reference: 'пп-100' })).json.code, 'DUPLICATE_PAYMENT');
  const P = (cmd: string) => F(`/payments/${pay.json.id}/${cmd}`);
  const half = ((total / 2n) / 100n).toString();
  assert.equal((await buh.post(P('allocate'), { invoiceId: inv.json.id, amount: half })).json.code, 'PAYMENT_NOT_CONFIRMED', 'фото платёжки ≠ оплата');
  ok(await buh.post(P('confirm')), 'confirm');
  ok(await buh.post(P('allocate'), { invoiceId: inv.json.id, amount: half }), 'allocate');
  assert.equal((await buh.post(P('allocate'), { invoiceId: inv.json.id, amount: '1' })).json.code, 'ALLOCATION_EXCEEDS_PAYMENT', 'сверх платежа нельзя');
  let card = (await buh.get(F(`/invoices/${inv.json.id}`))).json;
  assert.equal(card.pay_status, 'PARTIALLY_PAID');
  assert.equal(BigInt(card.outstanding_minor), total - BigInt(half) * 100n);
  ok(await buh.post(P('reverse'), { reason: 'Банк вернул платёж' }), 'reverse');
  card = (await buh.get(F(`/invoices/${inv.json.id}`))).json;
  assert.equal(card.pay_status, 'UNPAID', 'после сторно остаток восстановлен');
  assert.equal(card.allocations[0].reversed_at != null, true, 'история распределения сохранена');
  const debts = (await buh.get(F('/debts'))).json.items.find((d: any) => d.client_id === rec.client_id);
  assert.equal(BigInt(debts.balance), total);
  const ov = (await buh.get(F('/overview'))).json;
  assert.ok(BigInt(ov.now.debt) >= total);
  assert.equal((await buh.post(I('cancel'), { reason: 'тест' })).status, 200, 'без активных оплат счёт отменяется');
});

test('QA-30: неустойка без основания — только предложение; с основанием — утверждение и предъявление начислением', async () => {
  const k = await one<any>(`SELECT id, client_id FROM fin_contracts WHERE tenant_id=$1 LIMIT 1`, [T3]);
  const p = await buh.post(F('/penalties'), { clientId: k.client_id, note: 'Простой 5 суток сверх нормы' });
  ok(p, 'propose', 201);
  assert.equal((await buh.post(F(`/penalties/${p.json.id}/approve`))).json.code, 'PENALTY_BASIS_REQUIRED');
  const p2 = await buh.post(F('/penalties'), { clientId: k.client_id, contractId: k.id, basis: 'п. 5.2 договора', amount: '10000', rateNote: '0,1% в день' });
  ok(await buh.post(F(`/penalties/${p2.json.id}/approve`)), 'approve');
  ok(await buh.post(F(`/penalties/${p2.json.id}/present`)), 'present');
  const ch = await one<any>(`SELECT kind, status, total_minor FROM fin_charges WHERE id=(SELECT charge_id FROM fin_penalties WHERE id=$1)`, [p2.json.id]);
  assert.deepEqual(ch, { kind: 'PENALTY', status: 'APPROVED', total_minor: '1000000' });
});

test('QA-20/21: выдача СВХ — постоплата по договору допускает, без договора и оплаты — блок; ручное подтверждение сохраняется', async () => {
  const T2 = (await one<any>(`SELECT id FROM tenants WHERE name='СВХ Восток (демо)'`)).id;
  const k = await one<any>(`SELECT k.* FROM svh_consignments k WHERE k.tenant_id=$1 AND k.placement='STORED' AND k.dt_check='MATCHED' LIMIT 1`, [T2]);
  const { svhFinanceReadiness } = await import('../src/finance.ts');
  const postpay = await one<any>(`SELECT client_id, number FROM fin_contracts WHERE tenant_id=$1 AND settlement='POSTPAY'`, [T2]);
  const r = await svhFinanceReadiness(db, { ...k, finance_status: 'NOT_CHECKED', payer_client_id: null, client_id: postpay.client_id });
  assert.equal(r.ok, true); assert.match(r.basis!, /Постоплата по договору/);
  const other = await one<any>(`SELECT id FROM clients WHERE tenant_id=$1 AND id<>$2 LIMIT 1`, [T2, postpay.client_id]);
  const r2 = await svhFinanceReadiness(db, { ...k, finance_status: 'NOT_CHECKED', payer_client_id: null, client_id: other.id });
  assert.equal(r2.ok, false);
  assert.equal((await svhFinanceReadiness(db, { ...k, finance_status: 'PAID_CONFIRMED', client_id: other.id })).ok, true);
  assert.equal((await svhFinanceReadiness(db, { ...k, finance_status: 'BLOCKED', client_id: postpay.client_id })).ok, false, 'блокировка важнее договора');
});

test('права: оператор не видит финансы; менеджер ведёт договоры, но не утверждает начисления; другой tenant — нет доступа', async () => {
  const op = await login('operator@demo.test');
  assert.equal((await op.get(F('/overview'))).status, 403);
  const mgr = await login('manager@demo.test');
  const le = await one<any>(`SELECT id FROM legal_entities WHERE tenant_id=$1 LIMIT 1`, [T3]);
  const cl = await one<any>(`SELECT id FROM clients WHERE tenant_id=$1 ORDER BY created_at OFFSET 1 LIMIT 1`, [T3]);
  const k = await mgr.post(F('/contracts'), { legalEntityId: le.id, clientId: cl.id, number: 'Д-ТЕСТ', validFrom: today, settlement: 'POSTPAY', reconciliation: 'ONE_OFF' });
  assert.equal(k.json.code, 'VALIDATION', 'постоплата без срока оплаты');
  ok(await mgr.post(F('/contracts'), { legalEntityId: le.id, clientId: cl.id, number: 'Д-ТЕСТ', validFrom: today, settlement: 'PREPAY', reconciliation: 'ONE_OFF' }), 'contract', 201);
  assert.equal((await mgr.post(F('/charges/approve'), { ids: [crypto.randomUUID()] })).status, 403);
  const T1 = (await one<any>(`SELECT id FROM tenants WHERE name='Тупик Северный (демо)'`)).id;
  assert.equal((await buh.get(`/api/t/${T1}/finance/overview`)).status, 403);
  void demoWagon; void collectServices;
});
