import { Hono } from 'hono';
import { z } from 'zod';
import type { Env, C } from '../app.ts';
import { bad, notFound } from '../lib.ts';
import { tenantToday } from './rail.ts';
import type { Permission } from '../rbac.ts';

/**
 * Онбординг и «Мои задачи на сегодня». Всё считается из фактов системы: задача закрывается сама,
 * когда сделано действие (перепись применена, машина зарегистрирована, сверка отправлена).
 * Ручная отметка — только там, где факта в системе нет (например, «просмотрел утренний отчёт»).
 */
export const guideRoutes = new Hono<Env>();

const ctxOf = (c: C) => c.get('ctx');
const scopeOf = (c: C) => `tenant:${ctxOf(c).tenant.id}`;
const has = (c: C, ...p: Permission[]) => p.some((x) => ctxOf(c).perms.has(x));

interface Task { key: string; area: 'RAIL' | 'SVH' | 'PLACES' | 'FINANCE' | 'CLIENTS' | 'CONTROL'; title: string; why: string; count: number | null; done: boolean; manual?: boolean; link: string; cta: string; urgent?: boolean }
interface Step { key: string; title: string; why: string; done: boolean; link: string; cta: string; walkthrough?: string }

async function modulesOf(c: C): Promise<string[]> {
  const rows = await c.get('db').query<{ modules: string[] }>('SELECT modules FROM sites WHERE tenant_id=$1 AND is_active AND id = ANY($2::uuid[])', [ctxOf(c).tenant.id, ctxOf(c).siteIds]);
  return [...new Set(rows.flatMap((r) => r.modules))];
}
const n = async (c: C, sql: string, params: unknown[]) => Number((await c.get('db').one<{ n: number }>(sql, params))?.n ?? 0);

/** Рутинные задачи дня по регламенту (ТЗ §16: 1.1–2.3 СВХ, 3.2–3.4 тупик и отчёты). */
async function todayTasks(c: C, today: string, mods: string[]): Promise<Task[]> {
  const ctx = ctxOf(c);
  const T = ctx.tenant.id, S = ctx.siteIds;
  const tasks: Task[] = [];
  const marks = new Set((await c.get('db').query<{ key: string }>('SELECT key FROM guide_marks WHERE user_id=$1 AND tenant_id=$2 AND on_date=$3::date', [ctx.userId, T, today])).map((r) => r.key));

  if (mods.includes('RAIL') && has(c, 'rail.reconcile', 'rail.confirm_event')) {
    const railSites = await n(c, `SELECT count(*)::int AS n FROM sites WHERE tenant_id=$1 AND id = ANY($2::uuid[]) AND is_active AND 'RAIL' = ANY(modules)`, [T, S]);
    const censused = await n(c, `SELECT count(DISTINCT site_id)::int AS n FROM track_snapshots WHERE tenant_id=$1 AND site_id = ANY($2::uuid[]) AND status='APPLIED' AND snapshot_on=$3::date`, [T, S, today]);
    tasks.push({ key: 'rail.census', area: 'RAIL', title: 'Утренняя перепись путей', why: 'Положение вагонов и сутки простоя считаются только по применённой переписи', count: railSites - censused, done: railSites > 0 && censused >= railSites, link: '/rail/reconciliation?new=1', cta: 'Начать перепись', urgent: censused < railSites });
    const req = await n(c, `SELECT count(*)::int AS n FROM rail_requests WHERE tenant_id=$1 AND site_id = ANY($2::uuid[]) AND status IN ('RECEIVED','CHECKING')`, [T, S]);
    tasks.push({ key: 'rail.requests', area: 'RAIL', title: 'Согласовать заявки на подачу и уборку', why: 'Согласование — по фактическому подтверждению станции', count: req, done: req === 0, link: '/rail/requests', cta: 'Открыть заявки' });
    const disc = await n(c, `SELECT count(*)::int AS n FROM rail_discrepancies WHERE tenant_id=$1 AND site_id = ANY($2::uuid[]) AND status='OPEN'`, [T, S]);
    tasks.push({ key: 'rail.discrepancies', area: 'RAIL', title: 'Разобрать расхождения переписи', why: 'Пока расхождение открыто, положение вагона спорное', count: disc, done: disc === 0, link: '/rail', cta: 'К расхождениям', urgent: disc > 0 });
    const over = await n(c, `SELECT count(*)::int AS n FROM wagon_visits v JOIN rail_agreements a ON a.id=v.agreement_id
      WHERE v.tenant_id=$1 AND v.site_id = ANY($2::uuid[]) AND v.status='ON_SITE' AND a.stay_limit_days IS NOT NULL AND ($3::date - v.supplied_on + 1) > a.stay_limit_days`, [T, S, today]);
    tasks.push({ key: 'rail.overstay', area: 'RAIL', title: 'Вагоны сверх лимита стоянки — сообщить клиенту', why: 'Сверх лимита по соглашению начисляется простой', count: over, done: over === 0, link: '/rail/wagons', cta: 'Открыть вагоны' });
  }

  if (mods.includes('SVH') && has(c, 'svh.receive')) {
    const reg = await n(c, `SELECT count(*)::int AS n FROM svh_arrivals WHERE tenant_id=$1 AND site_id = ANY($2::uuid[]) AND zone_entered_at IS NOT NULL AND registration_confirmed_at IS NULL AND placement='IN_CUSTOMS_ZONE'`, [T, S]);
    const late = await n(c, `SELECT count(*)::int AS n FROM svh_arrivals WHERE tenant_id=$1 AND site_id = ANY($2::uuid[]) AND zone_entered_at < now() - interval '2 hours' AND registration_confirmed_at IS NULL AND placement='IN_CUSTOMS_ZONE'`, [T, S]);
    tasks.push({ key: 'svh.register', area: 'SVH', title: 'Зарегистрировать машины в зоне — срок 2 часа', why: `Регламент 1.1: регистрация в течение 2 часов после въезда в зону${late ? `. Просрочено: ${late}` : ''}`, count: reg, done: reg === 0, link: '/svh', cta: 'Открыть прибытия', urgent: late > 0 });
    const notif = await n(c, `SELECT count(*)::int AS n FROM svh_consignments WHERE tenant_id=$1 AND site_id = ANY($2::uuid[]) AND client_notified_at IS NULL AND placement NOT IN ('ISSUED','ONWARD_TRANSIT')`, [T, S]);
    tasks.push({ key: 'svh.notify', area: 'SVH', title: 'Уведомить клиентов о прибытии груза', why: 'Регламент 1.1: клиент узнаёт о прибытии от СВХ', count: notif, done: notif === 0, link: '/svh?tab=consignments', cta: 'Открыть партии' });
    const docs = await n(c, `SELECT count(*)::int AS n FROM svh_consignments WHERE tenant_id=$1 AND site_id = ANY($2::uuid[]) AND placement NOT IN ('ISSUED','ONWARD_TRANSIT') AND (clearance_status='WAITING_DOCUMENTS' OR cardinality(missing_documents) > 0)`, [T, S]);
    tasks.push({ key: 'svh.docs', area: 'SVH', title: 'Запросить недостающие документы', why: 'Регламент 1.2: без полного пакета оформление стоит', count: docs, done: docs === 0, link: '/svh?tab=consignments', cta: 'Открыть партии' });
  }
  if (mods.includes('SVH') && has(c, 'svh.customs.verify', 'svh.issue', 'svh.release.verify')) {
    const inc = await n(c, `SELECT count(*)::int AS n FROM svh_incidents WHERE tenant_id=$1 AND site_id = ANY($2::uuid[]) AND status IN ('OPEN','IN_REVIEW')`, [T, S]);
    tasks.push({ key: 'svh.incidents', area: 'SVH', title: 'Разобрать инциденты', why: 'Блокирующий инцидент не даёт выдать груз', count: inc, done: inc === 0, link: '/svh', cta: 'Открыть СВХ', urgent: inc > 0 });
    const ready = await n(c, `SELECT count(*)::int AS n FROM svh_consignments WHERE tenant_id=$1 AND site_id = ANY($2::uuid[]) AND keden_release_mark_at IS NOT NULL AND placement IN ('STORED','PARTIALLY_ISSUED')`, [T, S]);
    tasks.push({ key: 'svh.issue', area: 'SVH', title: 'Выдать партии с отмеченным выпуском', why: 'Регламент 2.1–2.3: проверка выпуска, финансов и получателя — чек-лист в карточке партии', count: ready, done: ready === 0, link: '/svh?tab=consignments', cta: 'К выдаче' });
  }
  if ((mods.includes('PLACES') || mods.includes('RAIL')) && has(c, 'booking.confirm')) {
    const b = await n(c, `SELECT count(*)::int AS n FROM bookings WHERE tenant_id=$1 AND site_id = ANY($2::uuid[]) AND (status='REQUESTED' OR (status='HOLD' AND hold_until < now()))`, [T, S]);
    tasks.push({ key: 'book.decide', area: 'PLACES', title: 'Решить по запросам броней', why: 'Запрос не занимает место — клиент ждёт ответа', count: b, done: b === 0, link: '/bookings', cta: 'Открыть брони' });
  }
  if (has(c, 'client.manage', 'booking.create', 'rail.reconcile', 'payment.confirm')) {
    const pr = await n(c, `SELECT count(*)::int AS n FROM portal_requests WHERE tenant_id=$1 AND status IN ('NEW','IN_REVIEW') AND (site_id IS NULL OR site_id = ANY($2::uuid[]))`, [T, S]);
    if (pr || has(c, 'client.manage')) tasks.push({ key: 'portal.requests', area: 'CLIENTS', title: 'Ответить на заявки клиентов', why: 'Клиент видит статус заявки в своём кабинете', count: pr, done: pr === 0, link: '/client-requests', cta: 'Открыть заявки' });
  }
  if (has(c, 'charge.approve')) {
    const p = await n(c, `SELECT count(*)::int AS n FROM fin_charges WHERE tenant_id=$1 AND status='PENDING_APPROVAL'`, [T]);
    tasks.push({ key: 'fin.approve', area: 'FINANCE', title: 'Утвердить начисления', why: 'Регламент 3.3: в сверку попадают только утверждённые суммы', count: p, done: p === 0, link: '/finance?tab=charges', cta: 'К начислениям' });
    const d = await n(c, `SELECT count(*)::int AS n FROM fin_reconciliations WHERE tenant_id=$1 AND status IN ('DRAFT','DISPUTED')`, [T]);
    tasks.push({ key: 'fin.recs', area: 'FINANCE', title: 'Отправить сверки клиентам', why: 'Регламент 3.3: сверка 15-го и в конце месяца, разовым клиентам — после убытия', count: d, done: d === 0, link: '/finance?tab=reconciliations', cta: 'К сверкам' });
  }
  if (has(c, 'payment.confirm')) {
    const p = await n(c, `SELECT count(*)::int AS n FROM fin_payments WHERE tenant_id=$1 AND status='PENDING'`, [T]);
    tasks.push({ key: 'fin.payments', area: 'FINANCE', title: 'Подтвердить поступившие оплаты', why: 'Регламент 2.2: выдача — после подтверждённой оплаты или по постоплате', count: p, done: p === 0, link: '/finance?tab=payments', cta: 'К оплатам' });
  }
  if (has(c, 'report.read') && (ctx.isOwner || ctx.roles.some((r) => r.key === 'manager'))) {
    tasks.push({ key: 'rep.morning', area: 'CONTROL', title: 'Просмотреть утренний отчёт', why: 'Регламент 3.4: ежедневный отчёт руководителю', count: null, done: marks.has('rep.morning'), manual: true, link: '/reports?key=morning', cta: 'Открыть отчёт' });
    const crit = await n(c, `SELECT count(*)::int AS n FROM problems WHERE tenant_id=$1 AND status='OPEN' AND severity='CRITICAL' AND assignee_id IS NULL`, [T]);
    tasks.push({ key: 'rep.problems', area: 'CONTROL', title: 'Назначить ответственных по критичным проблемам', why: 'У каждой критичной проблемы должен быть ответственный и срок', count: crit, done: crit === 0, link: '/problems', cta: 'Открыть очередь', urgent: crit > 0 });
  }
  return tasks;
}

/** «Первые шаги» по роли: отмечаются сами по фактам, сделанным этим человеком (или предприятием — для настройки). */
async function firstSteps(c: C, mods: string[], tourDone: boolean): Promise<Step[]> {
  const ctx = ctxOf(c);
  const T = ctx.tenant.id, U = ctx.userId;
  const steps: Step[] = [{ key: 'tour', title: 'Познакомиться с кабинетом', why: '2 минуты: где меню, поиск, уведомления и кнопка «Новое»', done: tourDone, link: '?tour=1', cta: 'Начать знакомство' }];
  if (has(c, 'tenant.manage')) {
    steps.push({ key: 'setup', title: 'Проверить объект, пути, зоны и места', why: 'От этого зависят перепись, ёмкость и брони', done: !!ctx.tenant.onboarding_completed_at, link: '/settings/sites', cta: 'Открыть объекты' });
    if (!ctx.tenant.is_training) steps.push({ key: 'team', title: 'Пригласить команду', why: 'Каждый сотрудник видит только свою работу', done: (await n(c, `SELECT count(*)::int AS n FROM memberships WHERE tenant_id=$1 AND status='ACTIVE'`, [T])) > 1 || (await n(c, `SELECT count(*)::int AS n FROM invitations WHERE tenant_id=$1 AND revoked_at IS NULL`, [T])) > 0, link: '/settings/team?invite=1', cta: 'Пригласить' });
    const base = (mods.includes('RAIL') ? (await n(c, 'SELECT count(*)::int AS n FROM wagon_visits WHERE tenant_id=$1', [T])) > 0 : true)
      && (mods.includes('SVH') ? (await n(c, 'SELECT count(*)::int AS n FROM svh_consignments WHERE tenant_id=$1', [T])) > 0 : true)
      && (await n(c, 'SELECT count(*)::int AS n FROM clients WHERE tenant_id=$1', [T])) > 0;
    steps.push({ key: 'base', title: 'Внести рабочую базу: клиенты, вагоны на путях, грузы на складе', why: 'С этих остатков начинается учёт и сверка с текущими журналами', done: base, link: '/clients', cta: 'Открыть клиентов' });
  }
  if (mods.includes('RAIL') && has(c, 'rail.reconcile')) {
    steps.push({ key: 'first_census', title: 'Провести первую перепись путей', why: 'Главная ежедневная операция диспетчера', done: (await n(c, `SELECT count(*)::int AS n FROM track_snapshots WHERE tenant_id=$1 AND applied_by=$2`, [T, U])) > 0, link: '/rail/reconciliation?new=1', cta: 'Пройти вместе', walkthrough: 'rail_census' });
  }
  if (mods.includes('SVH') && has(c, 'svh.receive')) {
    steps.push({ key: 'first_arrival', title: 'Принять первую машину', why: 'Прибытие → въезд в зону → регистрация за 2 часа', done: (await n(c, `SELECT count(*)::int AS n FROM svh_arrivals WHERE tenant_id=$1 AND registration_confirmed_by=$2`, [T, U])) > 0, link: '/svh/arrivals/new', cta: 'Пройти вместе', walkthrough: 'svh_arrival' });
  }
  if (mods.includes('SVH') && has(c, 'svh.customs.verify')) {
    steps.push({ key: 'first_confirmation', title: 'Записать первое решение инспектора', why: 'Без подтверждения нельзя выгружать и выдавать', done: (await n(c, `SELECT count(*)::int AS n FROM svh_customs_confirmations WHERE tenant_id=$1 AND recorded_by=$2`, [T, U])) > 0, link: '/svh?tab=consignments', cta: 'Открыть партии' });
  }
  if ((mods.includes('PLACES') || mods.includes('RAIL')) && has(c, 'booking.create')) {
    steps.push({ key: 'first_booking', title: 'Создать первую бронь', why: 'Пересечения и ёмкость система проверит сама', done: (await n(c, `SELECT count(*)::int AS n FROM bookings WHERE tenant_id=$1 AND created_by=$2`, [T, U])) > 0, link: '/bookings?new=1', cta: 'Создать бронь' });
  }
  if (has(c, 'client.manage')) {
    steps.push({ key: 'portal_invite', title: 'Открыть клиенту личный кабинет', why: 'Клиент сам видит свои грузы и счета — меньше звонков', done: (await n(c, `SELECT count(*)::int AS n FROM client_invitations WHERE tenant_id=$1`, [T])) > 0, link: '/clients', cta: 'Пройти вместе', walkthrough: 'client_portal' });
  }
  if (has(c, 'charge.approve')) {
    steps.push({ key: 'first_reconciliation', title: 'Сделать первую сверку с клиентом', why: 'Утвердить начисления → сверка → отправить клиенту', done: (await n(c, `SELECT count(*)::int AS n FROM fin_reconciliations WHERE tenant_id=$1 AND created_by=$2`, [T, U])) > 0, link: '/finance?tab=reconciliations', cta: 'Пройти вместе', walkthrough: 'fin_reconciliation' });
  }
  if (has(c, 'payment.confirm')) {
    steps.push({ key: 'first_payment', title: 'Подтвердить первую оплату', why: 'Подтверждённая оплата открывает выдачу груза', done: (await n(c, `SELECT count(*)::int AS n FROM fin_payments WHERE tenant_id=$1 AND confirmed_by=$2`, [T, U])) > 0, link: '/finance?tab=payments', cta: 'К оплатам' });
  }
  if (has(c, 'report.read') && !has(c, 'rail.reconcile', 'svh.receive', 'charge.approve')) {
    steps.push({ key: 'first_report', title: 'Открыть утренний отчёт', why: 'Показатели дня с переходом к данным; на телефоне тоже', done: (await n(c, `SELECT count(*)::int AS n FROM guide_marks WHERE tenant_id=$1 AND user_id=$2 AND key='rep.morning'`, [T, U])) > 0, link: '/reports?key=morning', cta: 'Открыть отчёт' });
  }
  return steps;
}

guideRoutes.get('/guide', async (c) => {
  const ctx = ctxOf(c);
  const db = c.get('db');
  const today = await tenantToday(db, ctx.tenant.id);
  const mods = await modulesOf(c);
  const g = await db.one<any>('SELECT tour_done_at, first_steps_hidden_at, walkthroughs_done FROM user_guide WHERE user_id=$1 AND scope=$2', [ctx.userId, scopeOf(c)]);
  const t = await db.one<any>('SELECT is_training FROM tenants WHERE id=$1', [ctx.tenant.id]);
  const tasks = ctx.support ? [] : await todayTasks(c, today, mods);
  const steps = ctx.support ? [] : await firstSteps(c, mods, !!g?.tour_done_at);
  return c.json({
    today, tasks, firstSteps: steps, firstStepsHidden: !!g?.first_steps_hidden_at || steps.every((s) => s.done),
    tourDone: !!g?.tour_done_at, walkthroughsDone: g?.walkthroughs_done ?? [], isTraining: !!t?.is_training,
  });
});

async function upsert(c: C, set: string, params: unknown[] = []) {
  await c.get('db').query(
    `INSERT INTO user_guide (user_id, scope) VALUES ($1,$2) ON CONFLICT (user_id, scope) DO NOTHING`, [ctxOf(c).userId, scopeOf(c)]);
  await c.get('db').query(`UPDATE user_guide SET ${set}, updated_at=now() WHERE user_id=$1 AND scope=$2`, [ctxOf(c).userId, scopeOf(c), ...params]);
}

guideRoutes.post('/guide/:cmd{tour-done|tour-reset|hide-first-steps|show-first-steps}', async (c) => {
  const cmd = c.req.param('cmd');
  const set = { 'tour-done': 'tour_done_at=now()', 'tour-reset': 'tour_done_at=NULL', 'hide-first-steps': 'first_steps_hidden_at=now()', 'show-first-steps': 'first_steps_hidden_at=NULL' }[cmd]!;
  await upsert(c, set);
  return c.json({ ok: true });
});

guideRoutes.post('/guide/mark', async (c) => {
  const ctx = ctxOf(c);
  const { key, done } = z.object({ key: z.enum(['rep.morning']), done: z.boolean().default(true) }).parse(await c.req.json());
  const today = await tenantToday(c.get('db'), ctx.tenant.id);
  if (done) await c.get('db').query('INSERT INTO guide_marks (user_id, tenant_id, key, on_date) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [ctx.userId, ctx.tenant.id, key, today]);
  else await c.get('db').query('DELETE FROM guide_marks WHERE user_id=$1 AND tenant_id=$2 AND key=$3 AND on_date=$4', [ctx.userId, ctx.tenant.id, key, today]);
  return c.json({ ok: true });
});

/**
 * «Пройти вместе»: прогресс шагов по фактам этого сотрудника, сделанным после начала прохождения.
 * Интерфейс опрашивает этот адрес и подсвечивает следующий шаг; кнопки «отметить вручную» нет — шаг закрывает факт.
 */
const FLOWS: Record<string, { perm: Permission[]; steps: (c: C, since: string) => Promise<{ done: Record<string, boolean>; ref?: string | null }> }> = {
  svh_arrival: {
    perm: ['svh.receive'],
    steps: async (c, since) => {
      const a = await c.get('db').one<any>(`SELECT id, zone_entered_at, registration_confirmed_at FROM svh_arrivals WHERE tenant_id=$1 AND created_by=$2 AND created_at >= $3 ORDER BY created_at DESC LIMIT 1`, [ctxOf(c).tenant.id, ctxOf(c).userId, since]);
      return { ref: a?.id ?? null, done: { open: true, created: !!a, zone: !!a?.zone_entered_at, registered: !!a?.registration_confirmed_at } };
    },
  },
  rail_census: {
    perm: ['rail.reconcile'],
    steps: async (c, since) => {
      const s = await c.get('db').one<any>(`SELECT id, status FROM track_snapshots WHERE tenant_id=$1 AND (created_by=$2 OR applied_by=$2) AND updated_at >= $3 ORDER BY updated_at DESC LIMIT 1`, [ctxOf(c).tenant.id, ctxOf(c).userId, since]);
      const checked = s ? !!(await c.get('db').one(`SELECT 1 FROM track_observations WHERE snapshot_id=$1 AND checked`, [s.id])) : false;
      return { ref: s?.id ?? null, done: { open: true, created: !!s, checked, applied: s?.status === 'APPLIED' } };
    },
  },
  fin_reconciliation: {
    perm: ['charge.approve', 'invoice.record'],
    steps: async (c, since) => {
      const r = await c.get('db').one<any>(`SELECT id, status FROM fin_reconciliations WHERE tenant_id=$1 AND created_by=$2 AND created_at >= $3 ORDER BY created_at DESC LIMIT 1`, [ctxOf(c).tenant.id, ctxOf(c).userId, since]);
      return { ref: r?.id ?? null, done: { open: true, created: !!r, sent: !!r && r.status !== 'DRAFT' } };
    },
  },
  client_portal: {
    perm: ['client.manage'],
    steps: async (c, since) => {
      const i = await c.get('db').one<any>(`SELECT client_id FROM client_invitations WHERE tenant_id=$1 AND invited_by=$2 AND created_at >= $3 ORDER BY created_at DESC LIMIT 1`, [ctxOf(c).tenant.id, ctxOf(c).userId, since]);
      return { ref: i?.client_id ?? null, done: { open: true, invited: !!i } };
    },
  },
};

guideRoutes.get('/guide/walkthrough/:key', async (c) => {
  const f = FLOWS[c.req.param('key')];
  if (!f) throw notFound();
  if (!has(c, ...f.perm)) throw bad('FORBIDDEN_FLOW', 'Этот сценарий не для вашей роли');
  const since = z.string().datetime({ offset: true }).parse(c.req.query('since'));
  return c.json(await f.steps(c, since));
});

guideRoutes.post('/guide/walkthrough/:key/done', async (c) => {
  const key = c.req.param('key');
  if (!FLOWS[key]) throw notFound();
  await upsert(c, `walkthroughs_done = (SELECT array_agg(DISTINCT x) FROM unnest(array_append(walkthroughs_done, $3::text)) x)`, [key]);
  return c.json({ ok: true });
});
