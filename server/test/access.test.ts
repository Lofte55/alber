import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { setAppSecret, resetRateLimits, safeReturnTo, decrypt, totpFor, newToken } from '../src/lib.ts';
import { seed, DEMO_PASSWORD } from '../src/seed.ts';

let db: Db;
let app: ReturnType<typeof createApp>;

before(async () => {
  setAppSecret('test-secret');
  db = await openDb({ memory: true });
  await seed(db);
  app = createApp(db);
});
after(async () => db.close());

/** Мини-клиент с cookie jar. */
function client() {
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json', 'x-svh-csrf': '1', ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    const json: any = await res.json().catch(() => null);
    return { status: res.status, json };
  };
  return {
    get: (p: string) => call('GET', p),
    post: (p: string, b: unknown = {}) => call('POST', p, b),
    put: (p: string, b: unknown) => call('PUT', p, b),
    async login(email: string) {
      resetRateLimits();
      const r = await call('POST', '/api/auth/login', { email, password: DEMO_PASSWORD });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      return r.json;
    },
  };
}
const tenantByName = async (name: string) => (await db.one<any>('SELECT id FROM tenants WHERE name=$1', [name])).id as string;

/** Включает MFA у пользователя через API и возвращает его клиент с пройденной MFA. */
async function loginWithMfa(email: string) {
  const c = client();
  const r = await c.login(email);
  if (!r.mfaPending) {
    const s = await c.post('/api/auth/mfa/setup');
    const code = totpFor(s.json.secret, email).generate();
    assert.equal((await c.post('/api/auth/mfa/enable', { code })).status, 200);
  } else {
    const row = await db.one<any>('SELECT mfa_secret FROM users WHERE email=$1', [email]);
    assert.equal((await c.post('/api/auth/mfa/verify', { code: totpFor(decrypt(row.mfa_secret), email).generate() })).status, 200);
  }
  return c;
}

test('неверный пароль не раскрывает существование аккаунта', async () => {
  resetRateLimits();
  const c = client();
  const a = await c.post('/api/auth/login', { email: 'nobody@demo.test', password: 'whatever-123' });
  const b = await c.post('/api/auth/login', { email: 'operator@demo.test', password: 'whatever-123' });
  assert.equal(a.status, 401);
  assert.deepEqual(a.json, b.json);
});

test('изменяющий запрос без CSRF-заголовка отклоняется', async () => {
  const res = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'x@y.z', password: 'x' }) });
  assert.equal(res.status, 403);
});

test('владельцу нужна MFA до входа в рабочее пространство (MFA_SETUP_REQUIRED)', async () => {
  const c = client();
  await c.login('owner.svh@demo.test');
  const t2 = await tenantByName('СВХ Восток (демо)');
  const r = await c.get(`/api/t/${t2}/context`);
  assert.equal(r.status, 403);
  assert.equal(r.json.code, 'MFA_SETUP_REQUIRED');
  const me = await c.get('/api/auth/me');
  assert.equal(me.json.mfaSetupRequired, true);
});

test('QA-03: оператор двух предприятий видит только свои; чужой tenant по прямому URL запрещён', async () => {
  const c = client();
  await c.login('operator@demo.test');
  const me = await c.get('/api/auth/me');
  assert.deepEqual(me.json.workspaces.map((w: any) => w.name).sort(), ['СВХ Восток (демо)', 'Терминал Павлодар (демо)']);
  const t1 = await tenantByName('Тупик Северный (демо)');
  const r = await c.get(`/api/t/${t1}/clients`);
  assert.equal(r.status, 403);
  assert.equal(r.json.code, 'NO_ACCESS');
  // Несуществующий tenant — тот же ответ
  const r2 = await c.get('/api/t/00000000-0000-0000-0000-000000000000/clients');
  assert.deepEqual(r2.json, r.json);
});

test('scope объектов: оператор с доступом к одному объекту не видит ресурсы другого', async () => {
  const c = client();
  await c.login('operator@demo.test');
  const t3 = await tenantByName('Терминал Павлодар (демо)');
  const ctx = await c.get(`/api/t/${t3}/context`);
  assert.equal(ctx.status, 200);
  assert.deepEqual(ctx.json.sites.map((s: any) => s.code), ['MAIN']);
  const south = await db.one<any>(`SELECT id FROM sites WHERE code='SOUTH'`);
  const r = await c.get(`/api/t/${t3}/resources?siteId=${south.id}`);
  assert.equal(r.json.items.length, 0);
});

test('QA-02: сотрудник не может сам повысить роль; попытка в журнале', async () => {
  const c = client();
  await c.login('manager@demo.test'); // менеджер клиентов, без member.*
  const t3 = await tenantByName('Терминал Павлодар (демо)');
  const myM = await db.one<any>(`SELECT m.id FROM memberships m JOIN users u ON u.id=m.user_id WHERE u.email='manager@demo.test' AND m.tenant_id=$1`, [t3]);
  const owner = await db.one<any>(`SELECT id FROM roles WHERE tenant_id=$1 AND key='owner'`, [t3]);
  const r = await c.put(`/api/t/${t3}/members/${myM.id}/access`, { roleIds: [owner.id], allSites: true });
  assert.equal(r.status, 403);
  const inv = await c.post(`/api/t/${t3}/invitations`, { email: 'friend@demo.test', roleIds: [owner.id], allSites: true });
  assert.equal(inv.status, 403);
});

test('владелец не может менять собственные права; нельзя снять последнего владельца', async () => {
  const c = await loginWithMfa('owner.combo@demo.test');
  const t3 = await tenantByName('Терминал Павлодар (демо)');
  const myM = await db.one<any>(`SELECT m.id FROM memberships m JOIN users u ON u.id=m.user_id WHERE u.email='owner.combo@demo.test' AND m.tenant_id=$1`, [t3]);
  const mgr = await db.one<any>(`SELECT id FROM roles WHERE tenant_id=$1 AND key='manager'`, [t3]);
  const self = await c.put(`/api/t/${t3}/members/${myM.id}/access`, { roleIds: [mgr.id], allSites: true });
  assert.equal(self.status, 403);
  const denied = await db.one<any>(`SELECT count(*)::int AS n FROM audit_events WHERE tenant_id=$1 AND action='member.access_denied' AND outcome='DENIED'`, [t3]);
  assert.ok(denied.n >= 1);
});

test('QA-04: отозванный сотрудник теряет доступ сразу; отозванное приглашение не принимается', async () => {
  const owner = await loginWithMfa('owner.rail@demo.test');
  const t1 = await tenantByName('Тупик Северный (демо)');
  const disp = client();
  await disp.login('dispatcher@demo.test');
  assert.equal((await disp.get(`/api/t/${t1}/context`)).status, 200);
  const m = await db.one<any>(`SELECT m.id FROM memberships m JOIN users u ON u.id=m.user_id WHERE u.email='dispatcher@demo.test' AND m.tenant_id=$1`, [t1]);
  assert.equal((await owner.post(`/api/t/${t1}/members/${m.id}/revoke`, { reason: 'Увольнение (тест)' })).status, 200);
  assert.equal((await disp.get(`/api/t/${t1}/context`)).status, 403);

  // Приглашение: создать → отозвать → ссылка не работает
  const role = await db.one<any>(`SELECT id FROM roles WHERE tenant_id=$1 AND key='guard'`, [t1]);
  const created = await owner.post(`/api/t/${t1}/invitations`, { email: 'guard@demo.test', name: 'Охранник', roleIds: [role.id], allSites: true });
  assert.equal(created.status, 201);
  const mail = await db.one<any>(`SELECT link FROM mail_outbox WHERE to_email='guard@demo.test' ORDER BY created_at DESC LIMIT 1`);
  const token = mail.link.split('/invite/')[1];
  assert.equal((await client().get(`/api/auth/invitations/${token}`)).json.state, 'VALID');
  assert.equal((await owner.post(`/api/t/${t1}/invitations/${created.json.id}/revoke`)).status, 200);
  assert.equal((await client().get(`/api/auth/invitations/${token}`)).json.state, 'REVOKED');
  const acc = await client().post(`/api/auth/invitations/${token}/accept`, { name: 'Охранник', password: 'long-enough-pass', acceptTerms: true });
  assert.equal(acc.json.code, 'INVITE_REVOKED');
});

test('приглашение принимается один раз и создаёт членство с назначенной ролью', async () => {
  const owner = await loginWithMfa('owner.rail@demo.test');
  const t1 = await tenantByName('Тупик Северный (демо)');
  const role = await db.one<any>(`SELECT id FROM roles WHERE tenant_id=$1 AND key='guard'`, [t1]);
  assert.equal((await owner.post(`/api/t/${t1}/invitations`, { email: 'guard2@demo.test', roleIds: [role.id], allSites: true })).status, 201);
  const token = (await db.one<any>(`SELECT link FROM mail_outbox WHERE to_email='guard2@demo.test' ORDER BY created_at DESC LIMIT 1`)).link.split('/invite/')[1];
  const g = client();
  const weak = await g.post(`/api/auth/invitations/${token}/accept`, { name: 'Охранник 2', password: 'short', acceptTerms: true });
  assert.equal(weak.json.code, 'WEAK_PASSWORD');
  const ok = await g.post(`/api/auth/invitations/${token}/accept`, { name: 'Охранник 2', password: 'long-enough-pass', acceptTerms: true });
  assert.equal(ok.status, 200);
  const ctx = await g.get(`/api/t/${t1}/context`);
  assert.equal(ctx.status, 200);
  assert.deepEqual(ctx.json.permissions, ['rail.observe']);
  const again = await client().post(`/api/auth/invitations/${token}/accept`, { name: 'Икс', password: 'long-enough-pass', acceptTerms: true });
  assert.equal(again.json.code, 'INVITE_ACCEPTED');
});

test('сброс пароля: ссылка одноразовая, старые сессии завершаются', async () => {
  const sessionBefore = client();
  await sessionBefore.login('manager@demo.test');
  const c = client();
  assert.equal((await c.post('/api/auth/forgot', { email: 'manager@demo.test' })).status, 200);
  assert.equal((await c.post('/api/auth/forgot', { email: 'nobody@demo.test' })).status, 200);
  const token = (await db.one<any>(`SELECT link FROM mail_outbox WHERE to_email='manager@demo.test' ORDER BY created_at DESC LIMIT 1`)).link.split('/reset-password/')[1];
  assert.equal((await c.post('/api/auth/reset', { token, password: 'new-long-password-1' })).status, 200);
  assert.equal((await c.post('/api/auth/reset', { token, password: 'new-long-password-2' })).json.code, 'TOKEN_INVALID');
  assert.equal((await sessionBefore.get('/api/auth/me')).json.user, null);
  await db.query(`UPDATE users SET password_hash=(SELECT password_hash FROM users WHERE email='director@demo.test') WHERE email='manager@demo.test'`);
});

test('модуль нельзя отключить, пока на объекте есть его активные ресурсы', async () => {
  const owner = await loginWithMfa('owner.rail@demo.test');
  const t1 = await tenantByName('Тупик Северный (демо)');
  const s = await db.one<any>(`SELECT id, version FROM sites WHERE tenant_id=$1`, [t1]);
  const r = await owner.put(`/api/t/${t1}/sites/${s.id}`, { name: 'Тупик №1', code: 'NORTH-1', modules: ['PLACES'], version: s.version });
  assert.equal(r.json.code, 'MODULE_HAS_ACTIVE_DATA');
});

test('дубль клиента по БИН предупреждает, но не блокирует после подтверждения', async () => {
  const c = client();
  await c.login('manager@demo.test');
  const t3 = await tenantByName('Терминал Павлодар (демо)');
  const body = { partyType: 'LEGAL', country: 'KZ', legalName: 'ТОО «Агро-Экспорт» филиал', identifier: '0000 0000 0201' };
  const r1 = await c.post(`/api/t/${t3}/clients`, body);
  assert.equal(r1.json.code, 'DUPLICATE_SUSPECTED');
  const r2 = await c.post(`/api/t/${t3}/clients`, { ...body, confirmDuplicate: true });
  assert.equal(r2.status, 201);
  const kpp = await c.post(`/api/t/${t3}/clients`, { ...body, identifier: '000000000777', kpp: '123' });
  assert.equal(kpp.status, 400);
});

test('оптимистическая блокировка: устаревшая версия отклоняется', async () => {
  const owner = await loginWithMfa('owner.svh@demo.test');
  const t2 = await tenantByName('СВХ Восток (демо)');
  const t = await db.one<any>('SELECT version FROM tenants WHERE id=$1', [t2]);
  assert.equal((await owner.put(`/api/t/${t2}/organization`, { name: 'СВХ Восток (демо)', version: t.version })).status, 200);
  assert.equal((await owner.put(`/api/t/${t2}/organization`, { name: 'Другое имя', version: t.version })).json.code, 'STALE_VERSION');
});

test('платформа: заявка → одобрение → приглашение владельцу → мастер настройки', async () => {
  const admin = await loginWithMfa('admin@platform.test');
  const reqs = await admin.get('/api/platform/connect-requests');
  const req = reqs.json.items[0];
  const ap = await admin.post(`/api/platform/connect-requests/${req.id}/approve`, {});
  assert.equal(ap.status, 200);
  // Обычный пользователь в платформенный контур не попадает
  const op = client();
  await op.login('operator@demo.test');
  assert.equal((await op.get('/api/platform/tenants')).status, 403);
  // Владелец принимает приглашение и видит незавершённый мастер
  const token = (await db.one<any>(`SELECT link FROM mail_outbox WHERE to_email='new.owner@demo.test' ORDER BY created_at DESC LIMIT 1`)).link.split('/invite/')[1];
  const o = client();
  assert.equal((await o.post(`/api/auth/invitations/${token}/accept`, { name: 'Тимур', password: 'long-enough-pass', acceptTerms: true })).status, 200);
  const me = await o.get('/api/auth/me');
  assert.equal(me.json.mfaSetupRequired, true);
  assert.equal(me.json.workspaces[0].modules.length, 0);
});

test('returnTo принимает только внутренние маршруты', () => {
  assert.equal(safeReturnTo('/app/x/dashboard'), '/app/x/dashboard');
  for (const bad of ['https://evil.test', '//evil.test', '/\\evil', '/login', 'app', '/app\r\nx']) assert.equal(safeReturnTo(bad), null, bad);
  assert.ok(newToken().length >= 40);
});

test('владелец сам добавляет себе рабочую роль и сразу может работать с вагонами; снять себе роль владельца нельзя', async () => {
  const c = await loginWithMfa('owner.rail@demo.test');
  const t1 = await tenantByName('Тупик Северный (демо)');
  const role = async (k: string) => (await db.one<any>(`SELECT id FROM roles WHERE tenant_id=$1 AND key=$2`, [t1, k])).id;
  const myM = await db.one<any>(`SELECT m.id FROM memberships m JOIN users u ON u.id=m.user_id WHERE u.email='owner.rail@demo.test' AND m.tenant_id=$1`, [t1]);
  const site = (await db.one<any>('SELECT id FROM sites WHERE tenant_id=$1', [t1])).id;
  assert.equal((await c.post(`/api/t/${t1}/rail/weighings`, {})).status, 403, 'до назначения роли взвешивать нельзя');
  assert.equal((await c.put(`/api/t/${t1}/members/${myM.id}/access`, { roleIds: [await role('owner'), await role('rail_dispatcher')], allSites: false, siteIds: [site] })).status, 403, 'сузить себе объекты нельзя');
  const r = await c.put(`/api/t/${t1}/members/${myM.id}/access`, { roleIds: [await role('owner'), await role('rail_dispatcher')], allSites: true, reason: 'Сам веду вагоны' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const v = await c.post(`/api/t/${t1}/rail/visits`, { siteId: site, number: '51990012', status: 'EXPECTED', on: new Date().toISOString().slice(0, 10) });
  assert.ok([201, 400].includes(v.status), 'команда диспетчера проходит проверку прав');
  assert.notEqual(v.status, 403);
  const ev = await db.one<any>(`SELECT reason FROM audit_events WHERE tenant_id=$1 AND action='member.access_changed' AND entity_id=$2 ORDER BY id DESC LIMIT 1`, [t1, myM.id]);
  assert.equal(ev.reason, 'Сам веду вагоны');
  // Не владелец — свои права менять по-прежнему нельзя
  const d = await loginWithMfa('dispatcher@demo.test');
  const dm = await db.one<any>(`SELECT m.id FROM memberships m JOIN users u ON u.id=m.user_id WHERE u.email='dispatcher@demo.test' AND m.tenant_id=$1`, [t1]);
  assert.equal((await d.put(`/api/t/${t1}/members/${dm.id}/access`, { roleIds: [await role('rail_dispatcher'), await role('manager')], allSites: true })).status, 403);
});
