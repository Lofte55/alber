/**
 * Сквозная проверка: каждая функция кабинета вызывается от лица нужной роли, по цепочке реального процесса.
 * Цель — убедиться, что всё, что есть в интерфейсе, работает end-to-end (а не только правила-блокировки).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { setAppSecret, resetRateLimits, totpFor, decrypt } from '../src/lib.ts';
import { seed, DEMO_PASSWORD, demoWagon } from '../src/seed.ts';

let db: Db;
let app: ReturnType<typeof createApp>;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date());

type Cl = ReturnType<typeof client>;
function client() {
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown, form?: FormData) => {
    const headers: Record<string, string> = { 'x-svh-csrf': '1', ...(cookie ? { cookie } : {}) };
    if (!form) headers['content-type'] = 'application/json';
    const res = await app.request(path, { method, headers, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const ct = res.headers.get('content-type') ?? '';
    return { status: res.status, json: ct.includes('json') ? ((await res.json()) as any) : null, text: ct.includes('json') ? '' : await res.text(), headers: res.headers };
  };
  return {
    get: (p: string) => call('GET', p),
    post: (p: string, b: unknown = {}) => call('POST', p, b),
    put: (p: string, b: unknown) => call('PUT', p, b),
    upload: (p: string, f: FormData) => call('POST', p, undefined, f),
  };
}
const ok = (r: { status: number; json: any }, msg: string, code = 200) => assert.equal(r.status, code, `${msg}: ${JSON.stringify(r.json)}`);

async function login(email: string, password = DEMO_PASSWORD): Promise<Cl> {
  resetRateLimits();
  const c = client();
  ok(await c.post('/api/auth/login', { email, password }), `login ${email}`);
  const me = await c.get('/api/auth/me');
  if (me.json.mfaSetupRequired) {
    const s = await c.post('/api/auth/mfa/setup');
    ok(await c.post('/api/auth/mfa/enable', { code: totpFor(s.json.secret, email).generate() }), 'mfa enable');
  } else if (me.json.mfaPending) {
    const row = await db.one<any>('SELECT mfa_secret FROM users WHERE email=$1', [email]);
    ok(await c.post('/api/auth/mfa/verify', { code: totpFor(decrypt(row.mfa_secret), email).generate() }), 'mfa verify');
  }
  return c;
}
const mailLink = async (email: string, part: string) =>
  (await db.one<any>(`SELECT link FROM mail_outbox WHERE to_email=$1 ORDER BY created_at DESC LIMIT 1`, [email])).link.split(part)[1];

before(async () => {
  setAppSecret('e2e-secret');
  db = await openDb({ memory: true });
  await seed(db);
  app = createApp(db);
});
after(async () => db.close());

test('Этап A: подключение предприятия, мастер, справочники, команда, документы, журнал, поиск, профиль', async () => {
  // Публичная заявка → одобрение админом платформы → приглашение владельцу
  const anon = client();
  ok(await anon.post('/api/auth/connect-requests', { companyName: 'ТОО «E2E Терминал»', partyType: 'LEGAL', identifier: '000000000555', city: 'Павлодар',
    contactName: 'Тест Владелец', email: 'e2e.owner@demo.test', phone: '+7 700 000 55 55', modules: ['RAIL', 'SVH'], comment: 'e2e', consent: true }), 'connect request');
  const admin = await login('admin@platform.test');
  const reqs = await admin.get('/api/platform/connect-requests?status=NEW');
  const req = reqs.json.items.find((r: any) => r.company_name === 'ТОО «E2E Терминал»');
  ok(await admin.post(`/api/platform/connect-requests/${req.id}/approve`, {}), 'approve');
  ok(await admin.get('/api/platform/tenants'), 'platform tenants');
  ok(await admin.get('/api/dev/mail'), 'dev mail');

  const token = await mailLink('e2e.owner@demo.test', '/invite/');
  ok(await anon.get(`/api/auth/invitations/${token}`), 'invitation info');
  const owner = client();
  ok(await owner.post(`/api/auth/invitations/${token}/accept`, { name: 'Тест Владелец', password: 'e2e-owner-pass-1', acceptTerms: true }), 'accept');
  const s = await owner.post('/api/auth/mfa/setup');
  ok(await owner.post('/api/auth/mfa/enable', { code: totpFor(s.json.secret, 'e2e.owner@demo.test').generate() }), 'owner mfa');
  const me = await owner.get('/api/auth/me');
  const T = me.json.workspaces[0].id;
  const P = (p: string) => `/api/t/${T}${p}`;

  // Мастер настройки
  const ctx = await owner.get(P('/context'));
  ok(ctx, 'context');
  ok(await owner.put(P('/organization'), { name: 'ТОО «E2E Терминал»', city: 'Павлодар', timezone: 'Asia/Almaty', version: ctx.json.tenant.version }), 'organization');
  ok(await owner.post(P('/onboarding'), { step: 2 }), 'onboarding step');
  const le = await owner.post(P('/legal-entities'), { name: 'ТОО «E2E»', country: 'KZ', entityType: 'LEGAL', identifier: '0000 0000 0555' });
  ok(le, 'legal entity', 201);
  ok(await owner.put(P(`/legal-entities/${le.json.id}`), { name: 'ТОО «E2E» (изм.)', country: 'KZ', entityType: 'LEGAL', identifier: '000000000555', version: le.json.version }), 'legal update');
  const site = await owner.post(P('/sites'), { name: 'База E2E', code: 'E2E', modules: ['RAIL', 'SVH', 'PLACES'], station: 'Ст. E2E' });
  ok(site, 'site', 201);
  ok(await owner.put(P(`/sites/${site.json.id}`), { name: 'База E2E', code: 'E2E', modules: ['RAIL', 'SVH', 'PLACES'], station: 'Ст. E2E (изм.)', version: site.json.version }), 'site update');
  const res = async (type: string, code: string, unit: string | null, value: number | null) => {
    const r = await owner.post(P('/resources'), { siteId: site.json.id, type, code, name: `${type} ${code}`, capacityUnit: unit, capacityValue: value });
    ok(r, `resource ${code}`, 201);
    return r.json;
  };
  const track1 = await res('TRACK', 'П-1', 'вагон', 6);
  await res('TRACK', 'П-2', 'вагон', 6);
  await res('CUSTOMS_ZONE', 'СС-1', 'машиномест', 8);
  await res('COVERED_WAREHOUSE', 'СК-1', 'м²', 500);
  await res('GATE', 'В-1', null, null);
  const place = await res('PLACE', 'М-1', 'м²', 100);
  ok(await owner.put(P(`/resources/${track1.id}`), { siteId: site.json.id, type: 'TRACK', code: 'П-1', name: 'Путь 1', capacityUnit: 'вагон', capacityValue: 7, version: track1.version }), 'resource update');
  ok(await owner.get(P('/sites')), 'sites list');
  ok(await owner.get(P(`/resources?siteId=${site.json.id}`)), 'resources list');
  ok(await owner.post(P('/onboarding'), { step: 5, complete: true }), 'onboarding complete');

  // Команда: приглашения всех ролей, повтор, отзыв, смена прав, отзыв доступа
  const roles = (await owner.get(P('/roles'))).json.items;
  const role = (k: string) => roles.find((r: any) => r.key === k).id;
  for (const [email, key] of [['e2e.disp@demo.test', 'rail_dispatcher'], ['e2e.op@demo.test', 'svh_operator'], ['e2e.lead@demo.test', 'svh_supervisor'],
    ['e2e.buh@demo.test', 'accountant'], ['e2e.mgr@demo.test', 'client_manager'], ['e2e.temp@demo.test', 'guard']]) {
    ok(await owner.post(P('/invitations'), { email, name: email.split('@')[0], roleIds: [role(key)], allSites: true }), `invite ${key}`, 201);
  }
  const invs = (await owner.get(P('/invitations'))).json.items;
  const tempInv = invs.find((i: any) => i.email === 'e2e.temp@demo.test');
  ok(await owner.post(P(`/invitations/${tempInv.id}/resend`)), 'resend');
  ok(await owner.post(P(`/invitations/${tempInv.id}/revoke`)), 'revoke invite');
  const accept = async (email: string, extraRoles: string[] = []) => {
    const t = await mailLink(email, '/invite/');
    const c = client();
    ok(await c.post(`/api/auth/invitations/${t}/accept`, { name: email.split('@')[0], password: 'e2e-member-pass-1', acceptTerms: true }), `accept ${email}`);
    void extraRoles;
    return email;
  };
  for (const e of ['e2e.disp@demo.test', 'e2e.op@demo.test', 'e2e.lead@demo.test', 'e2e.buh@demo.test', 'e2e.mgr@demo.test']) await accept(e);
  const members = (await owner.get(P('/members'))).json.items;
  const mgr = members.find((m: any) => m.email === 'e2e.mgr@demo.test');
  ok(await owner.put(P(`/members/${mgr.id}/access`), { roleIds: [role('client_manager'), role('rail_dispatcher')], allSites: true, siteIds: [] }), 'change access');
  // Временный сотрудник: принимает приглашение и теряет доступ
  ok(await owner.post(P('/invitations'), { email: 'e2e.temp2@demo.test', roleIds: [role('guard')], allSites: true }), 'invite temp2', 201);
  await accept('e2e.temp2@demo.test');
  const temp2 = (await owner.get(P('/members'))).json.items.find((m: any) => m.email === 'e2e.temp2@demo.test');
  ok(await owner.post(P(`/members/${temp2.id}/revoke`), { reason: 'Тест: временный сотрудник' }), 'revoke member');

  // Клиенты, брокеры, документы
  const broker = await owner.post(P('/brokers'), { name: 'Брокер E2E', organization: 'ТОО «Брокер»', phone: '+7 700 000 66 66' });
  ok(broker, 'broker', 201);
  ok(await owner.put(P(`/brokers/${broker.json.id}`), { name: 'Брокер E2E', organization: 'ТОО «Брокер» (изм.)', phone: '+7 700 000 66 66' }), 'broker update');
  const cl = await owner.post(P('/clients'), { partyType: 'LEGAL', country: 'KZ', legalName: 'ТОО «Клиент E2E»', identifier: '000000000777', brokerIds: [broker.json.id] });
  ok(cl, 'client', 201);
  ok(await owner.put(P(`/clients/${cl.json.id}`), { partyType: 'LEGAL', country: 'KZ', legalName: 'ТОО «Клиент E2E»', identifier: '000000000777', contactName: 'Контакт', brokerIds: [broker.json.id], version: cl.json.version }), 'client update');
  ok(await owner.get(P('/clients?q=E2E')), 'clients search');
  const card = await owner.get(P(`/clients/${cl.json.id}`));
  ok(card, 'client card');
  assert.equal(card.json.brokers.length, 1);
  const fd = new FormData();
  fd.append('entityType', 'client'); fd.append('entityId', cl.json.id); fd.append('docType', 'POWER_OF_ATTORNEY'); fd.append('title', 'Доверенность E2E'); fd.append('validUntil', '2030-12-31');
  fd.append('file', new File([Buffer.from('%PDF-1.4\n%e2e test\n')], 'dover.pdf', { type: 'application/pdf' }));
  ok(await owner.upload(P('/documents'), fd), 'upload', 201);
  const fake = new FormData();
  fake.append('entityType', 'client'); fake.append('entityId', cl.json.id); fake.append('docType', 'OTHER'); fake.append('title', 'Подделка');
  fake.append('file', new File([Buffer.from('MZ not a pdf')], 'virus.pdf', { type: 'application/pdf' }));
  assert.equal((await owner.upload(P('/documents'), fake)).json.code, 'FILE_TYPE', 'тип по содержимому');
  const docs = (await owner.get(P(`/documents?entityType=client&entityId=${cl.json.id}`))).json.items;
  const link = await owner.post(P(`/documents/${docs[0].id}/link`));
  ok(link, 'doc link');
  const file = await owner.get(link.json.url);
  assert.equal(file.status, 200);
  assert.match(file.text, /%PDF/);
  assert.equal((await client().get(link.json.url)).status, 401, 'ссылка без сессии не работает');

  // Журнал, уведомления, поиск, дашборд, профиль
  const audit = await owner.get(P('/audit'));
  ok(audit, 'audit');
  assert.ok(audit.json.total > 10);
  ok(await owner.get(P('/notifications')), 'notifications');
  ok(await owner.post(P('/notifications/read'), {}), 'read all');
  const search = await owner.get(P('/search?q=E2E'));
  assert.ok(search.json.items.length >= 2, 'поиск находит клиента и объект');
  const dash = await owner.get(P('/dashboard'));
  ok(dash, 'dashboard');
  assert.deepEqual(dash.json.modules.sort(), ['PLACES', 'RAIL', 'SVH']);
  ok(await owner.post('/api/auth/change-password', { current: 'e2e-owner-pass-1', next: 'e2e-owner-pass-2' }), 'change password');
  ok(await owner.post('/api/auth/sessions/revoke-others'), 'revoke other sessions');
  // Восстановление пароля сотрудника
  ok(await anon.post('/api/auth/forgot', { email: 'e2e.op@demo.test' }), 'forgot');
  const rt = await mailLink('e2e.op@demo.test', '/reset-password/');
  ok(await anon.post('/api/auth/reset', { token: rt, password: 'e2e-member-pass-2' }), 'reset');
  void place;
});

test('Этап B: тупик целиком и брони — полный цикл каждого объекта', async () => {
  const disp = await login('dispatcher@demo.test');
  const T = (await db.one<any>(`SELECT id FROM tenants WHERE name='Тупик Северный (демо)'`)).id;
  const S = (await db.one<any>(`SELECT id FROM sites WHERE tenant_id=$1`, [T])).id;
  const tr = async (code: string) => (await db.one<any>(`SELECT id FROM resources WHERE site_id=$1 AND code=$2`, [S, code])).id;
  const R = (p: string) => `/api/t/${T}/rail${p}`;
  const agro = (await db.one<any>(`SELECT id FROM clients WHERE tenant_id=$1 AND legal_name LIKE '%Агро%'`, [T])).id;

  ok(await disp.get(R('/overview')), 'overview');
  // Соглашение: создание, правка, отправка, подписи, активация, передача, расторжение
  const a = await disp.post(R('/agreements'), { siteId: S, clientId: agro, number: 'ТС-E2E', station: 'Ст. тест', validFrom: `${today.slice(0, 4)}-01-01`, validTo: `${today.slice(0, 4)}-12-31`, stayLimitDays: 4 });
  ok(a, 'agreement', 201);
  const ag = (await disp.get(R('/agreements'))).json.items.find((x: any) => x.number === 'ТС-E2E');
  ok(await disp.put(R(`/agreements/${a.json.id}`), { siteId: S, clientId: agro, number: 'ТС-E2E', station: 'Ст. тест (изм.)', validFrom: ag.valid_from, validTo: ag.valid_to, stayLimitDays: 5, version: ag.version }), 'agreement update');
  ok(await disp.post(R(`/agreements/${a.json.id}/send`)), 'send');
  for (const party of ['CLIENT', 'STATION', 'PROVIDER']) ok(await disp.post(R(`/agreements/${a.json.id}/sign`), { party, on: today }), `sign ${party}`);
  ok(await disp.post(R(`/agreements/${a.json.id}/activate`)), 'activate');
  ok(await disp.post(R(`/agreements/${a.json.id}/handover`), { on: today, originalLocation: 'Сейф офиса' }), 'handover');
  ok(await disp.post(R(`/agreements/${a.json.id}/terminate`), { reason: 'E2E: дубль' }), 'terminate');

  // Заявка: подача с согласованием и выполнением; уборка — отклонение
  const sup = await disp.post(R('/requests'), { siteId: S, type: 'SUPPLY', clientId: agro, wagonNumbers: [demoWagon('5177001')], source: 'CLIENT', desiredOn: today });
  ok(sup, 'supply request', 201);
  for (const to of ['CHECKING']) ok(await disp.post(R(`/requests/${sup.json.id}/transition`), { to }), to);
  ok(await disp.post(R(`/requests/${sup.json.id}/transition`), { to: 'COORDINATED', agreedOn: today, stationConfirmation: 'Приёмосдатчик, телефон' }), 'coordinated');
  ok(await disp.get(R(`/requests/${sup.json.id}`)), 'request card');
  const rem = await disp.post(R('/requests'), { siteId: S, type: 'REMOVAL', clientId: agro, expectedCount: 1, source: 'STAFF' });
  ok(await disp.post(R(`/requests/${rem.json.id}/transition`), { to: 'REJECTED', reason: 'E2E' }), 'rejected');

  // Визит: ожидается → подан → перестановка → запрос уборки → исправление даты → убран; второй — отмена до прибытия
  const v = await disp.post(R('/visits'), { siteId: S, number: demoWagon('5177001'), status: 'EXPECTED', clientId: agro, requestId: sup.json.id, on: today });
  ok(v, 'expected visit', 201);
  ok(await disp.post(R(`/visits/${v.json.id}/supply`), { trackId: await tr('П-4'), on: today, time: '09:30', source: 'STATION' }), 'supply');
  ok(await disp.post(R(`/visits/${v.json.id}/move`), { trackId: await tr('П-3'), on: today }), 'move');
  ok(await disp.post(R(`/visits/${v.json.id}/request-removal`), { on: today }), 'request removal');
  ok(await disp.post(R(`/visits/${v.json.id}/correct`), { field: 'supplied', on: today, time: '09:00', reason: 'По данным станции', disputed: false }), 'correct');
  ok(await disp.post('/api/t/' + T + '/rail/weighings', { visitId: v.json.id, weighedOn: today, kind: 'ARRIVAL', gross: 80, tare: 22 }), 'weighing', 201);
  ok(await disp.post(R(`/visits/${v.json.id}/remove`), { on: today, source: 'STATION' }), 'remove');
  ok(await disp.post(R(`/requests/${sup.json.id}/transition`), { to: 'EXECUTED' }), 'executed');
  const card = await disp.get(R(`/visits/${v.json.id}`));
  const types = new Set(card.json.events.map((e: any) => e.type));
  for (const t of ['SUPPLIED', 'TRACK_CHANGED', 'REMOVAL_REQUESTED', 'CORRECTED', 'REMOVED']) assert.ok(types.has(t), `событие ${t}`);
  assert.equal(card.json.status, 'REMOVED');
  const v2 = await disp.post(R('/visits'), { siteId: S, number: demoWagon('5177002'), status: 'EXPECTED', clientId: agro, on: today });
  ok(await disp.post(R(`/visits/${v2.json.id}/cancel`), { reason: 'Станция отменила' }), 'cancel expected');
  // Инцидент: вагон без клиента → разбор с назначением клиента
  const v3 = await disp.post(R('/visits'), { siteId: S, number: demoWagon('5177003'), status: 'ON_SITE', trackId: await tr('П-4'), on: today });
  assert.match(v3.json.incident, /Клиент/);
  ok(await disp.post(R(`/visits/${v3.json.id}/resolve-incident`), { resolution: 'Клиент установлен по накладной', clientId: agro }), 'resolve incident');

  // Перепись: черновик → номера → отложить одно предложение → применить → закрыть расхождение → разноска CSV
  const snap = await disp.post(R('/snapshots'), { siteId: S, on: today, shift: 'NIGHT' });
  const view0 = await disp.get(R(`/snapshots/${snap.json.id}`));
  for (const t of view0.json.tracks) {
    const nums = view0.json.current.filter((c: any) => c.track_id === t.id).map((c: any) => c.number);
    ok(await disp.put(R(`/snapshots/${snap.json.id}/tracks/${t.id}`), { checked: true, numbers: t.code === 'П-1' ? nums.slice(1) : nums }), `census ${t.code}`);
  }
  const view = await disp.get(R(`/snapshots/${snap.json.id}`));
  const missing = view.json.diff.items.find((i: any) => i.kind === 'MISSING');
  assert.ok(missing, 'отсутствующий вагон найден');
  const ap = await disp.post(R(`/snapshots/${snap.json.id}/apply`), { decisions: [{ key: missing.key, apply: false }] });
  ok(ap, 'apply');
  assert.equal(ap.json.summary.skipped, 1);
  const disc = (await disp.get(R('/discrepancies?status=OPEN'))).json.items;
  ok(await disp.post(R(`/discrepancies/${disc[0].id}/resolve`), { resolution: 'Вагон на месте, ошибка переписи' }), 'resolve discrepancy');
  ok(await disp.get(R('/snapshots')), 'snapshots list');
  ok(await disp.get(R('/weighings')), 'weighings list');
  const csv = await disp.get(R(`/journal.csv?siteId=${S}&on=${today}`));
  assert.equal(csv.status, 200);
  assert.match(csv.text, /"Вагон";"Путь";"Клиент";"Отметка"/);
  assert.match(csv.text, /"Подан и убран";"[\d.]+";"точное время";"[\d.]+";"только дата"/, 'подача и уборка в один день, точность раздельно');

  // Брони: запрос → резерв → подтверждение → использование → продление → завершение; второй — отмена
  const mgr = await login('manager@demo.test');
  const T3 = (await db.one<any>(`SELECT id FROM tenants WHERE name='Терминал Павлодар (демо)'`)).id;
  const B = (p: string) => `/api/t/${T3}/bookings${p}`;
  const resList = (await mgr.get(B('/resources'))).json.items;
  const pl = resList.find((r: any) => r.code === 'М-4');
  const c3 = (await db.one<any>(`SELECT id FROM clients WHERE tenant_id=$1 LIMIT 1`, [T3])).id;
  const at = (d: number, h: number) => `2031-03-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00+05:00`;
  const b = await mgr.post(B(''), { resourceId: pl.id, clientId: c3, startAt: at(1, 9), endAt: at(3, 18), service: 'Аренда места' });
  ok(b, 'booking', 201);
  ok(await mgr.post(B(`/${b.json.id}/hold`), { holdUntil: '2031-02-28T18:00:00+05:00' }), 'hold');
  ok(await mgr.post(B(`/${b.json.id}/confirm`)), 'confirm');
  ok(await mgr.post(B(`/${b.json.id}/start`)), 'start');
  ok(await mgr.post(B(`/${b.json.id}/extend`), { endAt: at(5, 18) }), 'extend');
  ok(await mgr.post(B(`/${b.json.id}/complete`)), 'complete');
  const b2 = await mgr.post(B(''), { resourceId: pl.id, clientId: c3, startAt: at(10, 9), endAt: at(11, 18) });
  ok(await mgr.post(B(`/${b2.json.id}/cancel`), { reason: 'Клиент передумал' }), 'cancel booking');
  const list = await mgr.get(B(`?from=${encodeURIComponent(at(1, 0))}&to=${encodeURIComponent(at(20, 0))}`));
  assert.deepEqual(list.json.items.filter((x: any) => x.resource_id === pl.id).map((x: any) => x.status).sort(), ['CANCELLED', 'COMPLETED']);
});

test('Этап C: СВХ — прибытие, оформление, таможня, выгрузка, перемещение, осмотр, выпуск, выдача, выезд', async () => {
  const op = await login('operator@demo.test');
  const lead = await login('svh.lead@demo.test');
  const buh = await login('buh@demo.test');
  const T = (await db.one<any>(`SELECT id FROM tenants WHERE name='СВХ Восток (демо)'`)).id;
  const S = (await db.one<any>(`SELECT id FROM sites WHERE tenant_id=$1`, [T])).id;
  const V = (p: string) => `/api/t/${T}/svh${p}`;
  const leadId = (await db.one<any>(`SELECT id FROM users WHERE email='svh.lead@demo.test'`)).id;
  const [c1] = (await db.query<any>('SELECT id FROM clients WHERE tenant_id=$1', [T])).map((r) => r.id);
  const broker = (await op.get(`/api/t/${T}/brokers`)).json.items[0]?.id ?? null;

  const g = await op.get(V(`/gates?siteId=${S}`));
  ok(g, 'gates');
  assert.ok(g.json.suggested, 'предложены свободные ворота');
  const zone = g.json.zones[0].id;
  const wh = g.json.storage.find((r: any) => r.type === 'COVERED_WAREHOUSE').id;
  const yard = g.json.storage.find((r: any) => r.type === 'CUSTOMS_ZONE').id;

  const a = await op.post(V('/arrivals'), { siteId: S, kind: 'TRUCK', truckNumber: '900E2E02', trailerNumber: '90E2E02', driverName: 'Водитель', driverPhone: '+7 700', arrivedAt: new Date(Date.now() - 60_000).toISOString(),
    placement: 'ON_SITE_OUTSIDE_CUSTOMS_ZONE', gateResourceId: g.json.suggested, sealNumber: 'ПЛ-E2E',
    consignments: [{ clientId: c1, kind: 'FOR_SVH', goods: 'Груз E2E', hsCodes: ['8471300000'], weightKg: 2000, packages: 20, brokerId: broker }] });
  ok(a, 'arrival', 201);
  const A = (cmd: string) => V(`/arrivals/${a.json.id}/${cmd}`);
  const k = a.json.consignmentIds[0];
  const K = (cmd: string) => V(`/consignments/${k}/${cmd}`);
  ok(await op.post(A('enter-zone'), { zoneResourceId: zone }), 'enter zone');
  ok(await op.post(A('set-gate'), { gateResourceId: g.json.suggested }), 'set gate');
  ok(await op.post(A('photos-sent'), { channel: 'Мессенджер', recipient: 'Инспектор' }), 'photos sent');
  ok(await op.post(A('confirm-registration')), 'registration');
  assert.equal((await op.get(V(`/arrivals/${a.json.id}`))).json.timer.state, 'DONE');

  // Оформление
  ok(await op.post(K('notify-client'), { channel: 'Телефон', result: 'Клиент принял' }), 'notify');
  ok(await op.post(K('set-missing-docs'), { missing: ['Инвойс'] }), 'missing docs');
  ok(await op.post(K('declaration'), { kind: 'INVOICE', number: 'INV-E2E', docDate: today, weightKg: 2000, packages: 20 }), 'declaration');
  ok(await op.post(K('set-missing-docs'), { missing: [] }), 'docs received');
  ok(await op.post(K('safe-package'), { to: 'SEALED' }), 'safe sealed');
  ok(await op.post(K('safe-package'), { to: 'TRANSFERRED_TO_AUTHORIZED_PERSON', who: 'Представитель по доверенности' }), 'safe transferred');
  ok(await op.post(K('safe-package'), { to: 'OPENED_BY_INSPECTOR_CONFIRMED', who: 'Инспектор' }), 'safe opened');
  ok(await op.post(K('safe-package'), { to: 'RETURNED_DOCUMENTS' }), 'safe returned');
  for (const item of ['SCAN_BEFORE_PRINT', 'REQUISITES_VERIFIED', 'COPIES_PREPARED', 'PRINT_MARKS', 'SCAN_AFTER_PRINT', 'ARCHIVE_COPY', 'ORIGINALS_RETURNED', 'PHOTOS_TO_INSPECTOR']) {
    ok(await op.post(K('check'), { item }), `check ${item}`);
  }
  ok(await op.post(K('documents-checked')), 'documents checked');
  ok(await op.post(K('keden-record'), { shortNumber: 'E2E/151226/1', shortDate: today, source: 'Оператор, Кеден' }), 'keden record');

  // Таможня и выгрузка
  ok(await op.post(K('transit-close'), { source: 'Кеден' }), 'transit close');
  ok(await op.post(K('customs-request'), { type: 'UNLOAD' }), 'unload request');
  ok(await lead.post(K('customs-decision'), { type: 'UNLOAD', status: 'CONFIRMED', inspector: 'Инспектор Е.', evidence: 'Звонок инспектора' }), 'unload confirmed');
  ok(await op.post(K('operation-start'), { kind: 'UNLOAD', svhRepresentativeId: leadId, clientRepPresence: 'PRESENT', toResourceId: wh, equipment: ['погрузчик', 'грузчики'] }), 'unload start');
  ok(await op.post(K('operation-finish'), { weightKg: 2000, packages: 20, areaM2: 12, condition: 'OK' }), 'unload finish');
  // Перемещение и осмотр на складе
  ok(await op.post(K('operation-start'), { kind: 'MOVE', svhRepresentativeId: leadId, clientRepPresence: 'ABSENT', toResourceId: yard }), 'move start');
  ok(await op.post(K('operation-finish'), { condition: 'OK' }), 'move finish');
  ok(await op.post(K('operation-start'), { kind: 'INSPECTION', svhRepresentativeId: leadId, clientRepPresence: 'PRESENT' }), 'inspection start');
  ok(await op.post(K('operation-finish'), { condition: 'OK' }), 'inspection finish');
  // Ручной инцидент и его закрытие
  ok(await op.post(K('incident'), { kind: 'OTHER', description: 'Проверка ручного инцидента', blocking: true }), 'incident');
  const inc = await db.one<any>(`SELECT id FROM svh_incidents WHERE consignment_id=$1 AND status='OPEN'`, [k]);
  ok(await lead.post(V(`/incidents/${inc.id}/resolve`), { resolution: 'Закрыт в рамках проверки' }), 'resolve incident');

  // Выпуск и выдача
  const dt = await op.post(K('dt-check'), { number: 'ДТ-E2E', docDate: today, weightKg: 2000, packages: 20 });
  assert.equal(dt.json.result, 'MATCHED');
  ok(await op.post(K('customs-request'), { type: 'RELEASE' }), 'release request');
  ok(await lead.post(K('customs-decision'), { type: 'RELEASE', status: 'CONFIRMED', inspector: 'Инспектор Е.', evidence: 'Подтверждение инспектора в системе' }), 'release confirmed');
  ok(await lead.post(K('keden-release-mark')), 'keden release mark');
  ok(await lead.post(K('recipient'), { check: 'CONFIRMED', name: 'Иванов И.', basis: 'Доверенность №5 до 31.12' }), 'recipient');
  ok(await buh.post(K('finance-check'), { status: 'PAID_CONFIRMED', basis: 'Счёт 1, платёж подтверждён' }), 'finance');
  const card = await lead.get(V(`/consignments/${k}`));
  assert.ok(card.json.issueChecks.every((c: any) => c.ok), JSON.stringify(card.json.issueChecks));
  assert.equal(card.json.state, 'READY');
  ok(await lead.post(K('issue'), { recipientName: 'Иванов И.', svhRepresentativeId: leadId, vehicle: '777AAA02', cmrPrinted: true }), 'issue');
  const after = await lead.get(V(`/consignments/${k}`));
  assert.equal(after.json.placement, 'ISSUED');
  assert.deepEqual(after.json.movements.map((m: any) => m.kind), ['IN', 'MOVE', 'OUT']);

  // Выезд и списки
  ok(await op.post(A('docs-to-driver')), 'docs to driver');
  ok(await op.post(A('leave')), 'leave');
  ok(await op.get(V('/overview')), 'overview');
  for (const tab of ['clearance', 'unload', 'stored', 'release', 'issued', 'problems', 'transit', 'all']) ok(await op.get(V(`/consignments?tab=${tab}`)), `tab ${tab}`);
  ok(await op.get(V('/arrivals?status=ALL')), 'arrivals all');
  ok(await op.get(V('/members')), 'members for representative');
  // Документы СВХ: фото к прибытию
  const fd = new FormData();
  fd.append('entityType', 'svh_arrival'); fd.append('entityId', a.json.id); fd.append('docType', 'PHOTO_FRONT'); fd.append('title', 'Передний номер');
  fd.append('file', new File([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])], 'front.jpg', { type: 'image/jpeg' }));
  ok(await op.upload(`/api/t/${T}/documents`, fd), 'photo upload', 201);
});

test('Роли: кто что видит — меню и разделы соответствуют правам', async () => {
  const cases: [string, string, string[], string[]][] = [
    ['director@demo.test', 'Терминал Павлодар (демо)', ['rail/overview', 'svh/overview', 'bookings', 'clients', 'audit'], ['members', 'svh/members']],
    ['dispatcher@demo.test', 'Тупик Северный (демо)', ['rail/overview', 'bookings', 'clients'], ['audit', 'members', 'svh/overview']],
    ['manager@demo.test', 'Терминал Павлодар (демо)', ['clients', 'brokers', 'bookings'], ['rail/overview', 'svh/overview', 'audit']],
    ['operator@demo.test', 'СВХ Восток (демо)', ['svh/overview', 'clients'], ['rail/overview', 'members', 'audit']],
  ];
  for (const [email, tenant, allowed, denied] of cases) {
    const c = await login(email);
    const T = (await db.one<any>('SELECT id FROM tenants WHERE name=$1', [tenant])).id;
    for (const p of allowed) assert.equal((await c.get(`/api/t/${T}/${p}`)).status, 200, `${email} → ${p}`);
    for (const p of denied) assert.equal((await c.get(`/api/t/${T}/${p}`)).status, 403, `${email} ✗ ${p}`);
  }
});

test('Нумерация: параллельное создание заявок и прибытий не даёт дублей номеров', async () => {
  const disp = await login('dispatcher@demo.test');
  const T = (await db.one<any>(`SELECT id FROM tenants WHERE name='Тупик Северный (демо)'`)).id;
  const S = (await db.one<any>(`SELECT id FROM sites WHERE tenant_id=$1`, [T])).id;
  const cl = (await db.one<any>(`SELECT id FROM clients WHERE tenant_id=$1 LIMIT 1`, [T])).id;
  const res = await Promise.all(Array.from({ length: 5 }, () => disp.post(`/api/t/${T}/rail/requests`, { siteId: S, type: 'REMOVAL', clientId: cl, expectedCount: 1, source: 'STAFF' })));
  assert.deepEqual(res.map((r) => r.status), [201, 201, 201, 201, 201]);
  assert.equal(new Set(res.map((r) => r.json.number)).size, 5);
});

test('Сброс MFA сотрудника: только с причиной, сессии завершаются, при входе MFA настраивается заново', async () => {
  const buhC = await login('buh@demo.test'); // включит MFA при входе
  const owner = await login('owner.svh@demo.test');
  const T = (await db.one<any>(`SELECT id FROM tenants WHERE name='СВХ Восток (демо)'`)).id;
  const m = (await owner.get(`/api/t/${T}/members`)).json.items.find((x: any) => x.email === 'buh@demo.test');
  assert.equal((await owner.post(`/api/t/${T}/members/${m.id}/reset-mfa`, {})).status, 400, 'без причины нельзя');
  ok(await owner.post(`/api/t/${T}/members/${m.id}/reset-mfa`, { reason: 'Потерян телефон' }), 'reset mfa');
  assert.equal((await buhC.get('/api/auth/me')).json.user, null, 'сессии завершены');
  const again = client();
  resetRateLimits();
  ok(await again.post('/api/auth/login', { email: 'buh@demo.test', password: DEMO_PASSWORD }), 'relogin');
  assert.equal((await again.get('/api/auth/me')).json.mfaSetupRequired, true);
  const self = (await owner.get(`/api/t/${T}/members`)).json.items.find((x: any) => x.isMe);
  assert.equal((await owner.post(`/api/t/${T}/members/${self.id}/reset-mfa`, { reason: 'себе' })).status, 403);
});
