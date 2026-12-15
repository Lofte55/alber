import { useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useNavigate, useParams, useSearchParams } from 'react-router';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import {
  Building2, Check, Inbox, LogOut, X, Pause, Play, Mail, LayoutDashboard, Users, History, Search, ShieldCheck, KeyRound, Lock, Unlock,
  MonitorX, UserPlus, Eye, ArrowLeft, Pencil, ShieldOff, Send, Ban,
} from 'lucide-react';
import { api, ApiError, queryClient } from '../api';
import { logout, useMe } from '../auth';
import { Brand } from './public';
import { AUDIT_LABEL } from './directory';
import { PlatformTenantOccupancy } from './occupancy';
import {
  Alert, Button, Checkbox, Chip, ConfirmDialog, Drawer, EmptyState, ErrorState, ErrChip, Input, MfaBadge, NeutralChip, OkChip, PageHeader, Select,
  TableSkeleton, Textarea, WarnChip, useToast,
} from '../ui';
import { t, fmtDate, fmtDateTime, fmtNum } from '../i18n';

/**
 * Админка платформы. Грузовые данные предприятий здесь не показываются — только счётчики.
 * Просмотр данных — через временный журналируемый доступ поддержки. Каждое изменение — с причиной.
 */
const inv = (...k: unknown[]) => queryClient.invalidateQueries({ queryKey: k });
const actionLabel = (a: string) => AUDIT_LABEL[a] ?? a;

export function PlatformLayout() {
  const me = useMe();
  const ws = me.data?.workspaces ?? [];
  if (me.data?.user && !me.data.user.isPlatformAdmin) return <div className="page"><Alert tone="err">Раздел только для администраторов платформы</Alert></div>;
  const tabs: [string, string, ReactNode][] = [
    ['/platform-admin', 'Обзор', <LayoutDashboard size={15} />], ['/platform-admin/requests', 'Заявки', <Inbox size={15} />],
    ['/platform-admin/tenants', 'Предприятия', <Building2 size={15} />], ['/platform-admin/users', 'Пользователи', <Users size={15} />],
    ['/platform-admin/audit', 'Журнал', <History size={15} />],
  ];
  return (
    <div style={{ minHeight: '100vh' }}>
      <header className="topbar">
        <Brand />
        <Chip tone="dark">Платформа</Chip>
        <span className="flex-1" />
        {ws.length > 0 && <Link to={ws.length > 1 ? '/select-workspace' : `/app/${ws[0].id}/dashboard`} className="btn btn-ghost btn-sm">В кабинет предприятия</Link>}
        <Button variant="ghost" size="sm" icon={<LogOut />} onClick={logout}>Выйти</Button>
      </header>
      <div className="page" style={{ paddingBottom: 0 }}>
        <nav className="tabs" aria-label="Разделы админки">
          {tabs.map(([to, label, icon]) => <NavLink key={to} to={to} end={to === '/platform-admin'} className="tab">{icon}{label}</NavLink>)}
        </nav>
      </div>
      <Outlet />
    </div>
  );
}

/** Одно действие с причиной: сброс пароля, блокировка, отзыв и т. п. */
interface Act { title: string; text?: string; confirm: string; url: string; method?: 'POST' | 'PUT'; body?: Record<string, unknown>; done: string; reasonKey?: string; invalidate: unknown[][] }
function useReasonAction() {
  const toast = useToast();
  const [act, setAct] = useState<Act | null>(null);
  const m = useMutation({
    mutationFn: ({ a, reason }: { a: Act; reason: string }) => api(a.url, { method: a.method ?? 'POST', body: { ...a.body, [a.reasonKey ?? 'reason']: reason } }),
    onSuccess: (_r, { a }) => { a.invalidate.forEach((k) => inv(...k)); toast(a.done); setAct(null); },
  });
  const dialog = (
    <ConfirmDialog open={!!act} title={act?.title ?? ''} text={act?.text} reasonLabel="Причина (попадёт в журнал)" confirmLabel={act?.confirm ?? ''}
      loading={m.isPending} error={(m.error as ApiError)?.message} onClose={() => { setAct(null); m.reset(); }} onConfirm={(reason) => act && m.mutate({ a: act, reason })} />
  );
  return { run: setAct, dialog };
}

// ════════════ Обзор ════════════
export function PlatformOverviewPage() {
  const q = useQuery({ queryKey: ['p-overview'], queryFn: () => api<any>('/platform/overview') });
  const support = useQuery({ queryKey: ['p-support'], queryFn: () => api<{ items: any[] }>('/platform/support-access') });
  if (q.isPending) return <div className="page"><TableSkeleton /></div>;
  if (q.isError) return <div className="page"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>;
  const d = q.data;
  const Metric = ({ label, value, foot, to, warn }: { label: string; value: number; foot?: string; to?: string; warn?: boolean }) => {
    const body = <><span className="metric-label">{label}</span><span className="metric-value" style={warn && value > 0 ? { color: 'var(--warn-fg)' } : undefined}>{fmtNum(value)}</span>{foot && <span className="metric-foot">{foot}</span>}</>;
    return to ? <Link to={to} className="card metric">{body}</Link> : <div className="card metric">{body}</div>;
  };
  return (
    <div className="page">
      <PageHeader title="Администрирование платформы" sub="Предприятия, пользователи, доступы и безопасность. Грузовые данные здесь не видны — для разбора обращения откройте временный доступ поддержки в карточке предприятия." />
      <section className="grid grid-4" aria-label="Показатели">
        <Metric label="Предприятия" value={d.tenants.total} foot={`активны ${d.tenants.active} · приостановлены ${d.tenants.suspended} · настраиваются ${d.tenants.onboarding}`} to="/platform-admin/tenants" />
        <Metric label="Новые заявки" value={d.requestsNew} foot="на подключение" to="/platform-admin/requests" warn />
        <Metric label="Пользователи" value={d.users.total} foot={`входили за 7 дней: ${d.users.active7d} · сейчас онлайн: ${d.onlineUsers}`} to="/platform-admin/users" />
        <Metric label="Заблокированы" value={d.users.locked} foot="учёток" to="/platform-admin/users?filter=locked" warn />
      </section>
      {d.highRiskNoMfa > 0 && <Alert tone="warn" title={`Без MFA при правах высокого риска: ${d.highRiskNoMfa}`}>Они ещё не входили после назначения роли — при входе система потребует настроить MFA.</Alert>}
      {support.data && support.data.items.length > 0 && (
        <div className="card">
          <div className="card-head"><div><div className="card-title">Открытые доступы поддержки</div><div className="card-sub">Только просмотр; владельцы предприятий уведомлены</div></div></div>
          <div className="table-wrap"><table className="table"><tbody>{support.data.items.map((s) => (
            <tr key={s.id}><td className="cell-main"><Link to={`/platform-admin/tenants/${s.tenant_id}`}>{s.tenant_name}</Link><div className="xs fog">{s.reason}</div></td><td className="small muted">{s.admin_name}</td><td className="small">до {fmtDateTime(s.expires_at)}</td></tr>
          ))}</tbody></table></div>
        </div>
      )}
      <div className="card">
        <div className="card-head"><div><div className="card-title">Последние события</div><div className="card-sub">По всем предприятиям</div></div><Link to="/platform-admin/audit" className="btn btn-ghost btn-sm">Весь журнал</Link></div>
        <AuditTable items={d.recent} compact />
      </div>
    </div>
  );
}

// ════════════ Заявки ════════════
export function PlatformRequestsPage() {
  const toast = useToast();
  const [status, setStatus] = useState('NEW');
  const reqs = useQuery({ queryKey: ['p-requests', status], queryFn: () => api<{ items: any[] }>(`/platform/connect-requests?status=${status}`) });
  const [reject, setReject] = useState<any | null>(null);
  const approve = useMutation({
    mutationFn: (id: string) => api(`/platform/connect-requests/${id}/approve`, { body: {} }),
    onSuccess: () => { inv('p-requests'); inv('p-tenants'); inv('p-overview'); toast('Предприятие создано, владельцу отправлено приглашение'); },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  const rejectM = useMutation({
    mutationFn: ({ id, note }: { id: string; note: string }) => api(`/platform/connect-requests/${id}/reject`, { body: { note } }),
    onSuccess: () => { inv('p-requests'); inv('p-overview'); setReject(null); toast('Заявка отклонена'); },
  });
  return (
    <div className="page">
      <PageHeader title="Заявки на подключение" sub="При подключении создаётся предприятие с ролями-шаблонами и одноразовое приглашение владельцу на email из заявки." />
      <div className="card">
        <div className="row gap-8" style={{ padding: 16, borderBottom: '1px solid var(--ui-border)' }}>
          <div className="tabs">{[['NEW', 'Новые'], ['APPROVED', 'Одобрены'], ['REJECTED', 'Отклонены'], ['ALL', 'Все']].map(([v, l]) => <button key={v} className="tab" aria-selected={status === v} onClick={() => setStatus(v)}>{l}</button>)}</div>
        </div>
        {reqs.isPending ? <TableSkeleton /> : reqs.isError ? <ErrorState error={reqs.error} onRetry={() => reqs.refetch()} /> : reqs.data.items.length === 0 ? <EmptyState icon={<Inbox size={22} />} title="Заявок нет" /> : (
          <div className="table-wrap">
            <table className="table table-cards">
              <thead><tr><th>Предприятие</th><th>Контакт</th><th>Модули</th><th>Получена</th><th>Статус</th><th /></tr></thead>
              <tbody>{reqs.data.items.map((r) => (
                <tr key={r.id}>
                  <td className="cell-main">{r.tenant_id ? <Link to={`/platform-admin/tenants/${r.tenant_id}`}>{r.company_name}</Link> : r.company_name}<div className="xs fog">{t(`party.${r.party_type}`)}{r.identifier && ` · ${r.identifier}`} · {r.city}</div>{r.comment && <div className="small muted" style={{ marginTop: 4, maxWidth: 360 }}>«{r.comment}»</div>}</td>
                  <td className="small" data-label="Контакт">{r.contact_name}<div className="xs fog">{r.email} · {r.phone}</div></td>
                  <td data-label="Модули"><div className="row gap-4 wrap">{r.modules.map((m: string) => <Chip key={m}>{t(`module.${m}`)}</Chip>)}</div></td>
                  <td className="small muted" data-label="Получена">{fmtDateTime(r.created_at)}</td>
                  <td>{r.status === 'NEW' ? <WarnChip>Новая</WarnChip> : r.status === 'APPROVED' ? <OkChip>Одобрена</OkChip> : <NeutralChip>Отклонена</NeutralChip>}{r.decision_note && <div className="xs fog">{r.decision_note}</div>}</td>
                  <td className="t-right">
                    {r.status === 'NEW' && (
                      <div className="row gap-4" style={{ justifyContent: 'flex-end' }}>
                        <Button size="sm" variant="primary" icon={<Check />} loading={approve.isPending && approve.variables === r.id} onClick={() => approve.mutate(r.id)}>Подключить</Button>
                        <Button size="sm" variant="ghost" icon={<X />} onClick={() => setReject(r)} aria-label="Отклонить" />
                      </div>
                    )}
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
      <ConfirmDialog open={!!reject} title={`Отклонить заявку: ${reject?.company_name ?? ''}`} reasonLabel="Причина" confirmLabel="Отклонить"
        loading={rejectM.isPending} error={(rejectM.error as ApiError)?.message} onClose={() => setReject(null)} onConfirm={(note) => rejectM.mutate({ id: reject.id, note })} />
    </div>
  );
}

// ════════════ Предприятия ════════════
export function PlatformTenantsPage() {
  const [qs, setQs] = useState('');
  const tenants = useQuery({ queryKey: ['p-tenants'], queryFn: () => api<{ items: any[] }>('/platform/tenants') });
  const items = (tenants.data?.items ?? []).filter((x) => !qs || `${x.name} ${x.city ?? ''} ${x.owners ?? ''}`.toLowerCase().includes(qs.toLowerCase()));
  return (
    <div className="page">
      <PageHeader title="Предприятия" sub="СВХ, тупики и терминалы на платформе. Откройте карточку, чтобы управлять сотрудниками и доступами." />
      <div className="card">
        <div className="row gap-8" style={{ padding: 16, borderBottom: '1px solid var(--ui-border)' }}>
          <div className="search"><Search /><input className="input" placeholder="Название, город, владелец" value={qs} onChange={(e) => setQs(e.target.value)} aria-label="Поиск предприятия" /></div>
        </div>
        {tenants.isPending ? <TableSkeleton /> : tenants.isError ? <ErrorState error={tenants.error} onRetry={() => tenants.refetch()} /> : items.length === 0 ? <EmptyState icon={<Building2 size={22} />} title="Ничего не найдено" /> : (
          <div className="table-wrap">
            <table className="table table-cards">
              <thead><tr><th>Предприятие</th><th>Владелец</th><th>Модули</th><th className="t-right">Сотрудников</th><th>Активность</th><th>Статус</th></tr></thead>
              <tbody>{items.map((x) => (
                <tr key={x.id}>
                  <td className="cell-main"><Link to={`/platform-admin/tenants/${x.id}`}>{x.name}</Link><div className="xs fog">{x.city ?? '—'} · с {fmtDate(x.created_at)}{!x.onboarding_completed_at && ' · настраивается'}</div></td>
                  <td className="small" data-label="Владелец">{x.owners ?? <span className="fog">ещё не принял приглашение</span>}</td>
                  <td data-label="Модули"><div className="row gap-4 wrap">{(x.modules ?? []).map((m: string) => <Chip key={m}>{t(`module.${m}`)}</Chip>)}{!x.modules && <span className="fog small">—</span>}</div></td>
                  <td className="t-right num" data-label="Сотрудников">{x.members}{x.pending_invites > 0 && <div className="xs fog">+{x.pending_invites} приглаш.</div>}</td>
                  <td className="small muted" data-label="Активность">{x.last_activity_at ? fmtDateTime(x.last_activity_at) : '—'}</td>
                  <td>{x.status === 'ACTIVE' ? <OkChip>Активно</OkChip> : <WarnChip>Приостановлено</WarnChip>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export function PlatformTenantPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const q = useQuery({ queryKey: ['p-tenant', id], queryFn: () => api<any>(`/platform/tenants/${id}`) });
  const { run, dialog } = useReasonAction();
  const [access, setAccess] = useState<{ mode: 'invite' | 'edit'; member?: any } | null>(null);
  const [edit, setEdit] = useState(false);
  const [supportOpen, setSupportOpen] = useState(false);
  const endSupport = useMutation({
    mutationFn: (sid: string) => api(`/platform/support-access/${sid}/end`, { body: {} }),
    onSuccess: () => { inv('p-tenant', id); inv('p-support'); toast('Доступ поддержки закрыт'); },
  });
  if (q.isPending) return <div className="page"><TableSkeleton /></div>;
  if (q.isError) return <div className="page"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>;
  const { tenant, sites, members, invitations, roles, stats, support } = q.data;
  const keys = [['p-tenant', id], ['p-tenants'], ['p-overview']];
  const roleName = (rid: string) => roles.find((r: any) => r.id === rid)?.name ?? '—';
  const active = members.filter((m: any) => m.status === 'ACTIVE');
  const revoked = members.filter((m: any) => m.status !== 'ACTIVE');
  return (
    <div className="page">
      <Link to="/platform-admin/tenants" className="btn btn-ghost btn-sm" style={{ width: 'fit-content' }}><ArrowLeft />Все предприятия</Link>
      <PageHeader title={tenant.name} sub={`${tenant.city ?? 'Город не указан'} · подключено ${fmtDate(tenant.created_at)}${tenant.contact_email ? ` · ${tenant.contact_email}` : ''}${tenant.contact_phone ? ` · ${tenant.contact_phone}` : ''}`}
        actions={<>
          {tenant.status === 'ACTIVE' ? <OkChip>Активно</OkChip> : <WarnChip>Приостановлено</WarnChip>}
          <Button size="sm" icon={<Pencil />} onClick={() => setEdit(true)}>Изменить</Button>
          <Button size="sm" icon={tenant.status === 'ACTIVE' ? <Pause /> : <Play />} onClick={() => run({
            title: tenant.status === 'ACTIVE' ? `Приостановить «${tenant.name}»` : `Активировать «${tenant.name}»`,
            text: tenant.status === 'ACTIVE' ? 'Сотрудники потеряют доступ до повторной активации. Данные сохраняются.' : undefined,
            confirm: tenant.status === 'ACTIVE' ? 'Приостановить' : 'Активировать', url: `/platform/tenants/${id}/status`,
            body: { status: tenant.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' }, done: 'Статус изменён', invalidate: keys,
          })}>{tenant.status === 'ACTIVE' ? 'Приостановить' : 'Активировать'}</Button>
        </>} />

      {support ? (
        <Alert tone="warn" title={`Открыт доступ поддержки до ${fmtDateTime(support.expires_at)}`}
          action={<div className="row gap-8"><Link className="btn btn-primary btn-sm" to={`/app/${id}/dashboard`}><Eye />Открыть кабинет</Link><Button size="sm" icon={<ShieldOff />} loading={endSupport.isPending} onClick={() => endSupport.mutate(support.id)}>Закрыть доступ</Button></div>}>
          Причина: {support.reason}. Только просмотр; владелец уведомлён, всё записано в журнал предприятия.
        </Alert>
      ) : (
        <Alert tone="info" title="Данные предприятия скрыты" action={tenant.status === 'ACTIVE' && <Button size="sm" icon={<Eye />} onClick={() => setSupportOpen(true)}>Доступ поддержки</Button>}>
          Здесь видны только счётчики. Чтобы посмотреть грузы, вагоны и документы по обращению, откройте временный доступ поддержки: только просмотр, с причиной, владелец получит уведомление.
        </Alert>
      )}

      <section className="grid grid-4" aria-label="Показатели">
        {[['Сотрудники', active.length, `приглашений: ${invitations.length}`], ['Объекты', sites.length, sites.map((s: any) => s.name).join(', ') || 'не созданы'],
          ['Вагоны на объекте', stats.wagons_on_site, `открытых заявок: ${stats.rail_requests_open}`], ['Партии СВХ в работе', stats.svh_consignments_open, `прибытий: ${stats.svh_arrivals_active} · инцидентов: ${stats.svh_incidents_open}`],
        ].map(([l, v, f]) => <div key={l as string} className="card metric"><span className="metric-label">{l}</span><span className="metric-value">{fmtNum(v as number)}</span><span className="metric-foot">{f}</span></div>)}
      </section>
      <PlatformTenantOccupancy tenantId={id!} />
      <div className="xs fog">Клиентов: {fmtNum(stats.clients)} · активных броней: {fmtNum(stats.bookings_active)} · документов: {fmtNum(stats.documents)} · последнее действие: {stats.last_activity_at ? fmtDateTime(stats.last_activity_at) : '—'}</div>

      <div className="card">
        <div className="card-head">
          <div><div className="card-title">Сотрудники · {active.length}</div><div className="card-sub">Права, объекты, защита. Изменения попадут в журнал предприятия с пометкой «платформа».</div></div>
          <Button size="sm" variant="primary" icon={<UserPlus />} onClick={() => setAccess({ mode: 'invite' })}>Пригласить</Button>
        </div>
        {active.length === 0 ? <EmptyState icon={<Users size={22} />} title="Сотрудников пока нет" text="Владелец ещё не принял приглашение." /> : (
          <div className="table-wrap">
            <table className="table table-cards">
              <thead><tr><th>Сотрудник</th><th>Роли</th><th>Объекты</th><th>Защита</th><th>Последний вход</th><th /></tr></thead>
              <tbody>{active.map((m: any) => (
                <tr key={m.id}>
                  <td className="cell-main"><Link to={`/platform-admin/users/${m.user_id}`}>{m.name}</Link><div className="xs fog">{m.email}</div></td>
                  <td data-label="Роли"><div className="row gap-4 wrap">{m.roles.map((r: any) => <Chip key={r.id} tone={r.key === 'owner' ? 'dark' : 'info'}>{r.name}</Chip>)}</div></td>
                  <td className="small" data-label="Объекты">{m.all_sites ? 'Все объекты' : m.sites.map((s: any) => s.name).join(', ')}</td>
                  <td data-label="Защита"><div className="row gap-4 wrap"><MfaBadge on={m.mfa_enabled} />{m.locked_at && <ErrChip>Заблокирован</ErrChip>}</div></td>
                  <td className="small muted" data-label="Последний вход">{m.last_login_at ? fmtDateTime(m.last_login_at) : 'не входил'}</td>
                  <td className="t-right">
                    <div className="row gap-4" style={{ justifyContent: 'flex-end' }}>
                      <Button size="sm" variant="ghost" icon={<ShieldCheck />} onClick={() => setAccess({ mode: 'edit', member: m })}>Права</Button>
                      <Button size="sm" variant="ghost" icon={<Ban />} aria-label="Отозвать доступ" onClick={() => run({
                        title: `Отозвать доступ: ${m.name}`, text: `Сотрудник потеряет доступ к «${tenant.name}». Учётка и доступ к другим предприятиям сохранятся.`,
                        confirm: 'Отозвать', url: `/platform/tenants/${id}/members/${m.id}/revoke`, done: 'Доступ отозван', invalidate: keys,
                      })} />
                    </div>
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {revoked.length > 0 && <div className="xs fog" style={{ padding: '12px 24px' }}>Отозванные: {revoked.map((m: any) => `${m.name} (${fmtDate(m.revoked_at)})`).join(', ')}</div>}
      </div>

      <div className="card">
        <div className="card-head"><div><div className="card-title">Приглашения</div><div className="card-sub">Ссылка одноразовая, действует 7 дней</div></div></div>
        {invitations.length === 0 ? <EmptyState icon={<Mail size={22} />} title="Открытых приглашений нет" /> : (
          <div className="table-wrap"><table className="table table-cards">
            <thead><tr><th>Email</th><th>Роли</th><th>Срок</th><th /></tr></thead>
            <tbody>{invitations.map((i: any) => (
              <tr key={i.id}>
                <td className="cell-main">{i.email}<div className="xs fog">{i.name ?? ''}{i.invited_by_name && ` · пригласил ${i.invited_by_name}`}</div></td>
                <td className="small" data-label="Роли">{i.role_ids.map(roleName).join(', ')}</td>
                <td data-label="Срок">{i.expired ? <WarnChip>Истекло</WarnChip> : <span className="small">до {fmtDate(i.expires_at)}</span>}</td>
                <td className="t-right"><div className="row gap-4" style={{ justifyContent: 'flex-end' }}>
                  <InviteCmd tenantId={id!} invId={i.id} cmd="resend" />
                  <InviteCmd tenantId={id!} invId={i.id} cmd="revoke" />
                </div></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>

      <div className="card">
        <div className="card-head"><div><div className="card-title">Объекты</div><div className="card-sub">Создаёт и настраивает владелец предприятия</div></div></div>
        {sites.length === 0 ? <EmptyState title="Объектов нет" text="Владелец ещё не прошёл мастер настройки." /> : (
          <div className="table-wrap"><table className="table"><tbody>{sites.map((s: any) => (
            <tr key={s.id}><td className="cell-main">{s.name}<div className="xs fog">{s.code}{s.station && ` · ${s.station}`}</div></td><td><div className="row gap-4 wrap">{s.modules.map((m: string) => <Chip key={m}>{t(`module.${m}`)}</Chip>)}</div></td><td className="small muted t-right">ресурсов: {s.resources}{!s.is_active && ' · выключен'}</td></tr>
          ))}</tbody></table></div>
        )}
      </div>

      <div className="card">
        <div className="card-head"><div><div className="card-title">Журнал предприятия</div></div><Link className="btn btn-ghost btn-sm" to={`/platform-admin/audit?tenantId=${id}`}>Открыть</Link></div>
      </div>

      {dialog}
      {access && <PlatformAccessDrawer tenantId={id!} mode={access.mode} member={access.member} roles={roles} sites={sites} onClose={() => setAccess(null)} />}
      {edit && <TenantEditDrawer tenant={tenant} onClose={() => setEdit(false)} />}
      {supportOpen && <SupportDrawer tenant={tenant} onClose={() => setSupportOpen(false)} onOpened={() => nav(`/app/${id}/dashboard`)} />}
    </div>
  );
}

function InviteCmd({ tenantId, invId, cmd }: { tenantId: string; invId: string; cmd: 'resend' | 'revoke' }) {
  const toast = useToast();
  const m = useMutation({
    mutationFn: () => api(`/platform/tenants/${tenantId}/invitations/${invId}/${cmd}`, { body: {} }),
    onSuccess: () => { inv('p-tenant', tenantId); toast(cmd === 'resend' ? 'Приглашение отправлено повторно' : 'Приглашение отозвано'); },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  return cmd === 'resend'
    ? <Button size="sm" variant="ghost" icon={<Send />} loading={m.isPending} onClick={() => m.mutate()}>Повторить</Button>
    : <Button size="sm" variant="ghost" icon={<X />} loading={m.isPending} onClick={() => m.mutate()} aria-label="Отозвать приглашение" />;
}

function PlatformAccessDrawer({ tenantId, mode, member, roles, sites, onClose }: { tenantId: string; mode: 'invite' | 'edit'; member?: any; roles: any[]; sites: any[]; onClose: () => void }) {
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [roleIds, setRoleIds] = useState<string[]>(member?.roles.map((r: any) => r.id) ?? []);
  const [allSites, setAllSites] = useState<boolean>(member?.all_sites ?? true);
  const [siteIds, setSiteIds] = useState<string[]>(member?.sites.map((s: any) => s.id) ?? []);
  const [reason, setReason] = useState('');
  const m = useMutation({
    mutationFn: () => mode === 'invite'
      ? api(`/platform/tenants/${tenantId}/invitations`, { body: { email, name: name || null, roleIds, allSites, siteIds, reason } })
      : api(`/platform/tenants/${tenantId}/members/${member.id}/access`, { method: 'PUT', body: { roleIds, allSites, siteIds, reason } }),
    onSuccess: () => { inv('p-tenant', tenantId); inv('p-tenants'); toast(mode === 'invite' ? `Приглашение отправлено на ${email}` : 'Права обновлены'); onClose(); },
  });
  const err = m.error as ApiError | null;
  const toggle = (id: string) => setRoleIds((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
  return (
    <Drawer open title={mode === 'invite' ? 'Пригласить сотрудника' : `Права: ${member.name}`} sub={mode === 'edit' ? member.email : 'Сотрудник получит письмо со ссылкой и сам задаст пароль'} onClose={onClose}
      footer={<><Button onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={m.isPending} disabled={!roleIds.length || (mode === 'invite' && !email) || (!allSites && !siteIds.length) || reason.trim().length < 3} onClick={() => m.mutate()}>{mode === 'invite' ? 'Отправить приглашение' : t('common.save')}</Button></>}>
      {err && <Alert tone="err">{err.message}</Alert>}
      {mode === 'invite' && (
        <div className="grid grid-2">
          <Input label="Email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} fieldClass="span-2" error={err?.fields?.email} />
          <Input label="Имя" value={name} onChange={(e) => setName(e.target.value)} fieldClass="span-2" hint="Необязательно" />
        </div>
      )}
      <div className="field">
        <span className="field-label">Роли<span className="req">*</span></span>
        <div className="stack gap-8">{roles.map((r) => (
          <label key={r.id} className="option-card" style={{ cursor: 'pointer' }} aria-pressed={roleIds.includes(r.id)}>
            <input type="checkbox" className="sr-only" checked={roleIds.includes(r.id)} onChange={() => toggle(r.id)} />
            <span className="oc-icon">{roleIds.includes(r.id) ? <Check size={18} /> : <Users size={18} />}</span>
            <span className="stack gap-4"><strong>{r.name}</strong><span className="small muted">{r.description}</span></span>
          </label>
        ))}</div>
      </div>
      <div className="field">
        <span className="field-label">Доступ к объектам</span>
        <Checkbox checked={allSites} onChange={setAllSites}>Все объекты, включая будущие</Checkbox>
        {!allSites && <div className="stack gap-8" style={{ paddingLeft: 28 }}>{sites.map((s) => <Checkbox key={s.id} checked={siteIds.includes(s.id)} onChange={(v) => setSiteIds((x) => (v ? [...x, s.id] : x.filter((y) => y !== s.id)))}>{s.name}</Checkbox>)}</div>}
      </div>
      <Textarea label="Причина (попадёт в журнал предприятия)" required value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder="Например: письмо владельца от 15.12" />
    </Drawer>
  );
}

function TenantEditDrawer({ tenant, onClose }: { tenant: any; onClose: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ name: tenant.name, city: tenant.city ?? '', contactEmail: tenant.contact_email ?? '', contactPhone: tenant.contact_phone ?? '', reason: '' });
  const m = useMutation({
    mutationFn: () => api(`/platform/tenants/${tenant.id}`, { method: 'PUT', body: f }),
    onSuccess: () => { inv('p-tenant', tenant.id); inv('p-tenants'); toast('Данные предприятия обновлены'); onClose(); },
  });
  const err = m.error as ApiError | null;
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <Drawer open title="Данные предприятия" onClose={onClose}
      footer={<><Button onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={m.isPending} disabled={f.reason.trim().length < 3} onClick={() => m.mutate()}>{t('common.save')}</Button></>}>
      {err && <Alert tone="err">{err.message}</Alert>}
      <Input label="Название" required value={f.name} onChange={set('name')} error={err?.fields?.name} />
      <Input label="Город" value={f.city} onChange={set('city')} />
      <Input label="Email для связи" type="email" value={f.contactEmail} onChange={set('contactEmail')} error={err?.fields?.contactEmail} />
      <Input label="Телефон" value={f.contactPhone} onChange={set('contactPhone')} />
      <Textarea label="Причина изменения" required value={f.reason} onChange={set('reason')} rows={2} />
    </Drawer>
  );
}

function SupportDrawer({ tenant, onClose, onOpened }: { tenant: any; onClose: () => void; onOpened: () => void }) {
  const [reason, setReason] = useState('');
  const [hours, setHours] = useState('2');
  const m = useMutation({
    mutationFn: () => api(`/platform/tenants/${tenant.id}/support-access`, { body: { reason, hours: Number(hours) } }),
    onSuccess: () => { inv('p-tenant', tenant.id); inv('p-support'); onOpened(); },
  });
  return (
    <Drawer open title={`Доступ поддержки: ${tenant.name}`} sub="Исключительная процедура по обращению предприятия" onClose={onClose}
      footer={<><Button onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" icon={<Eye />} loading={m.isPending} disabled={reason.trim().length < 3} onClick={() => m.mutate()}>Открыть просмотр</Button></>}>
      {m.error && <Alert tone="err">{(m.error as ApiError).message}</Alert>}
      <Alert tone="warn" title="Что произойдёт">
        Вы увидите кабинет предприятия: грузы, вагоны, брони, клиентов, документы и журнал — <b>только просмотр</b>, изменить ничего нельзя.
        Команда и права сотрудников в этом режиме скрыты. Владелец получит уведомление, открытие и закрытие записываются в журнал предприятия.
      </Alert>
      <Textarea label="Причина (увидит владелец)" required value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="Например: обращение владельца — не видна партия П-00012" />
      <Select label="Срок" value={hours} onChange={(e) => setHours(e.target.value)} options={[['1', '1 час'], ['2', '2 часа'], ['4', '4 часа'], ['8', '8 часов']].map(([value, label]) => ({ value, label }))} />
    </Drawer>
  );
}

// ════════════ Пользователи ════════════
export function PlatformUsersPage() {
  const [sp, setSp] = useSearchParams();
  const qtext = sp.get('q') ?? '';
  const filter = sp.get('filter') ?? 'all';
  const [draft, setDraft] = useState(qtext);
  const q = useQuery({ queryKey: ['p-users', qtext, filter], queryFn: () => api<{ items: any[] }>(`/platform/users?q=${encodeURIComponent(qtext)}&filter=${filter}`), placeholderData: keepPreviousData });
  const set = (k: string, v: string) => setSp((p) => { const n = new URLSearchParams(p); v && v !== 'all' ? n.set(k, v) : n.delete(k); return n; });
  return (
    <div className="page">
      <PageHeader title="Пользователи" sub="Все учётки платформы: где человек работает, защита, блокировка. Откройте карточку для сброса пароля, MFA и блокировки." />
      <div className="card">
        <div className="row gap-8 wrap" style={{ padding: 16, borderBottom: '1px solid var(--ui-border)' }}>
          <form className="search" onSubmit={(e) => { e.preventDefault(); set('q', draft.trim()); }}><Search /><input className="input" placeholder="Email или имя — Enter" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Поиск пользователя" /></form>
          <div className="tabs">{[['all', 'Все'], ['locked', 'Заблокированы'], ['nomfa', 'Без MFA'], ['admins', 'Админы платформы']].map(([v, l]) => <button key={v} className="tab" aria-selected={filter === v} onClick={() => set('filter', v)}>{l}</button>)}</div>
        </div>
        {q.isPending ? <TableSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data.items.length === 0 ? <EmptyState icon={<Users size={22} />} title="Никого не найдено" /> : (
          <div className="table-wrap">
            <table className="table table-cards">
              <thead><tr><th>Пользователь</th><th>Предприятия</th><th>Защита</th><th>Последний вход</th></tr></thead>
              <tbody>{q.data.items.map((u) => (
                <tr key={u.id}>
                  <td className="cell-main"><Link to={`/platform-admin/users/${u.id}`}>{u.name}</Link><div className="xs fog">{u.email}</div></td>
                  <td className="small" data-label="Предприятия">{u.is_platform_admin && <Chip tone="dark">Админ платформы</Chip>} {(u.tenants ?? []).map((x: any) => x.tenant).join(', ') || (!u.is_platform_admin && <span className="fog">нет активных</span>)}</td>
                  <td data-label="Защита"><div className="row gap-4 wrap"><MfaBadge on={u.mfa_enabled} />{u.locked_at && <ErrChip>Заблокирован</ErrChip>}</div></td>
                  <td className="small muted" data-label="Последний вход">{u.last_login_at ? fmtDateTime(u.last_login_at) : 'не входил'}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export function PlatformUserPage() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['p-user', id], queryFn: () => api<any>(`/platform/users/${id}`) });
  const { run, dialog } = useReasonAction();
  if (q.isPending) return <div className="page"><TableSkeleton /></div>;
  if (q.isError) return <div className="page"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>;
  const { user: u, memberships, sessions, events, isMe } = q.data;
  const keys = [['p-user', id], ['p-users'], ['p-overview']];
  const cmd = (c: string, a: Omit<Act, 'url' | 'invalidate'>) => run({ ...a, url: `/platform/users/${id}/${c}`, invalidate: keys });
  return (
    <div className="page">
      <Link to="/platform-admin/users" className="btn btn-ghost btn-sm" style={{ width: 'fit-content' }}><ArrowLeft />Все пользователи</Link>
      <PageHeader title={u.name} sub={`${u.email} · учётка с ${fmtDate(u.created_at)}`}
        actions={<>{u.is_platform_admin && <Chip tone="dark">Админ платформы</Chip>}<MfaBadge on={u.mfa_enabled} />{u.locked_at ? <ErrChip>Заблокирован</ErrChip> : <OkChip>Активен</OkChip>}</>} />
      {u.locked_at && <Alert tone="err" title={`Заблокирован ${fmtDateTime(u.locked_at)}${u.locked_by_name ? ` · ${u.locked_by_name}` : ''}`}>Причина: {u.locked_reason ?? '—'}. Вход невозможен во всех предприятиях.</Alert>}

      <div className="card">
        <div className="card-head"><div><div className="card-title">Безопасность</div><div className="card-sub">Пароль администратор не видит и не задаёт — человек получает одноразовую ссылку. Каждое действие — с причиной, в журнале предприятий пользователя.</div></div></div>
        <div style={{ padding: 24 }} className="stack gap-16">
          <dl className="kv">
            <dt>Последний вход</dt><dd>{u.last_login_at ? fmtDateTime(u.last_login_at) : 'не входил'}</dd>
            <dt>Активные сессии</dt><dd>{sessions.active}{sessions.last_seen_at && <span className="fog"> · последняя активность {fmtDateTime(sessions.last_seen_at)}</span>}</dd>
            <dt>Двухфакторная защита</dt><dd>{u.mfa_enabled ? 'включена' : 'не включена'}</dd>
          </dl>
          {isMe ? <Alert tone="info">Это ваша учётка: блокировку, сброс MFA и завершение сессий выполняет другой администратор платформы.</Alert> : null}
          <div className="row gap-8 wrap">
            <Button icon={<KeyRound />} disabled={!!u.locked_at} onClick={() => cmd('password-reset', { title: `Отправить ссылку на смену пароля: ${u.name}`, text: `На ${u.email} придёт одноразовая ссылка, действует 1 час. Старый пароль работает, пока человек его не сменит.`, confirm: 'Отправить ссылку', done: 'Ссылка отправлена' })}>Сбросить пароль</Button>
            {!isMe && <>
              <Button icon={<ShieldOff />} disabled={!u.mfa_enabled} onClick={() => cmd('reset-mfa', { title: `Сбросить MFA: ${u.name}`, text: 'Например, потерян телефон. Все сессии завершатся, при входе человек настроит аутентификатор заново.', confirm: 'Сбросить MFA', done: 'MFA сброшена' })}>Сбросить MFA</Button>
              <Button icon={<MonitorX />} disabled={!sessions.active} onClick={() => cmd('revoke-sessions', { title: `Завершить все сессии: ${u.name}`, text: 'Человек выйдет на всех устройствах и войдёт заново с паролем.', confirm: 'Завершить сессии', done: 'Сессии завершены' })}>Завершить сессии</Button>
              {u.locked_at
                ? <Button icon={<Unlock />} onClick={() => cmd('unlock', { title: `Разблокировать: ${u.name}`, confirm: 'Разблокировать', done: 'Учётка разблокирована' })}>Разблокировать</Button>
                : <Button icon={<Lock />} onClick={() => cmd('lock', { title: `Заблокировать: ${u.name}`, text: 'Вход будет запрещён во всех предприятиях, текущие сессии завершатся. Права и история сохраняются — разблокировать можно в любой момент.', confirm: 'Заблокировать', done: 'Учётка заблокирована' })}>Заблокировать</Button>}
            </>}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head"><div><div className="card-title">Предприятия</div><div className="card-sub">Права меняются в карточке предприятия</div></div></div>
        {memberships.length === 0 ? <EmptyState title="Не состоит ни в одном предприятии" /> : (
          <div className="table-wrap"><table className="table table-cards">
            <thead><tr><th>Предприятие</th><th>Роли</th><th>Объекты</th><th>Статус</th></tr></thead>
            <tbody>{memberships.map((m: any) => (
              <tr key={m.id}>
                <td className="cell-main"><Link to={`/platform-admin/tenants/${m.tenant_id}`}>{m.tenant_name}</Link>{m.tenant_status !== 'ACTIVE' && <div className="xs fog">предприятие приостановлено</div>}</td>
                <td className="small" data-label="Роли">{(m.roles ?? []).join(', ')}</td>
                <td className="small" data-label="Объекты">{m.all_sites ? 'Все' : 'Выбранные'}</td>
                <td>{m.status === 'ACTIVE' ? <OkChip>Работает</OkChip> : <NeutralChip>Отозван {fmtDate(m.revoked_at)}</NeutralChip>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>

      <div className="card">
        <div className="card-head"><div><div className="card-title">История</div><div className="card-sub">Входы, действия пользователя и действия над его учёткой</div></div></div>
        <AuditTable items={events} compact />
      </div>
      {dialog}
    </div>
  );
}

// ════════════ Журнал ════════════
function AuditTable({ items, compact }: { items: any[]; compact?: boolean }) {
  if (!items.length) return <EmptyState icon={<History size={22} />} title="Событий нет" />;
  return (
    <div className="table-wrap">
      <table className="table table-cards">
        {!compact && <thead><tr><th>Когда</th><th>Действие</th><th>Кто</th><th>Предприятие</th><th>Причина</th></tr></thead>}
        <tbody>{items.map((e) => (
          <tr key={e.id}>
            <td className="small muted" data-label="Когда" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(e.created_at)}</td>
            <td className="cell-main" data-label="Действие">{actionLabel(e.action)}{e.outcome === 'DENIED' && <> <ErrChip>Отказ</ErrChip></>}{e.changes?.byPlatform && <> <Chip tone="dark">платформа</Chip></>}</td>
            <td className="small" data-label="Кто">{e.actor_name ?? 'Система'}{e.actor_email && !compact && <div className="xs fog">{e.actor_email}</div>}</td>
            <td className="small" data-label="Предприятие">{e.tenant_id ? <Link to={`/platform-admin/tenants/${e.tenant_id}`}>{e.tenant_name}</Link> : (e.tenant_name ?? <span className="fog">платформа</span>)}</td>
            <td className="small muted" data-label="Причина">{e.reason ?? ''}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

export function PlatformAuditPage() {
  const [sp, setSp] = useSearchParams();
  const tenantId = sp.get('tenantId') ?? '';
  const qtext = sp.get('q') ?? '';
  const outcome = sp.get('outcome') ?? '';
  const scope = sp.get('scope') ?? '';
  const page = Number(sp.get('page') ?? 1);
  const [draft, setDraft] = useState(qtext);
  const tenants = useQuery({ queryKey: ['p-tenants'], queryFn: () => api<{ items: any[] }>('/platform/tenants') });
  const q = useQuery({
    queryKey: ['p-audit', tenantId, qtext, outcome, scope, page], placeholderData: keepPreviousData,
    queryFn: () => api<any>(`/platform/audit?tenantId=${tenantId}&q=${encodeURIComponent(qtext)}&outcome=${outcome}&scope=${scope}&page=${page}`),
  });
  const set = (k: string, v: string) => setSp((p) => { const n = new URLSearchParams(p); v ? n.set(k, v) : n.delete(k); if (k !== 'page') n.delete('page'); return n; });
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.size)) : 1;
  return (
    <div className="page">
      <PageHeader title="Журнал платформы" sub="Все события всех предприятий. Записи не редактируются и не удаляются." />
      <div className="card">
        <div className="row gap-8 wrap" style={{ padding: 16, borderBottom: '1px solid var(--ui-border)' }}>
          <form className="search" onSubmit={(e) => { e.preventDefault(); set('q', draft.trim()); }}><Search /><input className="input" placeholder="Действие, email, причина — Enter" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Поиск в журнале" /></form>
          <Select aria-label="Предприятие" value={tenantId} onChange={(e) => set('tenantId', e.target.value)} options={[{ value: '', label: 'Все предприятия' }, ...(tenants.data?.items ?? []).map((x) => ({ value: x.id, label: x.name }))]} />
          <div className="tabs">{[['', 'Все'], ['platform', 'Действия админов'], ['DENIED', 'Отказы']].map(([v, l]) => {
            const on = v === 'DENIED' ? outcome === 'DENIED' : v === 'platform' ? scope === 'platform' : !outcome && !scope;
            return <button key={l} className="tab" aria-selected={on} onClick={() => setSp((p) => { const n = new URLSearchParams(p); n.delete('outcome'); n.delete('scope'); n.delete('page'); if (v === 'DENIED') n.set('outcome', 'DENIED'); if (v === 'platform') n.set('scope', 'platform'); return n; })}>{l}</button>;
          })}</div>
        </div>
        {q.isPending ? <TableSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : <AuditTable items={q.data.items} />}
        {q.data && q.data.total > q.data.size && (
          <div className="row gap-8" style={{ padding: 16, justifyContent: 'space-between' }}>
            <span className="small muted">Всего: {fmtNum(q.data.total)}</span>
            <div className="row gap-8"><Button size="sm" disabled={page <= 1} onClick={() => set('page', String(page - 1))}>Назад</Button><span className="small">{page} / {pages}</span><Button size="sm" disabled={page >= pages} onClick={() => set('page', String(page + 1))}>Вперёд</Button></div>
          </div>
        )}
      </div>
    </div>
  );
}
