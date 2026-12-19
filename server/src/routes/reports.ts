import { Hono } from 'hono';
import { z } from 'zod';
import ExcelJS from 'exceljs';
import type { Env, C } from '../app.ts';
import type { Q } from '../db.ts';
import { bad, forbidden, notFound } from '../lib.ts';
import { audit, notify, requirePerm, type MemberCtx } from '../services.ts';
import { REPORTS, buildReport, type ReportData } from '../reports.ts';
import { syncProblems, KIND_LABEL, KIND_PERM } from '../problems.ts';
import { tenantToday } from './rail.ts';
import { debtRows } from './finance.ts';

/** Этап E: отчёты (REPORT-01), очередь проблем (DASH-02), рабочий стол (DASH-01). */
export const reportRoutes = new Hono<Env>();
const ctxOf = (c: C) => c.get('ctx') as MemberCtx;
const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const T = (c: C) => ctxOf(c).tenant.id;

function visibleReports(ctx: MemberCtx, modules: string[]) {
  return REPORTS.filter((r) => r.perm.some((p) => ctx.perms.has(p)) && (!r.module || modules.includes(r.module)));
}
async function modulesOf(q: Q, ctx: MemberCtx) {
  const s = await q.query<{ modules: string[] }>('SELECT modules FROM sites WHERE tenant_id=$1 AND id = ANY($2::uuid[]) AND is_active', [ctx.tenant.id, ctx.siteIds]);
  return [...new Set(s.flatMap((x) => x.modules))];
}
function defOr404(c: C, key: string) {
  const def = REPORTS.find((r) => r.key === key);
  if (!def) throw notFound('Отчёт не найден');
  if (!def.perm.some((p) => ctxOf(c).perms.has(p))) throw forbidden('Нет права на этот отчёт');
  return def;
}
const paramsOf = (c: C) => {
  const p = z.object({ on: date.optional(), from: date.optional(), to: date.optional(), siteId: uuid.optional() }).parse(c.req.query());
  if (p.from && p.to && p.to < p.from) throw bad('VALIDATION', 'Конец периода раньше начала');
  return p;
};

/** Сохранить версию отчёта. Версия — по ключу и параметрам; плановая версия с dedupe не дублируется при повторе задачи. */
export async function saveRun(q: Q, tenantId: string, key: string, params: Record<string, string>, data: ReportData, trigger: 'MANUAL' | 'SCHEDULED', userId: string | null, dedupe?: string) {
  await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`report:${tenantId}:${key}`]);
  if (dedupe && (await q.one('SELECT 1 FROM report_runs WHERE tenant_id=$1 AND dedupe_key=$2', [tenantId, dedupe]))) return null;
  const v = await q.one<{ v: number }>(`SELECT coalesce(max(version),0)+1 AS v FROM report_runs WHERE tenant_id=$1 AND report_key=$2 AND params=$3::jsonb`, [tenantId, key, JSON.stringify(params)]);
  const r = await q.one<{ id: string }>(
    `INSERT INTO report_runs (tenant_id, report_key, params, version, trigger, data, generated_by, dedupe_key) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [tenantId, key, JSON.stringify(params), v!.v, trigger, JSON.stringify(data), userId, dedupe ?? null]);
  return r!.id;
}

reportRoutes.get('/reports', async (c) => {
  const ctx = ctxOf(c);
  requirePerm(ctx, 'report.read', 'report.finance.read', 'audit.read');
  const db = c.get('db');
  const list = visibleReports(ctx, await modulesOf(db, ctx));
  const last = await db.query<any>(
    `SELECT DISTINCT ON (report_key) report_key, id, version, trigger, created_at, params FROM report_runs WHERE tenant_id=$1 ORDER BY report_key, created_at DESC`, [ctx.tenant.id]);
  return c.json({ items: list.map((r) => ({ ...r, lastRun: last.find((x) => x.report_key === r.key) ?? null })), canExport: ctx.perms.has('report.export') });
});

reportRoutes.get('/reports/runs/:id', async (c) => {
  const id = uuid.parse(c.req.param('id'));
  const r = await c.get('db').one<any>(`SELECT r.*, u.name AS generated_by_name FROM report_runs r LEFT JOIN users u ON u.id=r.generated_by WHERE r.tenant_id=$1 AND r.id=$2`, [T(c), id]);
  if (!r) throw notFound();
  defOr404(c, r.report_key);
  return c.json(r);
});

reportRoutes.get('/reports/:key', async (c) => {
  const def = defOr404(c, c.req.param('key'));
  const ctx = ctxOf(c);
  const r = await buildReport(c.get('db'), ctx.tenant.id, ctx.siteIds, ctx.perms, def.key, paramsOf(c));
  return c.json({ def, ...r, live: true });
});

reportRoutes.get('/reports/:key/runs', async (c) => {
  const def = defOr404(c, c.req.param('key'));
  const items = await c.get('db').query<any>(
    `SELECT r.id, r.version, r.trigger, r.params, r.cutoff_at, r.created_at, u.name AS generated_by_name FROM report_runs r LEFT JOIN users u ON u.id=r.generated_by
      WHERE r.tenant_id=$1 AND r.report_key=$2 ORDER BY r.created_at DESC LIMIT 60`, [T(c), def.key]);
  return c.json({ items });
});

reportRoutes.post('/reports/:key/runs', async (c) => {
  const def = defOr404(c, c.req.param('key'));
  const ctx = ctxOf(c);
  const p = z.object({ on: date.optional(), from: date.optional(), to: date.optional(), siteId: uuid.optional() }).parse(await c.req.json().catch(() => ({})));
  const db = c.get('db');
  const id = await db.tx(async (q) => {
    const r = await buildReport(q, ctx.tenant.id, ctx.siteIds, ctx.perms, def.key, p);
    const runId = await saveRun(q, ctx.tenant.id, def.key, r.params, r.data, 'MANUAL', ctx.userId);
    await audit(q, { tenantId: ctx.tenant.id, actor: ctx.userId, action: 'report.generated', entityType: 'report_run', entityId: runId!, changes: { key: def.key, params: r.params } });
    return runId;
  });
  return c.json({ id }, 201);
});

/** Excel-выгрузка: значения пишутся как текст/числа, формулы из пользовательских строк не исполняются (ТЗ REPORT-01). */
reportRoutes.get('/reports/:key/export.xlsx', async (c) => {
  const def = defOr404(c, c.req.param('key'));
  const ctx = ctxOf(c);
  requirePerm(ctx, 'report.export');
  const db = c.get('db');
  const runId = c.req.query('runId');
  let data: ReportData; let params: Record<string, string>; let version = '';
  if (runId) {
    const r = await db.one<any>('SELECT * FROM report_runs WHERE tenant_id=$1 AND id=$2 AND report_key=$3', [ctx.tenant.id, uuid.parse(runId), def.key]);
    if (!r) throw notFound();
    data = r.data; params = r.params; version = ` · версия ${r.version}`;
  } else {
    const q = paramsOf(c);
    ({ data, params } = await buildReport(db, ctx.tenant.id, ctx.siteIds, ctx.perms, def.key, q));
  }
  const wb = new ExcelJS.Workbook();
  wb.creator = 'ALBER';
  const safe = (v: unknown) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
  const summary = wb.addWorksheet('Сводка');
  summary.addRow([data.title]).font = { bold: true, size: 14 };
  summary.addRow([`${data.subtitle}${version}`]);
  summary.addRow([]);
  for (const s of data.summary) summary.addRow([s.label, safe(s.value)]);
  summary.addRow([]);
  for (const n of data.notes) summary.addRow([safe(n)]);
  summary.addRow([`Источники: ${data.sources.join(', ')}`]);
  summary.addRow([`Параметры: ${JSON.stringify(params)}`]);
  summary.getColumn(1).width = 42; summary.getColumn(2).width = 28;
  const used = new Set<string>();
  for (const sec of data.sections) {
    let name = sec.title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31);
    while (used.has(name)) name = `${name.slice(0, 28)} ${used.size}`;
    used.add(name);
    const ws = wb.addWorksheet(name);
    const head = ws.addRow(sec.columns.map((col) => col.label));
    head.font = { bold: true };
    for (const row of sec.rows) {
      ws.addRow(sec.columns.map((col) => {
        const v = row[col.key];
        if (v == null || v === '') return '';
        if (col.type === 'num' || col.type === 'money') return typeof v === 'number' ? v : Number.isFinite(Number(v)) ? Number(v) : safe(String(v));
        if (col.type === 'date' && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v.split('-').reverse().join('.');
        return safe(String(v));
      }));
    }
    sec.columns.forEach((col, i) => { ws.getColumn(i + 1).width = Math.min(48, Math.max(12, col.label.length + 4)); if (col.type === 'money') ws.getColumn(i + 1).numFmt = '#,##0.00'; });
    ws.views = [{ state: 'frozen', ySplit: 1 }];
  }
  const buf = await wb.xlsx.writeBuffer();
  await audit(db, { tenantId: ctx.tenant.id, actor: ctx.userId, action: 'report.exported', changes: { key: def.key, params, runId: runId ?? null } });
  const fname = encodeURIComponent(`${data.title} ${data.periodLabel}.xlsx`);
  return new Response(buf as ArrayBuffer, { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename*=UTF-8''${fname}`, 'cache-control': 'no-store' } });
});

// ═══════════ Очередь проблем ═══════════
const canSee = (ctx: MemberCtx, p: any) => ctx.perms.has(KIND_PERM[p.kind]) && (!p.site_id || ctx.siteIds.includes(p.site_id));
const canManage = (ctx: MemberCtx) => ctx.perms.has('audit.read') || ctx.perms.has('tenant.manage');

reportRoutes.get('/problems', async (c) => {
  const ctx = ctxOf(c);
  if (!['rail.observe', 'svh.read', 'finance.read'].some((p) => ctx.perms.has(p as any))) throw forbidden();
  const db = c.get('db');
  await db.tx((q) => syncProblems(q, ctx.tenant.id));
  const status = c.req.query('status') ?? 'ACTIVE';
  const rows = await db.query<any>(
    `SELECT p.*, u.name AS assignee_name, s.name AS site_name, (p.due_at < now() AND p.status IN ('OPEN','IN_PROGRESS')) AS overdue
       FROM problems p LEFT JOIN users u ON u.id=p.assignee_id LEFT JOIN sites s ON s.id=p.site_id
      WHERE p.tenant_id=$1 AND ($2='ALL' OR ($2='ACTIVE' AND p.status IN ('OPEN','IN_PROGRESS')) OR p.status=$2)
      ORDER BY CASE p.severity WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END, p.first_seen_at LIMIT 500`, [ctx.tenant.id, status]);
  const items = rows.filter((p) => canSee(ctx, p)).map((p) => ({ ...p, kind_label: KIND_LABEL[p.kind] ?? p.kind, is_mine: p.assignee_id === ctx.userId }));
  return c.json({ items, canManage: canManage(ctx) });
});

reportRoutes.get('/problems/:id', async (c) => {
  const ctx = ctxOf(c);
  const db = c.get('db');
  const p = await db.one<any>(`SELECT p.*, u.name AS assignee_name FROM problems p LEFT JOIN users u ON u.id=p.assignee_id WHERE p.tenant_id=$1 AND p.id=$2`, [ctx.tenant.id, uuid.parse(c.req.param('id'))]);
  if (!p || !canSee(ctx, p)) throw notFound();
  const events = await db.query<any>(`SELECT e.action, e.note, e.created_at, u.name AS actor FROM problem_events e LEFT JOIN users u ON u.id=e.actor_id WHERE e.problem_id=$1 ORDER BY e.created_at`, [p.id]);
  return c.json({ ...p, kind_label: KIND_LABEL[p.kind], events });
});

/** Кому можно назначить: активные сотрудники с правом на этот вид проблем и доступом к объекту. */
reportRoutes.get('/problems/:id/assignees', async (c) => {
  const ctx = ctxOf(c);
  const db = c.get('db');
  const p = await db.one<any>('SELECT kind, site_id FROM problems WHERE tenant_id=$1 AND id=$2', [ctx.tenant.id, uuid.parse(c.req.param('id'))]);
  if (!p || !canSee(ctx, p)) throw notFound();
  const items = await db.query<any>(
    `SELECT DISTINCT u.id, u.name FROM memberships m JOIN users u ON u.id=m.user_id JOIN membership_roles mr ON mr.membership_id=m.id JOIN role_permissions rp ON rp.role_id=mr.role_id
      WHERE m.tenant_id=$1 AND m.status='ACTIVE' AND u.locked_at IS NULL AND rp.permission=$2
        AND ($3::uuid IS NULL OR m.all_sites OR EXISTS (SELECT 1 FROM membership_sites ms WHERE ms.membership_id=m.id AND ms.site_id=$3::uuid)) ORDER BY u.name`, [ctx.tenant.id, KIND_PERM[p.kind], p.site_id]);
  return c.json({ items });
});

reportRoutes.post('/problems/:id/:cmd', async (c) => {
  const ctx = ctxOf(c);
  const id = uuid.parse(c.req.param('id'));
  const cmd = c.req.param('cmd');
  const body: any = await c.req.json().catch(() => ({}));
  await c.get('db').tx(async (q) => {
    const p = await q.one<any>('SELECT * FROM problems WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [ctx.tenant.id, id]);
    if (!p || !canSee(ctx, p)) throw notFound();
    const ev = (action: string, note?: string | null) => q.query('INSERT INTO problem_events (problem_id, actor_id, action, note) VALUES ($1,$2,$3,$4)', [id, ctx.userId, action, note ?? null]);
    if (!['OPEN', 'IN_PROGRESS'].includes(p.status) && cmd !== 'note') throw bad('INVALID_TRANSITION', 'Проблема уже закрыта');
    if (cmd === 'assign') {
      if (!canManage(ctx)) throw forbidden('Назначать ответственного может руководитель или владелец');
      const b = z.object({ assigneeId: uuid, dueAt: z.string().datetime({ offset: true }).nullish(), note: z.string().trim().max(500).nullish() }).parse(body);
      // Ответственный — сотрудник, который видит проблему этого вида и объекта (в рамках прав)
      const m = await q.one<any>(
        `SELECT m.id, m.all_sites, (SELECT bool_or(rp.permission=$3) FROM membership_roles mr JOIN role_permissions rp ON rp.role_id=mr.role_id WHERE mr.membership_id=m.id) AS can,
                (SELECT count(*)::int FROM membership_sites ms WHERE ms.membership_id=m.id AND ms.site_id=$4::uuid) AS site_ok
           FROM memberships m WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.status='ACTIVE'`, [ctx.tenant.id, b.assigneeId, KIND_PERM[p.kind], p.site_id]);
      if (!m || !m.can || (p.site_id && !m.all_sites && !m.site_ok)) throw bad('ASSIGNEE_NO_ACCESS', 'У сотрудника нет доступа к этому виду проблем или объекту');
      await q.query(`UPDATE problems SET assignee_id=$2, due_at=$3 WHERE id=$1`, [id, b.assigneeId, b.dueAt ?? null]);
      await ev('ASSIGNED', b.note);
      if (b.assigneeId !== ctx.userId) await notify(q, { tenantId: ctx.tenant.id, userId: b.assigneeId, kind: 'TASK', title: `Вам назначено: ${p.title}`, body: p.next_action, link: '/problems', dedupeKey: `assign:${id}:${b.assigneeId}:${Date.now()}` });
    } else if (cmd === 'start') {
      if (p.assignee_id !== ctx.userId && !canManage(ctx)) throw forbidden('Взять в работу может ответственный');
      await q.query(`UPDATE problems SET status='IN_PROGRESS', assignee_id=coalesce(assignee_id, $2) WHERE id=$1`, [id, ctx.userId]);
      await ev('STARTED');
    } else if (cmd === 'note') {
      const b = z.object({ note: z.string().trim().min(2).max(1000) }).parse(body);
      await ev('NOTE', b.note);
    } else if (cmd === 'dismiss') {
      if (!canManage(ctx)) throw forbidden('Снять проблему может руководитель или владелец');
      const b = z.object({ reason: z.string().trim().min(3, 'Укажите причину').max(500) }).parse(body);
      await q.query(`UPDATE problems SET status='DISMISSED', resolution=$2, resolved_at=now() WHERE id=$1`, [id, b.reason]);
      await ev('DISMISSED', b.reason);
    } else throw notFound();
    await audit(q, { tenantId: ctx.tenant.id, actor: ctx.userId, action: `problem.${cmd}`, entityType: 'problem', entityId: id, changes: body, reason: body.reason ?? body.note });
  });
  return c.json({ ok: true });
});

/** Рабочий стол по роли (DASH-01): что требует внимания, мои задачи, деньги для финансовых ролей. */
/** Оплачено или нет — по каждому клиенту с движением: долг, просрочка, неоплаченные начисления и дата последней оплаты. */
async function paymentStatus(db: any, tenantId: string, debts: any[]) {
  const last = await db.query(`SELECT client_id, to_char(max(received_on),'YYYY-MM-DD') AS d FROM fin_payments WHERE tenant_id=$1 AND status='CONFIRMED' GROUP BY client_id`, [tenantId]);
  const lastBy = new Map(last.map((r: any) => [r.client_id, r.d]));
  return debts.map((d: any) => {
    const owe = BigInt(d.balance) > 0n, late = BigInt(d.overdue) > 0n, unbilled = BigInt(d.uninvoiced) > 0n;
    return { clientId: d.client_id, client: d.client, balance: d.balance, overdue: d.overdue, uninvoiced: d.uninvoiced, lastPaidOn: lastBy.get(d.client_id) ?? null,
      status: late ? 'OVERDUE' : owe ? 'DEBT' : unbilled ? 'UNBILLED' : 'PAID' };
  }).sort((a: any, b: any) => ['OVERDUE', 'DEBT', 'UNBILLED', 'PAID'].indexOf(a.status) - ['OVERDUE', 'DEBT', 'UNBILLED', 'PAID'].indexOf(b.status) || (BigInt(b.balance) > BigInt(a.balance) ? 1 : -1));
}

reportRoutes.get('/workdesk', async (c) => {
  const ctx = ctxOf(c);
  const db = c.get('db');
  const see = ['rail.observe', 'svh.read', 'finance.read'].some((p) => ctx.perms.has(p as any));
  if (see) await db.tx((q) => syncProblems(q, ctx.tenant.id));
  const rows = see ? await db.query<any>(
    `SELECT p.id, p.kind, p.severity, p.title, p.link, p.next_action, p.site_id, p.assignee_id, p.status, p.due_at, (p.due_at < now()) AS overdue, u.name AS assignee_name FROM problems p LEFT JOIN users u ON u.id=p.assignee_id
      WHERE p.tenant_id=$1 AND p.status IN ('OPEN','IN_PROGRESS') ORDER BY CASE p.severity WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END, p.first_seen_at`, [ctx.tenant.id]) : [];
  // На главной — то, что важно руководителю. Инциденты «нет соглашения» и сроки соглашений остаются в очереди проблем
  // и во вкладке тупика, но на главную не выводятся (решение владельца 19.12.2026).
  const DASH_HIDDEN = new Set(['RAIL_INCIDENT', 'RAIL_AGREEMENT_EXPIRING', 'RAIL_OVERDUE']);
  const visible = rows.filter((p) => canSee(ctx, p) && !DASH_HIDDEN.has(p.kind)).map((p) => ({ ...p, kind_label: KIND_LABEL[p.kind] }));
  let finance = null;
  if (ctx.perms.has('finance.read')) {
    const today = await tenantToday(db, ctx.tenant.id);
    const from = `${today.slice(0, 7)}-01`;
    const [ch, rec, pay, debts] = await Promise.all([
      db.one<any>(`SELECT coalesce(sum(total_minor) FILTER (WHERE status IN ('APPROVED','INVOICED') AND occurred_on >= $2::date),0)::text AS month, count(*) FILTER (WHERE status='PENDING_APPROVAL')::int AS pending FROM fin_charges WHERE tenant_id=$1`, [ctx.tenant.id, from]),
      db.one<any>(`SELECT count(*) FILTER (WHERE status IN ('DRAFT','SENT_FOR_REVIEW','AGREED','HANDED_TO_ACCOUNTING'))::int AS open, count(*) FILTER (WHERE status='DISPUTED')::int AS disputed FROM fin_reconciliations WHERE tenant_id=$1`, [ctx.tenant.id]),
      db.one<any>(`SELECT coalesce(sum(amount_minor) FILTER (WHERE status='CONFIRMED' AND received_on >= $2::date),0)::text AS month, count(*) FILTER (WHERE status='PENDING')::int AS pending FROM fin_payments WHERE tenant_id=$1`, [ctx.tenant.id, from]),
      debtRows(db, ctx.tenant.id, today),
    ]);
    finance = {
      monthCharged: ch.month, monthReceived: pay.month, pendingCharges: ch.pending, openReconciliations: rec.open, disputed: rec.disputed, pendingPayments: pay.pending,
      debt: debts.reduce((s: bigint, d: any) => s + BigInt(d.balance), 0n).toString(), overdue: debts.reduce((s: bigint, d: any) => s + BigInt(d.overdue), 0n).toString(),
      clients: await paymentStatus(db, ctx.tenant.id, debts),
    };
  }
  return c.json({
    attention: visible.slice(0, 8), attentionTotal: visible.length, critical: visible.filter((p) => p.severity === 'CRITICAL').length,
    mine: visible.filter((p) => p.assignee_id === ctx.userId), finance,
  });
});
