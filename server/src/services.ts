import type { Q } from './db.ts';
import { ROLE_TEMPLATES, ALL_PERMISSIONS, needsMfa, type Permission } from './rbac.ts';
import { AppError, forbidden, newToken, sha256 } from './lib.ts';
import { config } from './config.ts';

export const INVITE_TTL_DAYS = 7;

/**
 * Следующий номер документа предприятия (З-00001, Т-00001, П-00001). Вызывать внутри транзакции:
 * advisory-блокировка на пару (предприятие, таблица) не даёт двум параллельным запросам получить один номер.
 */
export async function nextNumber(q: Q, tenantId: string, table: 'rail_requests' | 'svh_arrivals' | 'svh_consignments', prefix: string) {
  await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${tenantId}:${table}`]);
  const r = await q.one<{ n: number }>(`SELECT count(*)::int + 1 AS n FROM ${table} WHERE tenant_id=$1`, [tenantId]);
  return `${prefix}-${String(r!.n).padStart(5, '0')}`;
}

export async function audit(
  q: Q,
  e: { tenantId?: string | null; actor?: string | null; action: string; entityType?: string; entityId?: string; changes?: unknown; reason?: string; outcome?: 'OK' | 'DENIED'; reqId?: string; ip?: string },
) {
  await q.query(
    `INSERT INTO audit_events (tenant_id, actor_user_id, action, entity_type, entity_id, changes, reason, outcome, correlation_id, ip)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [e.tenantId ?? null, e.actor ?? null, e.action, e.entityType ?? null, e.entityId ?? null,
      e.changes === undefined ? null : JSON.stringify(e.changes), e.reason ?? null, e.outcome ?? 'OK', e.reqId ?? null, e.ip ?? null],
  );
}

/** Письмо кладётся в outbox в той же транзакции, что и бизнес-факт. Доставка — отдельный воркер (P0: SMTP по конфигу). */
export async function queueMail(q: Q, to: string, subject: string, body: string, link?: string) {
  await q.query('INSERT INTO mail_outbox (to_email, subject, body, link) VALUES ($1,$2,$3,$4)', [to, subject, body, link ?? null]);
}

export async function notify(q: Q, n: { tenantId: string; userId: string; kind: string; title: string; body?: string; link?: string; dedupeKey?: string }) {
  await q.query(
    `INSERT INTO notifications (tenant_id, user_id, kind, title, body, link, dedupe_key) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT DO NOTHING`,
    [n.tenantId, n.userId, n.kind, n.title, n.body ?? null, n.link ?? null, n.dedupeKey ?? null],
  );
}

export async function createTenant(q: Q, t: { name: string; city?: string | null; email?: string | null; phone?: string | null }) {
  const tenant = await q.one<{ id: string }>(
    `INSERT INTO tenants (name, city, contact_email, contact_phone) VALUES ($1,$2,$3,$4) RETURNING id`,
    [t.name, t.city ?? null, t.email ?? null, t.phone ?? null],
  );
  for (const r of ROLE_TEMPLATES) {
    const role = await q.one<{ id: string }>(
      `INSERT INTO roles (tenant_id, key, name, description) VALUES ($1,$2,$3,$4) RETURNING id`,
      [tenant!.id, r.key, r.name, r.description],
    );
    for (const p of r.permissions) await q.query('INSERT INTO role_permissions (role_id, permission) VALUES ($1,$2)', [role!.id, p]);
  }
  return tenant!.id;
}

export async function roleIdByKey(q: Q, tenantId: string, key: string) {
  return (await q.one<{ id: string }>('SELECT id FROM roles WHERE tenant_id=$1 AND key=$2', [tenantId, key]))!.id;
}

export async function createInvitation(
  q: Q,
  inv: { tenantId: string; email: string; name?: string | null; roleIds: string[]; allSites: boolean; siteIds: string[]; invitedBy: string | null },
) {
  const email = inv.email.trim().toLowerCase();
  const already = await q.one(
    `SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=$1 AND lower(u.email)=$2 AND m.status='ACTIVE'`,
    [inv.tenantId, email],
  );
  if (already) throw new AppError(409, 'ALREADY_MEMBER', 'Этот сотрудник уже работает в предприятии');
  // Предыдущие незакрытые приглашения на тот же email отзываются, чтобы ссылка была одна.
  await q.query(
    `UPDATE invitations SET revoked_at=now() WHERE tenant_id=$1 AND lower(email)=$2 AND accepted_at IS NULL AND revoked_at IS NULL`,
    [inv.tenantId, email],
  );
  const token = newToken();
  const row = await q.one<{ id: string }>(
    `INSERT INTO invitations (tenant_id, email, name, role_ids, all_sites, site_ids, token_hash, expires_at, invited_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7, now() + interval '${INVITE_TTL_DAYS} days', $8) RETURNING id`,
    [inv.tenantId, email, inv.name ?? null, inv.roleIds, inv.allSites, inv.allSites ? [] : inv.siteIds, sha256(token), inv.invitedBy],
  );
  await sendInviteMail(q, inv.tenantId, email, token);
  return { id: row!.id, token };
}

export async function sendInviteMail(q: Q, tenantId: string, email: string, token: string) {
  const t = await q.one<{ name: string }>('SELECT name FROM tenants WHERE id=$1', [tenantId]);
  const link = `${config.appUrl}/invite/${token}`;
  await queueMail(q, email, `Приглашение в «${t!.name}»`,
    `Вас пригласили в рабочее пространство «${t!.name}». Ссылка действует ${INVITE_TTL_DAYS} дней и может быть использована один раз.`, link);
}

// ── Контекст членства: права и scope считаются на сервере для каждого запроса ──
export interface MemberCtx {
  tenant: { id: string; name: string; status: string; timezone: string; onboarding_step: number; onboarding_completed_at: string | null };
  membershipId: string;
  userId: string;
  roles: { id: string; key: string; name: string }[];
  perms: Set<Permission>;
  allSites: boolean;
  siteIds: string[]; // если allSites — все активные объекты предприятия
  isOwner: boolean;
}

export async function loadMemberCtx(q: Q, userId: string, tenantId: string): Promise<MemberCtx | null> {
  if (!/^[0-9a-f-]{36}$/i.test(tenantId)) return null;
  const m = await q.one<any>(
    `SELECT m.id, m.all_sites, t.id AS tid, t.name, t.status, t.timezone, t.onboarding_step, t.onboarding_completed_at
       FROM memberships m JOIN tenants t ON t.id=m.tenant_id
      WHERE m.user_id=$1 AND m.tenant_id=$2 AND m.status='ACTIVE'`,
    [userId, tenantId],
  );
  if (!m) return null;
  const roles = await q.query<{ id: string; key: string; name: string }>(
    `SELECT r.id, r.key, r.name FROM membership_roles mr JOIN roles r ON r.id=mr.role_id WHERE mr.membership_id=$1 ORDER BY r.name`,
    [m.id],
  );
  const permRows = await q.query<{ permission: Permission }>(
    `SELECT DISTINCT rp.permission FROM membership_roles mr JOIN role_permissions rp ON rp.role_id=mr.role_id WHERE mr.membership_id=$1`,
    [m.id],
  );
  const perms = new Set(permRows.map((r) => r.permission).filter((p) => (ALL_PERMISSIONS as string[]).includes(p)));
  const siteIds = m.all_sites
    ? (await q.query<{ id: string }>('SELECT id FROM sites WHERE tenant_id=$1', [tenantId])).map((r) => r.id)
    : (await q.query<{ site_id: string }>('SELECT site_id FROM membership_sites WHERE membership_id=$1', [m.id])).map((r) => r.site_id);
  return {
    tenant: { id: m.tid, name: m.name, status: m.status, timezone: m.timezone, onboarding_step: m.onboarding_step, onboarding_completed_at: m.onboarding_completed_at },
    membershipId: m.id, userId, roles, perms, allSites: m.all_sites, siteIds,
    isOwner: roles.some((r) => r.key === 'owner'),
  };
}

export function requirePerm(ctx: MemberCtx, ...anyOf: Permission[]) {
  if (!anyOf.some((p) => ctx.perms.has(p))) throw forbidden();
}
export function requireSite(ctx: MemberCtx, siteId: string) {
  if (!ctx.siteIds.includes(siteId)) throw forbidden('Нет доступа к этому объекту');
}

/** Можно ли выдать набор ролей: нельзя дать права, которых нет у себя; роль владельца выдаёт только владелец. */
export async function assertCanGrant(q: Q, ctx: MemberCtx, roleIds: string[]) {
  if (!roleIds.length) throw new AppError(400, 'ROLE_REQUIRED', 'Назначьте хотя бы одну роль');
  const rows = await q.query<{ id: string; key: string; permission: string | null }>(
    `SELECT r.id, r.key, rp.permission FROM roles r LEFT JOIN role_permissions rp ON rp.role_id=r.id WHERE r.tenant_id=$1 AND r.id = ANY($2::uuid[])`,
    [ctx.tenant.id, roleIds],
  );
  const found = new Set(rows.map((r) => r.id));
  if (found.size !== new Set(roleIds).size) throw forbidden('Роль не найдена в этом предприятии');
  if (rows.some((r) => r.key === 'owner') && !ctx.isOwner) throw forbidden('Роль владельца может назначить только владелец');
  if (ctx.perms.has('tenant.manage')) return;
  const extra = rows.map((r) => r.permission).filter((p): p is string => !!p && !ctx.perms.has(p as Permission));
  if (extra.length) throw new AppError(403, 'PRIVILEGE_ESCALATION', 'Нельзя выдать права, которых нет у вас', { permissions: [...new Set(extra)] });
}

export async function rolesNeedMfa(q: Q, roleIds: string[]) {
  const perms = await q.query<{ permission: string }>('SELECT permission FROM role_permissions WHERE role_id = ANY($1::uuid[])', [roleIds]);
  return needsMfa(perms.map((p) => p.permission));
}
