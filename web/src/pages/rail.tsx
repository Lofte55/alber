import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, NavLink, useNavigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { RailOccupancyLive } from './occupancy';
import {
  AlertTriangle, ArrowLeft, ArrowRight, Check, CheckCircle2, ClipboardList, Download, FileSignature, History, ListChecks, MoveRight, Plus, Scale,
  Search, TrainFront, Truck, Undo2, X, CircleDashed, Pencil,
} from 'lucide-react';
import { api, ApiError, queryClient } from '../api';
import { useWs } from '../shell';
import {
  Alert, Button, Checkbox, Chip, ConfirmDialog, Drawer, EmptyState, ErrorState, Input, PageHeader, PageSkeleton, Select, Skeleton, TableSkeleton, Textarea,
  useForm, useToast, cx, OkChip, WarnChip, ErrChip, NeutralChip,
} from '../ui';
import { fmtDate, fmtDateTime, fmtNum, plural } from '../i18n';

// ── Справочники статусов (цвет всегда дублируется текстом) ──
export const VISIT_STATUS: Record<string, [string, 'ok' | 'warn' | 'err' | 'info' | 'dark']> = {
  EXPECTED: ['Ожидается', 'info'], ON_SITE: ['На объекте', 'dark'], REMOVED: ['Убран', 'ok'], CANCELLED: ['Отменён', 'info'],
};
const REQ_STATUS: Record<string, [string, 'ok' | 'warn' | 'err' | 'info' | 'dark']> = {
  DRAFT: ['Черновик', 'info'], RECEIVED: ['Получена', 'warn'], CHECKING: ['Проверка', 'warn'], COORDINATED: ['Согласована', 'dark'],
  PARTIALLY_EXECUTED: ['Частично выполнена', 'warn'], EXECUTED: ['Выполнена', 'ok'], CANCELLED: ['Отменена', 'info'], REJECTED: ['Отклонена', 'err'],
};
const AGR_STATUS: Record<string, [string, 'ok' | 'warn' | 'err' | 'info' | 'dark']> = {
  DRAFT: ['Черновик', 'info'], AWAITING_CLIENT: ['Ждёт подписи клиента', 'warn'], AWAITING_STATION: ['Ждёт подписи станции', 'warn'],
  SIGNED_PENDING_CHECK: ['Подписано, на проверке', 'warn'], ACTIVE: ['Действует', 'ok'], EXPIRED: ['Истекло', 'err'], TERMINATED: ['Расторгнуто', 'info'],
};
const DIFF: Record<string, [string, 'ok' | 'warn' | 'err' | 'info' | 'dark', string]> = {
  NEW: ['Подан', 'dark', 'Новый номер — предполагаемая подача сегодня'],
  MISSING: ['Убран', 'warn', 'Нет на проверенном пути — предполагаемая уборка вчера'],
  MOVED: ['Перемещён', 'warn', 'Найден на другом пути'],
  UNCHANGED: ['Остаётся', 'info', 'Без изменений'],
  DUPLICATE: ['Дубль', 'err', 'Номер на нескольких путях — путь не занимается автоматически'],
  NOT_CHECKED: ['Путь не проверен', 'info', 'Уборка не предлагается: путь не проверен'],
};
const SOURCE: Record<string, string> = { MANUAL: 'Вручную', STATION: 'Станция', INFERRED_FROM_SNAPSHOT: 'По переписи (предположение)', REQUEST: 'Заявка' };
const EVENT: Record<string, string> = { SUPPLIED: 'Подан', TRACK_CHANGED: 'Перестановка', REMOVAL_REQUESTED: 'Запрошена уборка', REMOVED: 'Убран', CORRECTED: 'Исправление', CANCELLED: 'Отменён' };
const REQ_SOURCE: Record<string, string> = { GUARD: 'Охранник', STAFF: 'Сотрудник', STATION: 'Станция', CLIENT: 'Клиент' };

export const StatusChip = ({ map, value }: { map: Record<string, [string, any, string?]>; value: string }) => {
  const [label, tone] = map[value] ?? [value, 'info'];
  return <Chip tone={tone} icon={tone === 'ok' ? <CheckCircle2 aria-hidden /> : tone === 'warn' ? <AlertTriangle aria-hidden /> : tone === 'err' ? <X aria-hidden /> : undefined}>{label}</Chip>;
};
const FactDate = ({ on, time, precision }: { on?: string | null; time?: string | null; precision?: string | null }) =>
  on ? <span className="num">{fmtDate(on)}{time ? ` ${time}` : ''}{precision === 'DATE_ONLY' && <span className="xs fog" title="Время неизвестно — сохранена только дата"> · только дата</span>}</span> : <span className="fog">—</span>;

const inv = (...keys: string[]) => keys.forEach((k) => queryClient.invalidateQueries({ queryKey: [k] }));
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date());
const parseNumbers = (s: string) => [...new Set(s.split(/[\s,;]+/).map((x) => x.replace(/[.-]/g, '').trim()).filter(Boolean))];

/** Объекты с модулем тупика и текущий выбранный. */
export function useRailSite() {
  const { ctx, siteId } = useWs();
  const sites = ctx.sites.filter((s) => s.is_active && s.modules.includes('RAIL'));
  const current = sites.find((s) => s.id === siteId) ?? sites[0];
  return { sites, current, filter: siteId && sites.some((s) => s.id === siteId) ? `siteId=${siteId}` : '' };
}

function RailTabs() {
  const { base } = useWs();
  const tabs: [string, string, ReactNode][] = [
    ['/rail', 'Обзор', <TrainFront size={15} key="a" />], ['/rail/wagons', 'Вагоны', <ListChecks size={15} key="b" />], ['/rail/requests', 'Заявки', <ClipboardList size={15} key="c" />],
    ['/rail/reconciliation', 'Перепись', <CheckCircle2 size={15} key="d" />], ['/rail/weighings', 'Взвешивания', <Scale size={15} key="e" />], ['/rail/agreements', 'Соглашения', <FileSignature size={15} key="f" />],
  ];
  return (
    <nav className="tabs" aria-label="Разделы тупика">
      {tabs.map(([to, label, icon]) => <NavLink key={to} to={`${base}${to}`} end={to === '/rail'} className={({ isActive }) => cx('tab', isActive && 'active')}>{icon}{label}</NavLink>)}
    </nav>
  );
}

function NoRailSite() {
  const { base, can } = useWs();
  return <div className="card"><EmptyState icon={<TrainFront size={22} />} title="Нет объекта с модулем тупика" text="Включите модуль «Ж/д тупик» на объекте и добавьте пути." action={can('site.manage') && <Link to={`${base}/settings/sites`} className="btn btn-sm btn-secondary">Объекты и ресурсы</Link>} /></div>;
}

// ════════════ Обзор тупика (RAIL-06) ════════════
export function RailOverviewPage() {
  const { tenantId, base, can } = useWs();
  const { current, filter, sites } = useRailSite();
  const q = useQuery({ queryKey: ['rail-overview', tenantId, filter], queryFn: () => api<any>(`/t/${tenantId}/rail/overview?${filter}`) });
  const disc = useQuery({ queryKey: ['rail-disc', tenantId, filter], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/rail/discrepancies?status=OPEN&${filter}`) });
  const incidents = useQuery({ queryKey: ['rail-visits', tenantId, filter, 'ACTIVE', ''], queryFn: () => api<any>(`/t/${tenantId}/rail/visits?status=ACTIVE&${filter}`) });
  const [resolve, setResolve] = useState<any | null>(null);
  const toast = useToast();
  const nav = useNavigate();
  const resolveM = useMutation({
    mutationFn: ({ id, resolution }: { id: string; resolution: string }) => api(`/t/${tenantId}/rail/discrepancies/${id}/resolve`, { body: { resolution } }),
    onSuccess: () => { inv('rail-disc', 'rail-overview'); setResolve(null); toast('Расхождение закрыто'); },
  });
  if (!sites.length) return <div className="page"><PageHeader title="Ж/д тупик" /><NoRailSite /></div>;
  const k = q.data?.kpi;
  const attention = (incidents.data?.items ?? []).filter((v: any) => v.incident || v.number_issue);
  return (
    <div className="page">
      <PageHeader title="Ж/д тупик" sub="Что подано и убрано, где стоят вагоны и чьи они. Вагоноположение обновляет менеджер переписью путей."
        actions={<>
          {can('rail.reconcile') && <Link to={`${base}/rail/reconciliation?new=1`} className="btn btn-primary"><CheckCircle2 />Актуализировать вагоноположение</Link>}
          {can('rail.reconcile', 'rail.confirm_event') && <Link to={`${base}/rail/wagons?new=1`} className="btn btn-secondary"><Plus />Вагон</Link>}
        </>} />
      <RailTabs />
      {q.isPending ? <div className="grid grid-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} h={110} r={20} />)}</div> : q.isError ? <div className="card"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div> : (
        <>
          <section className="grid grid-4" aria-label="Показатели тупика">
            <Metric label="Вагонов на объекте" value={k.wagonsOnSite} foot={`Занято путей: ${k.occupied} из ${k.tracks}`} to={`${base}/rail/wagons`} />
            <ActualityCard snap={q.data.lastSnapshot} today={q.data.today} to={`${base}/rail/reconciliation?new=1`} canDo={can('rail.reconcile')} />
            <MovesCard label="Подано" today={q.data.supplied.today} month={q.data.supplied.month} nToday={k.suppliedToday} nMonth={k.suppliedMonth} to={`${base}/rail/wagons`} />
            <MovesCard label="Убрано" today={q.data.removed.today} month={q.data.removed.month} nToday={k.removedToday} nMonth={k.removedMonth} to={`${base}/rail/wagons?status=REMOVED`} />
          </section>
          {(k.openDiscrepancies > 0 || k.incidents > 0 || k.supplyRequests + k.removalRequests > 0) && (
            <div className="row gap-8 wrap">
              {k.supplyRequests + k.removalRequests > 0 && <Link to={`${base}/rail/requests?status=OPEN`} className="chip">Заявок в работе: подача {k.supplyRequests}, уборка {k.removalRequests}</Link>}
              {k.openDiscrepancies > 0 && <WarnChip>Расхождений переписи: {k.openDiscrepancies}</WarnChip>}
              {k.incidents > 0 && <WarnChip>Вагонов с инцидентом: {k.incidents}</WarnChip>}
            </div>
          )}
          <RailOccupancyLive tenantId={tenantId} filter={filter} base={base} />
          <div className="card">
            <div className="card-head"><div><div className="card-title">Пути{current && sites.length > 1 ? '' : ''}</div><div className="card-sub">Ёмкость — условная, в единицах ресурса. Брони показаны отдельно и не равны физической занятости.</div></div></div>
            {q.data.tracks.length === 0 ? <EmptyState title="Пути не внесены" action={<Link to={`${base}/settings/sites`} className="btn btn-sm btn-secondary">Добавить пути</Link>} /> : (
              <div className="table-wrap">
                <table className="table table-cards">
                  <thead><tr><th>Путь</th><th className="t-right">Занято</th><th>Вагоны</th><th>Брони 7 дн.</th><th>Актуальность</th></tr></thead>
                  <tbody>{q.data.tracks.map((t: any) => (
                    <tr key={t.id} className="clickable" onClick={() => nav(`${base}/rail/wagons?trackId=${t.id}`)}>
                      <td className="cell-main"><span className="mono">{t.code}</span> · {t.name}{sites.length > 1 && <div className="xs fog">{t.site_name}</div>}</td>
                      <td className="t-right num" data-label="Занято">{t.on_site}{t.capacity_value != null && <span className="fog"> / {fmtNum(t.capacity_value)}</span>}{t.capacity_value != null && t.on_site > Number(t.capacity_value) && <div><ErrChip>Сверх ёмкости</ErrChip></div>}</td>
                      <td data-label="Вагоны"><div className="row gap-4 wrap">{t.numbers.slice(0, 8).map((n: string) => <span key={n} className="tag mono">{n}</span>)}{t.numbers.length > 8 && <span className="xs fog">+{t.numbers.length - 8}</span>}{!t.numbers.length && <span className="fog small">{t.checked_today ? 'Пуст' : '—'}</span>}</div></td>
                      <td className="small" data-label="Брони">{t.bookings_7d || '—'}</td>
                      <td data-label="Проверен">{t.checked_today ? <OkChip>Проверен сегодня</OkChip> : t.last_checked_on ? <WarnChip>Проверен {fmtDate(t.last_checked_on)}</WarnChip> : <NeutralChip>Не проверялся</NeutralChip>}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </div>
          <div className="grid grid-2" style={{ alignItems: 'start' }}>
            <div className="card">
              <div className="card-head"><div className="card-title">Требует внимания</div></div>
              {attention.length === 0 ? <EmptyState icon={<CheckCircle2 size={22} />} title="Всё в порядке" text="Нет вагонов с инцидентами." /> : attention.map((v: any) => (
                <Link key={v.id} to={`${base}/rail/wagons/${v.id}`} className="pop-item" style={{ borderRadius: 0, padding: '14px 20px', borderBottom: '1px solid var(--ui-border)' }}>
                  <AlertTriangle style={{ color: v.incident ? 'var(--err-fg)' : 'var(--warn-fg)' }} />
                  <span className="flex-1 stack"><span><span className="mono">{v.number}</span> · {v.track_code ?? 'путь не указан'}</span><span className="small muted">{[v.incident, v.number_issue && `Номер: ${v.number_issue}`].filter(Boolean).join(' · ')}</span></span>
                  <ArrowRight />
                </Link>
              ))}
            </div>
            <div className="card">
              <div className="card-head"><div><div className="card-title">Расхождения переписи</div><div className="card-sub">Решение — по данным станции и заявкам</div></div></div>
              {(disc.data?.items.length ?? 0) === 0 ? <EmptyState icon={<CheckCircle2 size={22} />} title="Нет открытых расхождений" /> : disc.data!.items.map((d: any) => (
                <div key={d.id} className="row gap-12" style={{ padding: '14px 20px', borderBottom: '1px solid var(--ui-border)' }}>
                  <span className="flex-1 stack"><span><span className="mono">{d.wagon_number}</span>{d.track_code && ` · ${d.track_code}`} · <span className="xs fog">перепись {fmtDate(d.snapshot_on)}</span></span><span className="small muted">{d.description}</span></span>
                  {can('rail.reconcile', 'rail.confirm_event') && <Button size="sm" onClick={() => setResolve(d)}>Закрыть</Button>}
                </div>
              ))}
            </div>
          </div>
        </>
      )}
      <ConfirmDialog open={!!resolve} title={`Расхождение: ${resolve?.wagon_number ?? ''}`} text={resolve?.description} reasonLabel="Как решено (по данным станции / заявки)" confirmLabel="Закрыть расхождение"
        loading={resolveM.isPending} error={(resolveM.error as ApiError)?.message} onClose={() => setResolve(null)} onConfirm={(resolution) => resolveM.mutate({ id: resolve.id, resolution })} />
    </div>
  );
}

function Metric({ label, value, foot, tone, to }: { label: string; value: number; foot?: string; tone?: 'warn' | 'err'; to?: string }) {
  const inner = <>
    <span className="metric-label">{tone && <AlertTriangle style={{ color: tone === 'err' ? 'var(--err-fg)' : 'var(--warn-fg)' }} />}{label}</span>
    <span className="metric-value">{fmtNum(value)}</span>{foot && <span className="metric-foot">{foot}</span>}
  </>;
  return to ? <Link to={to} className="card metric">{inner}</Link> : <div className="card metric">{inner}</div>;
}

/** «Вагоноположение актуализировано»: когда и кем внесена последняя перепись. По ней строится схема и заявки на подачу и уборку. */
function ActualityCard({ snap, today, to, canDo }: { snap: any; today: string; to: string; canDo: boolean }) {
  const fresh = snap && snap.on === today;
  const inner = <>
    <span className="metric-label">{!fresh && <AlertTriangle style={{ color: 'var(--warn-fg)' }} />}Вагоноположение актуализировано</span>
    <span className="metric-value" style={{ fontSize: 22 }}>{snap ? fmtDateTime(snap.applied_at) : 'ещё нет'}</span>
    <span className="metric-foot keep">{snap ? <>Внёс: {snap.applied_by_name ?? '—'}{!fresh && ' · сегодня не обновлялось'}</> : 'Проведите первую перепись путей'}{canDo && <> · <span style={{ color: 'var(--ui-accent)' }}>обновить</span></>}</span>
  </>;
  return canDo ? <Link to={to} className="card metric">{inner}</Link> : <div className="card metric">{inner}</div>;
}

/** Подано / убрано: по клиентам (постоянные по имени, остальные — «Залётные»), за сегодня или с начала месяца. */
function MovesCard({ label, today, month, nToday, nMonth, to }: { label: string; today: any[]; month: any[]; nToday: number; nMonth: number; to: string }) {
  const [period, setPeriod] = useState<'today' | 'month'>('today');
  const rows = period === 'today' ? today : month;
  return (
    <div className="card metric">
      <span className="metric-label" style={{ width: '100%', justifyContent: 'space-between', flexWrap: 'wrap', rowGap: 6 }}>
        <Link to={to} style={{ color: 'inherit' }}>{label}</Link>
        <span className="seg-switch" role="tablist">{(['today', 'month'] as const).map((p) => <button key={p} type="button" role="tab" aria-selected={period === p} onClick={() => setPeriod(p)}>{p === 'today' ? 'Сегодня' : 'Месяц'}</button>)}</span>
      </span>
      <span className="metric-value">{fmtNum(period === 'today' ? nToday : nMonth)}</span>
      <span className="metric-foot keep">{rows.length === 0 ? (period === 'today' ? 'Сегодня ничего' : 'В этом месяце ничего') : rows.map((g) => `${g.label} ${g.n}`).join(' · ')}</span>
    </div>
  );
}

// ════════════ Реестр вагонов (RAIL-03) ════════════
export function WagonsPage() {
  const { tenantId, base, can } = useWs();
  const { sites, filter } = useRailSite();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const status = sp.get('status') ?? 'ACTIVE';
  const trackId = sp.get('trackId') ?? '';
  const [qs, setQs] = useState('');
  const list = useQuery({ queryKey: ['rail-visits', tenantId, filter, status, trackId, qs], queryFn: () => api<any>(`/t/${tenantId}/rail/visits?status=${status}&trackId=${trackId}&q=${encodeURIComponent(qs)}&${filter}`) });
  const [create, setCreate] = useState(sp.get('new') === '1');
  if (!sites.length) return <div className="page"><PageHeader title="Вагоны" /><NoRailSite /></div>;
  const setParam = (k: string, v: string) => setSp((p) => { const n = new URLSearchParams(p); v ? n.set(k, v) : n.delete(k); n.delete('new'); return n; });
  return (
    <div className="page">
      <PageHeader title="Вагоны" sub="Номер вагона постоянный; каждое нахождение на объекте — отдельный визит. Повторный приезд создаёт новый визит, история не перезаписывается."
        actions={can('rail.reconcile', 'rail.confirm_event') && <Button variant="primary" icon={<Plus />} onClick={() => setCreate(true)}>Зарегистрировать вагон</Button>} />
      <RailTabs />
      <div className="card">
        <div className="row gap-12 wrap" style={{ padding: 16, borderBottom: '1px solid var(--ui-border)' }}>
          <div className="search" style={{ maxWidth: 260 }}><Search aria-hidden /><input className="input" placeholder="Номер вагона" inputMode="numeric" value={qs} onChange={(e) => setQs(e.target.value)} aria-label="Номер вагона" /></div>
          <div className="tabs" role="tablist">
            {[['ACTIVE', 'На объекте и ожидаются'], ['REMOVED', 'Убраны'], ['ALL', 'Все']].map(([v, l]) => <button key={v} className="tab" role="tab" aria-selected={status === v} onClick={() => setParam('status', v === 'ACTIVE' ? '' : v)}>{l}</button>)}
          </div>
          {trackId && <Button size="sm" variant="ghost" icon={<X />} onClick={() => setParam('trackId', '')}>Сбросить путь</Button>}
        </div>
        {list.isPending ? <TableSkeleton /> : list.isError ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : list.data.items.length === 0 ? (
          <EmptyState icon={<TrainFront size={22} />} title={qs ? 'Ничего не найдено' : 'Вагонов нет'} text="Зарегистрируйте вагон вручную или проведите перепись по путям." />
        ) : (
          <div className="table-wrap">
            <table className="table table-cards">
              <thead><tr><th>Вагон</th><th>Статус</th><th>Путь</th><th>Клиент</th><th>Подан</th><th className="t-right">Дней</th><th>Признаки</th></tr></thead>
              <tbody>{list.data.items.map((v: any) => (
                <tr key={v.id} className="clickable" onClick={() => nav(`${base}/rail/wagons/${v.id}`)}>
                  <td className="cell-main mono"><Link to={`${base}/rail/wagons/${v.id}`} onClick={(e) => e.stopPropagation()} style={{ textDecoration: 'none' }}>{v.number}</Link>{v.wagon_type && <div className="xs fog">{v.wagon_type}</div>}</td>
                  <td><StatusChip map={VISIT_STATUS} value={v.status} /></td>
                  <td className="mono" data-label="Путь">{v.track_code ?? '—'}</td>
                  <td className="small" data-label="Клиент">{v.client_name ?? <span className="fog">не определён</span>}</td>
                  <td className="small" data-label="Подан">{v.status === 'EXPECTED' ? <span className="fog">план {fmtDate(v.planned_supply_on)}</span> : <FactDate on={v.supplied_on} time={v.supplied_time} precision={v.supplied_precision} />}</td>
                  <td className="t-right num" data-label="Дней">{v.days_on_site ?? '—'}{v.stay_limit_days != null && <span className="fog small"> / {v.stay_limit_days}</span>}</td>
                  <td data-label="Признаки"><div className="row gap-4 wrap">
                    {v.overdue && <ErrChip>Срок превышен</ErrChip>}{v.incident && <WarnChip>{v.incident}</WarnChip>}{v.removal_requested && v.status === 'ON_SITE' && <Chip>Ждёт уборки</Chip>}
                    {v.disputed && <WarnChip>Спорно</WarnChip>}{v.number_issue && <WarnChip>Номер</WarnChip>}
                  </div></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
      {create && <RegisterVisitDrawer onClose={() => { setCreate(false); setParam('new', ''); }} />}
    </div>
  );
}

function useTracks(siteId?: string) {
  const { tenantId } = useWs();
  return useQuery({ queryKey: ['resources', tenantId, siteId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/resources?siteId=${siteId}`), enabled: !!siteId, select: (d) => d.items.filter((r) => r.type === 'TRACK' && r.is_active) });
}
function useClients() {
  const { tenantId, can } = useWs();
  return useQuery({ queryKey: ['clients-all', tenantId], queryFn: () => api<any>(`/t/${tenantId}/clients?page=1`), enabled: can('client.read'), select: (d) => d.items as any[] });
}

function RegisterVisitDrawer({ onClose }: { onClose: () => void }) {
  const { tenantId, base } = useWs();
  const { sites, current } = useRailSite();
  const nav = useNavigate();
  const toast = useToast();
  const f = useForm({ siteId: current?.id ?? '', number: '', wagonType: '', status: 'ON_SITE', trackId: '', clientId: '', on: today(), time: '', source: 'MANUAL', note: '', numberIssue: '' });
  const tracks = useTracks(f.values.siteId);
  const clients = useClients();
  const [numErr, setNumErr] = useState(false);
  const m = useMutation({
    mutationFn: () => api<{ id: string; incident: string | null }>(`/t/${tenantId}/rail/visits`, { body: { ...f.values, trackId: f.values.trackId || null, clientId: f.values.clientId || null, numberIssue: f.values.numberIssue || null } }),
    onSuccess: (r) => { inv('rail-visits', 'rail-overview'); toast(r.incident ? `Вагон зарегистрирован с инцидентом: ${r.incident}` : 'Вагон зарегистрирован', r.incident ? 'err' : 'ok'); onClose(); nav(`${base}/rail/wagons/${r.id}`); },
    onError: (e) => { f.fromError(e); if ((e as ApiError).code === 'WAGON_NUMBER') setNumErr(true); },
  });
  const err = m.error as ApiError | null;
  return (
    <Drawer open title="Регистрация вагона" sub="Факт фиксируется всегда — даже без соглашения или заявки; отклонения становятся инцидентом." onClose={onClose} dirty={f.dirty}
      footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} disabled={!f.values.number || !f.values.siteId} onClick={() => m.mutate()}>Зарегистрировать</Button></>}>
      {err && !Object.keys(err.fields).length && <Alert tone="err">{err.message}</Alert>}
      {sites.length > 1 && <Select label="Объект" options={sites.map((s) => ({ value: s.id, label: s.name }))} {...f.bind('siteId')} />}
      <div className="grid grid-2">
        <Input label="Номер вагона" required inputMode="numeric" className="mono" {...f.bind('number')} hint="8 цифр, ведущие нули сохраняются" />
        <Input label="Тип" {...f.bind('wagonType')} placeholder="полувагон, крытый…" />
      </div>
      {numErr && <Textarea label="Пояснение к номеру (исключение)" required rows={2} {...f.bind('numberIssue')} hint="Номер нечитаем или нестандартный — фиктивный номер не вводите" />}
      <div className="tabs" role="tablist">
        <button className="tab" role="tab" aria-selected={f.values.status === 'ON_SITE'} onClick={() => f.set('status', 'ON_SITE')}>Уже на объекте</button>
        <button className="tab" role="tab" aria-selected={f.values.status === 'EXPECTED'} onClick={() => f.set('status', 'EXPECTED')}>Ожидается</button>
      </div>
      {f.values.status === 'ON_SITE' && <Select label="Путь" required placeholder="— выберите —" options={(tracks.data ?? []).map((t) => ({ value: t.id, label: `${t.code} · ${t.name}` }))} {...f.bind('trackId')} />}
      <Select label="Клиент / плательщик" placeholder="— не определён —" options={(clients.data ?? []).map((c) => ({ value: c.id, label: c.legal_name }))} {...f.bind('clientId')} />
      <div className="grid grid-2">
        <Input label={f.values.status === 'ON_SITE' ? 'Дата подачи' : 'Плановая дата'} type="date" required {...f.bind('on')} />
        {f.values.status === 'ON_SITE' && <Input label="Время" type="time" {...f.bind('time')} hint="Пусто — сохраним только дату" />}
      </div>
      {f.values.status === 'ON_SITE' && <Select label="Источник" options={[{ value: 'MANUAL', label: 'Сотрудник / охрана' }, { value: 'STATION', label: 'Данные станции' }, { value: 'REQUEST', label: 'По заявке' }]} {...f.bind('source')} />}
      <Textarea label="Примечание" rows={2} {...f.bind('note')} />
    </Drawer>
  );
}

// ════════════ Карточка визита ════════════
type Action = 'supply' | 'move' | 'request-removal' | 'remove' | 'correct' | 'cancel' | 'resolve-incident' | 'weigh' | null;

export function WagonCardPage() {
  const { id } = useParams();
  const { tenantId, base, can } = useWs();
  const q = useQuery({ queryKey: ['rail-visit', tenantId, id], queryFn: () => api<any>(`/t/${tenantId}/rail/visits/${id}`), retry: false });
  const [action, setAction] = useState<Action>(null);
  if (q.isPending) return <PageSkeleton />;
  if (q.isError) return <div className="page"><Link to={`${base}/rail/wagons`} className="link small">← Вагоны</Link><div className="card"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div></div>;
  const v = q.data;
  const edit = can('rail.reconcile', 'rail.confirm_event');
  return (
    <div className="page">
      <Link to={`${base}/rail/wagons`} className="link small" style={{ alignSelf: 'flex-start' }}><ArrowLeft size={14} style={{ verticalAlign: -2 }} /> Вагоны</Link>
      <PageHeader title={<span className="num" style={{ letterSpacing: '0.02em' }}>Вагон {v.number}</span>} sub={<span className="row gap-8 wrap"><StatusChip map={VISIT_STATUS} value={v.status} />{v.track_code && <span className="tag">Путь {v.track_code}</span>}<span className="tag">{v.site_name}</span>{v.overdue && <ErrChip>Срок превышен</ErrChip>}{v.removal_requested && v.status === 'ON_SITE' && <Chip>Ждёт уборки</Chip>}</span>}
        actions={edit && <div className="row gap-8 wrap">
          {v.status === 'EXPECTED' && <><Button variant="primary" icon={<ArrowRight />} onClick={() => setAction('supply')}>Подан</Button><Button icon={<X />} onClick={() => setAction('cancel')}>Отменить</Button></>}
          {v.status === 'ON_SITE' && <>
            <Button variant="primary" icon={<Truck />} onClick={() => setAction('remove')}>Убран</Button>
            <Button icon={<MoveRight />} onClick={() => setAction('move')}>Переставить</Button>
            {!v.removal_requested && <Button icon={<ClipboardList />} onClick={() => setAction('request-removal')}>Запрос уборки</Button>}
          </>}
          {v.status !== 'EXPECTED' && v.status !== 'CANCELLED' && <Button variant="ghost" icon={<Pencil />} onClick={() => setAction('correct')}>Исправить дату</Button>}
          {v.status !== 'EXPECTED' && v.status !== 'CANCELLED' && <Button variant="ghost" icon={<Scale />} onClick={() => setAction('weigh')}>Взвешивание</Button>}
        </div>} />
      {v.incident && <Alert tone="err" title={`Инцидент: ${v.incident}`} action={edit && <Button size="sm" onClick={() => setAction('resolve-incident')}>Разобрать</Button>}>Вагон учитывается как фактически занимающий путь. Расчёты по нему не финализируются до разбора.</Alert>}
      {v.number_issue && <Alert tone="warn" title="Номер зарегистрирован как исключение">{v.number_issue}</Alert>}
      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <div className="card card-pad">
          <dl className="kv">
            <dt>Клиент</dt><dd>{v.client_name ?? <span className="fog">не определён</span>}</dd>
            <dt>Подача</dt><dd>{v.status === 'EXPECTED' ? <>план {fmtDate(v.planned_supply_on)}</> : <FactDate on={v.supplied_on} time={v.supplied_time} precision={v.supplied_precision} />}</dd>
            <dt>Уборка</dt><dd><FactDate on={v.removed_on} time={v.removed_time} precision={v.removed_precision} /></dd>
            <dt>Дней на объекте</dt><dd className="num">{v.days_on_site ?? '—'}{v.stay_limit_days != null && <span className="fog"> · срок по соглашению {v.stay_limit_days} дн.</span>}</dd>
            <dt>Заявка</dt><dd>{v.request_number ?? '—'}</dd>
            <dt>Соглашение</dt><dd>{v.agreement_number ?? <span className="fog">не привязано</span>}</dd>
            {v.disputed && <><dt>Признак</dt><dd><WarnChip>Спорная дата</WarnChip></dd></>}
            {v.note && <><dt>Примечание</dt><dd style={{ whiteSpace: 'pre-line' }}>{v.note}</dd></>}
          </dl>
          {v.supplied_precision === 'DATE_ONLY' && <p className="xs fog" style={{ marginTop: 12 }}>«Только дата» — время факта неизвестно; оно не подставляется как 00:00. Начисления, зависящие от точного времени, по таким записям не финализируются.</p>}
        </div>
        <div className="card">
          <div className="card-head"><div className="card-title">История событий</div></div>
          <ol className="stack" style={{ listStyle: 'none', margin: 0, padding: '8px 0' }}>
            {v.events.map((e: any) => (
              <li key={e.id} className="row gap-12" style={{ padding: '10px 24px', alignItems: 'flex-start' }}>
                <span style={{ width: 8, height: 8, borderRadius: 4, marginTop: 7, flex: 'none', background: e.source === 'INFERRED_FROM_SNAPSHOT' ? 'var(--warn-fg)' : 'var(--ui-primary)' }} />
                <span className="flex-1 stack gap-4">
                  <span><strong>{EVENT[e.type]}</strong>{e.from_track && ` · ${e.from_track}`}{e.to_track && ` → ${e.to_track}`}</span>
                  <span className="small muted"><FactDate on={e.occurred_on} time={e.occurred_time} precision={e.precision} /> · {SOURCE[e.source]}{e.actor && ` · ${e.actor}`}</span>
                  {e.note && <span className="small">{e.note}</span>}
                </span>
              </li>
            ))}
            {!v.events.length && <li><EmptyState title="Событий пока нет" /></li>}
          </ol>
        </div>
      </div>
      <div className="card">
        <div className="card-head"><div className="card-title">Взвешивания</div>{edit && v.status !== 'EXPECTED' && <Button size="sm" icon={<Plus />} onClick={() => setAction('weigh')}>Добавить</Button>}</div>
        {v.weighings.length ? <WeighingTable items={v.weighings} /> : <EmptyState icon={<Scale size={22} />} title="Взвешиваний нет" />}
      </div>
      {v.previous.length > 0 && (
        <div className="card">
          <div className="card-head"><div className="card-title">Предыдущие визиты этого вагона</div></div>
          <table className="table"><tbody>{v.previous.map((p: any) => <tr key={p.id}><td><Link to={`${base}/rail/wagons/${p.id}`} className="link">Визит</Link></td><td><StatusChip map={VISIT_STATUS} value={p.status} /></td><td className="small">{fmtDate(p.supplied_on)} — {fmtDate(p.removed_on)}</td></tr>)}</tbody></table>
        </div>
      )}
      {action && action !== 'weigh' && <VisitActionDrawer visit={v} action={action} onClose={() => setAction(null)} />}
      {action === 'weigh' && <WeighingDrawer visit={v} onClose={() => setAction(null)} />}
    </div>
  );
}

const ACTION_TITLE: Record<string, string> = { supply: 'Вагон подан', move: 'Перестановка на другой путь', 'request-removal': 'Запрос на уборку', remove: 'Вагон убран', correct: 'Исправление даты', cancel: 'Отменить ожидаемый вагон', 'resolve-incident': 'Разбор инцидента' };

function VisitActionDrawer({ visit, action, onClose }: { visit: any; action: Exclude<Action, null | 'weigh'>; onClose: () => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const tracks = useTracks(visit.site_id);
  const clients = useClients();
  const f = useForm({ on: today(), time: '', source: 'MANUAL', note: '', trackId: '', field: 'supplied', reason: '', resolution: '', clientId: visit.client_id ?? '', disputed: false as boolean });
  const m = useMutation({
    mutationFn: () => api(`/t/${tenantId}/rail/visits/${visit.id}/${action}`, {
      body: action === 'cancel' ? { reason: f.values.reason }
        : action === 'correct' ? { field: f.values.field, on: f.values.on, time: f.values.time, reason: f.values.reason, disputed: f.values.disputed }
          : action === 'resolve-incident' ? { resolution: f.values.resolution, clientId: f.values.clientId || undefined }
            : { on: f.values.on, time: f.values.time, source: f.values.source, note: f.values.note, trackId: f.values.trackId || undefined },
    }),
    onSuccess: () => { inv('rail-visit', 'rail-visits', 'rail-overview'); toast('Сохранено'); onClose(); },
    onError: f.fromError,
  });
  const err = m.error as ApiError | null;
  const factual = ['supply', 'move', 'request-removal', 'remove'].includes(action);
  return (
    <Drawer open title={ACTION_TITLE[action]} sub={<span className="mono">{visit.number}</span>} onClose={onClose} dirty={f.dirty}
      footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>Сохранить</Button></>}>
      {err && !Object.keys(err.fields).length && <Alert tone="err">{err.message}</Alert>}
      {(action === 'supply' || action === 'move') && <Select label="Путь" required placeholder="— выберите —" options={(tracks.data ?? []).filter((t) => t.id !== visit.track_id).map((t) => ({ value: t.id, label: `${t.code} · ${t.name}` }))} {...f.bind('trackId')} />}
      {action === 'correct' && (
        <>
          <Select label="Что исправить" options={[{ value: 'supplied', label: 'Дату подачи' }, ...(visit.status === 'REMOVED' ? [{ value: 'removed', label: 'Дату уборки' }] : [])]} {...f.bind('field')} />
          <Alert tone="info">Прежнее значение останется в истории; исправление — отдельное событие с причиной.</Alert>
        </>
      )}
      {(factual || action === 'correct') && (
        <div className="grid grid-2">
          <Input label="Дата факта" type="date" required {...f.bind('on')} />
          <Input label="Время" type="time" {...f.bind('time')} hint="Пусто — только дата" />
        </div>
      )}
      {factual && <Select label="Источник сведений" options={[{ value: 'MANUAL', label: 'Сотрудник / охрана' }, { value: 'STATION', label: 'Данные станции' }, { value: 'REQUEST', label: 'По заявке' }]} {...f.bind('source')} />}
      {factual && <Textarea label="Примечание" rows={2} {...f.bind('note')} />}
      {(action === 'correct' || action === 'cancel') && <Textarea label="Причина" required rows={3} {...f.bind('reason')} />}
      {action === 'correct' && <Checkbox checked={f.values.disputed} onChange={(v) => f.set('disputed', v)}>Дата спорная — не финализировать в расчётах</Checkbox>}
      {action === 'resolve-incident' && (
        <>
          <Alert tone="warn">{visit.incident}</Alert>
          <Select label="Клиент" placeholder="— без изменений —" options={(clients.data ?? []).map((c) => ({ value: c.id, label: c.legal_name }))} {...f.bind('clientId')} />
          <Textarea label="Как разобран" required rows={3} {...f.bind('resolution')} hint="Например: соглашение подписано задним числом не будет; услуги — по разовому договору" />
        </>
      )}
    </Drawer>
  );
}

// ════════════ Взвешивания (RAIL-05) ════════════
function WeighingTable({ items, withWagon }: { items: any[]; withWagon?: boolean }) {
  const { base } = useWs();
  const KIND: Record<string, string> = { ARRIVAL: 'При прибытии', DEPARTURE: 'При отправлении', CONTROL: 'Контрольное', REWEIGH: 'Перевеска' };
  return (
    <div className="table-wrap">
      <table className="table table-cards">
        <thead><tr><th>Дата</th>{withWagon && <th>Вагон</th>}<th>Вид</th><th className="t-right">Брутто</th><th className="t-right">Тара</th><th className="t-right">Нетто</th><th className="t-right">Допустимо</th><th>Акт</th><th>Проверка</th></tr></thead>
        <tbody>{items.map((g) => (
          <tr key={g.id}>
            <td className="small num">{fmtDate(g.weighed_on)}{g.winter_mode && <div className="xs fog">зимний режим</div>}</td>
            {withWagon && <td className="mono" data-label="Вагон"><Link to={`${base}/rail/wagons/${g.visit_id}`} className="link">{g.number}</Link><div className="xs fog">{g.client_name}</div></td>}
            <td data-label="Вид">{KIND[g.kind]}</td>
            {(['gross', 'tare', 'net', 'allowed'] as const).map((k) => <td key={k} className="t-right num" data-label={k}>{g[k] != null ? `${fmtNum(g[k], 3)} ${g.unit === 't' ? 'т' : 'кг'}` : '—'}</td>)}
            <td className="small" data-label="Акт">{g.act_number ?? '—'}{g.performer && <div className="xs fog">{g.performer}</div>}</td>
            <td>{g.check_status === 'DEVIATION' ? <ErrChip>Сверх допустимого</ErrChip> : <OkChip>В норме</OkChip>}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function WeighingDrawer({ visit, onClose }: { visit: any; onClose: () => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const f = useForm({ weighedOn: today(), kind: 'ARRIVAL', unit: 't', gross: '', tare: '', net: '', allowed: '', actNumber: '', performer: '', note: '', winterMode: false as boolean });
  const n = (v: string) => (v.trim() === '' ? null : Number(v.replace(',', '.')));
  const calc = n(f.values.gross) != null && n(f.values.tare) != null ? Math.round((n(f.values.gross)! - n(f.values.tare)!) * 1000) / 1000 : null;
  const m = useMutation({
    mutationFn: () => api<any>(`/t/${tenantId}/rail/weighings`, { body: { ...f.values, visitId: visit.id, gross: n(f.values.gross), tare: n(f.values.tare), net: n(f.values.net), allowed: n(f.values.allowed) } }),
    onSuccess: (r) => { inv('rail-visit', 'rail-weighings'); toast(r.check_status === 'DEVIATION' ? 'Сохранено: вес сверх допустимого — выделено для проверки' : 'Взвешивание сохранено', r.check_status === 'DEVIATION' ? 'err' : 'ok'); onClose(); },
    onError: f.fromError,
  });
  const err = m.error as ApiError | null;
  return (
    <Drawer open title="Взвешивание" sub={<span className="mono">{visit.number}</span>} onClose={onClose} dirty={f.dirty}
      footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>Сохранить</Button></>}>
      {err && !Object.keys(err.fields).length && <Alert tone="err">{err.message}</Alert>}
      <div className="grid grid-2">
        <Input label="Дата" type="date" required {...f.bind('weighedOn')} />
        <Select label="Вид" options={[{ value: 'ARRIVAL', label: 'При прибытии' }, { value: 'DEPARTURE', label: 'При отправлении' }, { value: 'CONTROL', label: 'Контрольное' }, { value: 'REWEIGH', label: 'Перевеска' }]} {...f.bind('kind')} />
        <Input label="Брутто" inputMode="decimal" {...f.bind('gross')} />
        <Input label="Тара" inputMode="decimal" {...f.bind('tare')} />
        <Input label="Нетто" inputMode="decimal" {...f.bind('net')} hint={calc != null ? `По расчёту: ${calc}` : 'Если пусто — посчитаем'} />
        <Input label="Допустимый вес" inputMode="decimal" {...f.bind('allowed')} />
        <Select label="Единица" options={[{ value: 't', label: 'тонны' }, { value: 'kg', label: 'кг' }]} {...f.bind('unit')} />
        <Input label="Номер акта" {...f.bind('actNumber')} />
      </div>
      <Input label="Исполнитель" {...f.bind('performer')} />
      <Checkbox checked={f.values.winterMode} onChange={(v) => f.set('winterMode', v)}>Зимний режим — для акта обязательны тара и допустимый вес</Checkbox>
      <p className="xs fog">Система проверяет арифметику и единицы, но не подменяет результат официальных весов.</p>
    </Drawer>
  );
}

export function WeighingsPage() {
  const { tenantId } = useWs();
  const { filter, sites } = useRailSite();
  const q = useQuery({ queryKey: ['rail-weighings', tenantId, filter], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/rail/weighings?${filter}`) });
  if (!sites.length) return <div className="page"><PageHeader title="Взвешивания" /><NoRailSite /></div>;
  return (
    <div className="page">
      <PageHeader title="Взвешивания" sub="Добавляются из карточки вагона. Отклонения выделяются для проверки." />
      <RailTabs />
      <div className="card">{q.isPending ? <TableSkeleton /> : q.isError ? <ErrorState error={q.error} /> : q.data.items.length ? <WeighingTable items={q.data.items} withWagon /> : <EmptyState icon={<Scale size={22} />} title="Взвешиваний нет" />}</div>
    </div>
  );
}

// ════════════ Заявки подачи/уборки (RAIL-02) ════════════
export function RequestsPage() {
  const { tenantId, can } = useWs();
  const { filter, sites } = useRailSite();
  const [sp, setSp] = useSearchParams();
  const status = sp.get('status') ?? 'OPEN';
  const q = useQuery({ queryKey: ['rail-requests', tenantId, filter, status], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/rail/requests?status=${status === 'ALL' ? '' : status}&${filter}`) });
  const [create, setCreate] = useState(sp.get('new') === '1');
  const [open, setOpen] = useState<string | null>(null);
  if (!sites.length) return <div className="page"><PageHeader title="Заявки" /><NoRailSite /></div>;
  return (
    <div className="page">
      <PageHeader title="Заявки на подачу и уборку" sub="Даты запроса, согласования и факта хранятся отдельно. Согласование фиксируется по фактическому подтверждению станции."
        actions={can('rail.reconcile', 'rail.confirm_event') && <Button variant="primary" icon={<Plus />} onClick={() => setCreate(true)}>Новая заявка</Button>} />
      <RailTabs />
      <div className="card">
        <div style={{ padding: 16, borderBottom: '1px solid var(--ui-border)' }}>
          <div className="tabs" role="tablist">{[['OPEN', 'Открытые'], ['EXECUTED', 'Выполненные'], ['ALL', 'Все']].map(([v, l]) => <button key={v} className="tab" role="tab" aria-selected={status === v} onClick={() => setSp({ status: v })}>{l}</button>)}</div>
        </div>
        {q.isPending ? <TableSkeleton /> : q.isError ? <ErrorState error={q.error} /> : q.data.items.length === 0 ? <EmptyState icon={<ClipboardList size={22} />} title="Заявок нет" /> : (
          <div className="table-wrap">
            <table className="table table-cards">
              <thead><tr><th>Номер</th><th>Тип</th><th>Клиент</th><th className="t-right">Вагонов</th><th>Желаемая / согласованная</th><th>Соглашение</th><th>Статус</th></tr></thead>
              <tbody>{q.data.items.map((r) => (
                <tr key={r.id} className="clickable" onClick={() => setOpen(r.id)}>
                  <td className="cell-main mono">{r.number}<div className="xs fog">{REQ_SOURCE[r.source]}</div></td>
                  <td data-label="Тип">{r.type === 'SUPPLY' ? 'Подача' : 'Уборка'}</td>
                  <td className="small" data-label="Клиент">{r.client_name}</td>
                  <td className="t-right num" data-label="Вагонов">{r.done_count}/{r.expected_count ?? r.wagon_numbers.length}</td>
                  <td className="small" data-label="Даты">{fmtDate(r.desired_on)} / {r.agreed_on ? <strong>{fmtDate(r.agreed_on)}</strong> : <span className="fog">—</span>}</td>
                  <td className="small" data-label="Соглашение">{r.type === 'REMOVAL' ? <span className="fog">не требуется</span> : r.agreement_number ?? <WarnChip>Нет действующего</WarnChip>}</td>
                  <td><StatusChip map={REQ_STATUS} value={r.status} /></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
      {create && <RequestCreateDrawer onClose={() => setCreate(false)} />}
      {open && <RequestDrawer id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function RequestCreateDrawer({ onClose }: { onClose: () => void }) {
  const { tenantId } = useWs();
  const { sites, current } = useRailSite();
  const toast = useToast();
  const clients = useClients();
  const f = useForm({ siteId: current?.id ?? '', type: 'SUPPLY', clientId: '', expectedCount: '', numbers: '', desiredOn: today(), source: 'CLIENT', station: '', note: '' });
  const m = useMutation({
    mutationFn: () => api<any>(`/t/${tenantId}/rail/requests`, { body: { ...f.values, expectedCount: f.values.expectedCount ? Number(f.values.expectedCount) : null, wagonNumbers: parseNumbers(f.values.numbers), station: f.values.station || null } }),
    onSuccess: (r) => { inv('rail-requests', 'rail-overview'); toast(r.agreementFound ? `Заявка ${r.number} создана` : `Заявка ${r.number} создана. Внимание: нет действующего соглашения`, r.agreementFound ? 'ok' : 'err'); onClose(); },
    onError: f.fromError,
  });
  const err = m.error as ApiError | null;
  return (
    <Drawer open title="Новая заявка" onClose={onClose} dirty={f.dirty} footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} disabled={!f.values.clientId} onClick={() => m.mutate()}>Создать</Button></>}>
      {err && !Object.keys(err.fields).length && <Alert tone="err">{err.message}</Alert>}
      {sites.length > 1 && <Select label="Объект" options={sites.map((s) => ({ value: s.id, label: s.name }))} {...f.bind('siteId')} />}
      <div className="tabs" role="tablist">
        <button className="tab" role="tab" aria-selected={f.values.type === 'SUPPLY'} onClick={() => f.set('type', 'SUPPLY')}>Подача</button>
        <button className="tab" role="tab" aria-selected={f.values.type === 'REMOVAL'} onClick={() => f.set('type', 'REMOVAL')}>Уборка</button>
      </div>
      <Select label="Клиент" required placeholder="— выберите —" options={(clients.data ?? []).map((c) => ({ value: c.id, label: c.legal_name }))} {...f.bind('clientId')} />
      <div className="grid grid-2">
        <Input label="Желаемая дата" type="date" {...f.bind('desiredOn')} />
        <Input label="Ожидаемое кол-во" type="number" min={1} {...f.bind('expectedCount')} />
      </div>
      <Textarea label="Номера вагонов" rows={3} className="mono" {...f.bind('numbers')} hint="Через пробел, запятую или с новой строки; если известны" />
      <div className="grid grid-2">
        <Select label="Источник заявки" options={Object.entries(REQ_SOURCE).map(([value, label]) => ({ value, label }))} {...f.bind('source')} />
        <Input label="Станция" {...f.bind('station')} hint="По умолчанию — из объекта" />
      </div>
      <Textarea label="Примечание" rows={2} {...f.bind('note')} />
    </Drawer>
  );
}

function RequestDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { tenantId, base, can } = useWs();
  const toast = useToast();
  const q = useQuery({ queryKey: ['rail-request', tenantId, id], queryFn: () => api<any>(`/t/${tenantId}/rail/requests/${id}`) });
  const [to, setTo] = useState<string | null>(null);
  const f = useForm({ agreedOn: today(), stationConfirmation: '', reason: '' });
  const m = useMutation({
    mutationFn: () => api(`/t/${tenantId}/rail/requests/${id}/transition`, { body: { to, ...(to === 'COORDINATED' ? { agreedOn: f.values.agreedOn, stationConfirmation: f.values.stationConfirmation } : {}), reason: f.values.reason || null } }),
    onSuccess: () => { inv('rail-request', 'rail-requests', 'rail-overview'); toast('Статус заявки обновлён'); setTo(null); f.reset({ agreedOn: today(), stationConfirmation: '', reason: '' }); },
    onError: f.fromError,
  });
  const r = q.data;
  const NEXT: Record<string, [string, string][]> = {
    DRAFT: [['RECEIVED', 'Принять']], RECEIVED: [['CHECKING', 'На проверку'], ['REJECTED', 'Отклонить']], CHECKING: [['COORDINATED', 'Согласовано станцией'], ['REJECTED', 'Отклонить']],
    COORDINATED: [['PARTIALLY_EXECUTED', 'Выполнена частично'], ['EXECUTED', 'Выполнена']], PARTIALLY_EXECUTED: [['EXECUTED', 'Выполнена']],
  };
  const cancellable = r && ['DRAFT', 'RECEIVED', 'CHECKING', 'COORDINATED', 'PARTIALLY_EXECUTED'].includes(r.status);
  const err = m.error as ApiError | null;
  return (
    <Drawer open title={r ? `Заявка ${r.number}` : 'Заявка'} sub={r && `${r.type === 'SUPPLY' ? 'Подача' : 'Уборка'} · ${r.client_name}`} onClose={onClose}>
      {!r ? <Skeleton h={200} /> : (
        <>
          <div className="row gap-8 wrap"><StatusChip map={REQ_STATUS} value={r.status} />{r.type === 'SUPPLY' && !r.agreement_number && <WarnChip>Нет действующего соглашения</WarnChip>}</div>
          <dl className="kv">
            <dt>Станция</dt><dd>{r.station ?? '—'}</dd>
            <dt>Желаемая дата</dt><dd>{fmtDate(r.desired_on)}</dd>
            <dt>Согласовано на</dt><dd>{r.agreed_on ? fmtDate(r.agreed_on) : '—'}{r.station_confirmation && <div className="xs fog">Подтвердил: {r.station_confirmation}</div>}</dd>
            <dt>Соглашение</dt><dd>{r.agreement_number ?? (r.type === 'SUPPLY' ? <span className="fog">не найдено</span> : <span className="fog">не требуется</span>)}</dd>
            <dt>Источник</dt><dd>{REQ_SOURCE[r.source]}</dd>
            {r.status_reason && <><dt>Причина</dt><dd>{r.status_reason}</dd></>}
            {r.note && <><dt>Примечание</dt><dd>{r.note}</dd></>}
          </dl>
          <div className="field"><span className="field-label">Вагоны — результат по каждому</span>
            {r.wagon_numbers.length === 0 && r.visits.length === 0 ? <span className="small muted">Номера не указаны · ожидается {r.expected_count}</span> : (
              <div className="stack gap-4">
                {r.wagon_numbers.map((n: string) => { const v = r.visits.find((x: any) => x.number === n); return <div key={n} className="row between small"><span className="mono">{n}</span>{v ? <Link className="link" to={`${base}/rail/wagons/${v.id}`}><StatusChip map={VISIT_STATUS} value={v.status} /></Link> : <span className="fog">нет факта</span>}</div>; })}
                {r.visits.filter((v: any) => !r.wagon_numbers.includes(v.number)).map((v: any) => <div key={v.id} className="row between small"><span className="mono">{v.number}</span><StatusChip map={VISIT_STATUS} value={v.status} /></div>)}
              </div>
            )}
          </div>
          {can('rail.reconcile', 'rail.confirm_event') && (NEXT[r.status] || cancellable) && (
            <div className="card card-pad stack gap-12" style={{ background: 'var(--ui-subtle)' }}>
              <div className="row gap-8 wrap">
                {(NEXT[r.status] ?? []).map(([s, l]) => <Button key={s} size="sm" variant={to === s ? 'primary' : 'secondary'} onClick={() => setTo(s)}>{l}</Button>)}
                {cancellable && <Button size="sm" variant={to === 'CANCELLED' ? 'primary' : 'ghost'} onClick={() => setTo('CANCELLED')}>Отменить</Button>}
              </div>
              {to === 'COORDINATED' && (
                <>
                  <Input label="Согласованная дата" type="date" required {...f.bind('agreedOn')} />
                  <Input label="Кто и как подтвердил на станции" required {...f.bind('stationConfirmation')} placeholder="Приёмосдатчик Иванов, телефон" />
                </>
              )}
              {to && ['CANCELLED', 'REJECTED', 'PARTIALLY_EXECUTED'].includes(to) && <Textarea label={to === 'PARTIALLY_EXECUTED' ? 'Комментарий' : 'Причина'} required={to !== 'PARTIALLY_EXECUTED'} rows={2} {...f.bind('reason')} />}
              {to === 'CANCELLED' && <p className="xs fog">Отмена заявки не удаляет совершённые операции по вагонам.</p>}
              {err && !Object.keys(err.fields).length && <Alert tone="err">{err.message}</Alert>}
              {to && <div className="row gap-8"><Button variant="primary" size="sm" loading={m.isPending} onClick={() => m.mutate()}>Подтвердить</Button><Button size="sm" variant="ghost" onClick={() => setTo(null)}>Отмена</Button></div>}
            </div>
          )}
          {r.history.length > 0 && (
            <div className="field"><span className="field-label"><History size={14} /> История</span>
              {r.history.map((h: any, i: number) => <div key={i} className="small row between gap-8"><span>{h.action.replace('rail_request.', '') === 'created' ? 'Создана' : (REQ_STATUS[h.changes?.to]?.[0] ?? h.action)}{h.reason && <span className="fog"> — {h.reason}</span>}</span><span className="xs fog">{h.actor} · {fmtDateTime(h.created_at)}</span></div>)}
            </div>
          )}
        </>
      )}
    </Drawer>
  );
}

// ════════════ Перепись и сверка (RAIL-04) ════════════
export function CensusListPage() {
  const { tenantId, base, can } = useWs();
  const { sites, current, filter } = useRailSite();
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const toast = useToast();
  const q = useQuery({ queryKey: ['rail-snapshots', tenantId, filter], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/rail/snapshots?${filter}`) });
  const [form, setForm] = useState(sp.get('new') === '1');
  const [on, setOn] = useState(today());
  const [shiftV, setShift] = useState('DAY');
  const [siteId, setSiteId] = useState(current?.id ?? '');
  const create = useMutation({
    mutationFn: () => api<{ id: string; existing?: boolean }>(`/t/${tenantId}/rail/snapshots`, { body: { siteId, on, shift: shiftV } }),
    onSuccess: (r) => { if (r.existing) toast('Перепись на эту смену уже есть — открываем её'); nav(`${base}/rail/reconciliation/${r.id}`); },
  });
  const [jOn, setJOn] = useState(today());
  if (!sites.length) return <div className="page"><PageHeader title="Перепись" /><NoRailSite /></div>;
  return (
    <div className="page">
      <PageHeader title="Ежедневная перепись" sub="Номера по путям → сравнение с последним подтверждённым положением → предложения событий → проверка и применение. Применение атомарно и не создаёт дублей."
        actions={can('rail.reconcile') && <Button variant="primary" icon={<Plus />} onClick={() => setForm(true)}>Новая перепись</Button>} />
      <RailTabs />
      {form && (
        <div className="card card-pad stack gap-16" data-tour="census-form">
          <div className="card-title">Новая перепись</div>
          <div className="grid grid-3">
            {sites.length > 1 && <Select label="Объект" options={sites.map((s) => ({ value: s.id, label: s.name }))} value={siteId} onChange={(e) => setSiteId(e.target.value)} />}
            <Input label="Дата" type="date" value={on} max={today()} onChange={(e) => setOn(e.target.value)} />
            <Select label="Смена" options={[{ value: 'DAY', label: 'Дневная' }, { value: 'NIGHT', label: 'Ночная' }]} value={shiftV} onChange={(e) => setShift(e.target.value)} />
          </div>
          {create.error && <Alert tone="err">{(create.error as ApiError).message}</Alert>}
          <div className="row gap-8"><Button variant="primary" loading={create.isPending} onClick={() => create.mutate()} icon={<ArrowRight />}>Начать</Button><Button variant="ghost" onClick={() => setForm(false)}>Отмена</Button></div>
        </div>
      )}
      <div className="card">
        <div className="card-head">
          <div className="card-title">Переписи</div>
          {current && (
            <div className="row gap-8">
              <input type="date" className="input" style={{ height: 36, width: 160 }} value={jOn} onChange={(e) => setJOn(e.target.value)} aria-label="Дата разноски" />
              <a className="btn btn-sm btn-secondary" href={`/api/t/${tenantId}/rail/journal.csv?siteId=${current.id}&on=${jOn}`}><Download />Разноска CSV</a>
            </div>
          )}
        </div>
        {q.isPending ? <TableSkeleton /> : q.isError ? <ErrorState error={q.error} /> : q.data.items.length === 0 ? <EmptyState icon={<CheckCircle2 size={22} />} title="Переписей ещё не было" text="Начните с переписи на сегодня: введите номера по каждому пути." /> : (
          <div className="table-wrap">
            <table className="table table-cards">
              <thead><tr><th>Дата</th><th>Объект</th><th>Проверено путей</th><th>Итог</th><th>Статус</th></tr></thead>
              <tbody>{q.data.items.map((s) => (
                <tr key={s.id} className="clickable" onClick={() => nav(`${base}/rail/reconciliation/${s.id}`)}>
                  <td className="cell-main">{fmtDate(s.snapshot_on)}<div className="xs fog">{s.shift === 'NIGHT' ? 'ночная смена' : 'дневная смена'}</div></td>
                  <td className="small" data-label="Объект">{s.site_name}</td>
                  <td className="num" data-label="Проверено">{s.checked_tracks} из {s.total_tracks}</td>
                  <td className="small muted" data-label="Итог">{s.summary ? `Применено ${s.summary.applied ?? 0}${s.summary.skipped ? `, отложено ${s.summary.skipped}` : ''}${s.summary.conflicts ? `, конфликтов ${s.summary.conflicts}` : ''}` : '—'}</td>
                  <td>{s.status === 'APPLIED' ? <OkChip>Применена {s.applied_by_name ? `· ${s.applied_by_name}` : ''}</OkChip> : <WarnChip>Черновик</WarnChip>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export function CensusPage() {
  const { id } = useParams();
  const { tenantId, base, can } = useWs();
  const toast = useToast();
  const q = useQuery({ queryKey: ['rail-snapshot', tenantId, id], queryFn: () => api<any>(`/t/${tenantId}/rail/snapshots/${id}`) });
  const clients = useClients();
  const [decisions, setDecisions] = useState<Record<string, { apply: boolean; on?: string; clientId?: string }>>({});
  const [confirm, setConfirm] = useState(false);
  const apply = useMutation({
    mutationFn: () => api<any>(`/t/${tenantId}/rail/snapshots/${id}/apply`, { body: { decisions: Object.entries(decisions).map(([key, d]) => ({ key, apply: d.apply, on: d.on, clientId: d.clientId || null })) } }),
    onSuccess: (r) => { inv('rail-snapshot', 'rail-snapshots', 'rail-overview', 'rail-visits', 'rail-disc'); setConfirm(false); toast(r.alreadyApplied ? 'Перепись уже была применена — дублей не создано' : `Применено событий: ${r.summary.applied}`); },
  });
  if (q.isPending) return <PageSkeleton />;
  if (q.isError) return <div className="page"><div className="card"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div></div>;
  const s = q.data;
  const draft = s.status === 'DRAFT';
  const editable = draft && can('rail.reconcile');
  const actionable = (s.diff?.items ?? []).filter((i: any) => ['NEW', 'MOVED', 'MISSING'].includes(i.kind));
  const trackCode = (tid: string | null) => s.tracks.find((t: any) => t.id === tid)?.code ?? '—';
  return (
    <div className="page">
      <Link to={`${base}/rail/reconciliation`} className="link small" style={{ alignSelf: 'flex-start' }}><ArrowLeft size={14} style={{ verticalAlign: -2 }} /> Переписи</Link>
      <PageHeader title={`Перепись ${fmtDate(s.snapshot_on)}`} sub={<>{s.site_name} · {s.shift === 'NIGHT' ? 'ночная' : 'дневная'} смена. {s.lastApplied ? <>Последнее подтверждённое положение — перепись {fmtDate(s.lastApplied.on)}, применена {fmtDateTime(s.lastApplied.applied_at)}.</> : 'Подтверждённого положения ещё нет.'}</>}
        actions={draft ? <WarnChip>Черновик</WarnChip> : <OkChip>Применена {fmtDateTime(s.applied_at)}</OkChip>} />
      {!draft && s.summary && <Alert tone="ok" title="Перепись применена">Событий: {s.summary.applied ?? 0}. Отложено в расхождения: {s.summary.skipped ?? 0}. Конфликтов: {s.summary.conflicts ?? 0}. Повторное применение не создаст дублей.</Alert>}
      <section className="stack gap-12">
        <h2 className="section-title">1. Номера по путям</h2>
        <p className="small muted">Отметьте «Путь проверен», даже если он пуст. Непроверенный путь не считается пустым — по нему уборка не предлагается.</p>
        <div className="grid grid-2" data-tour="census-tracks">
          {s.tracks.map((t: any) => <TrackCensus key={t.id} snapId={s.id} track={t} current={s.current.filter((c: any) => c.track_id === t.id).map((c: any) => c.number)} editable={editable} />)}
        </div>
      </section>
      {draft && s.diff && (
        <section className="stack gap-12">
          <div className="row between wrap gap-8">
            <h2 className="section-title">2. Сравнение и предложения</h2>
            <div className="row gap-8 wrap">
              {(['NEW', 'MOVED', 'MISSING', 'DUPLICATE', 'NOT_CHECKED', 'UNCHANGED'] as const).map((k) => s.diff.summary[k] ? <span key={k} className="small"><StatusChip map={DIFF} value={k} /> <span className="num">{s.diff.summary[k]}</span></span> : null)}
            </div>
          </div>
          {s.diff.summary.uncheckedTracks > 0 && <Alert tone="warn">Не проверено путей: {s.diff.summary.uncheckedTracks}. Вагоны на них остаются как есть.</Alert>}
          <div className="card">
            {s.diff.items.length === 0 ? <EmptyState title="Нет данных для сравнения" text="Введите номера хотя бы по одному пути." /> : (
              <div className="table-wrap">
                <table className="table table-cards">
                  <thead><tr><th>Вагон</th><th>Результат</th><th>Путь</th><th>Предполагаемая дата</th><th>Клиент (для новых)</th><th>Применить</th></tr></thead>
                  <tbody>{s.diff.items.map((it: any) => {
                    const d = decisions[it.key] ?? { apply: true };
                    const act = ['NEW', 'MOVED', 'MISSING'].includes(it.kind);
                    return (
                      <tr key={it.key} className={cx(!act && 'inactive')}>
                        <td className="cell-main mono">{it.number}{it.numberIssue && <div><WarnChip>{it.numberIssue}</WarnChip></div>}</td>
                        <td data-label="Результат"><StatusChip map={DIFF} value={it.kind} /><div className="xs fog">{DIFF[it.kind][2]}</div></td>
                        <td className="mono small" data-label="Путь">{it.kind === 'MOVED' ? `${trackCode(it.fromTrackId)} → ${trackCode(it.trackId)}` : it.kind === 'DUPLICATE' ? it.tracks.map(trackCode).join(', ') : trackCode(it.trackId)}</td>
                        <td data-label="Дата">{act ? <input type="date" className="input" style={{ height: 36, width: 160 }} value={d.on ?? it.proposedOn} max={s.snapshot_on} disabled={!editable || !d.apply}
                          onChange={(e) => setDecisions((x) => ({ ...x, [it.key]: { ...d, on: e.target.value } }))} aria-label={`Дата для ${it.number}`} /> : <span className="fog">—</span>}
                          {act && <div className="xs fog">только дата · уточнить у станции</div>}</td>
                        <td data-label="Клиент">{it.kind === 'NEW' && !it.expectedVisitId ? (
                          <select className="select" style={{ height: 36 }} value={d.clientId ?? ''} disabled={!editable || !d.apply} onChange={(e) => setDecisions((x) => ({ ...x, [it.key]: { ...d, clientId: e.target.value } }))} aria-label={`Клиент для ${it.number}`}>
                            <option value="">— не определён —</option>{(clients.data ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.legal_name}</option>)}
                          </select>) : it.expectedVisitId ? <span className="small muted">по ожидаемому визиту</span> : <span className="fog">—</span>}</td>
                        <td>{act ? <Checkbox checked={d.apply} disabled={!editable} onChange={(v) => setDecisions((x) => ({ ...x, [it.key]: { ...d, apply: v } }))}>{d.apply ? 'Да' : 'В расхождения'}</Checkbox> : it.kind === 'DUPLICATE' ? <span className="small">в расхождения</span> : null}</td>
                      </tr>
                    );
                  })}</tbody>
                </table>
              </div>
            )}
          </div>
          {editable && can('rail.confirm_event') && (
            <div className="row between wrap gap-12">
              <span className="small muted">Будет применено: {actionable.filter((i: any) => (decisions[i.key]?.apply ?? true)).length}; в расхождения: {actionable.filter((i: any) => decisions[i.key]?.apply === false).length + (s.diff.summary.DUPLICATE ?? 0)}</span>
              <Button variant="primary" icon={<Check />} onClick={() => setConfirm(true)} data-tour="census-apply">Применить перепись</Button>
            </div>
          )}
          {editable && !can('rail.confirm_event') && <Alert tone="info">Применить перепись может сотрудник с правом подтверждения событий.</Alert>}
        </section>
      )}
      <ConfirmDialog open={confirm} title="Применить перепись?" text="Принятые предложения станут событиями с источником «по переписи» и точностью «только дата». После применения перепись не редактируется."
        confirmLabel="Применить" loading={apply.isPending} error={(apply.error as ApiError)?.message} onClose={() => setConfirm(false)} onConfirm={() => apply.mutate()} />
    </div>
  );
}

function TrackCensus({ snapId, track, current, editable }: { snapId: string; track: any; current: string[]; editable: boolean }) {
  const { tenantId } = useWs();
  const [text, setText] = useState(track.numbers.join('\n'));
  const [checked, setChecked] = useState<boolean>(track.checked);
  const [saved, setSaved] = useState(true);
  useEffect(() => { setText(track.numbers.join('\n')); setChecked(track.checked); }, [track.numbers.join(','), track.checked]);
  const m = useMutation({
    mutationFn: (v: { checked: boolean; numbers: string[] }) => api(`/t/${tenantId}/rail/snapshots/${snapId}/tracks/${track.id}`, { method: 'PUT', body: v }),
    onSuccess: () => { setSaved(true); queryClient.invalidateQueries({ queryKey: ['rail-snapshot'] }); },
  });
  const save = (c = checked) => m.mutate({ checked: c, numbers: parseNumbers(text) });
  const nums = parseNumbers(text);
  return (
    <div className="card card-pad stack gap-12">
      <div className="row between gap-8">
        <div><strong className="mono">{track.code}</strong> · {track.name}</div>
        {track.checked ? <OkChip>Проверен{nums.length ? ` · ${nums.length}` : ' · пуст'}</OkChip> : <NeutralChip>Не проверен</NeutralChip>}
      </div>
      <div className="xs fog">По учёту сейчас: {current.length ? current.map((n) => <span key={n} className="mono">{n} </span>) : 'пусто'}</div>
      <textarea className="textarea mono" rows={Math.max(3, Math.min(8, nums.length + 1))} value={text} disabled={!editable} placeholder="Номера через пробел или с новой строки"
        onChange={(e) => { setText(e.target.value); setSaved(false); }} onBlur={() => !saved && save()} aria-label={`Номера на пути ${track.code}`} inputMode="numeric" />
      <div className="row between gap-8 wrap">
        <Checkbox checked={checked || nums.length > 0} disabled={!editable || nums.length > 0} onChange={(v) => { setChecked(v); save(v); }}>{nums.length ? 'Путь проверен' : 'Путь проверен и пуст'}</Checkbox>
        {editable && <Button size="sm" variant={saved ? 'ghost' : 'secondary'} loading={m.isPending} onClick={() => save()}>{saved ? 'Сохранено' : 'Сохранить'}</Button>}
      </div>
      {m.error && <div className="field-error">{(m.error as ApiError).message}</div>}
    </div>
  );
}

// ════════════ Трёхсторонние соглашения (RAIL-01) ════════════
export function AgreementsPage() {
  const { tenantId, can } = useWs();
  const { filter, sites } = useRailSite();
  const q = useQuery({ queryKey: ['rail-agreements', tenantId, filter], queryFn: () => api<any>(`/t/${tenantId}/rail/agreements?${filter}`) });
  const [edit, setEdit] = useState<any | null>(null);
  const [open, setOpen] = useState<any | null>(null);
  if (!sites.length) return <div className="page"><PageHeader title="Соглашения" /><NoRailSite /></div>;
  const manage = can('rail.confirm_event', 'contract.manage');
  return (
    <div className="page">
      <PageHeader title="Трёхсторонние соглашения" sub="Клиент — предприятие — станция. Без действующего соглашения заявку подачи согласовать нельзя; фактически прибывший вагон регистрируется с инцидентом."
        actions={manage && <Button variant="primary" icon={<Plus />} onClick={() => setEdit({})}>Новое соглашение</Button>} />
      <RailTabs />
      <div className="card">
        {q.isPending ? <TableSkeleton /> : q.isError ? <ErrorState error={q.error} /> : q.data.items.length === 0 ? <EmptyState icon={<FileSignature size={22} />} title="Соглашений нет" /> : (
          <div className="table-wrap">
            <table className="table table-cards">
              <thead><tr><th>Номер</th><th>Клиент</th><th>Станция</th><th>Период</th><th>Подписи</th><th>Срок стоянки</th><th>Статус</th></tr></thead>
              <tbody>{q.data.items.map((a: any) => (
                <tr key={a.id} className="clickable" onClick={() => setOpen(a)}>
                  <td className="cell-main">{a.number}{sites.length > 1 && <div className="xs fog">{a.site_name}</div>}</td>
                  <td className="small" data-label="Клиент">{a.client_name}</td>
                  <td className="small" data-label="Станция">{a.station}</td>
                  <td className="small num" data-label="Период">{fmtDate(a.valid_from)} — {fmtDate(a.valid_to)}{a.days_left != null && a.days_left >= 0 && a.days_left <= 30 && <div><WarnChip>Осталось {a.days_left} {plural(a.days_left, 'день', 'дня', 'дней')}</WarnChip></div>}</td>
                  <td data-label="Подписи"><Signatures a={a} /></td>
                  <td className="small" data-label="Стоянка">{a.stay_limit_days != null ? `${a.stay_limit_days} дн.` : '—'}</td>
                  <td><StatusChip map={AGR_STATUS} value={a.effective_status} /></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
      {edit && <AgreementDrawer item={edit} onClose={() => setEdit(null)} />}
      {open && <AgreementCard a={q.data.items.find((x: any) => x.id === open.id) ?? open} onEdit={() => { setEdit(open); setOpen(null); }} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Signatures({ a }: { a: any }) {
  const p: [string, string | null][] = [['Мы', a.signed_provider_on], ['Клиент', a.signed_client_on], ['Станция', a.signed_station_on]];
  return <div className="row gap-4 wrap">{p.map(([l, d]) => <span key={l} className={cx('chip', d ? 'chip-ok' : '')} title={d ? `Подписано ${fmtDate(d)}` : 'Не подписано'}>{d ? <Check aria-hidden /> : <CircleDashed aria-hidden />}{l}</span>)}</div>;
}

function AgreementDrawer({ item, onClose }: { item: any; onClose: () => void }) {
  const { tenantId } = useWs();
  const { sites, current } = useRailSite();
  const toast = useToast();
  const clients = useClients();
  const legal = useQuery({ queryKey: ['legal', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/legal-entities`) });
  const isNew = !item.id;
  const year = today().slice(0, 4);
  const site = sites.find((s) => s.id === (item.site_id ?? current?.id));
  const f = useForm({
    siteId: item.site_id ?? current?.id ?? '', clientId: item.client_id ?? '', legalEntityId: item.legal_entity_id ?? '', number: item.number ?? '', station: item.station ?? (site as any)?.station ?? '',
    validFrom: item.valid_from ?? `${year}-01-01`, validTo: item.valid_to ?? `${year}-12-31`, stayLimitDays: item.stay_limit_days != null ? String(item.stay_limit_days) : '', originalLocation: item.original_location ?? '', note: item.note ?? '',
  });
  const m = useMutation({
    mutationFn: () => api(isNew ? `/t/${tenantId}/rail/agreements` : `/t/${tenantId}/rail/agreements/${item.id}`, { method: isNew ? 'POST' : 'PUT', body: { ...f.values, legalEntityId: f.values.legalEntityId || null, stayLimitDays: f.values.stayLimitDays ? Number(f.values.stayLimitDays) : null, version: item.version } }),
    onSuccess: () => { inv('rail-agreements', 'rail-overview'); toast('Сохранено'); onClose(); },
    onError: f.fromError,
  });
  const err = m.error as ApiError | null;
  return (
    <Drawer open title={isNew ? 'Новое соглашение' : `Соглашение ${item.number}`} onClose={onClose} dirty={f.dirty}
      footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} disabled={!f.values.clientId} onClick={() => m.mutate()}>Сохранить</Button></>}>
      {err && !Object.keys(err.fields).length && <Alert tone="err">{err.message}</Alert>}
      {sites.length > 1 && <Select label="Объект" options={sites.map((s) => ({ value: s.id, label: s.name }))} {...f.bind('siteId')} />}
      <Select label="Клиент" required placeholder="— выберите —" options={(clients.data ?? []).map((c) => ({ value: c.id, label: c.legal_name }))} {...f.bind('clientId')} />
      <Select label="Наше юрлицо" placeholder="— не указано —" options={(legal.data?.items ?? []).filter((l) => l.is_active).map((l) => ({ value: l.id, label: l.name }))} {...f.bind('legalEntityId')} />
      <div className="grid grid-2">
        <Input label="Номер" required {...f.bind('number')} />
        <Input label="Станция" required {...f.bind('station')} />
        <Input label="Действует с" type="date" required {...f.bind('validFrom')} />
        <Input label="по" type="date" required {...f.bind('validTo')} />
      </div>
      <Input label="Срок стоянки вагона, дней" type="number" min={0} {...f.bind('stayLimitDays')} hint="Используется для признака «срок превышен». Не создаёт начисление." />
      <Input label="Где хранится оригинал" {...f.bind('originalLocation')} />
      <Textarea label="Примечание" rows={2} {...f.bind('note')} />
    </Drawer>
  );
}

function AgreementCard({ a, onClose, onEdit }: { a: any; onClose: () => void; onEdit: () => void }) {
  const { tenantId, can } = useWs();
  const toast = useToast();
  const [on, setOn] = useState(today());
  const [term, setTerm] = useState(false);
  const cmd = useMutation({
    mutationFn: ({ c, body }: { c: string; body?: any }) => api(`/t/${tenantId}/rail/agreements/${a.id}/${c}`, { body: body ?? {} }),
    onSuccess: () => { inv('rail-agreements', 'rail-overview'); toast('Сохранено'); setTerm(false); },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  const manage = can('rail.confirm_event', 'contract.manage') && a.status !== 'TERMINATED';
  const parties: [string, string, string | null][] = [['PROVIDER', 'Наше предприятие', a.signed_provider_on], ['CLIENT', 'Клиент', a.signed_client_on], ['STATION', 'Станция', a.signed_station_on]];
  return (
    <Drawer open title={`Соглашение ${a.number}`} sub={a.client_name} onClose={onClose}
      footer={manage ? <><Button variant="danger" style={{ marginRight: 'auto' }} onClick={() => setTerm(true)}>Расторгнуть</Button><Button icon={<Pencil />} onClick={onEdit}>Изменить</Button></> : undefined}>
      <StatusChip map={AGR_STATUS} value={a.effective_status} />
      <dl className="kv">
        <dt>Станция</dt><dd>{a.station}</dd>
        <dt>Период</dt><dd>{fmtDate(a.valid_from)} — {fmtDate(a.valid_to)}</dd>
        <dt>Наше юрлицо</dt><dd>{a.legal_entity_name ?? '—'}</dd>
        <dt>Срок стоянки</dt><dd>{a.stay_limit_days != null ? `${a.stay_limit_days} дн.` : '—'}</dd>
        <dt>Оригинал</dt><dd>{a.original_location ?? '—'}</dd>
        <dt>Передано диспетчеру</dt><dd>{a.handed_to_dispatcher_on ? fmtDate(a.handed_to_dispatcher_on) : '—'}</dd>
        {a.terminated_reason && <><dt>Причина расторжения</dt><dd>{a.terminated_reason}</dd></>}
      </dl>
      <div className="field">
        <span className="field-label">Подписи сторон</span>
        {manage && <Input label="Дата отметки" type="date" value={on} onChange={(e) => setOn(e.target.value)} />}
        {parties.map(([p, l, d]) => (
          <div key={p} className="row between gap-8" style={{ padding: '8px 0', borderBottom: '1px solid var(--ui-border)' }}>
            <span>{l}</span>
            {d ? <OkChip>Подписано {fmtDate(d)}</OkChip> : manage ? <Button size="sm" loading={cmd.isPending} onClick={() => cmd.mutate({ c: 'sign', body: { party: p, on } })}>Отметить подпись</Button> : <NeutralChip>Нет</NeutralChip>}
          </div>
        ))}
      </div>
      {manage && (
        <div className="row gap-8 wrap">
          {a.status === 'DRAFT' && <Button size="sm" onClick={() => cmd.mutate({ c: 'send' })}>Отправлено клиенту</Button>}
          {a.status === 'SIGNED_PENDING_CHECK' && <Button size="sm" variant="primary" icon={<Check />} onClick={() => cmd.mutate({ c: 'activate' })}>Проверено — действует</Button>}
          {!a.handed_to_dispatcher_on && <Button size="sm" variant="ghost" onClick={() => cmd.mutate({ c: 'handover', body: { on } })}>Передано грузовому диспетчеру</Button>}
        </div>
      )}
      <p className="xs fog">Юридическую силу скана или ЭДО определяет согласованный правовой процесс, а не сам факт загрузки.</p>
      <ConfirmDialog open={term} title="Расторгнуть соглашение?" reasonLabel="Причина" confirmLabel="Расторгнуть" loading={cmd.isPending} onClose={() => setTerm(false)} onConfirm={(reason) => cmd.mutate({ c: 'terminate', body: { reason } })} />
    </Drawer>
  );
}

export { Undo2, useMemo };
