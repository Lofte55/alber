import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { ChartColumn, Download, Printer, History, RefreshCw, AlertTriangle, CheckCircle2, ArrowRight, UserCheck, Play, X, MessageSquare, Siren } from 'lucide-react';
import { api, ApiError, queryClient } from '../api';
import { useWs } from '../shell';
import { Alert, Button, Chip, ConfirmDialog, Drawer, EmptyState, ErrorState, Input, OkChip, PageHeader, Select, Skeleton, TableSkeleton, Textarea, useToast } from '../ui';
import { fmtDateTime, fmtNum } from '../i18n';
import { money } from './finance';

/** Этап E: реестр отчётов (REPORT-01), очередь проблем (DASH-02), рабочий стол (DASH-01). */
const inv = (...k: string[]) => k.forEach((x) => queryClient.invalidateQueries({ queryKey: [x] }));
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date());
const shiftDay = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const cell = (v: unknown, type?: string) => {
  if (v == null || v === '') return '—';
  if (type === 'money') return `${Number(v).toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ₸`;
  if (type === 'num') return typeof v === 'number' ? fmtNum(v, 3) : String(v);
  if (type === 'date' && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v.split('-').reverse().join('.');
  return String(v);
};

// ═══════════ Отчёты ═══════════
export function ReportsPage() {
  const { tenantId, ctx } = useWs();
  const [sp, setSp] = useSearchParams();
  const key = sp.get('key');
  const runId = sp.get('run');
  const list = useQuery({ queryKey: ['reports', tenantId], queryFn: () => api<{ items: any[]; canExport: boolean }>(`/t/${tenantId}/reports`) });
  if (list.isPending) return <div className="page"><TableSkeleton /></div>;
  if (list.isError) return <div className="page"><ErrorState error={list.error} /></div>;
  const def = list.data.items.find((r) => r.key === key);
  return (
    <div className="page">
      <div className="no-print">
        <PageHeader title="Отчёты" sub="Утренний и вечерний формируются автоматически (08:00 и 18:00 по Алматы) и приходят руководителю уведомлением. Любой отчёт можно сформировать вручную — сохраняется новая версия, старые не меняются." />
      </div>
      {!def ? (
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
          {list.data.items.map((r) => (
            <button key={r.key} className="card" style={{ textAlign: 'left', padding: 20, cursor: 'pointer', font: 'inherit', color: 'inherit', display: 'flex', flexDirection: 'column', gap: 6 }} onClick={() => setSp({ key: r.key })}>
              <span className="row gap-8"><ChartColumn size={18} style={{ color: 'var(--ui-accent)' }} /><b>{r.title}</b></span>
              <span className="small muted">{r.description}</span>
              <span className="xs fog" style={{ marginTop: 'auto' }}>{r.scheduled ? (r.scheduled === 'morning' ? 'Автоматически в 08:00' : 'Автоматически в 18:00') : r.params === 'now' ? 'На текущий момент' : r.params === 'period' ? 'За период' : 'За день'}{r.lastRun && ` · последняя версия ${fmtDateTime(r.lastRun.created_at)}`}</span>
            </button>
          ))}
        </div>
      ) : <ReportView def={def} runId={runId} canExport={list.data.canExport} sites={ctx.sites} onBack={() => setSp({})} onRun={(id) => setSp({ key: def.key, ...(id ? { run: id } : {}) })} />}
    </div>
  );
}

function ReportView({ def, runId, canExport, sites, onBack, onRun }: { def: any; runId: string | null; canExport: boolean; sites: any[]; onBack: () => void; onRun: (id: string | null) => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const [on, setOn] = useState(def.key === 'morning' ? shiftDay(today(), -1) : today());
  const [from, setFrom] = useState(`${today().slice(0, 7)}-01`);
  const [to, setTo] = useState(today());
  const [siteId, setSiteId] = useState('');
  const [showRuns, setShowRuns] = useState(false);
  const qs = new URLSearchParams({ ...(def.params === 'day' ? { on } : def.params === 'period' ? { from, to } : {}), ...(siteId ? { siteId } : {}) }).toString();
  const live = useQuery({ queryKey: ['report', tenantId, def.key, qs], queryFn: () => api<any>(`/t/${tenantId}/reports/${def.key}?${qs}`), enabled: !runId, placeholderData: keepPreviousData });
  const saved = useQuery({ queryKey: ['report-run', tenantId, runId], queryFn: () => api<any>(`/t/${tenantId}/reports/runs/${runId}`), enabled: !!runId });
  const runs = useQuery({ queryKey: ['report-runs', tenantId, def.key], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/reports/${def.key}/runs`), enabled: showRuns });
  const save = useMutation({
    mutationFn: () => api<{ id: string }>(`/t/${tenantId}/reports/${def.key}/runs`, { body: Object.fromEntries(new URLSearchParams(qs)) }),
    onSuccess: (r) => { inv('report-runs', 'reports'); toast('Версия сохранена'); onRun(r.id); },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  const q = runId ? saved : live;
  const data = runId ? saved.data?.data : live.data?.data;
  const exportUrl = `/api/t/${tenantId}/reports/${def.key}/export.xlsx?${runId ? `runId=${runId}` : qs}`;
  return (
    <div className="stack gap-16">
      <div className="row gap-8 wrap no-print" style={{ justifyContent: 'space-between' }}>
        <Button variant="ghost" size="sm" onClick={onBack}>← Все отчёты</Button>
        <div className="row gap-8 wrap">
          <Button size="sm" icon={<History />} onClick={() => setShowRuns(true)}>Версии</Button>
          {!runId && <Button size="sm" icon={<RefreshCw />} loading={save.isPending} onClick={() => save.mutate()}>Сохранить версию</Button>}
          {canExport && <a className="btn btn-sm btn-secondary" href={exportUrl}><Download />Excel</a>}
          <Button size="sm" icon={<Printer />} onClick={() => window.print()}>Печать / PDF</Button>
        </div>
      </div>
      {runId ? (
        <Alert tone="info" title={`Сохранённая версия ${saved.data?.version ?? ''}`} action={<Button size="sm" className="no-print" onClick={() => onRun(null)}>Открыть актуальные данные</Button>}>
          {saved.data && <>Сформирована {fmtDateTime(saved.data.created_at)} · {saved.data.trigger === 'SCHEDULED' ? 'по расписанию' : saved.data.generated_by_name}. Данные этой версии не меняются.</>}
        </Alert>
      ) : (
        <div className="row gap-8 wrap no-print" style={{ alignItems: 'flex-end' }}>
          {def.params === 'day' && <Input label="Дата" type="date" value={on} onChange={(e) => setOn(e.target.value)} />}
          {def.params === 'period' && <><Input label="С" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /><Input label="По" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></>}
          {sites.length > 1 && <Select label="Объект" value={siteId} onChange={(e) => setSiteId(e.target.value)} placeholder="Все объекты" options={sites.map((s) => ({ value: s.id, label: s.name }))} />}
          {def.params === 'period' && (
            <div className="tabs" style={{ marginBottom: 2 }}>
              {[['Сегодня', today(), today()], ['Вчера', shiftDay(today(), -1), shiftDay(today(), -1)], ['7 дней', shiftDay(today(), -6), today()], ['Месяц', `${today().slice(0, 7)}-01`, today()]].map(([l, f, t]) => (
                <button key={l} className="tab" aria-selected={from === f && to === t} onClick={() => { setFrom(f); setTo(t); }}>{l}</button>
              ))}
            </div>
          )}
        </div>
      )}
      {q.isPending && !data ? <Skeleton h={300} r={20} /> : q.isError ? <ErrorState error={q.error} /> : data && <ReportBody data={data} />}
      {showRuns && (
        <Drawer open title={`Версии: ${def.title}`} onClose={() => setShowRuns(false)}>
          {runs.isPending ? <TableSkeleton rows={3} /> : (runs.data?.items.length ?? 0) === 0 ? <EmptyState icon={<History size={22} />} title="Сохранённых версий нет" /> : runs.data!.items.map((r) => (
            <button key={r.id} className="pop-item" style={{ width: '100%', border: 0, background: 'none', textAlign: 'left', padding: '10px 0', borderBottom: '1px solid var(--ui-border)' }} onClick={() => { onRun(r.id); setShowRuns(false); }}>
              <span className="stack"><b>Версия {r.version} · {Object.values(r.params).filter((v) => typeof v === 'string' && /^\d{4}/.test(v as string)).map((v) => (v as string).split('-').reverse().join('.')).join(' — ') || 'на момент'}</b>
                <span className="xs fog">{fmtDateTime(r.created_at)} · {r.trigger === 'SCHEDULED' ? 'по расписанию' : r.generated_by_name}</span></span>
            </button>
          ))}
        </Drawer>
      )}
    </div>
  );
}

function ReportBody({ data }: { data: any }) {
  return (
    <div className="stack gap-16 report-body">
      <div><h2 className="page-title" style={{ fontSize: 26 }}>{data.title}</h2><div className="muted">{data.subtitle}</div></div>
      <section className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
        {data.summary.map((s: any) => (
          <div key={s.label} className="card metric" style={{ minHeight: 96 }}>
            <span className="metric-label">{s.tone && <AlertTriangle style={{ color: s.tone === 'err' ? 'var(--err-fg)' : 'var(--warn-fg)' }} />}{s.label}</span>
            <span className="metric-value" style={{ fontSize: 24 }}>{typeof s.value === 'number' ? fmtNum(s.value) : s.value}</span>
          </div>
        ))}
      </section>
      {data.sections.map((sec: any) => (
        <div key={sec.title} className="card report-section">
          <div className="card-head"><div className="card-title">{sec.title} <span className="fog small">· {sec.rows.length}</span></div></div>
          {sec.rows.length === 0 ? <div className="small fog" style={{ padding: '14px 24px' }}>{sec.empty ?? 'Нет данных'}</div> : (
            <div className="table-wrap"><table className="table table-cards">
              <thead><tr>{sec.columns.map((c: any) => <th key={c.key} className={c.type === 'num' || c.type === 'money' ? 't-right' : undefined}>{c.label}</th>)}</tr></thead>
              <tbody>{sec.rows.map((r: any, i: number) => (
                <tr key={i}>{sec.columns.map((c: any, j: number) => <td key={c.key} data-label={c.label} className={`${j === 0 ? 'cell-main' : 'small'}${c.type === 'num' || c.type === 'money' ? ' t-right num' : ''}`}>{cell(r[c.key], c.type)}</td>)}</tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      ))}
      <div className="xs fog stack gap-4">{data.notes.map((n: string) => <span key={n}>{n}</span>)}<span>Источники: {data.sources.join(', ')}.</span></div>
    </div>
  );
}

// ═══════════ Очередь проблем ═══════════
const SEV: Record<string, [string, 'err' | 'warn' | 'info']> = { CRITICAL: ['Критично', 'err'], HIGH: ['Высокая', 'err'], MEDIUM: ['Средняя', 'warn'], LOW: ['Низкая', 'info'] };
const PST: Record<string, string> = { OPEN: 'Новая', IN_PROGRESS: 'В работе', RESOLVED: 'Решена', DISMISSED: 'Снята' };

export function ProblemsPage() {
  const { tenantId, base } = useWs();
  const toast = useToast();
  const [status, setStatus] = useState('ACTIVE');
  const [kind, setKind] = useState('');
  const [mine, setMine] = useState(false);
  const [assign, setAssign] = useState<any | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [dismiss, setDismiss] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['problems', tenantId, status], queryFn: () => api<{ items: any[]; canManage: boolean }>(`/t/${tenantId}/problems?status=${status}`), refetchInterval: 60_000 });
  const start = useMutation({ mutationFn: (id: string) => api(`/t/${tenantId}/problems/${id}/start`, { body: {} }), onSuccess: () => { inv('problems', 'workdesk'); toast('Взято в работу'); }, onError: (e) => toast((e as ApiError).message, 'err') });
  const items = (q.data?.items ?? []).filter((p) => (!kind || p.kind === kind) && (!mine || p.is_mine));
  const kinds = [...new Map((q.data?.items ?? []).map((p) => [p.kind, p.kind_label])).entries()];
  return (
    <div className="page">
      <PageHeader title="Очередь проблем" sub="Проблемы появляются из процессов и закрываются сами, когда процесс доведён до конца. Решение — действие в источнике: кнопка «Открыть» ведёт туда. Руководитель назначает ответственного и срок." />
      <div className="row gap-8 wrap">
        <div className="tabs">{[['ACTIVE', 'Активные'], ['RESOLVED', 'Решённые'], ['DISMISSED', 'Снятые'], ['ALL', 'Все']].map(([v, l]) => <button key={v} className="tab" aria-selected={status === v} onClick={() => setStatus(v)}>{l}</button>)}</div>
        {kinds.length > 1 && <Select aria-label="Тип" value={kind} onChange={(e) => setKind(e.target.value)} placeholder="Все типы" options={kinds.map(([v, l]) => ({ value: v, label: l }))} />}
        <label className="row gap-4 small" style={{ cursor: 'pointer' }}><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Мои задачи</label>
      </div>
      <div className="card">
        {q.isPending ? <TableSkeleton /> : q.isError ? <ErrorState error={q.error} /> : items.length === 0 ? <EmptyState icon={<CheckCircle2 size={22} />} title={status === 'ACTIVE' ? 'Проблем нет' : 'Пусто'} text={status === 'ACTIVE' ? 'Всё под контролем: нет просрочек, инцидентов и спорных вопросов по вашим разделам.' : undefined} /> : (
          <div className="table-wrap"><table className="table table-cards">
            <thead><tr><th>Проблема</th><th>Важность</th><th>Ответственный</th><th>Возникла</th><th /></tr></thead>
            <tbody>{items.map((p) => (
              <tr key={p.id}>
                <td className="cell-main"><span className="xs fog">{p.kind_label}{p.site_name && ` · ${p.site_name}`}</span><div>{p.title}</div>{p.detail && <div className="xs fog">{p.detail}</div>}<div className="xs" style={{ color: 'var(--ui-accent-ink)', marginTop: 2 }}>→ {p.next_action}</div></td>
                <td data-label="Важность"><Chip tone={SEV[p.severity][1]} icon={p.severity === 'CRITICAL' ? <Siren size={12} /> : undefined}>{SEV[p.severity][0]}</Chip>{p.status !== 'OPEN' && <div className="xs fog">{PST[p.status]}</div>}</td>
                <td className="small" data-label="Ответственный">{p.assignee_name ?? <span className="fog">не назначен</span>}{p.due_at && <div className="xs" style={{ color: p.overdue ? 'var(--err-fg)' : undefined }}>срок {fmtDateTime(p.due_at)}{p.overdue && ' · просрочен'}</div>}</td>
                <td className="small muted" data-label="Возникла">{fmtDateTime(p.first_seen_at)}</td>
                <td className="t-right">
                  <div className="row gap-4 wrap" style={{ justifyContent: 'flex-end' }}>
                    <Link to={`${base}${p.link}`} className="btn btn-sm btn-primary">Открыть<ArrowRight /></Link>
                    {['OPEN', 'IN_PROGRESS'].includes(p.status) && q.data!.canManage && <Button size="sm" icon={<UserCheck />} onClick={() => setAssign(p)}>Назначить</Button>}
                    {p.status === 'OPEN' && <Button size="sm" variant="ghost" icon={<Play />} onClick={() => start.mutate(p.id)}>В работу</Button>}
                    <Button size="sm" variant="ghost" icon={<MessageSquare />} aria-label="История" onClick={() => setOpen(p.id)} />
                    {['OPEN', 'IN_PROGRESS'].includes(p.status) && q.data!.canManage && <Button size="sm" variant="ghost" icon={<X />} aria-label="Снять" onClick={() => setDismiss(p.id)} />}
                  </div>
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      {assign && <AssignDrawer problem={assign} onClose={() => setAssign(null)} />}
      {open && <ProblemHistory id={open} onClose={() => setOpen(null)} />}
      {dismiss && <DismissDialog id={dismiss} onClose={() => setDismiss(null)} />}
    </div>
  );
}

function DismissDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const m = useMutation({ mutationFn: (reason: string) => api(`/t/${tenantId}/problems/${id}/dismiss`, { body: { reason } }), onSuccess: () => { inv('problems', 'workdesk'); toast('Проблема снята'); onClose(); } });
  return <ConfirmDialog open title="Снять проблему" text="Используйте, если проблема не требует действий (например, согласовано с клиентом). Пока условие сохраняется, снятая проблема не вернётся." reasonLabel="Причина (в журнал)" confirmLabel="Снять" loading={m.isPending} error={(m.error as ApiError)?.message} onClose={onClose} onConfirm={(r) => m.mutate(r)} />;
}

function AssignDrawer({ problem, onClose }: { problem: any; onClose: () => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const people = useQuery({ queryKey: ['assignees', tenantId, problem.id], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/problems/${problem.id}/assignees`) });
  const [assigneeId, setA] = useState(problem.assignee_id ?? '');
  const [due, setDue] = useState('');
  const [note, setNote] = useState('');
  const m = useMutation({
    mutationFn: () => api(`/t/${tenantId}/problems/${problem.id}/assign`, { body: { assigneeId, dueAt: due ? new Date(due).toISOString() : null, note: note || null } }),
    onSuccess: () => { inv('problems', 'workdesk'); toast('Ответственный назначен и уведомлён'); onClose(); },
  });
  return (
    <Drawer open title="Назначить ответственного" sub={problem.title} onClose={onClose} footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} disabled={!assigneeId} onClick={() => m.mutate()}>Назначить</Button></>}>
      {m.error && <Alert tone="err">{(m.error as ApiError).message}</Alert>}
      <Select label="Сотрудник" required value={assigneeId} onChange={(e) => setA(e.target.value)} placeholder="Выберите" options={(people.data?.items ?? []).map((u) => ({ value: u.id, label: u.name }))} hint="Только те, у кого есть доступ к этому разделу и объекту" />
      <Input label="Срок" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
      <Textarea label="Комментарий" value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
    </Drawer>
  );
}

function ProblemHistory({ id, onClose }: { id: string; onClose: () => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const [note, setNote] = useState('');
  const q = useQuery({ queryKey: ['problem', tenantId, id], queryFn: () => api<any>(`/t/${tenantId}/problems/${id}`) });
  const m = useMutation({ mutationFn: () => api(`/t/${tenantId}/problems/${id}/note`, { body: { note } }), onSuccess: () => { inv('problem'); setNote(''); toast('Комментарий добавлен'); } });
  const ACT: Record<string, string> = { OPENED: 'Возникла', REOPENED: 'Возникла снова', ASSIGNED: 'Назначен ответственный', STARTED: 'Взята в работу', NOTE: 'Комментарий', RESOLVED: 'Решена', DISMISSED: 'Снята' };
  return (
    <Drawer open title={q.data?.title ?? 'Проблема'} sub={q.data?.kind_label} onClose={onClose}
      footer={<div className="row gap-8" style={{ width: '100%' }}><input className="input" style={{ flex: 1 }} placeholder="Комментарий" value={note} onChange={(e) => setNote(e.target.value)} /><Button loading={m.isPending} disabled={note.trim().length < 2} onClick={() => m.mutate()}>Добавить</Button></div>}>
      {q.isPending ? <TableSkeleton rows={3} /> : q.isError ? <ErrorState error={q.error} /> : (
        <div className="stack gap-8">
          {q.data.status === 'RESOLVED' && <Alert tone="ok">{q.data.resolution}</Alert>}
          {q.data.events.map((e: any, i: number) => (
            <div key={i} className="row gap-8" style={{ alignItems: 'flex-start', borderBottom: '1px solid var(--ui-border)', paddingBottom: 8 }}>
              <span className="small" style={{ minWidth: 120 }}>{fmtDateTime(e.created_at)}</span>
              <span className="small"><b>{ACT[e.action] ?? e.action}</b>{e.actor && ` · ${e.actor}`}{e.note && <div className="muted">{e.note}</div>}</span>
            </div>
          ))}
        </div>
      )}
    </Drawer>
  );
}

// ═══════════ Рабочий стол (для сводки) ═══════════
const PAY_STATUS: Record<string, [string, string]> = { OVERDUE: ['Просрочка', 'err'], DEBT: ['Долг', 'warn'], UNBILLED: ['Счёт не выставлен', 'info'], PAID: ['Оплачено', 'ok'] };
/** Главное для руководителя: кто оплатил, кто должен и сколько (решение владельца 19.12.2026). */
function PaymentsCard({ rows, base }: { rows: any[]; base: string }) {
  const [all, setAll] = useState(false);
  const debtors = rows.filter((r) => r.status !== 'PAID');
  const paid = rows.length - debtors.length;
  const shown = all ? rows : debtors.slice(0, 8);
  return (
    <div className="card">
      <div className="card-head">
        <div><div className="card-title">Оплаты клиентов</div><div className="card-sub">{debtors.length ? `Должны: ${debtors.length}` : 'Долгов нет'}{paid ? ` · оплатили всё: ${paid}` : ''}</div></div>
        <div className="row gap-8">{rows.length > shown.length || all ? <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>{all ? 'Только должники' : 'Все клиенты'}</Button> : null}<Link to={`${base}/finance?tab=overview`} className="btn btn-ghost btn-sm">В финансы</Link></div>
      </div>
      {shown.length === 0 ? <EmptyState icon={<CheckCircle2 size={22} />} title={rows.length ? 'Все клиенты оплатили' : 'Счетов пока нет'} text={rows.length ? undefined : 'Когда бухгалтер утвердит начисления и выставит счета, здесь будет видно, кто оплатил, а кто должен.'} /> : (
        <div className="table-wrap"><table className="table table-cards">
          <thead><tr><th>Клиент</th><th>Статус</th><th className="t-right">Долг</th><th className="t-right">Из них просрочено</th><th>Последняя оплата</th></tr></thead>
          <tbody>{shown.map((r) => {
            const [label, tone] = PAY_STATUS[r.status];
            return (
              <tr key={r.clientId}>
                <td className="cell-main">{r.client}</td>
                <td data-label="Статус"><span className={`chip chip-${tone === 'info' ? 'accent' : tone}`}>{label}</span></td>
                <td className="t-right num" data-label="Долг">{BigInt(r.balance) > 0n ? money(r.balance) : '—'}{BigInt(r.uninvoiced) > 0n && <div className="xs fog">не выставлено {money(r.uninvoiced)}</div>}</td>
                <td className="t-right num" data-label="Просрочено">{BigInt(r.overdue) > 0n ? <span style={{ color: 'var(--err-fg)' }}>{money(r.overdue)}</span> : '—'}</td>
                <td className="small" data-label="Последняя оплата">{r.lastPaidOn ? r.lastPaidOn.split('-').reverse().join('.') : 'не было'}</td>
              </tr>
            );
          })}</tbody>
        </table></div>
      )}
    </div>
  );
}

export function Workdesk() {
  const { tenantId, base, can } = useWs();
  const q = useQuery({ queryKey: ['workdesk', tenantId], queryFn: () => api<any>(`/t/${tenantId}/workdesk`), refetchInterval: 120_000 });
  if (q.isPending) return <Skeleton h={120} r={20} />;
  if (q.isError || !q.data) return null;
  const w = q.data;
  const f = w.finance;
  return (
    <section className="stack gap-12" aria-label="Рабочий стол">
      {f && (
        <div className="grid grid-4">
          {[['Начислено в этом месяце', money(f.monthCharged), `на утверждении: ${f.pendingCharges}`], ['Получено в этом месяце', money(f.monthReceived), `платежей ждут подтверждения: ${f.pendingPayments}`],
            ['Долг клиентов', money(f.debt), `сверок в работе: ${f.openReconciliations}${f.disputed ? `, спорных: ${f.disputed}` : ''}`], ['Просрочено', money(f.overdue), 'по сроку оплаты счетов']].map(([l, v, foot], i) => (
            <Link key={l} to={`${base}/finance`} className="card metric" style={{ minHeight: 110 }}>
              <span className="metric-label">{i === 3 && BigInt(f.overdue) > 0n && <AlertTriangle style={{ color: 'var(--err-fg)' }} />}{l}</span>
              <span className="metric-value" style={{ fontSize: 24 }}>{v}</span><span className="metric-foot">{foot}</span>
            </Link>
          ))}
        </div>
      )}
      {f && <PaymentsCard rows={f.clients ?? []} base={base} />}
      {(w.attentionTotal > 0 || w.mine.length > 0) && (
        <div className="card">
          <div className="card-head">
            <div><div className="card-title">Требует внимания · {w.attentionTotal}</div><div className="card-sub">{w.critical ? `Критичных: ${w.critical}. ` : ''}{w.mine.length ? `Назначено вам: ${w.mine.length}.` : 'По вашим разделам'}</div></div>
            <Link to={`${base}/problems`} className="btn btn-ghost btn-sm">Вся очередь</Link>
          </div>
          {w.attention.map((p: any) => (
            <Link key={p.id} to={`${base}${p.link}`} className="pop-item" style={{ borderRadius: 0, padding: '12px 20px', borderBottom: '1px solid var(--ui-border)' }}>
              <AlertTriangle style={{ color: p.severity === 'CRITICAL' || p.severity === 'HIGH' ? 'var(--err-fg)' : 'var(--warn-fg)' }} />
              <span className="flex-1 stack"><span>{p.title}</span><span className="xs fog">{p.kind_label}{p.assignee_name && ` · ответственный ${p.assignee_name}`}{p.overdue && ' · срок прошёл'} · {p.next_action}</span></span>
              <ArrowRight />
            </Link>
          ))}
        </div>
      )}
      {w.attentionTotal === 0 && !f && can('rail.observe', 'svh.read') && <OkChip>Проблем по вашим разделам нет</OkChip>}
    </section>
  );
}
