/** Этап F: кабинет клиента — приглашение, изоляция (QA-35), документы по явной видимости, заявки, финансы, команда. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { setAppSecret, resetRateLimits } from '../src/lib.ts';
import { seed, ensurePortalDemo, DEMO_PASSWORD } from '../src/seed.ts';

let db: Db;
let app: ReturnType<typeof createApp>;

function client() {
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown, form?: FormData) => {
    const res = await app.request(path, {
      method,
      headers: { 'x-svh-csrf': '1', ...(form ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) },
      body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const ct = res.headers.get('content-type') ?? '';
    return { status: res.status, json: ct.includes('json') ? ((await res.json()) as any) : null, ct };
  };
  return {
    get: (p: string) => call('GET', p), post: (p: string, b: unknown = {}) => call('POST', p, b), put: (p: string, b: unknown) => call('PUT', p, b),
    upload: (p: string, f: FormData) => call('POST', p, undefined, f),
  };
}
const ok = (r: { status: number; json: any }, msg: string, code = 200) => assert.equal(r.status, code, `${msg}: ${JSON.stringify(r.json)}`);
async function login(email: string, password = DEMO_PASSWORD) { resetRateLimits(); const c = client(); ok(await c.post('/api/auth/login', { email, password }), email); return c; }
const one = async <T = any>(sql: string, p: unknown[] = []) => (await db.one<T>(sql, p))!;
const pdf = () => new File([Buffer.from('%PDF-1.4\n% test\n')], 'doc.pdf', { type: 'application/pdf' });

let T3: string; let C1: string; let C2: string;
before(async () => {
  setAppSecret('portal-secret');
  process.env.MFA_REQUIRED = '0';
  db = await openDb({ memory: true });
  await seed(db);
  await ensurePortalDemo(db);
  await ensurePortalDemo(db); // повторный запуск ничего не дублирует
  app = createApp(db);
  T3 = (await one(`SELECT id FROM tenants WHERE name='Терминал Павлодар (демо)'`)).id;
  C1 = (await one(`SELECT id FROM clients WHERE tenant_id=$1 AND legal_name LIKE '%Агро-Экспорт%'`, [T3])).id;
  C2 = (await one(`SELECT id FROM clients WHERE tenant_id=$1 AND legal_name LIKE '%Строймаш%'`, [T3])).id;
});
after(async () => { delete process.env.MFA_REQUIRED; await db.close(); });

async function portalOf(email: string) {
  const c = await login(email);
  const me = (await c.get('/api/auth/me')).json;
  assert.equal(me.portals.length, 1, `${email}: один кабинет`);
  return { c, P: (p: string) => `/api/portal/${me.portals[0].id}${p}`, me };
}

test('демо: учётки клиентов созданы один раз, клиент не видит внутренний кабинет', async () => {
  assert.equal((await one(`SELECT count(*)::int AS n FROM users WHERE email LIKE 'client%@demo.test'`)).n, 2);
  const { c, me, P } = await portalOf('client@demo.test');
  assert.equal(me.workspaces.length, 0, 'у клиента нет членства предприятия');
  assert.equal((await c.get(`/api/t/${T3}/context`)).status, 403, 'внутренний API закрыт');
  assert.equal((await c.get(`/api/t/${T3}/svh/consignments`)).status, 403);
  const ctx = (await c.get(P('/context'))).json;
  assert.equal(ctx.clientName, 'ТОО «Агро-Экспорт (демо)»');
  assert.equal(ctx.perms.length, 5);
  // Чужой кабинет по подставленному id
  const other = await one(`SELECT id FROM client_members WHERE client_id=$1`, [C2]);
  assert.equal((await c.get(`/api/portal/${other.id}/context`)).status, 403);
});

test('приглашение от менеджера клиентов → новый аккаунт → вход в кабинет', async () => {
  const mgr = await login('manager@demo.test');
  const inv = await mgr.post(`/api/t/${T3}/clients/${C1}/portal/invite`, { email: 'buh.agro@client.test', name: 'Бухгалтер Агро', perms: ['portal.finance', 'portal.documents'] });
  ok(inv, 'invite', 201);
  const mail = await one(`SELECT link FROM mail_outbox WHERE to_email='buh.agro@client.test' ORDER BY created_at DESC LIMIT 1`);
  assert.ok(mail.link.includes('/portal/invite/'), 'письмо ведёт в кабинет клиента');
  const anon = client();
  const info = (await anon.get(`/api/auth/client-invitations/${inv.json.devToken}`)).json;
  assert.equal(info.state, 'VALID');
  assert.equal(info.clientName, 'ТОО «Агро-Экспорт (демо)»');
  ok(await anon.post(`/api/auth/client-invitations/${inv.json.devToken}/accept`, { name: 'Бухгалтер Агро', password: 'Client-pass-2026', acceptTerms: true }), 'accept');
  assert.equal((await anon.post(`/api/auth/client-invitations/${inv.json.devToken}/accept`, { acceptTerms: true })).status, 400, 'ссылка одноразовая');
  const me = (await anon.get('/api/auth/me')).json;
  assert.equal(me.portals.length, 1);
  const P = (p: string) => `/api/portal/${me.portals[0].id}${p}`;
  ok(await anon.get(P('/finance')), 'бухгалтеру клиента открыты финансы');
  assert.equal((await anon.get(P('/cargo'))).status, 403, 'грузы этому человеку не открыты');
  assert.equal((await anon.get(P('/team'))).status, 403);
  // Сотрудник видит доступ в карточке клиента
  const card = (await mgr.get(`/api/t/${T3}/clients/${C1}/portal`)).json;
  assert.ok(card.members.some((m: any) => m.email === 'buh.agro@client.test'));
  // Оператор СВХ не может приглашать клиентов
  const op = await login('operator@demo.test');
  assert.equal((await op.post(`/api/t/${T3}/clients/${C1}/portal/invite`, { email: 'x@client.test', perms: ['portal.cargo'] })).status, 403);
});

test('QA-35: одна машина, два клиента — каждый видит только свои партии и вагоны', async () => {
  const a = await one(`SELECT id FROM svh_arrivals WHERE tenant_id=$1 AND truck_number='123ABC02'`, [T3]);
  const k1 = await one(`SELECT id FROM svh_consignments WHERE arrival_id=$1 AND client_id=$2`, [a.id, C1]);
  const k2 = await one(`SELECT id FROM svh_consignments WHERE arrival_id=$1 AND client_id=$2`, [a.id, C2]);
  const one1 = await portalOf('client@demo.test');
  const two = await portalOf('client2@demo.test');
  const cargo1 = (await one1.c.get(one1.P('/cargo?scope=all'))).json.items;
  assert.ok(cargo1.length >= 3 && cargo1.some((x: any) => x.id === k1.id));
  assert.ok(!cargo1.some((x: any) => x.id === k2.id), 'чужая партия той же машины не в списке');
  assert.equal((await one1.c.get(one1.P(`/cargo/${k2.id}`))).status, 404, 'и не открывается по ссылке');
  const card = (await one1.c.get(one1.P(`/cargo/${k1.id}`))).json;
  assert.ok(card.timeline.length >= 1 && card.stageLabel);
  assert.equal(card.transport, '123ABC02');
  assert.ok(!('finance_basis' in card) && !('note' in card), 'внутренние поля не уходят клиенту');
  const docsWaiting = cargo1.find((x: any) => x.stage === 'WAITING_DOCUMENTS');
  assert.deepEqual(docsWaiting.missingDocuments, ['Инвойс', 'Упаковочный лист'], 'клиент видит, каких документов не хватает');
  const cargo2 = (await two.c.get(two.P('/cargo?scope=all'))).json.items;
  assert.ok(cargo2.some((x: any) => x.id === k2.id) && !cargo2.some((x: any) => x.id === k1.id));
  const w1 = (await one1.c.get(one1.P('/wagons?scope=all'))).json.items;
  const w2 = (await two.c.get(two.P('/wagons?scope=all'))).json.items;
  assert.ok(w1.length && w2.length);
  assert.ok(!w1.some((x: any) => w2.some((y: any) => y.id === x.id)), 'вагоны не пересекаются');
  const v2 = w2[0].id;
  assert.equal((await one1.c.get(one1.P(`/wagons/${v2}`))).status, 404);
  const home = (await one1.c.get(one1.P('/home'))).json;
  assert.ok(home.cargo.on_site >= 1 && home.actions.some((x: any) => x.kind === 'DOCS'));
});

test('документы — только по явной видимости; файлы прибытия клиенту не открываются', async () => {
  const owner = await login('owner.combo@demo.test');
  const k1 = await one(`SELECT k.id, k.arrival_id FROM svh_consignments k JOIN svh_arrivals a ON a.id=k.arrival_id WHERE a.truck_number='123ABC02' AND k.client_id=$1`, [C1]);
  const fd = new FormData();
  fd.set('entityType', 'svh_consignment'); fd.set('entityId', k1.id); fd.set('docType', 'ISSUE_ACT'); fd.set('title', 'Акт приёма (демо)'); fd.set('file', pdf());
  const up = await owner.upload(`/api/t/${T3}/documents`, fd);
  ok(up, 'upload', 201);
  const c1 = await portalOf('client@demo.test');
  const c2 = await portalOf('client2@demo.test');
  assert.ok(!(await c1.c.get(c1.P('/documents'))).json.items.some((d: any) => d.id === up.json.id), 'пока не открыт — не виден');
  assert.equal((await c1.c.post(c1.P(`/documents/${up.json.id}/link`))).status, 404);
  ok(await owner.post(`/api/t/${T3}/documents/${up.json.id}/client-visible`, { visible: true }), 'share');
  const docs = (await c1.c.get(c1.P('/documents'))).json.items;
  assert.ok(docs.some((d: any) => d.id === up.json.id && d.entity_number));
  const link = await c1.c.post(c1.P(`/documents/${up.json.id}/link`));
  ok(link, 'link');
  const file = await c1.c.get(link.json.url);
  assert.equal(file.status, 200);
  assert.equal(file.ct, 'application/pdf');
  assert.equal((await c2.c.get(link.json.url)).status, 404, 'ссылка привязана к пользователю');
  assert.ok(!(await c2.c.get(c2.P('/documents'))).json.items.some((d: any) => d.id === up.json.id), 'второй клиент документ не видит');
  const n = await one(`SELECT count(*)::int AS n FROM notifications n JOIN users u ON u.id=n.user_id WHERE u.email='client@demo.test' AND n.kind='PORTAL' AND n.title LIKE 'Новый документ%'`);
  assert.equal(n.n, 1, 'клиенту пришло уведомление о новом документе');
  // Закрыли — пропал, и выданная ссылка больше не работает
  ok(await owner.post(`/api/t/${T3}/documents/${up.json.id}/client-visible`, { visible: false }), 'unshare');
  assert.equal((await c1.c.get(link.json.url)).status, 404);
  // Файл прибытия (общая машина) открыть клиенту нельзя
  const fa = new FormData();
  fa.set('entityType', 'svh_arrival'); fa.set('entityId', k1.arrival_id); fa.set('docType', 'PHOTO_SEAL'); fa.set('title', 'Пломба'); fa.set('file', pdf());
  const upa = await owner.upload(`/api/t/${T3}/documents`, fa);
  ok(upa, 'upload arrival', 201);
  assert.equal((await owner.post(`/api/t/${T3}/documents/${upa.json.id}/client-visible`, { visible: true })).status, 400);
});

test('заявки: клиент подаёт, предприятие принимает — создаётся внутренняя заявка/бронь в начальном статусе', async () => {
  const { c, P } = await portalOf('client@demo.test');
  const ctx = (await c.get(P('/context'))).json;
  const railSite = ctx.sites.find((s: any) => s.modules.includes('RAIL')).id;
  const placesSite = ctx.sites.find((s: any) => s.modules.includes('PLACES') && !s.modules.includes('RAIL')).id;
  const bad1 = await c.post(P('/requests'), { kind: 'RAIL_SUPPLY', siteId: railSite });
  assert.equal(bad1.status, 400);
  assert.ok(bad1.json.details.some((d: any) => d.path === 'desiredFrom'));
  assert.equal((await c.post(P('/requests'), { kind: 'RAIL_SUPPLY', siteId: placesSite, desiredFrom: '2026-12-20', details: { expectedCount: 2 } })).status, 400, 'на площадке без тупика');
  const rr = await c.post(P('/requests'), { kind: 'RAIL_SUPPLY', siteId: railSite, desiredFrom: '2026-12-20', details: { expectedCount: 3 }, comment: 'Зерно, 3 хоппера' });
  ok(rr, 'rail request', 201);
  // Диспетчер получил уведомление и видит заявку
  const disp = await login('dispatcher@demo.test');
  const list = (await disp.get(`/api/t/${T3}/client-requests`)).json;
  const item = list.items.find((x: any) => x.id === rr.json.id);
  assert.ok(item && item.status === 'NEW' && item.client_name.includes('Агро'));
  assert.ok(!list.items.some((x: any) => x.kind === 'BOOKING' && !list.canDecide.includes('BOOKING')), 'видит только виды, которые вправе рассматривать');
  const nd = await one(`SELECT count(*)::int AS n FROM notifications n JOIN users u ON u.id=n.user_id WHERE u.email='dispatcher@demo.test' AND n.kind='CLIENT_REQUEST'`);
  assert.ok(nd.n >= 1);
  const acc = await disp.post(`/api/t/${T3}/client-requests/${rr.json.id}/accept`, {});
  ok(acc, 'accept');
  assert.equal(acc.json.linked.type, 'rail_request');
  const created = await one(`SELECT status, source, expected_count, type FROM rail_requests WHERE id=$1`, [acc.json.linked.id]);
  assert.deepEqual(created, { status: 'RECEIVED', source: 'CLIENT', expected_count: 3, type: 'SUPPLY' }, 'внутренняя заявка — в начальном статусе, согласование отдельно');
  assert.equal((await disp.post(`/api/t/${T3}/client-requests/${rr.json.id}/reject`, { note: 'нет' })).status, 400, 'решение не меняется повторно');
  const mine = (await c.get(P('/requests'))).json.items.find((x: any) => x.id === rr.json.id);
  assert.equal(mine.status, 'ACCEPTED');
  assert.ok(mine.decisionNote.includes('Принята'));
  // Бронь: менеджер выбирает ресурс; без ресурса — нельзя
  const br = await c.post(P('/requests'), { kind: 'BOOKING', siteId: placesSite, desiredFrom: '2026-12-22', desiredTo: '2026-12-24', details: { area: 100 } });
  ok(br, 'booking request', 201);
  const mgr = await login('manager@demo.test');
  assert.equal((await mgr.post(`/api/t/${T3}/client-requests/${br.json.id}/accept`, {})).status, 400);
  const place = await one(`SELECT id FROM resources WHERE site_id=$1 AND type='PLACE' ORDER BY sort_order DESC LIMIT 1`, [placesSite]);
  const ab = await mgr.post(`/api/t/${T3}/client-requests/${br.json.id}/accept`, { resourceId: place.id });
  ok(ab, 'accept booking');
  const b = await one(`SELECT status, source, client_id FROM bookings WHERE id=$1`, [ab.json.linked.id]);
  assert.deepEqual(b, { status: 'REQUESTED', source: 'CLIENT', client_id: C1 }, 'запрос брони не занимает место до подтверждения');
  assert.ok((await c.get(P('/bookings'))).json.items.some((x: any) => x.id === ab.json.linked.id), 'клиент видит свою бронь');
  // Отказ — только с причиной; отмена клиентом — только до рассмотрения
  const sv = await c.post(P('/requests'), { kind: 'SERVICE', details: { service: 'Перетарка 20 мешков' } });
  ok(sv, 'service', 201);
  assert.equal((await mgr.post(`/api/t/${T3}/client-requests/${sv.json.id}/reject`, {})).status, 400);
  ok(await mgr.post(`/api/t/${T3}/client-requests/${sv.json.id}/reject`, { note: 'Перетарку не выполняем' }), 'reject');
  assert.equal((await c.post(P(`/requests/${sv.json.id}/cancel`))).status, 400);
  const sv2 = await c.post(P('/requests'), { kind: 'SERVICE', details: { service: 'Фото груза' } });
  ok(await c.post(P(`/requests/${sv2.json.id}/cancel`)), 'cancel');
  // Второй клиент чужие заявки не видит и не отменяет
  const two = await portalOf('client2@demo.test');
  assert.ok(!(await two.c.get(two.P('/requests'))).json.items.some((x: any) => x.id === sv2.json.id));
  assert.equal((await two.c.post(two.P(`/requests/${rr.json.id}/cancel`))).status, 404);
});

test('подтверждение оплаты — вложение к заявке, а не платёж', async () => {
  const { c, P } = await portalOf('client@demo.test');
  const r = await c.post(P('/requests'), { kind: 'PAYMENT_PROOF', details: { paymentReference: 'п/п 123 от 15.12', amount: '150 000' } });
  ok(r, 'proof', 201);
  const fd = new FormData(); fd.set('file', pdf()); fd.set('title', 'Платёжное поручение');
  ok(await c.upload(P(`/requests/${r.json.id}/files`), fd), 'file', 201);
  const fake = new FormData(); fake.set('file', new File([Buffer.from('MZ\x90\x00')], 'x.pdf'));
  assert.equal((await c.upload(P(`/requests/${r.json.id}/files`), fake)).status, 400, 'тип по содержимому');
  assert.equal((await one(`SELECT count(*)::int AS n FROM fin_payments WHERE client_id=$1 AND reference LIKE '%123%'`, [C1])).n, 0, 'платёж не создаётся');
  const buh = await login('owner.combo@demo.test');
  const det = (await buh.get(`/api/t/${T3}/client-requests/${r.json.id}`)).json;
  assert.equal(det.files.length, 1);
  assert.ok((await c.get(P('/documents'))).json.items.some((d: any) => d.uploaded_by_client), 'клиент видит свой файл');
  // Логист клиента (без финансов) не может подать подтверждение оплаты
  const two = await portalOf('client2@demo.test');
  assert.equal((await two.c.post(two.P('/requests'), { kind: 'PAYMENT_PROOF', details: { paymentReference: 'x' } })).status, 403);
});

test('финансы клиента: без предварительных сумм; ответ по сверке — от клиента', async () => {
  const { c, P } = await portalOf('client@demo.test');
  const fin = (await c.get(P('/finance'))).json;
  const estimated = await one(`SELECT count(*)::int AS n FROM fin_charges WHERE client_id=$1 AND status IN ('ESTIMATED','PENDING_APPROVAL')`, [C1]);
  assert.ok(estimated.n > 0, 'в демо есть предварительные начисления');
  assert.equal(fin.charges.length, 0, 'клиенту они не показываются');
  // Утверждённое начисление и сверка, отправленная клиенту
  const le = await one(`SELECT id FROM legal_entities WHERE tenant_id=$1 LIMIT 1`, [T3]);
  const ch = await one(`SELECT id FROM fin_charges WHERE client_id=$1 AND status IN ('ESTIMATED','PENDING_APPROVAL') LIMIT 1`, [C1]);
  await db.query(`UPDATE fin_charges SET status='APPROVED', total_minor=coalesce(total_minor, 1500000), legal_entity_id=coalesce(legal_entity_id, $2) WHERE id=$1`, [ch.id, le.id]);
  Object.assign(ch, await one(`SELECT total_minor, legal_entity_id FROM fin_charges WHERE id=$1`, [ch.id]));
  const rec = await one(
    `INSERT INTO fin_reconciliations (tenant_id, number, legal_entity_id, client_id, kind, period_from, period_to, status, total_minor, dedupe_key)
     VALUES ($1,'С-TEST',$2,$3,'ONE_OFF','2026-12-01','2026-12-15','SENT_FOR_REVIEW',$4,'test-portal') RETURNING id`, [T3, ch.legal_entity_id, C1, ch.total_minor]);
  await db.query('UPDATE fin_charges SET reconciliation_id=$2 WHERE id=$1', [ch.id, rec.id]);
  const fin2 = (await c.get(P('/finance'))).json;
  assert.equal(fin2.charges.length, 1);
  const r = fin2.reconciliations.find((x: any) => x.id === rec.id);
  assert.ok(r.canRespond && r.statusLabel === 'Ждёт вашего ответа');
  assert.equal((await c.get(P(`/reconciliations/${rec.id}`))).json.lines.length, 1);
  assert.ok((await c.get(P('/home'))).json.actions.some((x: any) => x.kind === 'RECONCILIATION'));
  assert.equal((await c.post(P(`/reconciliations/${rec.id}/dispute`), {})).status, 400, 'замечания — с текстом');
  const two = await portalOf('client2@demo.test');
  assert.equal((await two.c.get(two.P('/finance'))).status, 403, 'логисту финансы закрыты');
  ok(await c.post(P(`/reconciliations/${rec.id}/agree`), { note: 'Сверено, всё верно' }), 'agree');
  const after = await one(`SELECT status, response_note FROM fin_reconciliations WHERE id=$1`, [rec.id]);
  assert.equal(after.status, 'AGREED');
  assert.ok(after.response_note.includes('кабинет клиента'));
  assert.equal((await c.post(P(`/reconciliations/${rec.id}/agree`), {})).status, 400, 'повторно — нельзя');
  // Оплату клиент подтвердить не может: такого маршрута нет
  assert.equal((await c.post(P('/payments'), {})).status, 404);
});

test('команда клиента: приглашает руководитель; последний администратор не снимается; отзыв закрывает доступ', async () => {
  const { c, P } = await portalOf('client@demo.test');
  const team = (await c.get(P('/team'))).json;
  const meRow = team.members.find((m: any) => m.is_me);
  assert.ok(meRow && team.templates.length === 3);
  assert.equal((await c.put(P(`/team/${meRow.id}`), { perms: ['portal.cargo'] })).status, 409, 'нельзя остаться без администратора команды');
  assert.equal((await c.post(P(`/team/${meRow.id}/revoke`))).status, 409);
  const inv = await c.post(P('/team/invite'), { email: 'logist.agro@client.test', name: 'Логист Агро', perms: ['portal.cargo', 'portal.requests'] });
  ok(inv, 'invite', 201);
  const anon = client();
  ok(await anon.post(`/api/auth/client-invitations/${inv.json.devToken}/accept`, { name: 'Логист Агро', password: 'Client-pass-2026', acceptTerms: true }), 'accept');
  const lm = (await anon.get('/api/auth/me')).json.portals[0];
  assert.equal((await anon.get(`/api/portal/${lm.id}/team`)).status, 403, 'логист командой не управляет');
  ok(await anon.get(`/api/portal/${lm.id}/cargo`), 'грузы видит');
  const row = (await c.get(P('/team'))).json.members.find((m: any) => m.email === 'logist.agro@client.test');
  ok(await c.post(P(`/team/${row.id}/revoke`)), 'revoke');
  assert.equal((await anon.get(`/api/portal/${lm.id}/cargo`)).status, 403, 'после отзыва — нет доступа');
  // Существующий аккаунт принимает приглашение только войдя в него
  const inv2 = await c.post(P('/team/invite'), { email: 'client2@demo.test', perms: ['portal.cargo'] });
  ok(inv2, 'invite existing', 201);
  assert.equal((await client().post(`/api/auth/client-invitations/${inv2.json.devToken}/accept`, { acceptTerms: true })).status, 409);
  const two = await login('client2@demo.test');
  ok(await two.post(`/api/auth/client-invitations/${inv2.json.devToken}/accept`, { acceptTerms: true }), 'accept as logged in');
  assert.equal((await two.get('/api/auth/me')).json.portals.length, 2, 'один аккаунт — два кабинета, каждый со своей связью');
});

test('приостановленное предприятие и клиент в архиве закрывают кабинет', async () => {
  const { c, P } = await portalOf('client2@demo.test').catch(async () => {
    const x = await login('client2@demo.test');
    const me = (await x.get('/api/auth/me')).json;
    const id = me.portals.find((p: any) => p.clientName.includes('Строймаш')).id;
    return { c: x, P: (p: string) => `/api/portal/${id}${p}`, me };
  });
  await db.query(`UPDATE clients SET is_active=false WHERE id=$1`, [C2]);
  assert.equal((await c.get(P('/context'))).status, 403);
  await db.query(`UPDATE clients SET is_active=true WHERE id=$1`, [C2]);
  await db.query(`UPDATE tenants SET status='SUSPENDED' WHERE id=$1`, [T3]);
  const r = await c.get(P('/context'));
  assert.equal(r.status, 403);
  assert.equal(r.json.code, 'TENANT_SUSPENDED');
  await db.query(`UPDATE tenants SET status='ACTIVE' WHERE id=$1`, [T3]);
});
