import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Building2, Check, Inbox, LogOut, X, Pause, Play, Mail } from 'lucide-react';
import { api, ApiError, queryClient } from '../api';
import { logout, useMe } from '../auth';
import { Brand } from './public';
import { Alert, Button, Chip, ConfirmDialog, EmptyState, ErrorState, OkChip, PageHeader, TableSkeleton, WarnChip, useToast, NeutralChip } from '../ui';
import { t, fmtDate, fmtDateTime } from '../i18n';

/** Контур администратора платформы: заявки, предприятия, приглашения владельцам. Без доступа к грузовым данным. */
export function PlatformAdminPage() {
  const me = useMe();
  const toast = useToast();
  const [tab, setTab] = useState<'requests' | 'tenants'>('requests');
  const [status, setStatus] = useState('NEW');
  const reqs = useQuery({ queryKey: ['p-requests', status], queryFn: () => api<{ items: any[] }>(`/platform/connect-requests?status=${status}`), enabled: tab === 'requests' });
  const tenants = useQuery({ queryKey: ['p-tenants'], queryFn: () => api<{ items: any[] }>('/platform/tenants'), enabled: tab === 'tenants' });
  const [reject, setReject] = useState<any | null>(null);
  const [suspend, setSuspend] = useState<any | null>(null);
  const approve = useMutation({
    mutationFn: (id: string) => api(`/platform/connect-requests/${id}/approve`, { body: {} }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['p-requests'] }); queryClient.invalidateQueries({ queryKey: ['p-tenants'] }); toast('Предприятие создано, владельцу отправлено приглашение'); },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  const rejectM = useMutation({
    mutationFn: ({ id, note }: { id: string; note: string }) => api(`/platform/connect-requests/${id}/reject`, { body: { note } }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['p-requests'] }); setReject(null); toast('Заявка отклонена'); },
  });
  const statusM = useMutation({
    mutationFn: ({ id, status, reason }: { id: string; status: string; reason: string }) => api(`/platform/tenants/${id}/status`, { body: { status, reason } }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['p-tenants'] }); setSuspend(null); toast('Статус изменён'); },
  });
  const ws = me.data?.workspaces ?? [];
  return (
    <div style={{ minHeight: '100vh' }}>
      <header className="topbar">
        <Brand />
        <Chip tone="dark">Платформа</Chip>
        <span className="flex-1" />
        {ws.length > 0 && <Link to={ws.length > 1 ? '/select-workspace' : `/app/${ws[0].id}/dashboard`} className="btn btn-ghost btn-sm">В кабинет предприятия</Link>}
        <Button variant="ghost" size="sm" icon={<LogOut />} onClick={logout}>Выйти</Button>
      </header>
      <div className="page">
        <PageHeader title="Администрирование платформы" sub="Подключение и приостановка предприятий, приглашения владельцам. Содержимое грузовых документов и справочники предприятий здесь недоступны; исключительный доступ поддержки — отдельная журналируемая процедура." />
        <div className="tabs" role="tablist">
          <button className="tab" role="tab" aria-selected={tab === 'requests'} onClick={() => setTab('requests')}><Inbox size={15} />Заявки</button>
          <button className="tab" role="tab" aria-selected={tab === 'tenants'} onClick={() => setTab('tenants')}><Building2 size={15} />Предприятия</button>
        </div>
        {tab === 'requests' && (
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
                      <td className="cell-main">{r.company_name}<div className="xs fog">{t(`party.${r.party_type}`)}{r.identifier && ` · ${r.identifier}`} · {r.city}</div>{r.comment && <div className="small muted" style={{ marginTop: 4, maxWidth: 360 }}>«{r.comment}»</div>}</td>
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
            <div className="xs fog" style={{ padding: '12px 16px' }}><Mail size={12} style={{ verticalAlign: -2 }} /> При подключении создаётся предприятие с ролями-шаблонами и одноразовое приглашение владельцу на email из заявки.</div>
          </div>
        )}
        {tab === 'tenants' && (
          <div className="card">
            {tenants.isPending ? <TableSkeleton /> : tenants.isError ? <ErrorState error={tenants.error} onRetry={() => tenants.refetch()} /> : (
              <div className="table-wrap">
                <table className="table table-cards">
                  <thead><tr><th>Предприятие</th><th>Модули</th><th className="t-right">Сотрудников</th><th>Настройка</th><th>Статус</th><th /></tr></thead>
                  <tbody>{tenants.data.items.map((x) => (
                    <tr key={x.id}>
                      <td className="cell-main">{x.name}<div className="xs fog">{x.city ?? '—'} · с {fmtDate(x.created_at)}</div></td>
                      <td data-label="Модули"><div className="row gap-4 wrap">{(x.modules ?? []).map((m: string) => <Chip key={m}>{t(`module.${m}`)}</Chip>)}{!x.modules && <span className="fog small">—</span>}</div></td>
                      <td className="t-right num" data-label="Сотрудников">{x.members}{x.pending_invites > 0 && <div className="xs fog">+{x.pending_invites} приглаш.</div>}</td>
                      <td data-label="Настройка">{x.onboarding_completed_at ? <OkChip>Завершена</OkChip> : <WarnChip>В процессе</WarnChip>}</td>
                      <td>{x.status === 'ACTIVE' ? <OkChip>Активно</OkChip> : <WarnChip>Приостановлено</WarnChip>}</td>
                      <td className="t-right"><Button size="sm" variant="ghost" icon={x.status === 'ACTIVE' ? <Pause /> : <Play />} onClick={() => setSuspend(x)}>{x.status === 'ACTIVE' ? 'Приостановить' : 'Активировать'}</Button></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
      <ConfirmDialog open={!!reject} title={`Отклонить заявку: ${reject?.company_name ?? ''}`} reasonLabel="Причина" confirmLabel="Отклонить"
        loading={rejectM.isPending} error={(rejectM.error as ApiError)?.message} onClose={() => setReject(null)} onConfirm={(note) => rejectM.mutate({ id: reject.id, note })} />
      <ConfirmDialog open={!!suspend} title={suspend?.status === 'ACTIVE' ? `Приостановить «${suspend?.name}»` : `Активировать «${suspend?.name}»`}
        text={suspend?.status === 'ACTIVE' ? 'Сотрудники предприятия потеряют доступ до повторной активации. Данные сохраняются.' : undefined}
        reasonLabel="Причина" confirmLabel={suspend?.status === 'ACTIVE' ? 'Приостановить' : 'Активировать'} loading={statusM.isPending} error={(statusM.error as ApiError)?.message}
        onClose={() => setSuspend(null)} onConfirm={(reason) => statusM.mutate({ id: suspend.id, status: suspend.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE', reason })} />
      {me.data?.user && !me.data.user.isPlatformAdmin && <div className="page"><Alert tone="err">Раздел только для администраторов платформы</Alert></div>}
    </div>
  );
}
