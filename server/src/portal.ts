/**
 * Этап F — кабинет клиента. Общая логика: права кабинета, приглашения, контекст доступа, уведомления.
 * Клиент не получает членство предприятия: его доступ — client_members (пользователь ↔ клиент предприятия).
 * Внутренние маршруты /api/t/* клиенту закрыты (там нужен memberships), внешний API — /api/portal/:memberId/*.
 */
import type { Q } from './db.ts';
import { AppError, bad, newToken, sha256 } from './lib.ts';
import { config } from './config.ts';
import { queueMail, notify } from './services.ts';
import type { Permission } from './rbac.ts';

export const PORTAL_PERMISSIONS = {
  'portal.cargo': 'Грузы, вагоны и брони',
  'portal.requests': 'Подача заявок',
  'portal.documents': 'Документы',
  'portal.finance': 'Начисления, счета, сверки',
  'portal.team': 'Команда клиента: приглашения и права',
} as const;
export type PortalPerm = keyof typeof PORTAL_PERMISSIONS;
export const ALL_PORTAL_PERMS = Object.keys(PORTAL_PERMISSIONS) as PortalPerm[];

/** PORTAL-07. Шаблоны: руководитель, логист, бухгалтер клиента. Набор прав можно изменить вручную. */
export const PORTAL_ROLE_TEMPLATES: { key: string; name: string; perms: PortalPerm[] }[] = [
  { key: 'owner', name: 'Руководитель', perms: [...ALL_PORTAL_PERMS] },
  { key: 'logist', name: 'Логист', perms: ['portal.cargo', 'portal.requests', 'portal.documents'] },
  { key: 'accountant', name: 'Бухгалтер', perms: ['portal.finance', 'portal.documents'] },
];

export const PORTAL_INVITE_TTL_DAYS = 7;

export interface PortalCtx {
  memberId: string;
  userId: string;
  tenantId: string;
  tenantName: string;
  clientId: string;
  clientName: string;
  perms: Set<PortalPerm>;
}

export function cleanPerms(perms: string[]): PortalPerm[] {
  const out = [...new Set(perms)].filter((p): p is PortalPerm => (ALL_PORTAL_PERMS as string[]).includes(p));
  if (!out.length) throw bad('PERMS_REQUIRED', 'Выберите хотя бы один раздел кабинета');
  return out;
}

export async function loadPortalCtx(q: Q, userId: string, memberId: string): Promise<PortalCtx | null> {
  if (!/^[0-9a-f-]{36}$/i.test(memberId)) return null;
  const m = await q.one<any>(
    `SELECT cm.id, cm.tenant_id, cm.client_id, cm.perms, t.name AS tenant_name, t.status AS tenant_status, cl.legal_name, cl.is_active
       FROM client_members cm JOIN tenants t ON t.id=cm.tenant_id JOIN clients cl ON cl.id=cm.client_id
      WHERE cm.id=$1 AND cm.user_id=$2 AND cm.status='ACTIVE'`, [memberId, userId]);
  if (!m) return null;
  if (m.tenant_status !== 'ACTIVE') throw new AppError(403, 'TENANT_SUSPENDED', 'Кабинет временно недоступен: предприятие приостановлено.');
  if (!m.is_active) throw new AppError(403, 'CLIENT_INACTIVE', 'Доступ к кабинету закрыт предприятием.');
  return {
    memberId: m.id, userId, tenantId: m.tenant_id, tenantName: m.tenant_name, clientId: m.client_id, clientName: m.legal_name,
    perms: new Set(cleanPermsSafe(m.perms)),
  };
}
const cleanPermsSafe = (p: string[]) => p.filter((x): x is PortalPerm => (ALL_PORTAL_PERMS as string[]).includes(x));

export function requirePortal(ctx: PortalCtx, perm: PortalPerm) {
  if (!ctx.perms.has(perm)) throw new AppError(403, 'FORBIDDEN', 'Этот раздел вам не открыт. Обратитесь к руководителю вашей компании.');
}

/** Доступы пользователя в кабинеты клиентов (для /me). */
export async function portalsOf(q: Q, userId: string) {
  return q.query<any>(
    `SELECT cm.id, cm.perms, cm.last_used_at, t.id AS tenant_id, t.name AS tenant_name, cl.legal_name AS client_name
       FROM client_members cm JOIN tenants t ON t.id=cm.tenant_id JOIN clients cl ON cl.id=cm.client_id
      WHERE cm.user_id=$1 AND cm.status='ACTIVE' AND t.status='ACTIVE' AND cl.is_active
      ORDER BY cm.last_used_at DESC NULLS LAST, t.name, cl.legal_name`, [userId]);
}

export async function createClientInvitation(
  q: Q,
  inv: { tenantId: string; clientId: string; email: string; name?: string | null; perms: string[]; invitedBy: string; from: 'STAFF' | 'CLIENT' },
) {
  const email = inv.email.trim().toLowerCase();
  const perms = cleanPerms(inv.perms);
  const already = await q.one(
    `SELECT 1 FROM client_members cm JOIN users u ON u.id=cm.user_id WHERE cm.client_id=$1 AND lower(u.email)=$2 AND cm.status='ACTIVE'`, [inv.clientId, email]);
  if (already) throw new AppError(409, 'ALREADY_MEMBER', 'У этого человека уже есть доступ в кабинет этого клиента');
  // Одна действующая ссылка на email: прежние незакрытые приглашения отзываются
  await q.query(`UPDATE client_invitations SET revoked_at=now() WHERE client_id=$1 AND lower(email)=$2 AND accepted_at IS NULL AND revoked_at IS NULL`, [inv.clientId, email]);
  const token = newToken();
  const row = await q.one<{ id: string }>(
    `INSERT INTO client_invitations (tenant_id, client_id, email, name, perms, token_hash, expires_at, invited_by, invited_from)
     VALUES ($1,$2,$3,$4,$5,$6, now() + interval '${PORTAL_INVITE_TTL_DAYS} days', $7, $8) RETURNING id`,
    [inv.tenantId, inv.clientId, email, inv.name ?? null, perms, sha256(token), inv.invitedBy, inv.from]);
  const names = await q.one<any>('SELECT t.name AS tenant, cl.legal_name AS client FROM tenants t JOIN clients cl ON cl.tenant_id=t.id WHERE t.id=$1 AND cl.id=$2', [inv.tenantId, inv.clientId]);
  await queueMail(q, email, `Доступ в кабинет клиента «${names.tenant}»`,
    `Вас пригласили в кабинет клиента «${names.client}» у предприятия «${names.tenant}». Там видны ваши грузы, вагоны, брони, счета и документы. Ссылка действует ${PORTAL_INVITE_TTL_DAYS} дней и работает один раз.`,
    `${config.appUrl}/portal/invite/${token}`);
  return { id: row!.id, token };
}

/** Сотрудники предприятия с любым из прав — для уведомлений о заявках клиентов. */
export async function staffWithPerm(q: Q, tenantId: string, perms: Permission[]) {
  return (await q.query<{ user_id: string }>(
    `SELECT DISTINCT m.user_id FROM memberships m JOIN membership_roles mr ON mr.membership_id=m.id JOIN role_permissions rp ON rp.role_id=mr.role_id
      WHERE m.tenant_id=$1 AND m.status='ACTIVE' AND rp.permission = ANY($2::text[])`, [tenantId, perms])).map((r) => r.user_id);
}

/** Уведомление участникам кабинета клиента с нужным правом. kind начинается с PORTAL — во внутренний колокольчик не попадает. */
export async function notifyClient(q: Q, n: { tenantId: string; clientId: string; perm: PortalPerm; title: string; body?: string; link: string; dedupeKey: string; onlyUser?: string }) {
  const users = await q.query<{ user_id: string; id: string }>(
    `SELECT user_id, id FROM client_members WHERE tenant_id=$1 AND client_id=$2 AND status='ACTIVE' AND $3 = ANY(perms) AND ($4::uuid IS NULL OR user_id=$4)`,
    [n.tenantId, n.clientId, n.perm, n.onlyUser ?? null]);
  for (const u of users) {
    await notify(q, { tenantId: n.tenantId, userId: u.user_id, kind: 'PORTAL', title: n.title, body: n.body, link: `/portal/${u.id}${n.link}`, dedupeKey: `${n.dedupeKey}:${u.user_id}` });
  }
}

export const REQUEST_KIND_LABEL: Record<string, string> = {
  BOOKING: 'Бронь места', RAIL_SUPPLY: 'Подача вагонов', RAIL_REMOVAL: 'Уборка вагонов', SERVICE: 'Услуга', EXTENSION: 'Продление', PAYMENT_PROOF: 'Подтверждение оплаты',
};
/** Кто из сотрудников рассматривает заявку данного вида (любое из прав). */
export const REQUEST_KIND_PERMS: Record<string, Permission[]> = {
  BOOKING: ['booking.create', 'client.manage'],
  RAIL_SUPPLY: ['rail.reconcile', 'rail.confirm_event', 'client.manage'],
  RAIL_REMOVAL: ['rail.reconcile', 'rail.confirm_event', 'client.manage'],
  SERVICE: ['client.manage'],
  EXTENSION: ['booking.confirm', 'client.manage'],
  PAYMENT_PROOF: ['payment.confirm', 'invoice.record', 'client.manage'],
};

// ── Статусы для клиента: понятные формулировки без внутренних деталей ──
export function cargoStage(k: any): { code: string; label: string; tone: 'ok' | 'warn' | 'info' | 'dark' } {
  if (k.placement === 'ISSUED') return { code: 'ISSUED', label: 'Выдан', tone: 'dark' };
  if (k.placement === 'PARTIALLY_ISSUED') return { code: 'PARTIALLY_ISSUED', label: 'Выдан частично', tone: 'info' };
  if (k.placement === 'ONWARD_TRANSIT') return { code: 'ONWARD_TRANSIT', label: 'Следует транзитом дальше', tone: 'info' };
  if (k.keden_release_mark_at) return { code: 'RELEASED', label: 'Выпуск отмечен — готовится выдача', tone: 'ok' };
  if (k.clearance_status === 'WAITING_DOCUMENTS' || (k.missing_documents ?? []).length) return { code: 'WAITING_DOCUMENTS', label: 'Нужны документы', tone: 'warn' };
  if (k.placement === 'STORED') return { code: 'STORED', label: 'На хранении, идёт оформление', tone: 'info' };
  if (k.placement === 'EXPECTED') return { code: 'EXPECTED', label: 'Ожидается', tone: 'info' };
  return { code: 'ARRIVED', label: 'Прибыл, идёт приём', tone: 'info' };
}
export const CLEARANCE_LABEL: Record<string, string> = {
  DRAFT: 'Не начато', WAITING_DOCUMENTS: 'Ждём документы', DOCUMENTS_CHECKED: 'Документы проверены', KEDEN_RECORDED: 'Декларация зарегистрирована',
};
export const TRANSIT_LABEL: Record<string, string> = { UNKNOWN: 'Нет сведений', OPEN: 'Транзит открыт', CLOSED_CONFIRMED: 'Транзит закрыт' };
export const VISIT_LABEL: Record<string, string> = { EXPECTED: 'Ожидается', ON_SITE: 'На путях', REMOVED: 'Убран', CANCELLED: 'Отменён' };
export const BOOKING_LABEL: Record<string, string> = {
  REQUESTED: 'Запрошена', HOLD: 'Предварительный резерв', CONFIRMED: 'Подтверждена', IN_USE: 'Используется', COMPLETED: 'Завершена', CANCELLED: 'Отменена', EXPIRED: 'Резерв истёк',
};
export const REC_LABEL: Record<string, string> = {
  SENT_FOR_REVIEW: 'Ждёт вашего ответа', AGREED: 'Согласована', DISPUTED: 'Есть замечания', HANDED_TO_ACCOUNTING: 'Передана в бухгалтерию', CLOSED: 'Закрыта',
};
export const REQUEST_STATUS_LABEL: Record<string, string> = { NEW: 'Отправлена', IN_REVIEW: 'На рассмотрении', ACCEPTED: 'Принята', REJECTED: 'Отклонена', CANCELLED: 'Отменена вами' };
