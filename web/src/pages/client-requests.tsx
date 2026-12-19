/** Этап F — заявки из кабинета клиента на стороне предприятия: рассмотреть, принять (создаётся внутренняя запись), отклонить с причиной. */
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Download, Inbox, Paperclip } from 'lucide-react';
import { api, ApiError, queryClient } from '../api';
import { useWs } from '../shell';
import { Alert, Button, Chip, Drawer, EmptyState, ErrorState, PageHeader, Select, TableSkeleton, Textarea, useToast } from '../ui';
import { fmtDate, fmtDateTime, fmtNum } from '../i18n';
import { money } from './finance';

const tone = (s: string) => (s === 'ACCEPTED' ? 'ok' : s === 'REJECTED' ? 'err' : s === 'CANCELLED' ? 'dark' : s === 'NEW' ? 'accent' : 'info') as any;

export function ClientRequestsPage() {
  const { tenantId } = useWs();
  const [sp, setSp] = useSearchParams();
  const status = sp.get('status') ?? 'OPEN';
  const q = useQuery({ queryKey: ['client-requests', tenantId, status], queryFn: () => api<any>(`/t/${tenantId}/client-requests?status=${status}`) });
  const openId = sp.get('id');
  return (
    <div className="page">
      <PageHeader title="Заявки клиентов" sub="Запросы из кабинета клиента. Принятая заявка создаёт внутреннюю заявку на подачу/уборку или бронь в начальном статусе — согласование и подтверждение идут обычным порядком." />
      <nav className="tabs">
        {[['OPEN', 'В работе'], ['ACCEPTED', 'Принятые'], ['REJECTED', 'Отклонённые'], ['ALL', 'Все']].map(([k, l]) => (
          <button key={k} className="tab" aria-selected={status === k} onClick={() => setSp({ status: k })}>{l}</button>
        ))}
      </nav>
      {q.isPending ? <div className="card"><TableSkeleton /></div> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data.items.length === 0 ? (
        <div className="card"><EmptyState icon={<Inbox size={22} />} title="Заявок нет" text="Когда клиент подаст заявку в своём кабинете, она появится здесь и в уведомлениях." /></div>
      ) : (
        <div className="card"><div className="table-wrap"><table className="table table-cards">
          <thead><tr><th>Номер</th><th>Клиент</th><th>Что</th><th>Дата</th><th>Статус</th></tr></thead>
          <tbody>{q.data.items.map((r: any) => (
            <tr key={r.id}>
              <td className="cell-main"><button className="link" onClick={() => setSp({ status, id: r.id })}>{r.number}</button><div className="xs fog">{fmtDateTime(r.created_at)}</div></td>
              <td data-label="Клиент">{r.client_name}<div className="xs fog">{r.created_by_name}</div></td>
              <td data-label="Что">{r.kind_label}{r.site_name && <div className="xs fog">{r.site_name}</div>}{r.files_count > 0 && <div className="xs fog"><Paperclip size={12} style={{ verticalAlign: -2 }} /> файлов: {r.files_count}</div>}</td>
              <td data-label="Дата" className="small">{r.desired_from ? fmtDate(r.desired_from) : '—'}{r.desired_to ? ` — ${fmtDate(r.desired_to)}` : ''}</td>
              <td data-label="Статус"><Chip tone={tone(r.status)}>{r.status_label}</Chip></td>
            </tr>
          ))}</tbody>
        </table></div></div>
      )}
      {openId && <RequestDrawer id={openId} onClose={() => setSp({ status })} />}
    </div>
  );
}

function RequestDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { tenantId, base, can } = useWs();
  const toast = useToast();
  const q = useQuery({ queryKey: ['client-request', tenantId, id], queryFn: () => api<any>(`/t/${tenantId}/client-requests/${id}`), retry: false });
  const r = q.data;
  const [note, setNote] = useState('');
  const [resourceId, setResourceId] = useState('');
  const resources = useQuery({
    queryKey: ['booking-resources', tenantId, r?.site_id],
    queryFn: () => api<any>(`/t/${tenantId}/bookings/resources?siteId=${r.site_id}`),
    enabled: r?.kind === 'BOOKING' && !!r?.site_id && ['NEW', 'IN_REVIEW'].includes(r?.status),
  });
  useEffect(() => { setNote(''); setResourceId(''); }, [id]);
  const m = useMutation({
    mutationFn: (cmd: string) => api<any>(`/t/${tenantId}/client-requests/${id}/${cmd}`, { body: { note: note || undefined, resourceId: resourceId || undefined, version: r.version } }),
    onSuccess: (res, cmd) => {
      queryClient.invalidateQueries({ queryKey: ['client-requests', tenantId] });
      queryClient.invalidateQueries({ queryKey: ['client-request', tenantId, id] });
      toast(cmd === 'accept' ? `Принята${res.linked ? ': создана внутренняя запись' : ''}` : cmd === 'reject' ? 'Отклонена, клиент уведомлён' : 'Взята в работу');
      if (cmd !== 'review') onClose();
    },
  });
  const file = useMutation({
    mutationFn: (docId: string) => api<{ url: string }>(`/t/${tenantId}/documents/${docId}/link`, { body: {} }),
    onSuccess: (x) => { window.location.href = x.url; },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  const err = m.error as ApiError | null;
  const open = r && ['NEW', 'IN_REVIEW'].includes(r.status);
  const d = r?.details ?? {};
  const linkHref = r?.linked_type === 'rail_request' ? `${base}/rail/requests` : r?.linked_type === 'booking' ? `${base}/bookings` : null;
  return (
    <Drawer open onClose={onClose} title={r ? `Заявка ${r.number}` : 'Заявка'} sub={r ? `${r.kind_label} · ${r.client_name}` : undefined}
      footer={open ? (
        <>
          {r.status === 'NEW' && <Button loading={m.isPending && m.variables === 'review'} onClick={() => m.mutate('review')}>Взять в работу</Button>}
          <Button variant="danger" loading={m.isPending && m.variables === 'reject'} onClick={() => m.mutate('reject')}>Отклонить</Button>
          {r.can_accept && <Button variant="primary" loading={m.isPending && m.variables === 'accept'} disabled={r.kind === 'BOOKING' && !resourceId} onClick={() => m.mutate('accept')}>Принять</Button>}
        </>
      ) : undefined}>
      {q.isPending ? <TableSkeleton rows={3} /> : q.isError ? <ErrorState error={q.error} /> : (
        <div className="stack gap-16">
          {err && <Alert tone="err">{err.message}</Alert>}
          <Chip tone={tone(r.status)}>{r.status_label}</Chip>
          <dl className="kv">
            <dt>Клиент</dt><dd><Link className="link" to={`${base}/clients/${r.client_id}`}>{r.client_name}</Link></dd>
            <dt>Подал</dt><dd>{r.created_by_name}, {r.created_by_email}<div className="xs fog">{fmtDateTime(r.created_at)}</div></dd>
            {r.site_name && <><dt>Объект</dt><dd>{r.site_name}</dd></>}
            {r.desired_from && <><dt>Дата</dt><dd>{fmtDate(r.desired_from)}{r.desired_to ? ` — ${fmtDate(r.desired_to)}` : ''}</dd></>}
            {d.wagonNumbers?.length > 0 && <><dt>Вагоны</dt><dd className="mono">{d.wagonNumbers.join(', ')}</dd></>}
            {d.expectedCount && <><dt>Количество</dt><dd>{d.expectedCount}</dd></>}
            {d.area && <><dt>Площадь</dt><dd>{d.area} м²</dd></>}
            {d.service && <><dt>Услуга</dt><dd>{d.service}</dd></>}
            {r.booking && <><dt>Бронь</dt><dd>{r.booking.resource_name}, до {fmtDateTime(r.booking.end_at)}</dd></>}
            {r.invoice && <><dt>Счёт</dt><dd>№ {r.invoice.external_number ?? '—'} на {money(r.invoice.total_minor)}</dd></>}
            {d.paymentReference && <><dt>Платёжный документ</dt><dd>{d.paymentReference}{d.amount ? `, ${d.amount}` : ''}</dd></>}
            {r.comment && <><dt>Комментарий</dt><dd>{r.comment}</dd></>}
            {r.decided_at && <><dt>Решение</dt><dd>{r.decision_note}<div className="xs fog">{r.decided_by_name}, {fmtDateTime(r.decided_at)}</div></dd></>}
          </dl>
          {linkHref && <Link className="btn btn-secondary btn-sm" to={linkHref}>Открыть созданную {r.linked_type === 'booking' ? 'бронь' : 'заявку'}</Link>}
          {r.files.length > 0 && (
            <div className="stack gap-8">
              <span className="field-label">Файлы от клиента</span>
              {r.files.map((f: any) => (
                <div key={f.id} className="doc-row"><Paperclip size={16} className="fog" /><span className="flex-1 small">{f.title}<div className="xs fog">{f.original_name}</div></span>
                  <Button size="sm" variant="ghost" icon={<Download />} loading={file.isPending && file.variables === f.id} disabled={!can('document.read')} onClick={() => file.mutate(f.id)} aria-label="Скачать" /></div>
              ))}
            </div>
          )}
          {open && !r.can_accept && <Alert tone="info">Принять может сотрудник с правом {r.kind === 'BOOKING' ? 'создавать брони' : 'вести заявки тупика'} — он получил уведомление. Вы можете отклонить заявку с причиной.</Alert>}
          {r.kind === 'PAYMENT_PROOF' && open && <Alert tone="info">Это не платёж. После поступления денег внесите и подтвердите оплату в «Финансы → Оплаты»; заявку примите с комментарием.</Alert>}
          {open && r.kind === 'BOOKING' && r.can_accept && (
            <Select label="Ресурс для брони" required value={resourceId} onChange={(e) => setResourceId(e.target.value)} placeholder="Выберите место или площадку"
              hint="Создастся бронь «Запрошена» — место не занимается, пока вы её не подтвердите на экране «Склады» → «Календарь броней»"
              options={(resources.data?.items ?? []).filter((x: any) => x.type !== 'TRACK').map((x: any) => ({ value: x.id, label: `${x.code} · ${x.name}${x.capacity_value ? ` (${fmtNum(x.capacity_value)} ${x.capacity_unit ?? ''})` : ''}` }))} />
          )}
          {open && <Textarea label="Комментарий для клиента" hint="Для отказа — обязательно. Клиент увидит его в кабинете" value={note} onChange={(e) => setNote(e.target.value)} rows={3} error={err?.fields?.note} />}
        </div>
      )}
    </Drawer>
  );
}
