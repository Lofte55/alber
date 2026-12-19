import { Hono } from 'hono';
import { z } from 'zod';
import type { Env, C } from '../app.ts';
import { AppError, bad, conflict, forbidden, notFound, normIdent, rateLimit } from '../lib.ts';
import {
  audit, createInvitation, sendInviteMail, assertCanGrant, requirePerm, requireSite, INVITE_TTL_DAYS,
} from '../services.ts';
import { PERMISSIONS, MODULES, type Permission } from '../rbac.ts';
import { newToken, sha256 } from '../lib.ts';
import { documentRoutes } from './documents.ts';
import { railRoutes, railOverview } from './rail.ts';
import { LayoutError, layoutSlots, parseLayout } from '../rail-layout.ts';
import { bookingRoutes } from './bookings.ts';
import { svhRoutes, svhOverview } from './svh.ts';
import { buildAnalytics } from '../analytics.ts';
import { financeRoutes } from './finance.ts';
import { reportRoutes } from './reports.ts';
import { clientPortalRoutes } from './client-portal.ts';
import { guideRoutes } from './guide.ts';

export const tenantRoutes = new Hono<Env>();
const tid = (c: C) => c.get('ctx').tenant.id;
const me = (c: C) => c.get('ctx').userId;
const log = (c: C, e: Omit<Parameters<typeof audit>[1], 'tenantId' | 'actor'>) =>
  audit(c.get('db'), { tenantId: tid(c), actor: me(c), reqId: c.get('reqId'), ip: c.get('ip'), ...e });

const uuid = z.string().uuid();
/** БИН/ИИН/ИНН: пробелы и дефисы, введённые для удобства, убираются до проверки. */
const ident = z.string().trim().max(40).optional().nullable().transform((v) => (v ? v.replace(/[\s-]/g, '') || null : null));
const opt = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));

const RESOURCE_TYPES = ['TRACK', 'GATE', 'CUSTOMS_ZONE', 'COVERED_WAREHOUSE', 'OPEN_YARD', 'PLACE', 'HANDLING_SLOT'] as const;
/** Какие типы ресурсов относятся к какому модулю (для проверки отключения модуля). */
const MODULE_RESOURCE_TYPES: Record<string, string[]> = { RAIL: ['TRACK'], SVH: ['CUSTOMS_ZONE'], PLACES: ['PLACE'] };

/** Оптимистическая блокировка: обновили 0 строк — запись изменил кто-то другой. */
function staleIf(row: unknown) {
  if (!row) throw conflict('STALE_VERSION', 'Запись уже изменил другой сотрудник. Обновите страницу и повторите.');
}

// ── Контекст рабочего пространства ──
tenantRoutes.get('/context', async (c) => {
  const ctx = c.get('ctx');
  const db = c.get('db');
  const t = await db.one<any>('SELECT id, name, city, contact_phone, contact_email, timezone, onboarding_step, onboarding_completed_at, version, is_training FROM tenants WHERE id=$1', [ctx.tenant.id]);
  const sites = await db.query<any>(
    'SELECT id, name, code, modules, is_active, station FROM sites WHERE tenant_id=$1 AND id = ANY($2::uuid[]) ORDER BY name',
    [ctx.tenant.id, ctx.siteIds],
  );
  const modules = MODULES.filter((m) => sites.some((s) => s.is_active && s.modules.includes(m)));
  await db.query('UPDATE memberships SET last_used_at=now() WHERE id=$1', [ctx.membershipId]);
  const unread = await db.one<any>(`SELECT count(*)::int AS n FROM notifications WHERE tenant_id=$1 AND user_id=$2 AND read_at IS NULL AND kind NOT LIKE 'PORTAL%'`, [ctx.tenant.id, ctx.userId]);
  return c.json({
    tenant: t, roles: ctx.roles, permissions: [...ctx.perms], allSites: ctx.allSites, sites, modules,
    isOwner: ctx.isOwner, unreadNotifications: unread.n, support: ctx.support ?? null,
  });
});

// ── Сводка этапа A: только реальные данные; показатели модулей появятся вместе с модулями ──
tenantRoutes.get('/dashboard', async (c) => {
  const ctx = c.get('ctx');
  const db = c.get('db');
  const t = ctx.tenant.id;
  const [sites, resources, team, invites, clients, legal] = await Promise.all([
    db.query<any>('SELECT id, name, modules FROM sites WHERE tenant_id=$1 AND is_active AND id = ANY($2::uuid[])', [t, ctx.siteIds]),
    db.query<any>(`SELECT type, count(*)::int AS n FROM resources WHERE tenant_id=$1 AND is_active AND site_id = ANY($2::uuid[]) GROUP BY type`, [t, ctx.siteIds]),
    db.one<any>(`SELECT count(*)::int AS n FROM memberships WHERE tenant_id=$1 AND status='ACTIVE'`, [t]),
    db.one<any>(`SELECT count(*)::int AS n FROM invitations WHERE tenant_id=$1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()`, [t]),
    ctx.perms.has('client.read') ? db.one<any>('SELECT count(*)::int AS n FROM clients WHERE tenant_id=$1 AND is_active', [t]) : null,
    db.one<any>('SELECT count(*)::int AS n FROM legal_entities WHERE tenant_id=$1 AND is_active', [t]),
  ]);
  const byType = Object.fromEntries(resources.map((r) => [r.type, r.n]));
  const modules = MODULES.filter((m) => sites.some((s) => s.modules.includes(m)));
  const checklist = [
    { key: 'org', done: true, label: 'Рабочее пространство создано', link: '/settings/organization' },
    { key: 'legal', done: legal.n > 0, label: 'Добавлено юрлицо, оказывающее услуги', link: '/settings/organization' },
    { key: 'sites', done: sites.length > 0, label: 'Добавлен объект и выбраны модули', link: '/settings/sites' },
    ...(modules.includes('RAIL') ? [{ key: 'tracks', done: (byType.TRACK ?? 0) > 0, label: 'Внесены пути тупика', link: '/settings/sites' }] : []),
    ...(modules.includes('SVH') ? [{ key: 'zones', done: (byType.CUSTOMS_ZONE ?? 0) > 0, label: 'Внесена зона таможенного хранения', link: '/settings/sites' }] : []),
    { key: 'team', done: team.n > 1 || invites.n > 0, label: 'Приглашены сотрудники', link: '/settings/team' },
  ];
  const rail = modules.includes('RAIL') && ctx.perms.has('rail.observe') ? (await railOverview(db, ctx, ctx.siteIds)).kpi : null;
  const bookings = ctx.perms.has('booking.read') && (modules.includes('PLACES') || modules.includes('RAIL'))
    ? await db.one<any>(`SELECT count(*) FILTER (WHERE status='CONFIRMED' AND end_at > now())::int AS confirmed,
                                count(*) FILTER (WHERE status='IN_USE')::int AS in_use,
                                count(*) FILTER (WHERE status='REQUESTED' OR (status='HOLD' AND (hold_until IS NULL OR hold_until > now())))::int AS pending,
                                count(*) FILTER (WHERE status='IN_USE' AND end_at < now())::int AS overdue_release
                           FROM bookings WHERE tenant_id=$1 AND site_id = ANY($2::uuid[])`, [t, ctx.siteIds])
    : null;
  const svhSites = sites.filter((s) => s.modules.includes('SVH')).map((s) => s.id);
  const svh = svhSites.length && ctx.perms.has('svh.read') ? (await svhOverview(db, t, svhSites)).kpi : null;
  return c.json({
    rail, bookings, svh,
    sites: sites.length, modules, resourcesByType: byType, team: team.n, pendingInvites: invites.n,
    clients: clients?.n ?? null, legalEntities: legal.n, checklist,
    onboardingCompleted: !!ctx.tenant.onboarding_completed_at,
  });
});

// ── Организация и мастер настройки ──
tenantRoutes.put('/organization', async (c) => {
  requirePerm(c.get('ctx'), 'tenant.manage');
  const b = z.object({
    name: z.string().trim().min(2).max(200), city: opt(100), contactPhone: opt(30), contactEmail: z.string().trim().email().max(200).optional().nullable().or(z.literal('')).transform((v) => v || null),
    timezone: z.string().max(60).default('Asia/Almaty'), version: z.number().int(),
  }).parse(await c.req.json());
  const row = await c.get('db').one(
    `UPDATE tenants SET name=$2, city=$3, contact_phone=$4, contact_email=$5, timezone=$6, updated_at=now(), version=version+1
      WHERE id=$1 AND version=$7 RETURNING version`,
    [tid(c), b.name, b.city, b.contactPhone, b.contactEmail, b.timezone, b.version],
  );
  staleIf(row);
  await log(c, { action: 'tenant.updated', entityType: 'tenant', entityId: tid(c), changes: b });
  return c.json({ ok: true, version: (row as any).version });
});

tenantRoutes.post('/onboarding', async (c) => {
  requirePerm(c.get('ctx'), 'tenant.manage');
  const b = z.object({ step: z.number().int().min(1).max(5), complete: z.boolean().optional() }).parse(await c.req.json());
  const db = c.get('db');
  if (b.complete) {
    const sites = await db.one<any>('SELECT count(*)::int AS n FROM sites WHERE tenant_id=$1 AND is_active', [tid(c)]);
    if (!sites.n) throw bad('SITE_REQUIRED', 'Добавьте хотя бы один объект, чтобы открыть рабочий стол');
  }
  await db.query(
    `UPDATE tenants SET onboarding_step=$2, onboarding_completed_at = CASE WHEN $3 THEN coalesce(onboarding_completed_at, now()) ELSE onboarding_completed_at END WHERE id=$1`,
    [tid(c), b.step, !!b.complete],
  );
  if (b.complete) await log(c, { action: 'tenant.onboarding_completed', entityType: 'tenant', entityId: tid(c) });
  return c.json({ ok: true });
});

// ── Юридические лица ──
const legalSchema = z.object({
  name: z.string().trim().min(2).max(300),
  country: z.string().trim().length(2).default('KZ'),
  entityType: z.enum(['LEGAL', 'SOLE_PROPRIETOR', 'INDIVIDUAL']).default('LEGAL'),
  identifier: ident, address: opt(500), bankDetails: opt(1000), isActive: z.boolean().default(true),
});
function checkKzIdent(country: string, ident: string | null) {
  if (country === 'KZ' && ident && !/^\d{12}$/.test(ident)) throw bad('VALIDATION', 'БИН/ИИН — 12 цифр', [{ path: 'identifier', message: 'БИН/ИИН — 12 цифр' }]);
}
tenantRoutes.get('/legal-entities', async (c) =>
  c.json({ items: await c.get('db').query('SELECT * FROM legal_entities WHERE tenant_id=$1 ORDER BY is_active DESC, name', [tid(c)]) }));
tenantRoutes.post('/legal-entities', async (c) => {
  requirePerm(c.get('ctx'), 'legal.manage');
  const b = legalSchema.parse(await c.req.json());
  checkKzIdent(b.country, b.identifier);
  const row = await c.get('db').one<any>(
    `INSERT INTO legal_entities (tenant_id, name, country, entity_type, identifier, identifier_norm, address, bank_details, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [tid(c), b.name, b.country, b.entityType, b.identifier, normIdent(b.identifier), b.address, b.bankDetails, me(c)],
  );
  await log(c, { action: 'legal_entity.created', entityType: 'legal_entity', entityId: row.id, changes: b });
  return c.json(row, 201);
});
tenantRoutes.put('/legal-entities/:id', async (c) => {
  requirePerm(c.get('ctx'), 'legal.manage');
  const b = legalSchema.extend({ version: z.number().int() }).parse(await c.req.json());
  checkKzIdent(b.country, b.identifier);
  const row = await c.get('db').one<any>(
    `UPDATE legal_entities SET name=$3, country=$4, entity_type=$5, identifier=$6, identifier_norm=$7, address=$8, bank_details=$9, is_active=$10,
            updated_at=now(), version=version+1 WHERE tenant_id=$1 AND id=$2 AND version=$11 RETURNING *`,
    [tid(c), uuid.parse(c.req.param('id')), b.name, b.country, b.entityType, b.identifier, normIdent(b.identifier), b.address, b.bankDetails, b.isActive, b.version],
  );
  staleIf(row);
  await log(c, { action: 'legal_entity.updated', entityType: 'legal_entity', entityId: row.id, changes: b });
  return c.json(row);
});

// ── Объекты ──
const siteSchema = z.object({
  name: z.string().trim().min(2).max(200), code: z.string().trim().min(1).max(30).regex(/^[A-Za-zА-Яа-я0-9_-]+$/, 'Только буквы, цифры, «-» и «_»'),
  address: opt(500), station: opt(120), modules: z.array(z.enum(MODULES)).min(1, 'Выберите хотя бы один модуль'), isActive: z.boolean().default(true),
});
tenantRoutes.get('/sites', async (c) => {
  const ctx = c.get('ctx');
  const items = await c.get('db').query(
    `SELECT s.*, (SELECT count(*)::int FROM resources r WHERE r.site_id=s.id AND r.is_active) AS resources_count
       FROM sites s WHERE s.tenant_id=$1 AND s.id = ANY($2::uuid[]) ORDER BY s.is_active DESC, s.name`,
    [ctx.tenant.id, ctx.siteIds],
  );
  return c.json({ items });
});
tenantRoutes.post('/sites', async (c) => {
  requirePerm(c.get('ctx'), 'site.manage');
  const b = siteSchema.parse(await c.req.json());
  const db = c.get('db');
  if (await db.one('SELECT 1 FROM sites WHERE tenant_id=$1 AND lower(code)=lower($2)', [tid(c), b.code])) throw conflict('DUPLICATE_CODE', 'Объект с таким кодом уже есть');
  const row = await db.one<any>(
    'INSERT INTO sites (tenant_id, name, code, address, station, modules, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
    [tid(c), b.name, b.code, b.address, b.station, b.modules, me(c)],
  );
  await log(c, { action: 'site.created', entityType: 'site', entityId: row.id, changes: b });
  return c.json(row, 201);
});
tenantRoutes.put('/sites/:id', async (c) => {
  const ctx = c.get('ctx');
  requirePerm(ctx, 'site.manage');
  const id = uuid.parse(c.req.param('id'));
  requireSite(ctx, id);
  const b = siteSchema.extend({ version: z.number().int() }).parse(await c.req.json());
  const db = c.get('db');
  const row = await db.tx(async (q) => {
    const cur = await q.one<any>('SELECT * FROM sites WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [tid(c), id]);
    if (!cur) throw notFound();
    const removed = cur.modules.filter((m: string) => !b.modules.includes(m as any) || !b.isActive);
    for (const m of removed) {
      const types = MODULE_RESOURCE_TYPES[m] ?? [];
      const busy = await q.one<any>('SELECT count(*)::int AS n FROM resources WHERE site_id=$1 AND is_active AND type = ANY($2::text[])', [id, types]);
      if (m === 'RAIL') {
        const v = await q.one<any>(`SELECT count(*)::int AS n FROM wagon_visits WHERE site_id=$1 AND status IN ('EXPECTED','ON_SITE')`, [id]);
        if (v.n) throw conflict('MODULE_HAS_ACTIVE_DATA', `Модуль тупика нельзя отключить: на объекте ${v.n} активных визитов вагонов.`);
      }
      if (busy.n) throw conflict('MODULE_HAS_ACTIVE_DATA', `Модуль нельзя отключить: на объекте ${busy.n} активных ресурсов этого модуля. Сначала переведите их в архив.`);
    }
    if (b.code.toLowerCase() !== cur.code.toLowerCase() && (await q.one('SELECT 1 FROM sites WHERE tenant_id=$1 AND lower(code)=lower($2)', [tid(c), b.code]))) {
      throw conflict('DUPLICATE_CODE', 'Объект с таким кодом уже есть');
    }
    return q.one<any>(
      `UPDATE sites SET name=$3, code=$4, address=$5, modules=$6, is_active=$7, station=$9, updated_at=now(), version=version+1
        WHERE tenant_id=$1 AND id=$2 AND version=$8 RETURNING *`,
      [tid(c), id, b.name, b.code, b.address, b.modules, b.isActive, b.version, b.station],
    );
  });
  staleIf(row);
  await log(c, { action: 'site.updated', entityType: 'site', entityId: id, changes: b });
  return c.json(row);
});

// ── Ресурсы ──
const resourceSchema = z.object({
  siteId: uuid, parentId: uuid.optional().nullable(), type: z.enum(RESOURCE_TYPES),
  code: z.string().trim().min(1).max(30), name: z.string().trim().min(1).max(200),
  capacityUnit: opt(30), capacityValue: z.number().nonnegative().max(1e9).optional().nullable(),
  constraintsNote: opt(1000), note: opt(1000), sortOrder: z.number().int().default(0), isActive: z.boolean().default(true),
  layout: opt(1000), branchOfId: uuid.optional().nullable(),
});
tenantRoutes.get('/resources', async (c) => {
  const ctx = c.get('ctx');
  const siteId = c.req.query('siteId');
  const sites = siteId ? (ctx.siteIds.includes(siteId) ? [siteId] : []) : ctx.siteIds;
  const items = await c.get('db').query(
    `SELECT r.*, p.name AS parent_name FROM resources r LEFT JOIN resources p ON p.id=r.parent_id
      WHERE r.tenant_id=$1 AND r.site_id = ANY($2::uuid[]) ORDER BY r.is_active DESC, r.type, r.sort_order, r.code`,
    [ctx.tenant.id, sites],
  );
  return c.json({ items });
});
async function checkResourceRefs(c: C, b: z.infer<typeof resourceSchema>, selfId?: string) {
  const ctx = c.get('ctx');
  requireSite(ctx, b.siteId);
  const db = c.get('db');
  if (!(await db.one('SELECT 1 FROM sites WHERE tenant_id=$1 AND id=$2', [ctx.tenant.id, b.siteId]))) throw notFound('Объект не найден');
  if (b.parentId) {
    if (b.parentId === selfId) throw bad('VALIDATION', 'Ресурс не может быть родителем самому себе');
    const p = await db.one<any>('SELECT site_id FROM resources WHERE tenant_id=$1 AND id=$2', [ctx.tenant.id, b.parentId]);
    if (!p || p.site_id !== b.siteId) throw bad('VALIDATION', 'Родительский ресурс должен быть на том же объекте');
  }
  if (b.type !== 'TRACK') { b.layout = null; b.branchOfId = null; }
  if (b.layout) {
    let segs;
    try { segs = parseLayout(b.layout); } catch (e) { if (e instanceof LayoutError) throw bad('VALIDATION', e.message, [{ path: 'layout', message: e.message }]); throw e; }
    if (segs) { b.capacityValue = layoutSlots(segs); b.capacityUnit = 'вагон'; }
  }
  if (b.branchOfId) {
    if (b.branchOfId === selfId) throw bad('VALIDATION', 'Путь не может отходить сам от себя', [{ path: 'branchOfId', message: 'Выберите другой путь' }]);
    const p = await db.one<any>(`SELECT site_id, type FROM resources WHERE tenant_id=$1 AND id=$2`, [ctx.tenant.id, b.branchOfId]);
    if (!p || p.type !== 'TRACK' || p.site_id !== b.siteId) throw bad('VALIDATION', 'Путь-основа должен быть путём на том же объекте', [{ path: 'branchOfId', message: 'Другой объект' }]);
  }
  if ((b.capacityValue != null) !== !!b.capacityUnit) throw bad('VALIDATION', 'Укажите ёмкость вместе с единицей измерения', [{ path: 'capacityUnit', message: 'Нужна единица' }]);
}
tenantRoutes.post('/resources', async (c) => {
  requirePerm(c.get('ctx'), 'resource.manage');
  const b = resourceSchema.parse(await c.req.json());
  await checkResourceRefs(c, b);
  const db = c.get('db');
  if (await db.one('SELECT 1 FROM resources WHERE site_id=$1 AND lower(code)=lower($2)', [b.siteId, b.code])) throw conflict('DUPLICATE_CODE', 'Ресурс с таким кодом уже есть на объекте');
  const row = await db.one<any>(
    `INSERT INTO resources (tenant_id, site_id, parent_id, type, code, name, capacity_unit, capacity_value, constraints_note, note, sort_order, created_by, layout, branch_of_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
    [tid(c), b.siteId, b.parentId ?? null, b.type, b.code, b.name, b.capacityUnit, b.capacityValue ?? null, b.constraintsNote, b.note, b.sortOrder, me(c), b.layout ?? null, b.branchOfId ?? null],
  );
  await log(c, { action: 'resource.created', entityType: 'resource', entityId: row.id, changes: b });
  return c.json(row, 201);
});
tenantRoutes.put('/resources/:id', async (c) => {
  requirePerm(c.get('ctx'), 'resource.manage');
  const id = uuid.parse(c.req.param('id'));
  const b = resourceSchema.extend({ version: z.number().int() }).parse(await c.req.json());
  await checkResourceRefs(c, b, id);
  const db = c.get('db');
  const dup = await db.one('SELECT 1 FROM resources WHERE site_id=$1 AND lower(code)=lower($2) AND id<>$3', [b.siteId, b.code, id]);
  if (dup) throw conflict('DUPLICATE_CODE', 'Ресурс с таким кодом уже есть на объекте');
  const row = await db.one<any>(
    `UPDATE resources SET site_id=$3, parent_id=$4, type=$5, code=$6, name=$7, capacity_unit=$8, capacity_value=$9, constraints_note=$10, note=$11,
            sort_order=$12, is_active=$13, layout=$16, branch_of_id=$17, updated_at=now(), version=version+1
      WHERE tenant_id=$1 AND id=$2 AND version=$14 AND site_id = ANY($15::uuid[]) RETURNING *`,
    [tid(c), id, b.siteId, b.parentId ?? null, b.type, b.code, b.name, b.capacityUnit, b.capacityValue ?? null, b.constraintsNote, b.note, b.sortOrder, b.isActive, b.version, c.get('ctx').siteIds, b.layout ?? null, b.branchOfId ?? null],
  );
  staleIf(row);
  await log(c, { action: 'resource.updated', entityType: 'resource', entityId: id, changes: b });
  return c.json(row);
});

// ── Роли ──
tenantRoutes.get('/roles', async (c) => {
  const db = c.get('db');
  const roles = await db.query<any>('SELECT id, key, name, description, is_system FROM roles WHERE tenant_id=$1 ORDER BY name', [tid(c)]);
  const perms = await db.query<any>('SELECT rp.role_id, rp.permission FROM role_permissions rp JOIN roles r ON r.id=rp.role_id WHERE r.tenant_id=$1', [tid(c)]);
  return c.json({
    items: roles.map((r) => ({ ...r, permissions: perms.filter((p) => p.role_id === r.id).map((p) => p.permission) })),
    catalog: PERMISSIONS,
  });
});

// ── Команда ──
const canSeeTeam = (c: C) => requirePerm(c.get('ctx'), 'member.invite', 'member.manage', 'tenant.manage');

tenantRoutes.get('/members', async (c) => {
  canSeeTeam(c);
  const db = c.get('db');
  const members = await db.query<any>(
    `SELECT m.id, m.status, m.all_sites, m.last_action_at, m.created_at, m.revoked_at, u.id AS user_id, u.name, u.email,
            (u.mfa_enabled_at IS NOT NULL) AS mfa_enabled
       FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=$1 ORDER BY m.status, u.name`,
    [tid(c)],
  );
  const roles = await db.query<any>(
    `SELECT mr.membership_id, r.id, r.key, r.name FROM membership_roles mr JOIN roles r ON r.id=mr.role_id WHERE r.tenant_id=$1`, [tid(c)]);
  const sites = await db.query<any>(
    `SELECT ms.membership_id, s.id, s.name FROM membership_sites ms JOIN sites s ON s.id=ms.site_id WHERE s.tenant_id=$1`, [tid(c)]);
  return c.json({
    items: members.map((m) => ({
      ...m, isMe: m.user_id === me(c),
      roles: roles.filter((r) => r.membership_id === m.id).map(({ id, key, name }) => ({ id, key, name })),
      sites: sites.filter((s) => s.membership_id === m.id).map(({ id, name }) => ({ id, name })),
    })),
  });
});

tenantRoutes.get('/invitations', async (c) => {
  canSeeTeam(c);
  const db = c.get('db');
  const items = await db.query<any>(
    `SELECT i.id, i.email, i.name, i.role_ids, i.all_sites, i.site_ids, i.expires_at, i.last_sent_at, i.send_count, i.created_at,
            u.name AS invited_by_name, (i.expires_at < now()) AS expired
       FROM invitations i LEFT JOIN users u ON u.id=i.invited_by
      WHERE i.tenant_id=$1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL ORDER BY i.created_at DESC`,
    [tid(c)],
  );
  return c.json({ items });
});

const scopeSchema = z.object({ roleIds: z.array(uuid).min(1, 'Назначьте хотя бы одну роль'), allSites: z.boolean(), siteIds: z.array(uuid).default([]) });
async function checkScope(c: C, s: z.infer<typeof scopeSchema>) {
  const ctx = c.get('ctx');
  if (!s.allSites) {
    if (!s.siteIds.length) throw bad('VALIDATION', 'Выберите объекты или «Все объекты»', [{ path: 'siteIds', message: 'Выберите объекты' }]);
    const ok = await c.get('db').query('SELECT id FROM sites WHERE tenant_id=$1 AND id = ANY($2::uuid[])', [ctx.tenant.id, s.siteIds]);
    if (ok.length !== new Set(s.siteIds).size) throw forbidden('Объект не найден в этом предприятии');
    if (!ctx.allSites && s.siteIds.some((x) => !ctx.siteIds.includes(x))) throw forbidden('Нельзя выдать доступ к объекту, которого нет у вас');
  } else if (!ctx.allSites) {
    throw forbidden('Нельзя выдать доступ ко всем объектам: у вас он ограничен');
  }
}

tenantRoutes.post('/invitations', async (c) => {
  const ctx = c.get('ctx');
  requirePerm(ctx, 'member.invite');
  const b = scopeSchema.extend({ email: z.string().trim().toLowerCase().email().max(200), name: opt(120) }).parse(await c.req.json());
  rateLimit(`invite:${ctx.membershipId}`, 30, 60 * 60_000);
  try {
    await assertCanGrant(c.get('db'), ctx, b.roleIds);
  } catch (e) {
    await log(c, { action: 'invitation.denied', outcome: 'DENIED', reason: (e as AppError).code, changes: { email: b.email, roleIds: b.roleIds } });
    throw e;
  }
  await checkScope(c, b);
  const inv = await c.get('db').tx(async (q) => {
    const r = await createInvitation(q, { tenantId: ctx.tenant.id, email: b.email, name: b.name, roleIds: b.roleIds, allSites: b.allSites, siteIds: b.siteIds, invitedBy: ctx.userId });
    await audit(q, { tenantId: ctx.tenant.id, actor: ctx.userId, action: 'invitation.created', entityType: 'invitation', entityId: r.id, changes: { email: b.email, roleIds: b.roleIds, allSites: b.allSites, siteIds: b.siteIds }, reqId: c.get('reqId') });
    return r;
  });
  return c.json({ id: inv.id }, 201);
});

tenantRoutes.post('/invitations/:id/resend', async (c) => {
  const ctx = c.get('ctx');
  requirePerm(ctx, 'member.invite');
  const id = uuid.parse(c.req.param('id'));
  rateLimit(`invite-resend:${id}`, 3, 60 * 60_000);
  await c.get('db').tx(async (q) => {
    const token = newToken();
    const r = await q.one<any>(
      `UPDATE invitations SET token_hash=$3, expires_at=now() + interval '${INVITE_TTL_DAYS} days', last_sent_at=now(), send_count=send_count+1
        WHERE tenant_id=$1 AND id=$2 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING email`,
      [ctx.tenant.id, id, sha256(token)],
    );
    if (!r) throw notFound('Приглашение не найдено или уже закрыто');
    await sendInviteMail(q, ctx.tenant.id, r.email, token);
    await audit(q, { tenantId: ctx.tenant.id, actor: ctx.userId, action: 'invitation.resent', entityType: 'invitation', entityId: id });
  });
  return c.json({ ok: true });
});

tenantRoutes.post('/invitations/:id/revoke', async (c) => {
  const ctx = c.get('ctx');
  requirePerm(ctx, 'member.invite', 'member.manage');
  const id = uuid.parse(c.req.param('id'));
  const r = await c.get('db').one(
    `UPDATE invitations SET revoked_at=now() WHERE tenant_id=$1 AND id=$2 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id`, [ctx.tenant.id, id]);
  if (!r) throw notFound('Приглашение не найдено или уже закрыто');
  await log(c, { action: 'invitation.revoked', entityType: 'invitation', entityId: id });
  return c.json({ ok: true });
});

async function activeOwnersExcept(c: C, membershipId: string) {
  const r = await c.get('db').one<any>(
    `SELECT count(DISTINCT m.id)::int AS n FROM memberships m JOIN membership_roles mr ON mr.membership_id=m.id JOIN roles r ON r.id=mr.role_id
      WHERE m.tenant_id=$1 AND m.status='ACTIVE' AND r.key='owner' AND m.id<>$2`,
    [tid(c), membershipId],
  );
  return r.n as number;
}

tenantRoutes.put('/members/:id/access', async (c) => {
  const ctx = c.get('ctx');
  requirePerm(ctx, 'member.manage');
  const id = uuid.parse(c.req.param('id'));
  const b = scopeSchema.extend({ reason: opt(500) }).parse(await c.req.json());
  const db = c.get('db');
  const target = await db.one<any>(`SELECT id, user_id FROM memberships WHERE tenant_id=$1 AND id=$2 AND status='ACTIVE'`, [ctx.tenant.id, id]);
  if (!target) throw notFound();
  if (target.user_id === ctx.userId) {
    // Владелец может сам добавить или снять себе рабочие роли (диспетчер, оператор СВХ и т. д.) — решение владельца 15.12.2026.
    // Роль владельца и доступ ко всем объектам у себя снять нельзя; остальным сотрудникам менять свои права нельзя.
    const ownerRole = (await db.one<any>(`SELECT id FROM roles WHERE tenant_id=$1 AND key='owner'`, [ctx.tenant.id])).id;
    const reason = !ctx.isOwner ? 'SELF_CHANGE' : !b.roleIds.includes(ownerRole) ? 'SELF_OWNER_REMOVAL' : !b.allSites ? 'SELF_SCOPE_NARROWING' : null;
    if (reason) {
      await log(c, { action: 'member.access_denied', outcome: 'DENIED', reason, entityType: 'membership', entityId: id, changes: b });
      throw forbidden(reason === 'SELF_CHANGE' ? 'Нельзя изменять собственные права. Попросите владельца или администратора.'
        : reason === 'SELF_OWNER_REMOVAL' ? 'Роль владельца у себя снять нельзя — сначала назначьте другого владельца, и пусть он изменит ваши права.'
        : 'Владелец работает со всеми объектами — сузить себе доступ нельзя.');
    }
  }
  try {
    await assertCanGrant(db, ctx, b.roleIds);
  } catch (e) {
    await log(c, { action: 'member.access_denied', outcome: 'DENIED', reason: (e as AppError).code, entityType: 'membership', entityId: id, changes: b });
    throw e;
  }
  await checkScope(c, b);
  const before = await db.query<any>('SELECT r.id, r.key FROM membership_roles mr JOIN roles r ON r.id=mr.role_id WHERE mr.membership_id=$1', [id]);
  const ownerRoleId = (await db.one<any>(`SELECT id FROM roles WHERE tenant_id=$1 AND key='owner'`, [ctx.tenant.id])).id;
  const wasOwner = before.some((r) => r.key === 'owner');
  const willBeOwner = b.roleIds.includes(ownerRoleId);
  if (wasOwner !== willBeOwner && !ctx.isOwner) throw forbidden('Роль владельца меняет только владелец');
  if (wasOwner && !willBeOwner && (await activeOwnersExcept(c, id)) === 0) throw conflict('LAST_OWNER', 'Нельзя снять последнего владельца');
  await db.tx(async (q) => {
    await q.query('DELETE FROM membership_roles WHERE membership_id=$1', [id]);
    for (const r of new Set(b.roleIds)) await q.query('INSERT INTO membership_roles (membership_id, role_id) VALUES ($1,$2)', [id, r]);
    await q.query('UPDATE memberships SET all_sites=$2 WHERE id=$1', [id, b.allSites]);
    await q.query('DELETE FROM membership_sites WHERE membership_id=$1', [id]);
    if (!b.allSites) for (const s of new Set(b.siteIds)) await q.query('INSERT INTO membership_sites (membership_id, site_id) VALUES ($1,$2)', [id, s]);
    await audit(q, { tenantId: ctx.tenant.id, actor: ctx.userId, action: 'member.access_changed', entityType: 'membership', entityId: id,
      changes: { before: before.map((r) => r.id), after: b.roleIds, allSites: b.allSites, siteIds: b.siteIds }, reason: b.reason ?? undefined, reqId: c.get('reqId') });
  });
  return c.json({ ok: true });
});

/**
 * Владелец сам берёт себе рабочие роли (диспетчер тупика, оператор СВХ), чтобы вносить факты без второй учётки.
 * Решение владельца 19.12.2026: «права в той же учётке». Только добавляет роли, ничего не снимает.
 */
const WORK_ROLE_KEYS = ['rail_dispatcher', 'svh_operator', 'client_manager'] as const;
tenantRoutes.post('/me/work-roles', async (c) => {
  const ctx = c.get('ctx');
  if (!ctx.isOwner) throw forbidden('Добавить себе рабочие роли может владелец. Попросите владельца назначить вам права в разделе «Команда».');
  const b = z.object({ roles: z.array(z.enum(WORK_ROLE_KEYS)).min(1) }).parse(await c.req.json());
  const db = c.get('db');
  const m = await db.one<any>(`SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2 AND status='ACTIVE'`, [ctx.tenant.id, ctx.userId]);
  if (!m) throw notFound();
  const roles = await db.query<any>('SELECT id, key FROM roles WHERE tenant_id=$1 AND key = ANY($2::text[])', [ctx.tenant.id, b.roles]);
  await db.tx(async (q) => {
    for (const r of roles) await q.query('INSERT INTO membership_roles (membership_id, role_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [m.id, r.id]);
    await audit(q, { tenantId: ctx.tenant.id, actor: ctx.userId, action: 'member.work_roles_added', entityType: 'membership', entityId: m.id, changes: { roles: roles.map((r) => r.key) }, reqId: c.get('reqId') });
  });
  return c.json({ ok: true, added: roles.map((r) => r.key) });
});

tenantRoutes.post('/members/:id/revoke', async (c) => {
  const ctx = c.get('ctx');
  requirePerm(ctx, 'member.manage');
  const id = uuid.parse(c.req.param('id'));
  const b = z.object({ reason: z.string().trim().min(3, 'Укажите причину').max(500) }).parse(await c.req.json());
  const db = c.get('db');
  const target = await db.one<any>(
    `SELECT m.id, m.user_id, bool_or(r.key='owner') AS is_owner FROM memberships m
       LEFT JOIN membership_roles mr ON mr.membership_id=m.id LEFT JOIN roles r ON r.id=mr.role_id
      WHERE m.tenant_id=$1 AND m.id=$2 AND m.status='ACTIVE' GROUP BY m.id`,
    [ctx.tenant.id, id],
  );
  if (!target) throw notFound();
  if (target.user_id === ctx.userId) throw forbidden('Нельзя отозвать собственный доступ');
  if (target.is_owner && !ctx.isOwner) throw forbidden('Доступ владельца отзывает только владелец');
  if (target.is_owner && (await activeOwnersExcept(c, id)) === 0) throw conflict('LAST_OWNER', 'Нельзя отозвать последнего владельца');
  await db.tx(async (q) => {
    await q.query(`UPDATE memberships SET status='REVOKED', revoked_at=now() WHERE id=$1`, [id]);
    await audit(q, { tenantId: ctx.tenant.id, actor: ctx.userId, action: 'member.revoked', entityType: 'membership', entityId: id, reason: b.reason, reqId: c.get('reqId') });
  });
  return c.json({ ok: true });
});

/**
 * Сброс MFA сотрудника (потерян телефон). Только с причиной; владельца сбрасывает только владелец;
 * себе — нельзя. Все сессии сотрудника завершаются, при следующем входе он настраивает MFA заново.
 */
tenantRoutes.post('/members/:id/reset-mfa', async (c) => {
  const ctx = c.get('ctx');
  requirePerm(ctx, 'member.manage');
  const id = uuid.parse(c.req.param('id'));
  const b = z.object({ reason: z.string().trim().min(3, 'Укажите причину').max(500) }).parse(await c.req.json());
  const db = c.get('db');
  const target = await db.one<any>(
    `SELECT m.id, m.user_id, bool_or(r.key='owner') AS is_owner, (u.mfa_enabled_at IS NOT NULL) AS mfa FROM memberships m JOIN users u ON u.id=m.user_id
       LEFT JOIN membership_roles mr ON mr.membership_id=m.id LEFT JOIN roles r ON r.id=mr.role_id
      WHERE m.tenant_id=$1 AND m.id=$2 AND m.status='ACTIVE' GROUP BY m.id, u.mfa_enabled_at`,
    [ctx.tenant.id, id]);
  if (!target) throw notFound();
  if (target.user_id === ctx.userId) throw forbidden('Свою MFA так сбросить нельзя — попросите другого администратора');
  if (target.is_owner && !ctx.isOwner) throw forbidden('MFA владельца сбрасывает только владелец');
  if (!target.mfa) throw bad('MFA_NOT_ENABLED', 'У сотрудника MFA не включена');
  await db.tx(async (q) => {
    await q.query('UPDATE users SET mfa_secret=NULL, mfa_enabled_at=NULL, updated_at=now() WHERE id=$1', [target.user_id]);
    await q.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [target.user_id]);
    await audit(q, { tenantId: ctx.tenant.id, actor: ctx.userId, action: 'member.mfa_reset', entityType: 'membership', entityId: id, reason: b.reason, reqId: c.get('reqId') });
  });
  return c.json({ ok: true });
});

// ── Клиенты и брокеры ──
const clientSchema = z.object({
  partyType: z.enum(['LEGAL', 'INDIVIDUAL', 'SOLE_PROPRIETOR']), country: z.string().trim().length(2).default('KZ'),
  legalName: z.string().trim().min(2).max(300), identifier: ident, kpp: opt(20), address: opt(500),
  contactName: opt(120), contactPhone: opt(30), contactEmail: z.string().trim().email().max(200).optional().nullable().or(z.literal('')).transform((v) => v || null),
  responsibleUserId: uuid.optional().nullable(), note: opt(2000), isActive: z.boolean().default(true), isRegular: z.boolean().default(false),
  brokerIds: z.array(uuid).default([]), confirmDuplicate: z.boolean().optional(),
});
async function clientChecks(c: C, b: z.infer<typeof clientSchema>, selfId?: string) {
  checkKzIdent(b.country, b.identifier);
  if (b.country === 'KZ' && b.kpp) throw bad('VALIDATION', 'КПП не применяется для контрагентов РК', [{ path: 'kpp', message: 'Не применяется для РК' }]);
  const db = c.get('db');
  if (b.responsibleUserId && !(await db.one(`SELECT 1 FROM memberships WHERE tenant_id=$1 AND user_id=$2 AND status='ACTIVE'`, [tid(c), b.responsibleUserId]))) {
    throw bad('VALIDATION', 'Ответственный должен быть сотрудником предприятия');
  }
  if (b.brokerIds.length) {
    const ok = await db.query('SELECT id FROM brokers WHERE tenant_id=$1 AND id = ANY($2::uuid[])', [tid(c), b.brokerIds]);
    if (ok.length !== new Set(b.brokerIds).size) throw forbidden('Брокер не найден в этом предприятии');
  }
  const norm = normIdent(b.identifier);
  if (norm && !b.confirmDuplicate) {
    const dups = await db.query<any>('SELECT id, legal_name FROM clients WHERE tenant_id=$1 AND identifier_norm=$2 AND id IS DISTINCT FROM $3', [tid(c), norm, selfId ?? null]);
    if (dups.length) throw conflict('DUPLICATE_SUSPECTED', 'Клиент с таким идентификатором уже есть. Проверьте, не дубль ли это.', { matches: dups });
  }
  return norm;
}
async function setBrokers(c: C, clientId: string, ids: string[]) {
  const db = c.get('db');
  await db.query('DELETE FROM client_brokers WHERE client_id=$1', [clientId]);
  for (const b of new Set(ids)) await db.query('INSERT INTO client_brokers (client_id, broker_id) VALUES ($1,$2)', [clientId, b]);
}

tenantRoutes.get('/clients', async (c) => {
  requirePerm(c.get('ctx'), 'client.read');
  const q = (c.req.query('q') ?? '').trim();
  const page = Math.max(1, Number(c.req.query('page') ?? 1));
  const size = 25;
  const active = c.req.query('active') ?? 'true';
  const where = [`c.tenant_id=$1`, `($2 = '' OR c.legal_name ILIKE '%'||$2||'%' OR c.identifier_norm LIKE '%'||upper($2)||'%' OR c.contact_name ILIKE '%'||$2||'%')`];
  if (active !== 'all') where.push(`c.is_active = ${active === 'false' ? 'false' : 'true'}`);
  const db = c.get('db');
  const [items, total] = await Promise.all([
    db.query(`SELECT c.id, c.party_type, c.country, c.legal_name, c.identifier, c.contact_name, c.contact_phone, c.is_active, u.name AS responsible_name, c.created_at
                FROM clients c LEFT JOIN users u ON u.id=c.responsible_user_id WHERE ${where.join(' AND ')}
               ORDER BY c.legal_name LIMIT ${size} OFFSET ${(page - 1) * size}`, [tid(c), q]),
    db.one<any>(`SELECT count(*)::int AS n FROM clients c WHERE ${where.join(' AND ')}`, [tid(c), q]),
  ]);
  return c.json({ items, total: total.n, page, pageSize: size });
});
tenantRoutes.get('/clients/:id', async (c) => {
  requirePerm(c.get('ctx'), 'client.read');
  const db = c.get('db');
  const id = uuid.parse(c.req.param('id'));
  const row = await db.one<any>(`SELECT c.*, u.name AS responsible_name FROM clients c LEFT JOIN users u ON u.id=c.responsible_user_id WHERE c.tenant_id=$1 AND c.id=$2`, [tid(c), id]);
  if (!row) throw notFound();
  const brokers = await db.query('SELECT b.id, b.name, b.organization, b.phone FROM client_brokers cb JOIN brokers b ON b.id=cb.broker_id WHERE cb.client_id=$1 ORDER BY b.name', [id]);
  const history = c.get('ctx').perms.has('audit.read')
    ? await db.query(`SELECT a.action, a.created_at, u.name AS actor FROM audit_events a LEFT JOIN users u ON u.id=a.actor_user_id
                       WHERE a.tenant_id=$1 AND a.entity_type='client' AND a.entity_id=$2 ORDER BY a.created_at DESC LIMIT 30`, [tid(c), id])
    : null;
  return c.json({ ...row, brokers, history });
});
tenantRoutes.post('/clients', async (c) => {
  requirePerm(c.get('ctx'), 'client.manage');
  const b = clientSchema.parse(await c.req.json());
  const norm = await clientChecks(c, b);
  const row = await c.get('db').one<any>(
    `INSERT INTO clients (tenant_id, party_type, country, legal_name, identifier, identifier_norm, kpp, address, contact_name, contact_phone, contact_email, responsible_user_id, note, created_by, is_regular)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
    [tid(c), b.partyType, b.country, b.legalName, b.identifier, norm, b.kpp, b.address, b.contactName, b.contactPhone, b.contactEmail, b.responsibleUserId ?? null, b.note, me(c), b.isRegular],
  );
  await setBrokers(c, row.id, b.brokerIds);
  await log(c, { action: 'client.created', entityType: 'client', entityId: row.id, changes: { ...b, confirmDuplicate: undefined }, reason: b.confirmDuplicate ? 'Подтверждено: не дубль' : undefined });
  return c.json(row, 201);
});
tenantRoutes.put('/clients/:id', async (c) => {
  requirePerm(c.get('ctx'), 'client.manage');
  const id = uuid.parse(c.req.param('id'));
  const b = clientSchema.extend({ version: z.number().int() }).parse(await c.req.json());
  const norm = await clientChecks(c, b, id);
  const row = await c.get('db').one<any>(
    `UPDATE clients SET party_type=$3, country=$4, legal_name=$5, identifier=$6, identifier_norm=$7, kpp=$8, address=$9, contact_name=$10, contact_phone=$11,
            contact_email=$12, responsible_user_id=$13, note=$14, is_active=$15, is_regular=$17, updated_at=now(), version=version+1
      WHERE tenant_id=$1 AND id=$2 AND version=$16 RETURNING *`,
    [tid(c), id, b.partyType, b.country, b.legalName, b.identifier, norm, b.kpp, b.address, b.contactName, b.contactPhone, b.contactEmail, b.responsibleUserId ?? null, b.note, b.isActive, b.version, b.isRegular],
  );
  staleIf(row);
  await setBrokers(c, id, b.brokerIds);
  await log(c, { action: 'client.updated', entityType: 'client', entityId: id, changes: { ...b, confirmDuplicate: undefined } });
  return c.json(row);
});

const brokerSchema = z.object({ name: z.string().trim().min(2).max(200), organization: opt(200), phone: opt(30), email: z.string().trim().email().max(200).optional().nullable().or(z.literal('')).transform((v) => v || null), zone: opt(200), note: opt(1000) });
tenantRoutes.get('/brokers', async (c) => {
  requirePerm(c.get('ctx'), 'client.read', 'broker.manage');
  const items = await c.get('db').query(
    `SELECT b.*, (SELECT count(*)::int FROM client_brokers cb WHERE cb.broker_id=b.id) AS clients_count FROM brokers b WHERE b.tenant_id=$1 ORDER BY b.name`, [tid(c)]);
  return c.json({ items });
});
tenantRoutes.post('/brokers', async (c) => {
  requirePerm(c.get('ctx'), 'broker.manage');
  const b = brokerSchema.parse(await c.req.json());
  const row = await c.get('db').one<any>(
    'INSERT INTO brokers (tenant_id, name, organization, phone, email, zone, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
    [tid(c), b.name, b.organization, b.phone, b.email, b.zone, b.note, me(c)]);
  await log(c, { action: 'broker.created', entityType: 'broker', entityId: row.id, changes: b });
  return c.json(row, 201);
});
tenantRoutes.put('/brokers/:id', async (c) => {
  requirePerm(c.get('ctx'), 'broker.manage');
  const id = uuid.parse(c.req.param('id'));
  const b = brokerSchema.parse(await c.req.json());
  const row = await c.get('db').one<any>(
    'UPDATE brokers SET name=$3, organization=$4, phone=$5, email=$6, zone=$7, note=$8, updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *',
    [tid(c), id, b.name, b.organization, b.phone, b.email, b.zone, b.note]);
  if (!row) throw notFound();
  await log(c, { action: 'broker.updated', entityType: 'broker', entityId: id, changes: b });
  return c.json(row);
});

// ── Журнал действий ──
tenantRoutes.get('/audit', async (c) => {
  requirePerm(c.get('ctx'), 'audit.read');
  const page = Math.max(1, Number(c.req.query('page') ?? 1));
  const size = 50;
  const action = c.req.query('action') ?? '';
  const outcome = c.req.query('outcome') ?? '';
  const where = `a.tenant_id=$1 AND ($2='' OR a.action LIKE $2||'%') AND ($3='' OR a.outcome=$3)`;
  const db = c.get('db');
  const [items, total] = await Promise.all([
    db.query(`SELECT a.id, a.action, a.entity_type, a.entity_id, a.changes, a.reason, a.outcome, a.created_at, a.correlation_id, u.name AS actor_name, u.email AS actor_email
                FROM audit_events a LEFT JOIN users u ON u.id=a.actor_user_id WHERE ${where} ORDER BY a.created_at DESC, a.id DESC LIMIT ${size} OFFSET ${(page - 1) * size}`,
      [tid(c), action, outcome]),
    db.one<any>(`SELECT count(*)::int AS n FROM audit_events a WHERE ${where}`, [tid(c), action, outcome]),
  ]);
  return c.json({ items, total: total.n, page, pageSize: size });
});

// ── Уведомления ──
tenantRoutes.get('/notifications', async (c) => {
  const items = await c.get('db').query(
    `SELECT id, kind, title, body, link, read_at, created_at FROM notifications WHERE tenant_id=$1 AND user_id=$2 AND kind NOT LIKE 'PORTAL%' ORDER BY created_at DESC LIMIT 100`, [tid(c), me(c)]);
  return c.json({ items });
});
tenantRoutes.post('/notifications/read', async (c) => {
  const b = z.object({ ids: z.array(uuid).optional() }).parse(await c.req.json());
  await c.get('db').query(
    `UPDATE notifications SET read_at=now() WHERE tenant_id=$1 AND user_id=$2 AND read_at IS NULL AND ($3::uuid[] IS NULL OR id = ANY($3::uuid[]))`,
    [tid(c), me(c), b.ids ?? null]);
  return c.json({ ok: true });
});

// ── Общий поиск (в пределах прав и tenant) ──
tenantRoutes.get('/search', async (c) => {
  const ctx = c.get('ctx');
  const q = (c.req.query('q') ?? '').trim();
  if (q.length < 2) return c.json({ items: [] });
  const db = c.get('db');
  const out: { type: string; id: string; title: string; subtitle?: string; link: string }[] = [];
  if (ctx.perms.has('client.read')) {
    const rows = await db.query<any>(`SELECT id, legal_name, identifier FROM clients WHERE tenant_id=$1 AND (legal_name ILIKE '%'||$2||'%' OR identifier_norm LIKE '%'||upper($2)||'%') LIMIT 6`, [ctx.tenant.id, q]);
    out.push(...rows.map((r) => ({ type: 'client', id: r.id, title: r.legal_name, subtitle: r.identifier ?? undefined, link: `/clients/${r.id}` })));
  }
  const sites = await db.query<any>(`SELECT id, name, code FROM sites WHERE tenant_id=$1 AND id = ANY($3::uuid[]) AND (name ILIKE '%'||$2||'%' OR code ILIKE '%'||$2||'%') LIMIT 4`, [ctx.tenant.id, q, ctx.siteIds]);
  out.push(...sites.map((r) => ({ type: 'site', id: r.id, title: r.name, subtitle: r.code, link: `/settings/sites?site=${r.id}` })));
  const res = await db.query<any>(`SELECT r.id, r.name, r.code, s.name AS site, r.site_id FROM resources r JOIN sites s ON s.id=r.site_id WHERE r.tenant_id=$1 AND r.site_id = ANY($3::uuid[]) AND (r.name ILIKE '%'||$2||'%' OR r.code ILIKE '%'||$2||'%') LIMIT 6`, [ctx.tenant.id, q, ctx.siteIds]);
  out.push(...res.map((r) => ({ type: 'resource', id: r.id, title: `${r.code} · ${r.name}`, subtitle: r.site, link: `/settings/sites?site=${r.site_id}` })));
  return c.json({ items: out });
});

/** Визуальная занятость по разрешённым объектам и модулям (схемы, заполненность, ряды по дням). */
tenantRoutes.get('/analytics', async (c) => {
  const ctx = c.get('ctx');
  const siteId = c.req.query('siteId');
  if (siteId && !ctx.siteIds.includes(siteId)) throw forbidden('Нет доступа к этому объекту');
  const days = Math.min(60, Math.max(7, Number(c.req.query('days') ?? 14) || 14));
  return c.json(await buildAnalytics(c.get('db'), ctx.tenant.id, siteId ? [siteId] : ctx.siteIds,
    { rail: ctx.perms.has('rail.observe'), svh: ctx.perms.has('svh.read'), places: ctx.perms.has('booking.read') }, days));
});

tenantRoutes.route('/documents', documentRoutes);
tenantRoutes.route('/finance', financeRoutes);
tenantRoutes.route('/', reportRoutes);
tenantRoutes.route('/', clientPortalRoutes);
tenantRoutes.route('/', guideRoutes);
tenantRoutes.route('/rail', railRoutes);
tenantRoutes.route('/bookings', bookingRoutes);
tenantRoutes.route('/svh', svhRoutes);

export type { Permission };
