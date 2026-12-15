/** Админка платформы: предприятия, доступы, безопасность учёток, доступ поддержки, журнал. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { setAppSecret, resetRateLimits, totpFor, decrypt } from '../src/lib.ts';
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
  return { get: (p: string) => call('GET', p), post: (p: string, b: unknown = {}) => call('POST', p, b), put: (p: string, b: unknown) => call('PUT', p, b) };
}
type Cl = ReturnType<typeof client>;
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
const tenantId = async (name: string) => (await db.one<any>('SELECT id FROM tenants WHERE name=$1', [name])).id as string;
const userId = async (email: string) => (await db.one<any>('SELECT id FROM users WHERE email=$1', [email])).id as string;

let admin: Cl;
before(async () => {
  setAppSecret('platform-secret');
  db = await openDb({ memory: true });
  await seed(db);
  app = createApp(db);
  admin = await login('admin@platform.test');
});
after(async () => db.close());

test('админка закрыта для сотрудников предприятий', async () => {
  const owner = await login('owner.svh@demo.test');
  for (const p of ['/api/platform/overview', '/api/platform/users', '/api/platform/audit']) assert.equal((await owner.get(p)).status, 403, p);
  assert.equal((await client().get('/api/platform/overview')).status, 401);
});

test('обзор, список и карточка предприятия — только счётчики, без грузовых данных', async () => {
  const o = await admin.get('/api/platform/overview');
  ok(o, 'overview');
  assert.ok(o.json.tenants.total >= 3 && o.json.users.total >= 9);
  const list = await admin.get('/api/platform/tenants');
  assert.ok(list.json.items.find((t: any) => t.name === 'СВХ Восток (демо)').owners.includes('Мария'));
  const T = await tenantId('СВХ Восток (демо)');
  const card = await admin.get(`/api/platform/tenants/${T}`);
  ok(card, 'tenant card');
  assert.ok(card.json.members.length >= 3 && card.json.roles.length >= 9 && card.json.sites.length >= 1);
  assert.equal(typeof card.json.stats.svh_consignments_open, 'number');
  assert.equal(card.json.consignments, undefined, 'партии не отдаются');
  // Без доступа поддержки данные предприятия закрыты
  assert.equal((await admin.get(`/api/t/${T}/svh/overview`)).status, 403);
});

test('изменение карточки предприятия — только с причиной, в журнале предприятия', async () => {
  const T = await tenantId('Тупик Северный (демо)');
  assert.equal((await admin.put(`/api/platform/tenants/${T}`, { name: 'Тупик Северный (демо)', city: 'Павлодар' })).status, 400);
  ok(await admin.put(`/api/platform/tenants/${T}`, { name: 'Тупик Северный (демо)', city: 'Павлодар', reason: 'Уточнение города' }), 'update');
  const e = await db.one<any>(`SELECT reason, changes FROM audit_events WHERE tenant_id=$1 AND action='platform.tenant_updated'`, [T]);
  assert.equal(e.reason, 'Уточнение города');
  assert.equal(e.changes.byPlatform, true);
});

test('доступы: приглашение с любой ролью, смена прав, защита последнего владельца, отзыв', async () => {
  const T = await tenantId('СВХ Восток (демо)');
  const card = (await admin.get(`/api/platform/tenants/${T}`)).json;
  const role = (k: string) => card.roles.find((r: any) => r.key === k).id;
  const otherTenantRole = (await db.one<any>(`SELECT r.id FROM roles r JOIN tenants t ON t.id=r.tenant_id WHERE t.name='Тупик Северный (демо)' AND r.key='owner'`)).id;
  assert.equal((await admin.post(`/api/platform/tenants/${T}/invitations`, { email: 'x@demo.test', roleIds: [otherTenantRole], allSites: true, reason: 'тест' })).status, 403, 'роль чужого предприятия');
  ok(await admin.post(`/api/platform/tenants/${T}/invitations`, { email: 'second.owner@demo.test', roleIds: [role('owner')], allSites: true, reason: 'Второй владелец по письму клиента' }), 'invite owner', 201);
  const inv = (await admin.get(`/api/platform/tenants/${T}`)).json.invitations.find((i: any) => i.email === 'second.owner@demo.test');
  ok(await admin.post(`/api/platform/tenants/${T}/invitations/${inv.id}/resend`), 'resend');
  ok(await admin.post(`/api/platform/tenants/${T}/invitations/${inv.id}/revoke`), 'revoke invite');

  const owner = card.members.find((m: any) => m.email === 'owner.svh@demo.test');
  const r = await admin.put(`/api/platform/tenants/${T}/members/${owner.id}/access`, { roleIds: [role('manager')], allSites: true, reason: 'тест' });
  assert.equal(r.json.code, 'LAST_OWNER');
  assert.equal((await admin.post(`/api/platform/tenants/${T}/members/${owner.id}/revoke`, { reason: 'тест' })).json.code, 'LAST_OWNER');

  const buh = card.members.find((m: any) => m.email === 'buh@demo.test');
  ok(await admin.put(`/api/platform/tenants/${T}/members/${buh.id}/access`, { roleIds: [role('accountant'), role('manager')], allSites: true, reason: 'Запрос владельца' }), 'access');
  const after = (await admin.get(`/api/platform/tenants/${T}`)).json.members.find((m: any) => m.id === buh.id);
  assert.equal(after.roles.length, 2);
  assert.equal((await admin.put(`/api/platform/tenants/${T}/members/${buh.id}/access`, { roleIds: [role('accountant')], allSites: true })).status, 400, 'без причины');
});

test('безопасность учётки: ссылка на пароль, сброс MFA, блокировка, сессии; себя нельзя', async () => {
  const lead = await login('svh.lead@demo.test');
  const U = await userId('svh.lead@demo.test');
  const T = await tenantId('СВХ Восток (демо)');

  ok(await admin.post(`/api/platform/users/${U}/password-reset`, { reason: 'Забыл пароль, звонок' }), 'password reset');
  const mail = await db.one<any>(`SELECT link FROM mail_outbox WHERE to_email='svh.lead@demo.test' ORDER BY created_at DESC LIMIT 1`);
  assert.match(mail.link, /\/reset-password\//);

  ok(await admin.post(`/api/platform/users/${U}/reset-mfa`, { reason: 'Потерян телефон' }), 'reset mfa');
  assert.equal((await lead.get('/api/auth/me')).json.user, null, 'сессии закрыты');

  const lead2 = client();
  resetRateLimits();
  ok(await lead2.post('/api/auth/login', { email: 'svh.lead@demo.test', password: DEMO_PASSWORD }), 'relogin');
  ok(await admin.post(`/api/platform/users/${U}/lock`, { reason: 'Увольнение' }), 'lock');
  assert.equal((await lead2.get('/api/auth/me')).json.user, null, 'после блокировки сессия закрыта');
  resetRateLimits();
  assert.equal((await client().post('/api/auth/login', { email: 'svh.lead@demo.test', password: DEMO_PASSWORD })).json.code, 'ACCOUNT_LOCKED');
  assert.equal((await admin.post(`/api/platform/users/${U}/password-reset`, { reason: 'x12' })).json.code, 'ACCOUNT_LOCKED');
  ok(await admin.post(`/api/platform/users/${U}/unlock`, { reason: 'Ошибочная блокировка' }), 'unlock');
  ok(await admin.post(`/api/platform/users/${U}/revoke-sessions`, { reason: 'Подозрительный вход' }), 'revoke sessions');

  // Журнал предприятия видит действия платформы
  const actions = (await db.query<any>(`SELECT action FROM audit_events WHERE tenant_id=$1 AND entity_id=$2`, [T, U])).map((r) => r.action);
  for (const a of ['platform.password_reset_sent', 'platform.mfa_reset', 'platform.user_locked', 'platform.user_unlocked', 'platform.sessions_revoked']) assert.ok(actions.includes(a), a);

  const me = await userId('admin@platform.test');
  assert.equal((await admin.post(`/api/platform/users/${me}/lock`, { reason: 'себя' })).status, 403);
  assert.equal((await admin.post(`/api/platform/users/${U}/lock`, {})).status, 400, 'без причины');

  const card = await admin.get(`/api/platform/users/${U}`);
  ok(card, 'user card');
  assert.equal(card.json.memberships[0].tenant_name, 'СВХ Восток (демо)');
  assert.ok(card.json.events.some((e: any) => e.action === 'platform.user_locked'));
  const search = await admin.get('/api/platform/users?q=svh.lead');
  assert.equal(search.json.items.length, 1);
});

test('доступ поддержки: только просмотр, с причиной, уведомление владельцу, закрытие', async () => {
  const T = await tenantId('СВХ Восток (демо)');
  assert.equal((await admin.post(`/api/platform/tenants/${T}/support-access`, { hours: 2 })).status, 400, 'без причины');
  const s = await admin.post(`/api/platform/tenants/${T}/support-access`, { reason: 'Обращение владельца: не видна партия', hours: 2 });
  ok(s, 'support start', 201);
  const ctx = await admin.get(`/api/t/${T}/context`);
  ok(ctx, 'context in support');
  assert.ok(ctx.json.support);
  ok(await admin.get(`/api/t/${T}/svh/overview`), 'просмотр СВХ');
  ok(await admin.get(`/api/t/${T}/clients`), 'просмотр клиентов');
  // Изменения недоступны
  const S = (await db.one<any>('SELECT id FROM sites WHERE tenant_id=$1', [T])).id;
  assert.equal((await admin.post(`/api/t/${T}/clients`, { partyType: 'LEGAL', country: 'KZ', legalName: 'Тест' })).status, 403);
  assert.equal((await admin.post(`/api/t/${T}/svh/arrivals`, { siteId: S })).status, 403);
  assert.equal((await admin.get(`/api/t/${T}/members`)).status, 403, 'команда не видна');
  // Владелец уведомлён
  const owner = await userId('owner.svh@demo.test');
  assert.ok(await db.one(`SELECT 1 FROM notifications WHERE user_id=$1 AND kind='SUPPORT_ACCESS'`, [owner]));
  ok(await admin.post(`/api/platform/support-access/${s.json.id}/end`), 'end');
  assert.equal((await admin.get(`/api/t/${T}/svh/overview`)).status, 403, 'после закрытия доступа нет');
  const a = (await db.query<any>(`SELECT action FROM audit_events WHERE tenant_id=$1 AND action LIKE 'support.%'`, [T])).map((r) => r.action);
  assert.deepEqual(a.sort(), ['support.access_ended', 'support.access_started']);
});

test('журнал платформы: фильтры по предприятию, действию, отказам, действиям админов', async () => {
  const T = await tenantId('СВХ Восток (демо)');
  const all = await admin.get('/api/platform/audit');
  ok(all, 'audit');
  assert.ok(all.json.total > 10);
  const byTenant = await admin.get(`/api/platform/audit?tenantId=${T}`);
  assert.ok(byTenant.json.items.every((e: any) => e.tenant_id === T));
  const lockF = await admin.get('/api/platform/audit?q=user_locked');
  assert.ok(lockF.json.items.length >= 1 && lockF.json.items.every((e: any) => e.action.includes('user_locked')));
  const denied = await admin.get('/api/platform/audit?outcome=DENIED');
  assert.ok(denied.json.items.every((e: any) => e.outcome === 'DENIED'));
  const plat = await admin.get('/api/platform/audit?scope=platform');
  assert.ok(plat.json.items.length > 0 && plat.json.items.every((e: any) => e.actor_email === 'admin@platform.test'));
  assert.equal((await admin.get('/api/platform/audit?tenantId=bad')).status, 400);
});

test('MFA_REQUIRED=0 (демо): вход без кода у админа и владельца; без переменной — снова требуется', async () => {
  process.env.MFA_REQUIRED = '0';
  try {
    resetRateLimits();
    const a = client();
    ok(await a.post('/api/auth/login', { email: 'admin@platform.test', password: DEMO_PASSWORD }), 'login');
    const me = await a.get('/api/auth/me');
    assert.equal(me.json.mfaPending, false);
    assert.equal(me.json.mfaSetupRequired, false);
    ok(await a.get('/api/platform/overview'), 'админка без кода');
    resetRateLimits();
    const o = client();
    ok(await o.post('/api/auth/login', { email: 'owner.rail@demo.test', password: DEMO_PASSWORD }), 'owner login');
    const T = await tenantId('Тупик Северный (демо)');
    ok(await o.get(`/api/t/${T}/members`), 'команда без MFA');
  } finally {
    delete process.env.MFA_REQUIRED;
  }
  resetRateLimits();
  const b = client();
  await b.post('/api/auth/login', { email: 'admin@platform.test', password: DEMO_PASSWORD });
  assert.equal((await b.get('/api/auth/me')).json.mfaPending, true, 'по умолчанию код снова нужен');
});
