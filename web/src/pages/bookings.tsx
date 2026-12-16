import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CalendarRange, ChevronLeft, ChevronRight, Plus, Check, Play, Flag, X, Clock, AlertTriangle, CalendarPlus } from 'lucide-react';
import { api, ApiError, queryClient } from '../api';
import { useWs } from '../shell';
import { Alert, Button, Chip, ConfirmDialog, Drawer, EmptyState, ErrorState, Input, PageHeader, Select, Skeleton, Textarea, useForm, useToast, cx, ErrChip, WarnChip } from '../ui';
import { t, fmtDate, fmtDateTime, fmtNum } from '../i18n';
import { StatusChip } from './rail';

const BOOK_STATUS: Record<string, [string, 'ok' | 'warn' | 'err' | 'info' | 'dark']> = {
  REQUESTED: ['Запрос', 'info'], HOLD: ['Резерв', 'warn'], CONFIRMED: ['Подтверждена', 'dark'], IN_USE: ['Используется', 'ok'],
  COMPLETED: ['Завершена', 'info'], CANCELLED: ['Отменена', 'info'], EXPIRED: ['Резерв истёк', 'err'],
};
const BAR: Record<string, { bg: string; fg: string; bd: string }> = {
  REQUESTED: { bg: '#fff', fg: 'var(--ui-iron)', bd: 'var(--ui-border-strong)' },
  HOLD: { bg: 'var(--warn-bg)', fg: 'var(--warn-fg)', bd: 'var(--warn-bd)' },
  CONFIRMED: { bg: 'var(--ui-iron)', fg: '#fafafa', bd: 'var(--ui-iron)' },
  IN_USE: { bg: 'var(--ok-bg)', fg: 'var(--ok-fg)', bd: 'var(--ok-bd)' },
  EXPIRED: { bg: 'var(--err-bg)', fg: 'var(--err-fg)', bd: 'var(--err-bd)' },
  COMPLETED: { bg: 'var(--ui-subtle)', fg: 'var(--ui-fog)', bd: 'var(--ui-border)' },
};
const TZ = 'Asia/Almaty';
const dayKey = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
const almaty = (date: string, time: string) => `${date}T${time}:00+05:00`;
const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
function mondayOf(d: string) { const x = new Date(`${d}T00:00:00Z`); const wd = (x.getUTCDay() + 6) % 7; return addDays(d, -wd); }
const WD = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

export function BookingsPage() {
  const { tenantId, ctx, siteId, can } = useWs();
  const [sp, setSp] = useSearchParams();
  const week = sp.get('week') ?? mondayOf(dayKey(new Date()));
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const filter = siteId ? `siteId=${siteId}` : '';
  const res = useQuery({ queryKey: ['book-resources', tenantId, filter], queryFn: () => api<{ items: any[]; exclusiveTypes: string[] }>(`/t/${tenantId}/bookings/resources?${filter}`) });
  const list = useQuery({
    queryKey: ['bookings', tenantId, filter, week],
    queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/bookings?${filter}&from=${encodeURIComponent(almaty(week, '00:00'))}&to=${encodeURIComponent(almaty(addDays(week, 7), '00:00'))}`),
  });
  const pending = useQuery({ queryKey: ['bookings', tenantId, filter, 'pending'], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/bookings?${filter}&status=ACTIVE`) });
  const [create, setCreate] = useState<{ resourceId?: string; day?: string } | null>(sp.get('new') === '1' ? {} : null);
  const [open, setOpen] = useState<string | null>(null);
  const [typeF, setTypeF] = useState('');
  const resources = (res.data?.items ?? []).filter((r) => !typeF || r.type === typeF);
  const types = [...new Set((res.data?.items ?? []).map((r) => r.type))];
  const byResource = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const b of list.data?.items ?? []) if (!['CANCELLED'].includes(b.effective_status)) m.set(b.resource_id, [...(m.get(b.resource_id) ?? []), b]);
    return m;
  }, [list.data]);
  const toDecide = (pending.data?.items ?? []).filter((b) => ['REQUESTED', 'HOLD', 'EXPIRED'].includes(b.effective_status) || b.overdue_release);
  const hasModule = ctx.modules.includes('PLACES') || ctx.modules.includes('RAIL');
  if (!hasModule) return <div className="page"><PageHeader title="Места и брони" /><div className="card"><EmptyState icon={<CalendarRange size={22} />} title="Нет объектов с местами или тупиком" /></div></div>;
  const setWeek = (w: string) => setSp({ week: w });
  return (
    <div className="page" style={{ maxWidth: 1440 }}>
      <PageHeader title="Места и брони" sub="План и факт — отдельно. Запрос не занимает ресурс; резерв и подтверждённая бронь — занимают. Снятие брони не освобождает фактически занятое место."
        actions={can('booking.create') && <Button variant="primary" icon={<Plus />} onClick={() => setCreate({})}>Новая бронь</Button>} />
      {toDecide.length > 0 && (
        <div className="card">
          <div className="card-head"><div><div className="card-title">Ждут решения · {toDecide.length}</div><div className="card-sub">Запросы, резервы и просроченное освобождение</div></div></div>
          {toDecide.slice(0, 8).map((b) => (
            <button key={b.id} className="pop-item" style={{ borderRadius: 0, padding: '12px 24px', borderBottom: '1px solid var(--ui-border)' }} onClick={() => setOpen(b.id)}>
              <StatusChip map={BOOK_STATUS} value={b.effective_status} />
              <span className="flex-1 stack"><span><span className="mono">{b.resource_code}</span> · {b.client_name}</span><span className="xs fog">{fmtDateTime(b.start_at)} — {fmtDateTime(b.end_at)}{b.effective_status === 'HOLD' && b.hold_until && ` · резерв до ${fmtDateTime(b.hold_until)}`}</span></span>
              {b.overdue_release && <ErrChip>Не освобождено в срок</ErrChip>}
            </button>
          ))}
        </div>
      )}
      <div className="card">
        <div className="row between gap-12 wrap" style={{ padding: 16, borderBottom: '1px solid var(--ui-border)' }}>
          <div className="row gap-8">
            <Button size="sm" variant="ghost" icon={<ChevronLeft />} onClick={() => setWeek(addDays(week, -7))} aria-label="Предыдущая неделя" />
            <strong className="num">{fmtDate(week)} — {fmtDate(addDays(week, 6))}</strong>
            <Button size="sm" variant="ghost" icon={<ChevronRight />} onClick={() => setWeek(addDays(week, 7))} aria-label="Следующая неделя" />
            <Button size="sm" variant="ghost" onClick={() => setSp({})}>Сегодня</Button>
          </div>
          {types.length > 1 && (
            <div className="tabs" role="tablist">
              <button className="tab" role="tab" aria-selected={!typeF} onClick={() => setTypeF('')}>Все</button>
              {types.map((tp) => <button key={tp} className="tab" role="tab" aria-selected={typeF === tp} onClick={() => setTypeF(tp)}>{t(`resource.${tp}`)}</button>)}
            </div>
          )}
        </div>
        {res.isPending || list.isPending ? <div className="card-pad"><Skeleton h={240} /></div> : res.isError ? <ErrorState error={res.error} /> : resources.length === 0 ? (
          <EmptyState icon={<CalendarRange size={22} />} title="Нет ресурсов для бронирования" text="Добавьте места, площадки, склады или пути на объекте." />
        ) : (
          <div className="table-wrap">
            <table className="table" style={{ tableLayout: 'fixed', minWidth: 900 }}>
              <thead>
                <tr>
                  <th style={{ width: 200 }}>Ресурс</th>
                  {days.map((d, i) => <th key={d} style={{ textAlign: 'center', background: d === dayKey(new Date()) ? 'var(--ui-canvas)' : undefined }}>{WD[i]} <span className="num">{d.slice(8)}.{d.slice(5, 7)}</span></th>)}
                </tr>
              </thead>
              <tbody>{resources.map((r) => {
                const bs = byResource.get(r.id) ?? [];
                return (
                  <tr key={r.id}>
                    <td style={{ verticalAlign: 'top' }}><span className="mono">{r.code}</span> · {r.name}<div className="xs fog">{t(`resource.${r.type}`)}{r.capacity_value != null && ` · ${fmtNum(r.capacity_value)} ${r.capacity_unit ?? ''}`}{res.data!.exclusiveTypes.includes(r.type) ? ' · целиком' : ' · делимая'}</div></td>
                    {days.map((d) => {
                      const dayStart = Date.parse(almaty(d, '00:00')), dayEnd = Date.parse(almaty(addDays(d, 1), '00:00'));
                      const here = bs.filter((b) => Date.parse(b.start_at) < dayEnd && Date.parse(b.end_at) > dayStart);
                      return (
                        <td key={d} style={{ verticalAlign: 'top', padding: 6, height: 64, background: d === dayKey(new Date()) ? 'var(--ui-subtle)' : undefined }}
                          onDoubleClick={() => can('booking.create') && setCreate({ resourceId: r.id, day: d })}>
                          <div className="stack gap-4">
                            {here.map((b) => {
                              const c = BAR[b.effective_status] ?? BAR.REQUESTED;
                              return (
                                <button key={b.id} onClick={() => setOpen(b.id)} title={`${BOOK_STATUS[b.effective_status]?.[0]} · ${b.client_name}`}
                                  style={{ background: c.bg, color: c.fg, border: `1px solid ${c.bd}`, borderStyle: b.effective_status === 'REQUESTED' ? 'dashed' : 'solid', borderRadius: 8, padding: '3px 6px', fontSize: 11.5, textAlign: 'left', cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                  {b.overdue_release && '⚠ '}{b.client_name.replace(/^(ТОО|ООО|ИП)\s*/, '').replace(/[«»"]/g, '')}{b.quantity != null && ` · ${fmtNum(b.quantity)}`}
                                </button>
                              );
                            })}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
        <div className="row gap-12 wrap xs fog" style={{ padding: '10px 16px', borderTop: '1px solid var(--ui-border)' }}>
          {(['REQUESTED', 'HOLD', 'CONFIRMED', 'IN_USE', 'EXPIRED'] as const).map((s) => <span key={s} className="row gap-4"><span style={{ width: 12, height: 12, borderRadius: 3, background: BAR[s].bg, border: `1px ${s === 'REQUESTED' ? 'dashed' : 'solid'} ${BAR[s].bd}` }} />{BOOK_STATUS[s][0]}</span>)}
          {can('booking.create') && <span>· Двойной клик по ячейке — новая бронь</span>}
        </div>
      </div>
      {create && <BookingCreateDrawer init={create} resources={res.data?.items ?? []} exclusive={res.data?.exclusiveTypes ?? []} onClose={() => setCreate(null)} />}
      {open && <BookingDrawer booking={[...(list.data?.items ?? []), ...(pending.data?.items ?? [])].find((b) => b.id === open)} onClose={() => setOpen(null)} />}
    </div>
  );
}

function BookingCreateDrawer({ init, resources, exclusive, onClose }: { init: { resourceId?: string; day?: string }; resources: any[]; exclusive: string[]; onClose: () => void }) {
  const { tenantId, can } = useWs();
  const toast = useToast();
  const clients = useQuery({ queryKey: ['clients-all', tenantId], queryFn: () => api<any>(`/t/${tenantId}/clients?page=1`), select: (d) => d.items as any[] });
  const day = init.day ?? dayKey(new Date());
  const f = useForm({
    resourceId: init.resourceId ?? '', clientId: '', startDay: day, startTime: '09:00', endDay: addDays(day, 1), endTime: '18:00', quantity: '',
    status: 'REQUESTED', holdDay: day, holdTime: '18:00', service: 'Аренда места', expectedTransport: '', contact: '', note: '',
  });
  const r = resources.find((x) => x.id === f.values.resourceId);
  const divisible = r && !exclusive.includes(r.type);
  const m = useMutation({
    mutationFn: () => api(`/t/${tenantId}/bookings`, {
      body: {
        resourceId: f.values.resourceId, clientId: f.values.clientId, startAt: almaty(f.values.startDay, f.values.startTime), endAt: almaty(f.values.endDay, f.values.endTime),
        quantity: divisible && f.values.quantity ? Number(f.values.quantity.replace(',', '.')) : null, status: f.values.status,
        holdUntil: f.values.status === 'HOLD' ? almaty(f.values.holdDay, f.values.holdTime) : null,
        service: f.values.service, expectedTransport: f.values.expectedTransport, contact: f.values.contact, note: f.values.note,
      },
    }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['bookings'] }); queryClient.invalidateQueries({ queryKey: ['dashboard'] }); toast('Бронь создана'); onClose(); },
    onError: f.fromError,
  });
  const err = m.error as ApiError | null;
  return (
    <Drawer open title="Новая бронь" onClose={onClose} dirty={f.dirty}
      footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} disabled={!f.values.resourceId || !f.values.clientId} onClick={() => m.mutate()}>Создать</Button></>}>
      {err && !Object.keys(err.fields).length && <Alert tone={err.code === 'CAPACITY_CONFLICT' ? 'warn' : 'err'} title={err.code === 'CAPACITY_CONFLICT' ? 'Конфликт ёмкости' : undefined}>{err.message}</Alert>}
      <Select label="Ресурс" required placeholder="— выберите —" options={resources.map((x) => ({ value: x.id, label: `${x.code} · ${x.name} (${x.site_name})` }))} {...f.bind('resourceId')} />
      <Select label="Клиент" required placeholder="— выберите —" options={(clients.data ?? []).map((c) => ({ value: c.id, label: c.legal_name }))} {...f.bind('clientId')} />
      <div className="grid grid-2">
        <Input label="Начало" type="date" required {...f.bind('startDay')} />
        <Input label="Время" type="time" {...f.bind('startTime')} />
        <Input label="Окончание" type="date" required {...f.bind('endDay')} />
        <Input label="Время" type="time" {...f.bind('endTime')} />
      </div>
      <p className="xs fog">Интервал [начало, окончание): бронь, заканчивающаяся в 18:00, не пересекается с начинающейся в 18:00. Время — Алматы.</p>
      {divisible && <Input label={`Требуемая ёмкость, ${r.capacity_unit ?? ''}`} inputMode="decimal" {...f.bind('quantity')} hint={`Доступно всего ${fmtNum(r.capacity_value)} ${r.capacity_unit ?? ''}. Пусто — весь ресурс.`} />}
      <div className="field">
        <span className="field-label">Как оформить</span>
        <div className="tabs" role="tablist">
          <button className="tab" role="tab" aria-selected={f.values.status === 'REQUESTED'} onClick={() => f.set('status', 'REQUESTED')}>Запрос</button>
          <button className="tab" role="tab" aria-selected={f.values.status === 'HOLD'} onClick={() => f.set('status', 'HOLD')}>Резерв</button>
          {can('booking.confirm') && <button className="tab" role="tab" aria-selected={f.values.status === 'CONFIRMED'} onClick={() => f.set('status', 'CONFIRMED')}>Подтвердить</button>}
        </div>
        <span className="field-hint">{f.values.status === 'REQUESTED' ? 'Запрос не занимает ресурс — решение примут позже.' : f.values.status === 'HOLD' ? 'Резерв держит ёмкость до указанного срока.' : 'Ёмкость проверяется сервером в момент подтверждения.'}</span>
      </div>
      {f.values.status === 'HOLD' && <div className="grid grid-2"><Input label="Резерв до" type="date" {...f.bind('holdDay')} /><Input label="Время" type="time" {...f.bind('holdTime')} /></div>}
      <Input label="Услуга" {...f.bind('service')} />
      <div className="grid grid-2">
        <Input label="Ожидаемый транспорт / партии" {...f.bind('expectedTransport')} />
        <Input label="Контакт" {...f.bind('contact')} />
      </div>
      <Textarea label="Примечание" rows={2} {...f.bind('note')} />
    </Drawer>
  );
}

function BookingDrawer({ booking: b, onClose }: { booking: any; onClose: () => void }) {
  const { tenantId, can } = useWs();
  const toast = useToast();
  const [cancel, setCancel] = useState(false);
  const [holdDay, setHoldDay] = useState(dayKey(new Date()));
  const [endDay, setEndDay] = useState(b ? dayKey(new Date(b.end_at)) : '');
  const cmd = useMutation({
    mutationFn: ({ c, body }: { c: string; body?: any }) => api(`/t/${tenantId}/bookings/${b.id}/${c}`, { body: { version: b.version, ...(body ?? {}) } }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['bookings'] }); queryClient.invalidateQueries({ queryKey: ['dashboard'] }); toast('Сохранено'); onClose(); },
  });
  if (!b) return null;
  const st = b.effective_status;
  const err = cmd.error as ApiError | null;
  return (
    <Drawer open title={`${b.resource_code} · ${b.resource_name}`} sub={b.client_name} onClose={onClose}>
      <div className="row gap-8 wrap"><StatusChip map={BOOK_STATUS} value={st} />{b.overdue_release && <ErrChip>Не освобождено в срок</ErrChip>}</div>
      {err && <Alert tone={err.code === 'CAPACITY_CONFLICT' ? 'warn' : 'err'}>{err.message}</Alert>}
      <dl className="kv">
        <dt>План</dt><dd className="num">{fmtDateTime(b.start_at)} — {fmtDateTime(b.end_at)}</dd>
        <dt>Факт</dt><dd className="num">{b.actual_start_at ? <>{fmtDateTime(b.actual_start_at)} — {b.actual_end_at ? fmtDateTime(b.actual_end_at) : 'используется'}</> : <span className="fog">ещё не заезжал</span>}</dd>
        {b.quantity != null && <><dt>Ёмкость</dt><dd>{fmtNum(b.quantity)} {b.capacity_unit} из {fmtNum(b.capacity_value)}</dd></>}
        {b.hold_until && <><dt>Резерв до</dt><dd>{fmtDateTime(b.hold_until)}</dd></>}
        <dt>Услуга</dt><dd>{b.service ?? '—'}</dd>
        {b.expected_transport && <><dt>Транспорт</dt><dd>{b.expected_transport}</dd></>}
        {b.contact && <><dt>Контакт</dt><dd>{b.contact}</dd></>}
        {b.status_reason && <><dt>Причина</dt><dd>{b.status_reason}</dd></>}
        {b.note && <><dt>Примечание</dt><dd>{b.note}</dd></>}
      </dl>
      <p className="xs fog">Бронь не является разрешением инспектора или станции.</p>
      <div className="stack gap-8">
        {st === 'REQUESTED' && can('booking.create') && (
          <div className="row gap-8 wrap"><Input label="Резерв до" type="date" value={holdDay} onChange={(e) => setHoldDay(e.target.value)} fieldClass="flex-1" />
            <Button style={{ alignSelf: 'flex-end' }} icon={<Clock />} loading={cmd.isPending} onClick={() => cmd.mutate({ c: 'hold', body: { holdUntil: almaty(holdDay, '18:00') } })}>Поставить резерв</Button></div>
        )}
        <div className="row gap-8 wrap">
          {['REQUESTED', 'HOLD'].includes(st) && can('booking.confirm') && <Button variant="primary" icon={<Check />} loading={cmd.isPending} onClick={() => cmd.mutate({ c: 'confirm' })}>Подтвердить</Button>}
          {st === 'CONFIRMED' && can('booking.confirm') && <Button variant="primary" icon={<Play />} loading={cmd.isPending} onClick={() => cmd.mutate({ c: 'start' })}>Заехал — начать использование</Button>}
          {st === 'IN_USE' && can('booking.confirm') && <Button variant="primary" icon={<Flag />} loading={cmd.isPending} onClick={() => cmd.mutate({ c: 'complete' })}>Освобождено</Button>}
          {['REQUESTED', 'HOLD', 'CONFIRMED', 'EXPIRED'].includes(st) && can('booking.create') && <Button variant="danger" icon={<X />} onClick={() => setCancel(true)}>Отменить</Button>}
        </div>
        {['HOLD', 'CONFIRMED', 'IN_USE'].includes(st) && can('booking.confirm') && (
          <div className="row gap-8 wrap"><Input label="Продлить до" type="date" value={endDay} onChange={(e) => setEndDay(e.target.value)} fieldClass="flex-1" />
            <Button style={{ alignSelf: 'flex-end' }} icon={<CalendarPlus />} loading={cmd.isPending} onClick={() => cmd.mutate({ c: 'extend', body: { endAt: almaty(endDay, '18:00') } })}>Продлить</Button></div>
        )}
        {st === 'IN_USE' && <p className="xs fog">Отменить бронь «в использовании» нельзя — освобождение фиксируется фактом выезда.</p>}
      </div>
      <ConfirmDialog open={cancel} title="Отменить бронь?" reasonLabel="Причина" confirmLabel="Отменить бронь" loading={cmd.isPending} error={err?.message} onClose={() => setCancel(false)} onConfirm={(reason) => cmd.mutate({ c: 'cancel', body: { reason } })} />
    </Drawer>
  );
}

export { Chip, WarnChip, AlertTriangle, cx };
