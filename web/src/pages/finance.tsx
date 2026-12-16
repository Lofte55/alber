import { useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  Wallet, Plus, Check, X, RefreshCw, FileText, Receipt, Banknote, Scale, ClipboardList, Tags, Gavel, AlertTriangle, Send, Undo2, Calculator,
} from 'lucide-react';
import { api, ApiError, queryClient } from '../api';
import { useWs } from '../shell';
import {
  Alert, Button, Checkbox, Chip, ConfirmDialog, Drawer, EmptyState, ErrChip, ErrorState, Input, NeutralChip, OkChip, PageHeader, Select, TableSkeleton, Textarea, WarnChip, useToast,
} from '../ui';
import { fmtDate } from '../i18n';
import { Meter } from '../viz';

/** Этап D — финансы (ТЗ §9). Суммы с сервера — строки тиынов. */
export const money = (minor: string | number | null | undefined) => {
  if (minor == null) return '—';
  const v = BigInt(minor);
  const neg = v < 0n; const a = neg ? -v : v;
  const t = new Intl.NumberFormat('ru-RU').format(Number(a / 100n));
  const k = String(a % 100n).padStart(2, '0');
  return `${neg ? '−' : ''}${t}${k !== '00' ? `,${k}` : ''} ₸`;
};
const inv = (...k: string[]) => k.forEach((x) => queryClient.invalidateQueries({ queryKey: [x] }));
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date());

const TABS: [string, string, ReactNode][] = [
  ['overview', 'Обзор', <Wallet size={15} />], ['charges', 'Начисления', <Calculator size={15} />], ['events', 'Журнал услуг', <ClipboardList size={15} />],
  ['reconciliations', 'Сверки', <Scale size={15} />], ['invoices', 'Счета', <Receipt size={15} />], ['payments', 'Оплаты', <Banknote size={15} />],
  ['contracts', 'Договоры', <FileText size={15} />], ['tariffs', 'Услуги и тарифы', <Tags size={15} />], ['penalties', 'Неустойки', <Gavel size={15} />],
];
const CHARGE_STATUS: Record<string, [string, 'ok' | 'warn' | 'err' | 'info' | 'dark']> = {
  ESTIMATED: ['Ожидает тарифа', 'warn'], PENDING_APPROVAL: ['На утверждении', 'info'], APPROVED: ['Утверждено', 'ok'], INVOICED: ['В счёте', 'dark'], ADJUSTED: ['Скорректировано', 'info'], VOIDED: ['Аннулировано', 'info'],
};
const KIND: Record<string, string> = { SERVICE: '', DEMURRAGE: 'Простой', EXTERNAL_FEE: 'Внешний сбор', PENALTY: 'Неустойка', ADJUSTMENT: 'Корректировка' };
const REC_STATUS: Record<string, string> = { DRAFT: 'Черновик', SENT_FOR_REVIEW: 'У клиента', AGREED: 'Согласована', DISPUTED: 'Спор', HANDED_TO_ACCOUNTING: 'У бухгалтера', CLOSED: 'Закрыта' };
const PAY_STATUS: Record<string, string> = { UNPAID: 'Не оплачен', PARTIALLY_PAID: 'Частично', PAID: 'Оплачен' };
const S = ({ map, v }: { map: Record<string, [string, any]>; v: string }) => <Chip tone={map[v]?.[1] ?? 'info'}>{map[v]?.[0] ?? v}</Chip>;

function useLookups() {
  const { tenantId } = useWs();
  return useQuery({ queryKey: ['fin-lookups', tenantId], queryFn: () => api<any>(`/t/${tenantId}/finance/lookups`), staleTime: 60_000 });
}

export function FinancePage() {
  const { can } = useWs();
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') ?? 'overview';
  if (!can('finance.read', 'contract.manage', 'tariff.manage')) return <div className="page"><PageHeader title="Финансы" /><div className="card"><EmptyState icon={<Wallet size={22} />} title="Нет доступа к финансам" /></div></div>;
  return (
    <div className="page">
      <PageHeader title="Финансы" sub="Управленческий учёт услуг и расчётов. Счета и акты выставляет бухгалтерия — здесь они регистрируются по факту. Суммы считаются на сервере в тиынах." />
      <nav className="tabs" aria-label="Разделы финансов">
        {TABS.filter(([k]) => can('finance.read') || ['contracts', 'tariffs'].includes(k)).map(([k, l, i]) => (
          <button key={k} className="tab" aria-selected={tab === k} onClick={() => setSp({ tab: k })}>{i}{l}</button>
        ))}
      </nav>
      {tab === 'overview' && <Overview />}
      {tab === 'charges' && <Charges />}
      {tab === 'events' && <Events />}
      {tab === 'reconciliations' && <Reconciliations />}
      {tab === 'invoices' && <Invoices />}
      {tab === 'payments' && <Payments />}
      {tab === 'contracts' && <Contracts />}
      {tab === 'tariffs' && <Tariffs />}
      {tab === 'penalties' && <Penalties />}
    </div>
  );
}

// ═══════════ Обзор ═══════════
function Overview() {
  const { tenantId } = useWs();
  const [, setSp] = useSearchParams();
  const [from, setFrom] = useState(`${today().slice(0, 7)}-01`);
  const [to, setTo] = useState(today());
  const q = useQuery({ queryKey: ['fin-overview', tenantId, from, to], queryFn: () => api<any>(`/t/${tenantId}/finance/overview?from=${from}&to=${to}`) });
  if (q.isPending) return <TableSkeleton />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;
  const go = (tab: string) => setSp({ tab });
  const M = ({ label, value, foot, tab, tone }: { label: string; value: string; foot?: string; tab?: string; tone?: 'err' | 'warn' }) => (
    <button className="card metric" style={{ textAlign: 'left', cursor: tab ? 'pointer' : 'default', font: 'inherit', color: 'inherit' }} onClick={() => tab && go(tab)}>
      <span className="metric-label">{tone && <AlertTriangle style={{ color: tone === 'err' ? 'var(--err-fg)' : 'var(--warn-fg)' }} />}{label}</span>
      <span className="metric-value" style={{ fontSize: 26 }}>{value}</span>{foot && <span className="metric-foot">{foot}</span>}
    </button>
  );
  const debt = BigInt(d.now.debt); const overdue = BigInt(d.now.overdue);
  return (
    <>
      <div className="row gap-8 wrap" style={{ alignItems: 'flex-end' }}>
        <Input label="Период с" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <Input label="по" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        <span className="xs fog" style={{ paddingBottom: 10 }}>Денежные потоки — за период; долги и очередь — на сейчас</span>
      </div>
      <section className="grid grid-4" aria-label="Деньги за период">
        <M label="Начислено" value={money(d.period.charged)} foot={`утверждено, ${d.period.chargedCount} строк`} tab="charges" />
        <M label="Выставлено" value={money(d.period.invoiced)} foot={`счетов: ${d.period.invoicedCount}`} tab="invoices" />
        <M label="Получено" value={money(d.period.received)} foot={`подтверждённых платежей: ${d.period.receivedCount}`} tab="payments" />
        <M label="Не выставлено" value={money(d.now.uninvoiced)} foot="утверждено, ждёт сверки и счёта" tab="reconciliations" />
      </section>
      <section className="grid grid-4" aria-label="На сейчас">
        <M label="Долг клиентов" value={money(d.now.debt)} foot={`авансы: ${money(d.now.advance)}`} tab="invoices" />
        <M label="Просрочено" value={money(d.now.overdue)} tone={overdue > 0n ? 'err' : undefined} foot={d.now.noDueDate ? `без срока оплаты: ${d.now.noDueDate} счёт(а)` : 'по сроку оплаты'} tab="invoices" />
        <M label="На утверждении" value={String(d.queue.pendingApproval)} tone={d.queue.pendingApproval ? 'warn' : undefined} foot="начислений" tab="charges" />
        <M label="Ожидают тарифа" value={String(d.queue.estimated)} tone={d.queue.estimated ? 'warn' : undefined} foot="нет утверждённой цены" tab="tariffs" />
      </section>
      {debt > 0n && <div className="meters"><Meter label="Доля просроченного долга" used={Number(overdue / 100n)} capacity={Number(debt / 100n)} unit="₸" foot={`${money(d.now.overdue)} из ${money(d.now.debt)}`} /></div>}
      <div className="card">
        <div className="card-head"><div><div className="card-title">Должники</div><div className="card-sub">Остаток выставленных счетов по подтверждённым оплатам; отдельно — утверждено, но не выставлено</div></div></div>
        {d.debtors.length === 0 ? <EmptyState icon={<Check size={22} />} title="Долгов нет" /> : (
          <div className="table-wrap"><table className="table table-cards">
            <thead><tr><th>Клиент</th><th className="t-right">Выставлено</th><th className="t-right">Оплачено</th><th className="t-right">Долг</th><th className="t-right">Просрочено</th><th className="t-right">Не выставлено</th></tr></thead>
            <tbody>{d.debtors.map((x: any) => (
              <tr key={x.client_id}>
                <td className="cell-main">{x.client}{BigInt(x.advance) > 0n && <div className="xs fog">аванс {money(x.advance)}</div>}{x.no_due_invoices > 0 && <div className="xs" style={{ color: 'var(--warn-fg)' }}>счетов без срока оплаты: {x.no_due_invoices}</div>}</td>
                <td className="t-right num" data-label="Выставлено">{money(x.invoiced)}</td>
                <td className="t-right num" data-label="Оплачено">{money(x.paid)}</td>
                <td className="t-right num" data-label="Долг"><b>{money(x.balance)}</b></td>
                <td className="t-right num" data-label="Просрочено" style={{ color: BigInt(x.overdue) > 0n ? 'var(--err-fg)' : undefined }}>{money(x.overdue)}</td>
                <td className="t-right num" data-label="Не выставлено">{money(x.uninvoiced)}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      {(d.queue.penalties > 0 || d.queue.payments_pending > 0) && (
        <Alert tone="warn" title="Ждут решения">{d.queue.payments_pending > 0 && <>Платежей на подтверждении: {d.queue.payments_pending}. </>}{d.queue.penalties > 0 && <>Предложенных неустоек: {d.queue.penalties} — без основания они не предъявляются.</>}</Alert>
      )}
    </>
  );
}

// ═══════════ Начисления ═══════════
function Charges() {
  const { tenantId, can } = useWs();
  const toast = useToast();
  const [status, setStatus] = useState('PENDING_APPROVAL');
  const [sel, setSel] = useState<string[]>([]);
  const [draft, setDraft] = useState(false);
  const [act, setAct] = useState<{ id: string; cmd: 'void' | 'adjust' } | null>(null);
  const q = useQuery({ queryKey: ['fin-charges', tenantId, status], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/finance/charges?status=${status}`) });
  const approve = useMutation({
    mutationFn: (ids: string[]) => api(`/t/${tenantId}/finance/charges/approve`, { body: { ids } }),
    onSuccess: (r: any) => { inv('fin-charges', 'fin-overview'); setSel([]); toast(`Утверждено: ${r.approved}`); },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  const recalc = useMutation({
    mutationFn: () => api(`/t/${tenantId}/finance/charges/recalculate`, { body: {} }),
    onSuccess: (r: any) => { inv('fin-charges', 'fin-overview'); toast(`Пересчитано услуг: ${r.events}`); },
  });
  const invoice = useMutation({
    mutationFn: () => api(`/t/${tenantId}/finance/invoices`, { body: { chargeIds: sel } }),
    onSuccess: () => { inv('fin-charges', 'fin-invoices'); setSel([]); toast('Черновик счёта создан — вкладка «Счета»'); },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  const items = q.data?.items ?? [];
  const selectable = (x: any) => (status === 'PENDING_APPROVAL' && x.status === 'PENDING_APPROVAL') || (status === 'APPROVED' && x.status === 'APPROVED' && !x.invoice_id);
  const total = items.filter((x) => sel.includes(x.id)).reduce((s, x) => s + BigInt(x.total_minor ?? 0), 0n);
  return (
    <div className="card">
      <div className="row gap-8 wrap" style={{ padding: 16, borderBottom: '1px solid var(--ui-border)', justifyContent: 'space-between' }}>
        <div className="tabs">{[['PENDING_APPROVAL', 'На утверждении'], ['ESTIMATED', 'Ожидают тарифа'], ['APPROVED', 'Утверждены'], ['INVOICED', 'В счетах'], ['', 'Все']].map(([v, l]) => <button key={v} className="tab" aria-selected={status === v} onClick={() => { setStatus(v); setSel([]); }}>{l}</button>)}</div>
        <div className="row gap-8 wrap">
          {status === 'ESTIMATED' && can('charge.approve', 'tariff.manage') && <Button size="sm" icon={<RefreshCw />} loading={recalc.isPending} onClick={() => recalc.mutate()}>Пересчитать по тарифам</Button>}
          {status === 'PENDING_APPROVAL' && can('charge.approve') && <Button size="sm" variant="primary" icon={<Check />} disabled={!sel.length} loading={approve.isPending} onClick={() => approve.mutate(sel)}>Утвердить {sel.length ? `(${sel.length} · ${money(total)})` : ''}</Button>}
          {status === 'APPROVED' && can('invoice.record') && <Button size="sm" variant="primary" icon={<Receipt />} disabled={!sel.length} loading={invoice.isPending} onClick={() => invoice.mutate()}>Счёт из выбранных {sel.length ? `(${money(total)})` : ''}</Button>}
          {can('charge.approve', 'svh.handling.execute', 'rail.confirm_event') && <Button size="sm" icon={<Plus />} onClick={() => setDraft(true)}>Услуга вручную</Button>}
        </div>
      </div>
      {status === 'ESTIMATED' && items.length > 0 && <div style={{ padding: '12px 16px 0' }}><Alert tone="warn">Для этих услуг нет действующего тарифа. Ноль не подставляется: задайте цену во вкладке «Услуги и тарифы» и нажмите «Пересчитать».</Alert></div>}
      {q.isPending ? <TableSkeleton /> : q.isError ? <ErrorState error={q.error} /> : items.length === 0 ? <EmptyState icon={<Calculator size={22} />} title="Начислений нет" text="Начисления появляются из журнала услуг: «Журнал услуг» → «Собрать из операций»." /> : (
        <div className="table-wrap"><table className="table table-cards">
          <thead><tr><th style={{ width: 32 }} /><th>Услуга</th><th>Клиент</th><th>Дата</th><th className="t-right">Кол-во</th><th className="t-right">Сумма</th><th>Статус</th><th /></tr></thead>
          <tbody>{items.map((x) => (
            <tr key={x.id}>
              <td>{selectable(x) && <Checkbox checked={sel.includes(x.id)} onChange={(v) => setSel((s) => (v ? [...s, x.id] : s.filter((y) => y !== x.id)))}>{''}</Checkbox>}</td>
              <td className="cell-main">{x.service_name}{KIND[x.kind] && <> <Chip tone={x.kind === 'PENALTY' ? 'warn' : 'info'}>{KIND[x.kind]}</Chip></>}<div className="xs fog">{x.source_label ?? x.reason ?? ''}{x.tariff_demo && ' · демо-прайс'}</div></td>
              <td className="small" data-label="Клиент">{x.client_name}{x.contract_number && <div className="xs fog">договор {x.contract_number}</div>}</td>
              <td className="small muted" data-label="Дата">{fmtDate(x.occurred_on)}</td>
              <td className="t-right num small" data-label="Кол-во">{Number(x.quantity).toLocaleString('ru-RU')} <span className="fog">{x.unit_label}</span>{Number(x.share) < 1 && <div className="xs fog">доля {Math.round(Number(x.share) * 100)}%</div>}</td>
              <td className="t-right num" data-label="Сумма"><b>{money(x.total_minor)}</b>{x.vat_minor && x.vat_minor !== '0' && <div className="xs fog">НДС {money(x.vat_minor)}</div>}</td>
              <td data-label="Статус"><S map={CHARGE_STATUS} v={x.status} />{x.problem && <div className="xs" style={{ color: 'var(--warn-fg)' }}>{x.problem === 'NO_TARIFF' ? 'нет тарифа' : x.problem === 'AMBIGUOUS_TARIFF' ? 'тариф неоднозначен' : 'нет юрлица'}</div>}{x.invoice_number && <div className="xs fog">счёт {x.invoice_number}</div>}</td>
              <td className="t-right">{can('charge.approve') && (
                <div className="row gap-4" style={{ justifyContent: 'flex-end' }}>
                  {['APPROVED', 'INVOICED'].includes(x.status) && <Button size="sm" variant="ghost" onClick={() => setAct({ id: x.id, cmd: 'adjust' })}>Корректировка</Button>}
                  {['ESTIMATED', 'PENDING_APPROVAL', 'APPROVED'].includes(x.status) && <Button size="sm" variant="ghost" icon={<X />} aria-label="Аннулировать" onClick={() => setAct({ id: x.id, cmd: 'void' })} />}
                </div>
              )}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {draft && <ManualEventDrawer onClose={() => setDraft(false)} />}
      {act?.cmd === 'void' && <CmdConfirm title="Аннулировать начисление" text="Начисление останется в истории со статусом «Аннулировано» и причиной." url={`/t/${tenantId}/finance/charges/${act.id}/void`} confirm="Аннулировать" onClose={() => setAct(null)} keys={['fin-charges', 'fin-overview']} />}
      {act?.cmd === 'adjust' && <AdjustDrawer id={act.id} onClose={() => setAct(null)} />}
    </div>
  );
}

function CmdConfirm({ title, text, url, confirm, onClose, keys, field = 'reason' }: { title: string; text?: string; url: string; confirm: string; onClose: () => void; keys: string[]; field?: string }) {
  const toast = useToast();
  const m = useMutation({ mutationFn: (v: string) => api(url, { body: { [field]: v } }), onSuccess: () => { inv(...keys); toast('Готово'); onClose(); } });
  return <ConfirmDialog open title={title} text={text} reasonLabel={field === 'note' ? 'Ответ клиента: кто, когда, как' : 'Причина (в журнал)'} confirmLabel={confirm} loading={m.isPending} error={(m.error as ApiError)?.message} onClose={onClose} onConfirm={(v) => m.mutate(v)} />;
}

function AdjustDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const m = useMutation({ mutationFn: () => api(`/t/${tenantId}/finance/charges/${id}/adjust`, { body: { amount, reason } }), onSuccess: () => { inv('fin-charges'); toast('Корректировка создана и ждёт утверждения'); onClose(); } });
  return (
    <Drawer open title="Корректировка начисления" sub="Исходное начисление не меняется — создаётся отдельная строка со знаком" onClose={onClose}
      footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} disabled={!amount || reason.trim().length < 3} onClick={() => m.mutate()}>Создать</Button></>}>
      {m.error && <Alert tone="err">{(m.error as ApiError).message}</Alert>}
      <Input label="Сумма, ₸ (скидка — со знаком минус)" required value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="-5000" inputMode="decimal" />
      <Textarea label="Основание" required value={reason} onChange={(e) => setReason(e.target.value)} rows={3} />
    </Drawer>
  );
}

function ManualEventDrawer({ onClose }: { onClose: () => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const lk = useLookups();
  const services = useQuery({ queryKey: ['fin-services', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/finance/services`) });
  const [f, setF] = useState({ serviceId: '', clientId: '', siteId: '', occurredOn: today(), quantity: '1', basis: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const m = useMutation({
    mutationFn: () => api(`/t/${tenantId}/finance/events`, { body: { ...f, siteId: f.siteId || null, quantity: Number(f.quantity.replace(',', '.')) } }),
    onSuccess: () => { inv('fin-events'); toast('Услуга записана черновиком — подтвердите её в журнале'); onClose(); },
  });
  const err = m.error as ApiError | null;
  const svc = services.data?.items.find((s) => s.id === f.serviceId);
  return (
    <Drawer open title="Услуга вручную" sub="Погрузчик, кран, грузчики и другие услуги без автоматического источника" onClose={onClose}
      footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} disabled={!f.serviceId || !f.clientId || f.basis.trim().length < 3} onClick={() => m.mutate()}>Записать</Button></>}>
      {err && <Alert tone="err">{err.message}</Alert>}
      <Select label="Услуга" required value={f.serviceId} onChange={set('serviceId')} placeholder="Выберите" options={(services.data?.items ?? []).filter((s) => s.is_active).map((s) => ({ value: s.id, label: `${s.name} (${s.unit_label})` }))} />
      <Select label="Клиент-плательщик" required value={f.clientId} onChange={set('clientId')} placeholder="Выберите" options={(lk.data?.clients ?? []).map((c: any) => ({ value: c.id, label: c.name }))} />
      <Select label="Объект" value={f.siteId} onChange={set('siteId')} placeholder="Не указан" options={(lk.data?.sites ?? []).map((c: any) => ({ value: c.id, label: c.name }))} />
      <div className="grid grid-2">
        <Input label="Дата" type="date" required value={f.occurredOn} onChange={set('occurredOn')} />
        <Input label={`Количество${svc ? `, ${svc.unit_label}` : ''}`} required inputMode="decimal" value={f.quantity} onChange={set('quantity')} error={err?.fields?.quantity} />
      </div>
      <Textarea label="Основание" required value={f.basis} onChange={set('basis')} rows={2} placeholder="Наряд №…, заявка клиента …" />
    </Drawer>
  );
}

// ═══════════ Журнал услуг ═══════════
function Events() {
  const { tenantId, can } = useWs();
  const toast = useToast();
  const [status, setStatus] = useState('');
  const [collect, setCollect] = useState(false);
  const [act, setAct] = useState<{ id: string; cmd: string } | null>(null);
  const q = useQuery({ queryKey: ['fin-events', tenantId, status], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/finance/events?status=${status}`) });
  const confirm = useMutation({
    mutationFn: (id: string) => api(`/t/${tenantId}/finance/events/${id}/confirm`, { body: {} }),
    onSuccess: () => { inv('fin-events', 'fin-charges'); toast('Услуга подтверждена, начисление создано'); },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  const ST: Record<string, [string, any]> = { DRAFT: ['Черновик', 'warn'], CONFIRMED: ['Подтверждена', 'info'], CHARGED: ['Начислена', 'ok'], VOIDED: ['Аннулирована', 'info'] };
  return (
    <div className="card">
      <div className="row gap-8 wrap" style={{ padding: 16, borderBottom: '1px solid var(--ui-border)', justifyContent: 'space-between' }}>
        <div className="tabs">{[['', 'Все'], ['DRAFT', 'Черновики'], ['CHARGED', 'Начислены'], ['VOIDED', 'Аннулированы']].map(([v, l]) => <button key={v} className="tab" aria-selected={status === v} onClick={() => setStatus(v)}>{l}</button>)}</div>
        {can('charge.approve', 'tariff.manage') && <Button size="sm" variant="primary" icon={<RefreshCw />} onClick={() => setCollect(true)}>Собрать из операций</Button>}
      </div>
      <div className="xs fog" style={{ padding: '10px 16px' }}>Услуги собираются из подтверждённых фактов: подача и уборка вагонов, простой сверх нормы (по факту уборки), взвешивания, въезд машин (общий въезд делится между клиентами), выгрузка, хранение (по выдаче), завершённые брони. Повторный сбор дублей не создаёт.</div>
      {q.isPending ? <TableSkeleton /> : q.isError ? <ErrorState error={q.error} /> : q.data.items.length === 0 ? <EmptyState icon={<ClipboardList size={22} />} title="Услуг нет" /> : (
        <div className="table-wrap"><table className="table table-cards">
          <thead><tr><th>Услуга</th><th>Плательщики</th><th>Дата</th><th className="t-right">Кол-во</th><th className="t-right">Начислено</th><th>Статус</th><th /></tr></thead>
          <tbody>{q.data.items.map((e) => (
            <tr key={e.id}>
              <td className="cell-main">{e.service_name}<div className="xs fog">{e.source_label ?? e.basis}{e.source_type === 'MANUAL' && ' · вручную'}</div></td>
              <td className="small" data-label="Плательщики">{e.payers}</td>
              <td className="small muted" data-label="Дата">{fmtDate(e.occurred_on)}</td>
              <td className="t-right num small" data-label="Кол-во">{Number(e.quantity).toLocaleString('ru-RU')} <span className="fog">{e.unit_label}</span></td>
              <td className="t-right num" data-label="Начислено">{e.needs_tariff ? <WarnChip>нет тарифа</WarnChip> : money(e.total_minor)}</td>
              <td data-label="Статус"><S map={ST} v={e.status} />{e.not_billable_reason && <div className="xs fog">не к оплате: {e.not_billable_reason}</div>}{e.void_reason && <div className="xs fog">{e.void_reason}</div>}</td>
              <td className="t-right">{can('charge.approve') && (
                <div className="row gap-4" style={{ justifyContent: 'flex-end' }}>
                  {e.status === 'DRAFT' && <Button size="sm" icon={<Check />} loading={confirm.isPending && confirm.variables === e.id} onClick={() => confirm.mutate(e.id)}>Подтвердить</Button>}
                  {e.status !== 'VOIDED' && !e.not_billable_reason && <Button size="sm" variant="ghost" onClick={() => setAct({ id: e.id, cmd: 'not-billable' })}>Не к оплате</Button>}
                  {e.status !== 'VOIDED' && <Button size="sm" variant="ghost" icon={<X />} aria-label="Аннулировать" onClick={() => setAct({ id: e.id, cmd: 'void' })} />}
                </div>
              )}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {collect && <CollectDrawer onClose={() => setCollect(false)} />}
      {act && <CmdConfirm title={act.cmd === 'void' ? 'Аннулировать услугу' : 'Услуга не подлежит оплате'} text="Факт не удаляется — фиксируется основание." url={`/t/${tenantId}/finance/events/${act.id}/${act.cmd}`} confirm="Сохранить" onClose={() => setAct(null)} keys={['fin-events', 'fin-charges']} />}
    </div>
  );
}

function CollectDrawer({ onClose }: { onClose: () => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const [from, setFrom] = useState(`${today().slice(0, 7)}-01`);
  const [to, setTo] = useState(today());
  const m = useMutation({
    mutationFn: () => api<any>(`/t/${tenantId}/finance/collect`, { body: { from, to } }),
    onSuccess: (r) => { inv('fin-events', 'fin-charges', 'fin-overview'); toast(`Найдено фактов: ${r.found}, новых услуг: ${r.created}`); onClose(); },
  });
  return (
    <Drawer open title="Собрать услуги из операций" onClose={onClose} footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>Собрать</Button></>}>
      {m.error && <Alert tone="err">{(m.error as ApiError).message}</Alert>}
      <div className="grid grid-2"><Input label="С" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /><Input label="По" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
      <Alert tone="info">Учитываются только услуги, включённые во вкладке «Услуги и тарифы». Для каждой услуги сразу считается начисление по действующему тарифу; без тарифа — «ожидает тарифа».</Alert>
    </Drawer>
  );
}

// ═══════════ Сверки ═══════════
function Reconciliations() {
  const { tenantId, can } = useWs();
  const toast = useToast();
  const [open, setOpen] = useState<string | null>(null);
  const [manual, setManual] = useState(false);
  const q = useQuery({ queryKey: ['fin-recs', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/finance/reconciliations`) });
  const run = useMutation({
    mutationFn: () => api<any>(`/t/${tenantId}/finance/reconciliations/run`, { body: {} }),
    onSuccess: (r) => { inv('fin-recs', 'fin-charges'); toast(r.created ? `Создано сверок: ${r.created}` : 'Новых сверок нет: разовые клиенты уже сверены, постоянные копят до 15-го / конца месяца'); },
  });
  return (
    <div className="card">
      <div className="row gap-8 wrap" style={{ padding: 16, borderBottom: '1px solid var(--ui-border)', justifyContent: 'space-between' }}>
        <span className="small muted">Разовые клиенты — по готовым начислениям; постоянные — 15-го и в последний день месяца (по договору).</span>
        {can('charge.approve', 'invoice.record') && <div className="row gap-8"><Button size="sm" icon={<Plus />} onClick={() => setManual(true)} data-tour="rec-new">Сверка за период</Button><Button size="sm" variant="primary" icon={<RefreshCw />} loading={run.isPending} onClick={() => run.mutate()}>Сформировать на сегодня</Button></div>}
      </div>
      {q.isPending ? <TableSkeleton /> : q.isError ? <ErrorState error={q.error} /> : q.data.items.length === 0 ? <EmptyState icon={<Scale size={22} />} title="Сверок нет" text="Сначала утвердите начисления." /> : (
        <div className="table-wrap"><table className="table table-cards">
          <thead><tr><th>Сверка</th><th>Клиент</th><th>Период</th><th className="t-right">Сумма</th><th>Статус</th></tr></thead>
          <tbody>{q.data.items.map((r) => (
            <tr key={r.id} className="clickable" onClick={() => setOpen(r.id)}>
              <td className="cell-main">{r.number}<div className="xs fog">{r.kind === 'PERIODIC' ? 'периодическая' : r.kind === 'ADDITIONAL' ? 'дополнительная' : 'разовая'}{r.contract_number && ` · договор ${r.contract_number}`}</div></td>
              <td className="small" data-label="Клиент">{r.client_name}</td>
              <td className="small muted" data-label="Период">{fmtDate(r.period_from)} — {fmtDate(r.period_to)}</td>
              <td className="t-right num" data-label="Сумма"><b>{money(r.total_minor)}</b></td>
              <td data-label="Статус">{r.status === 'CLOSED' ? <OkChip>{REC_STATUS[r.status]}</OkChip> : r.status === 'DISPUTED' ? <ErrChip>{REC_STATUS[r.status]}</ErrChip> : <Chip>{REC_STATUS[r.status]}</Chip>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {open && <ReconciliationDrawer id={open} onClose={() => setOpen(null)} />}
      {manual && <ManualReconDrawer onClose={() => setManual(false)} />}
      {void toast}
    </div>
  );
}

function ReconciliationDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { tenantId, can } = useWs();
  const toast = useToast();
  const [ask, setAsk] = useState<'agree' | 'dispute' | null>(null);
  const q = useQuery({ queryKey: ['fin-rec', tenantId, id], queryFn: () => api<any>(`/t/${tenantId}/finance/reconciliations/${id}`) });
  const cmd = useMutation({
    mutationFn: ({ c, body }: { c: string; body?: any }) => api(`/t/${tenantId}/finance/reconciliations/${id}/${c}`, { body: body ?? {} }),
    onSuccess: () => { inv('fin-rec', 'fin-recs', 'fin-charges'); toast('Готово'); },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  const invoice = useMutation({
    mutationFn: () => api(`/t/${tenantId}/finance/invoices`, { body: { reconciliationId: id } }),
    onSuccess: () => { inv('fin-rec', 'fin-recs', 'fin-invoices'); toast('Черновик счёта создан — вкладка «Счета»'); },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  const r = q.data;
  const edit = r && ['DRAFT', 'DISPUTED'].includes(r.status) && can('charge.approve', 'invoice.record');
  return (
    <Drawer open title={r ? `Сверка ${r.number}` : 'Сверка'} sub={r ? `${r.client_name} · ${fmtDate(r.period_from)} — ${fmtDate(r.period_to)} · ${r.legal_entity_name}` : undefined} onClose={onClose}
      footer={r && can('charge.approve', 'invoice.record') && (
        <div className="row gap-8 wrap">
          {['DRAFT', 'DISPUTED'].includes(r.status) && <Button variant="primary" icon={<Send />} loading={cmd.isPending} onClick={() => cmd.mutate({ c: 'send' })}>Отправлена клиенту</Button>}
          {r.status === 'SENT_FOR_REVIEW' && <><Button variant="primary" icon={<Check />} onClick={() => setAsk('agree')}>Клиент согласовал</Button><Button onClick={() => setAsk('dispute')}>Клиент оспорил</Button></>}
          {r.status === 'AGREED' && <Button onClick={() => cmd.mutate({ c: 'hand-over' })}>Передана бухгалтеру</Button>}
          {['AGREED', 'HANDED_TO_ACCOUNTING'].includes(r.status) && !r.invoice_id && can('invoice.record') && <Button variant="primary" icon={<Receipt />} loading={invoice.isPending} onClick={() => invoice.mutate()}>Черновик счёта</Button>}
        </div>
      )}>
      {q.isPending ? <TableSkeleton rows={3} /> : q.isError ? <ErrorState error={q.error} /> : (
        <>
          <div className="row gap-8 wrap"><Chip>{REC_STATUS[r.status]}</Chip><b>{money(r.total_minor)}</b>{r.contract_number && <span className="small muted">договор {r.contract_number}</span>}</div>
          {r.response_note && <Alert tone={r.status === 'DISPUTED' ? 'warn' : 'info'} title="Ответ клиента">{r.response_note}</Alert>}
          {r.notApprovedInPeriod > 0 && <Alert tone="warn">За период есть неутверждённые начисления клиента: {r.notApprovedInPeriod}. Они не вошли в сверку.</Alert>}
          {r.invoice_id && <Alert tone="ok">По сверке создан счёт — вкладка «Счета».</Alert>}
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Услуга</th><th>Дата</th><th className="t-right">Сумма</th>{edit && <th />}</tr></thead>
            <tbody>{r.lines.map((l: any) => (
              <tr key={l.id}>
                <td className="small">{l.service_name}{KIND[l.kind] && ` · ${KIND[l.kind]}`}<div className="xs fog">{l.source_label ?? ''} · {Number(l.quantity).toLocaleString('ru-RU')} {l.unit_label}</div></td>
                <td className="small muted">{fmtDate(l.occurred_on)}</td>
                <td className="t-right num small">{money(l.total_minor)}</td>
                {edit && <td className="t-right"><Button size="sm" variant="ghost" icon={<X />} aria-label="Исключить из сверки" onClick={() => cmd.mutate({ c: 'remove-charge', body: { chargeId: l.id } })} /></td>}
              </tr>
            ))}</tbody>
          </table></div>
        </>
      )}
      {ask && <CmdConfirm title={ask === 'agree' ? 'Клиент согласовал сверку' : 'Клиент оспорил сверку'} text="Согласование фиксируется фактическим ответом клиента, а не отправкой." field="note" url={`/t/${tenantId}/finance/reconciliations/${id}/${ask}`} confirm="Сохранить" onClose={() => setAsk(null)} keys={['fin-rec', 'fin-recs']} />}
    </Drawer>
  );
}

function ManualReconDrawer({ onClose }: { onClose: () => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const lk = useLookups();
  const [f, setF] = useState({ clientId: '', legalEntityId: '', from: `${today().slice(0, 7)}-01`, to: today() });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const m = useMutation({ mutationFn: () => api(`/t/${tenantId}/finance/reconciliations`, { body: f }), onSuccess: () => { inv('fin-recs', 'fin-charges'); toast('Сверка создана'); onClose(); } });
  return (
    <Drawer open title="Сверка за период" onClose={onClose} footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} disabled={!f.clientId || !f.legalEntityId} onClick={() => m.mutate()}>Создать</Button></>}>
      {m.error && <Alert tone="err">{(m.error as ApiError).message}</Alert>}
      <Select label="Клиент" required value={f.clientId} onChange={set('clientId')} placeholder="Выберите" options={(lk.data?.clients ?? []).map((c: any) => ({ value: c.id, label: c.name }))} />
      <Select label="Юрлицо" required value={f.legalEntityId} onChange={set('legalEntityId')} placeholder="Выберите" options={(lk.data?.legal ?? []).map((c: any) => ({ value: c.id, label: c.name }))} />
      <div className="grid grid-2"><Input label="С" type="date" value={f.from} onChange={set('from')} /><Input label="По" type="date" value={f.to} onChange={set('to')} /></div>
      <p className="xs fog">Если период пересекается с закрытой сверкой — создаётся дополнительная сверка; закрытая не меняется.</p>
    </Drawer>
  );
}

// ═══════════ Счета ═══════════
function Invoices() {
  const { tenantId } = useWs();
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['fin-invoices', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/finance/invoices`) });
  return (
    <div className="card">
      <div className="xs fog" style={{ padding: '12px 16px', borderBottom: '1px solid var(--ui-border)' }}>Счёт и АВР выставляет бухгалтерия. Здесь — черновик («Не выставлен») и регистрация выставленного счёта с внешним номером. Оплата считается только по подтверждённым платежам.</div>
      {q.isPending ? <TableSkeleton /> : q.isError ? <ErrorState error={q.error} /> : q.data.items.length === 0 ? <EmptyState icon={<Receipt size={22} />} title="Счетов нет" text="Счёт создаётся из согласованной сверки или из выбранных утверждённых начислений." /> : (
        <div className="table-wrap"><table className="table table-cards">
          <thead><tr><th>Счёт</th><th>Клиент</th><th>Срок</th><th className="t-right">Сумма</th><th className="t-right">Остаток</th><th>Статус</th></tr></thead>
          <tbody>{q.data.items.map((i) => (
            <tr key={i.id} className="clickable" onClick={() => setOpen(i.id)}>
              <td className="cell-main">{i.external_number ?? 'Не выставлен'}<div className="xs fog">{i.issued_on ? `от ${fmtDate(i.issued_on)}` : 'черновик'}{i.reconciliation_number && ` · сверка ${i.reconciliation_number}`}</div></td>
              <td className="small" data-label="Клиент">{i.client_name}<div className="xs fog">{i.legal_entity_name}</div></td>
              <td className="small" data-label="Срок">{i.due_on ? <span style={{ color: i.overdue ? 'var(--err-fg)' : undefined }}>{fmtDate(i.due_on)}{i.overdue && ' · просрочен'}</span> : i.status === 'ISSUED' ? <span style={{ color: 'var(--warn-fg)' }}>не указан</span> : '—'}</td>
              <td className="t-right num" data-label="Сумма">{money(i.total_minor)}</td>
              <td className="t-right num" data-label="Остаток"><b>{i.status === 'ISSUED' ? money(i.outstanding_minor) : '—'}</b></td>
              <td data-label="Статус">{i.status === 'DRAFT' ? <WarnChip>Не выставлен</WarnChip> : i.status === 'CANCELLED' ? <NeutralChip>Отменён</NeutralChip> : i.pay_status === 'PAID' ? <OkChip>Оплачен</OkChip> : <Chip tone={i.overdue ? 'err' : 'info'}>{PAY_STATUS[i.pay_status]}</Chip>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {open && <InvoiceDrawer id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function InvoiceDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { tenantId, can } = useWs();
  const toast = useToast();
  const [issue, setIssue] = useState({ externalNumber: '', issuedOn: today(), dueOn: '' });
  const [cancel, setCancel] = useState(false);
  const [rev, setRev] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['fin-invoice', tenantId, id], queryFn: () => api<any>(`/t/${tenantId}/finance/invoices/${id}`) });
  const issueM = useMutation({
    mutationFn: () => api(`/t/${tenantId}/finance/invoices/${id}/issue`, { body: { ...issue, dueOn: issue.dueOn || null } }),
    onSuccess: () => { inv('fin-invoice', 'fin-invoices', 'fin-charges', 'fin-recs', 'fin-overview'); toast('Счёт зарегистрирован как выставленный'); },
  });
  const i = q.data;
  return (
    <Drawer open title={i ? (i.external_number ? `Счёт ${i.external_number}` : 'Черновик счёта') : 'Счёт'} sub={i ? `${i.client_name} · ${i.legal_entity_name}${i.contract_number ? ` · договор ${i.contract_number}` : ''}` : undefined} onClose={onClose}
      footer={i && can('invoice.record') && i.status !== 'CANCELLED' && <Button icon={<X />} onClick={() => setCancel(true)}>Отменить счёт</Button>}>
      {q.isPending ? <TableSkeleton rows={3} /> : q.isError ? <ErrorState error={q.error} /> : (
        <>
          <div className="row gap-8 wrap"><b style={{ fontSize: 20 }}>{money(i.total_minor)}</b>{i.status === 'ISSUED' && <Chip tone={i.overdue ? 'err' : 'info'}>{PAY_STATUS[i.pay_status]} · остаток {money(i.outstanding_minor)}</Chip>}{i.status === 'DRAFT' && <WarnChip>Не выставлен</WarnChip>}</div>
          {i.status === 'DRAFT' && can('invoice.record') && (
            <div className="card" style={{ padding: 16 }}>
              <div className="section-title" style={{ fontSize: 15 }}>Регистрация выставленного счёта</div>
              {issueM.error && <Alert tone="err">{(issueM.error as ApiError).message}</Alert>}
              <div className="grid grid-2">
                <Input label="Номер из бухгалтерии" required value={issue.externalNumber} onChange={(e) => setIssue((x) => ({ ...x, externalNumber: e.target.value }))} />
                <Input label="Дата счёта" type="date" required value={issue.issuedOn} onChange={(e) => setIssue((x) => ({ ...x, issuedOn: e.target.value }))} />
                <Input label="Срок оплаты" type="date" value={issue.dueOn} onChange={(e) => setIssue((x) => ({ ...x, dueOn: e.target.value }))} hint="Пусто — по сроку из договора" fieldClass="span-2" />
              </div>
              <Button variant="primary" loading={issueM.isPending} disabled={!issue.externalNumber} onClick={() => issueM.mutate()}>Зарегистрировать</Button>
            </div>
          )}
          <div className="table-wrap"><table className="table"><thead><tr><th>Услуга</th><th>Дата</th><th className="t-right">Без НДС</th><th className="t-right">НДС</th><th className="t-right">Итого</th></tr></thead>
            <tbody>{i.lines.map((l: any) => <tr key={l.id}><td className="small">{l.service_name}{KIND[l.kind] && ` · ${KIND[l.kind]}`}<div className="xs fog">{l.source_label ?? ''}</div></td><td className="small muted">{fmtDate(l.occurred_on)}</td><td className="t-right num small">{money(l.net_minor)}</td><td className="t-right num small">{money(l.vat_minor)}</td><td className="t-right num small"><b>{money(l.total_minor)}</b></td></tr>)}</tbody>
          </table></div>
          {i.allocations.length > 0 && (
            <div className="stack gap-8"><div className="section-title" style={{ fontSize: 15 }}>Оплаты по счёту</div>
              {i.allocations.map((a: any) => (
                <div key={a.id} className="row gap-8" style={{ justifyContent: 'space-between' }}>
                  <span className="small">{a.reference} от {fmtDate(a.received_on)} — <b>{money(a.amount_minor)}</b>{a.reversed_at && <span className="fog"> · отменено</span>}</span>
                  {!a.reversed_at && can('payment.confirm') && <Button size="sm" variant="ghost" icon={<Undo2 />} onClick={() => setRev(a.id)}>Отменить</Button>}
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {cancel && <CmdConfirm title="Отменить счёт" text="Начисления вернутся в «Утверждено». Если по счёту есть оплаты — сначала отмените их распределение." url={`/t/${tenantId}/finance/invoices/${id}/cancel`} confirm="Отменить счёт" onClose={() => setCancel(false)} keys={['fin-invoice', 'fin-invoices', 'fin-charges']} />}
      {rev && <CmdConfirm title="Отменить распределение оплаты" url={`/t/${tenantId}/finance/allocations/${rev}/reverse`} confirm="Отменить" onClose={() => setRev(null)} keys={['fin-invoice', 'fin-invoices', 'fin-payments']} />}
    </Drawer>
  );
}

// ═══════════ Оплаты ═══════════
function Payments() {
  const { tenantId, can } = useWs();
  const toast = useToast();
  const [add, setAdd] = useState(false);
  const [alloc, setAlloc] = useState<any | null>(null);
  const [rev, setRev] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['fin-payments', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/finance/payments`) });
  const confirm = useMutation({
    mutationFn: (id: string) => api(`/t/${tenantId}/finance/payments/${id}/confirm`, { body: {} }),
    onSuccess: () => { inv('fin-payments', 'fin-overview'); toast('Платёж подтверждён'); },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  return (
    <div className="card">
      <div className="row gap-8 wrap" style={{ padding: 16, borderBottom: '1px solid var(--ui-border)', justifyContent: 'space-between' }}>
        <span className="small muted">Фото платёжки от клиента — не оплата. Платёж учитывается после подтверждения бухгалтером и распределения по счетам.</span>
        {can('invoice.record', 'payment.confirm') && <Button size="sm" variant="primary" icon={<Plus />} onClick={() => setAdd(true)}>Платёж</Button>}
      </div>
      {q.isPending ? <TableSkeleton /> : q.isError ? <ErrorState error={q.error} /> : q.data.items.length === 0 ? <EmptyState icon={<Banknote size={22} />} title="Платежей нет" /> : (
        <div className="table-wrap"><table className="table table-cards">
          <thead><tr><th>Платёж</th><th>Клиент</th><th className="t-right">Сумма</th><th className="t-right">Не распределено</th><th>Статус</th><th /></tr></thead>
          <tbody>{q.data.items.map((p) => {
            const free = BigInt(p.amount_minor) - BigInt(p.allocated_minor);
            return (
              <tr key={p.id}>
                <td className="cell-main">{p.reference}<div className="xs fog">{fmtDate(p.received_on)} · {p.method === 'CASH' ? 'наличные' : 'безнал'} · внёс {p.created_by_name}{p.confirmed_by_name && `, подтвердил ${p.confirmed_by_name}`}</div></td>
                <td className="small" data-label="Клиент">{p.client_name}</td>
                <td className="t-right num" data-label="Сумма"><b>{money(p.amount_minor)}</b></td>
                <td className="t-right num" data-label="Не распределено">{p.status === 'CONFIRMED' ? money(free.toString()) : '—'}</td>
                <td data-label="Статус">{p.status === 'PENDING' ? <WarnChip>На подтверждении</WarnChip> : p.status === 'CONFIRMED' ? <OkChip>Подтверждён</OkChip> : <NeutralChip>Сторно</NeutralChip>}{p.reversed_reason && <div className="xs fog">{p.reversed_reason}</div>}</td>
                <td className="t-right">{can('payment.confirm') && (
                  <div className="row gap-4" style={{ justifyContent: 'flex-end' }}>
                    {p.status === 'PENDING' && <Button size="sm" icon={<Check />} loading={confirm.isPending && confirm.variables === p.id} onClick={() => confirm.mutate(p.id)}>Подтвердить</Button>}
                    {p.status === 'CONFIRMED' && free > 0n && <Button size="sm" variant="primary" onClick={() => setAlloc(p)}>Разнести</Button>}
                    {p.status !== 'REVERSED' && <Button size="sm" variant="ghost" icon={<Undo2 />} aria-label="Сторно" onClick={() => setRev(p.id)} />}
                  </div>
                )}</td>
              </tr>
            );
          })}</tbody>
        </table></div>
      )}
      {add && <PaymentDrawer onClose={() => setAdd(false)} />}
      {alloc && <AllocateDrawer payment={alloc} onClose={() => setAlloc(null)} />}
      {rev && <CmdConfirm title="Сторно платежа" text="Распределения по счетам отменятся, остатки восстановятся. История сохраняется." url={`/t/${tenantId}/finance/payments/${rev}/reverse`} confirm="Сторнировать" onClose={() => setRev(null)} keys={['fin-payments', 'fin-invoices', 'fin-overview']} />}
    </div>
  );
}

function PaymentDrawer({ onClose }: { onClose: () => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const lk = useLookups();
  const [f, setF] = useState({ legalEntityId: '', clientId: '', receivedOn: today(), amount: '', method: 'BANK', reference: '', note: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const m = useMutation({ mutationFn: () => api(`/t/${tenantId}/finance/payments`, { body: f }), onSuccess: () => { inv('fin-payments'); toast('Платёж зарегистрирован — ждёт подтверждения'); onClose(); } });
  const err = m.error as ApiError | null;
  return (
    <Drawer open title="Регистрация платежа" onClose={onClose} footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} disabled={!f.legalEntityId || !f.clientId || !f.amount || !f.reference} onClick={() => m.mutate()}>Зарегистрировать</Button></>}>
      {err && <Alert tone="err">{err.message}</Alert>}
      <Select label="Плательщик" required value={f.clientId} onChange={set('clientId')} placeholder="Выберите" options={(lk.data?.clients ?? []).map((c: any) => ({ value: c.id, label: c.name }))} />
      <Select label="Получатель (юрлицо)" required value={f.legalEntityId} onChange={set('legalEntityId')} placeholder="Выберите" options={(lk.data?.legal ?? []).map((c: any) => ({ value: c.id, label: c.name }))} />
      <div className="grid grid-2">
        <Input label="Сумма, ₸" required inputMode="decimal" value={f.amount} onChange={set('amount')} error={err?.fields?.amount} />
        <Input label="Дата" type="date" required value={f.receivedOn} onChange={set('receivedOn')} />
        <Select label="Способ" value={f.method} onChange={set('method')} options={[{ value: 'BANK', label: 'Безналичный' }, { value: 'CASH', label: 'Наличные' }]} />
        <Input label="Номер платёжки / чека" required value={f.reference} onChange={set('reference')} />
      </div>
      <Textarea label="Примечание" value={f.note} onChange={set('note')} rows={2} />
    </Drawer>
  );
}

function AllocateDrawer({ payment, onClose }: { payment: any; onClose: () => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const invoices = useQuery({ queryKey: ['fin-invoices', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/finance/invoices`) });
  const options = useMemo(() => (invoices.data?.items ?? []).filter((i) => i.status === 'ISSUED' && i.client_id === payment.client_id && i.legal_entity_id === payment.legal_entity_id && BigInt(i.outstanding_minor) > 0n), [invoices.data, payment]);
  const [invoiceId, setInvoiceId] = useState('');
  const [amount, setAmount] = useState('');
  const free = BigInt(payment.amount_minor) - BigInt(payment.allocated_minor);
  const m = useMutation({ mutationFn: () => api(`/t/${tenantId}/finance/payments/${payment.id}/allocate`, { body: { invoiceId, amount } }), onSuccess: () => { inv('fin-payments', 'fin-invoices', 'fin-overview'); toast('Оплата разнесена'); onClose(); } });
  const pick = (id: string) => {
    setInvoiceId(id);
    const i = options.find((x) => x.id === id);
    if (i) { const v = BigInt(i.outstanding_minor) < free ? BigInt(i.outstanding_minor) : free; setAmount(`${v / 100n}${v % 100n ? `,${String(v % 100n).padStart(2, '0')}` : ''}`); }
  };
  return (
    <Drawer open title={`Разнести платёж ${payment.reference}`} sub={`Свободно: ${money(free.toString())}`} onClose={onClose} footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} disabled={!invoiceId || !amount} onClick={() => m.mutate()}>Разнести</Button></>}>
      {m.error && <Alert tone="err">{(m.error as ApiError).message}</Alert>}
      {options.length === 0 ? <EmptyState title="Нет неоплаченных счетов этого плательщика" text="Остаток платежа учитывается как аванс." /> : (
        <>
          <Select label="Счёт" required value={invoiceId} onChange={(e) => pick(e.target.value)} placeholder="Выберите" options={options.map((i) => ({ value: i.id, label: `${i.external_number} от ${fmtDate(i.issued_on)} — остаток ${money(i.outstanding_minor)}` }))} />
          <Input label="Сумма, ₸" required inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} hint="Не больше свободного остатка платежа и долга по счёту" />
        </>
      )}
    </Drawer>
  );
}

// ═══════════ Договоры ═══════════
const SETTLE: Record<string, string> = { PREPAY: 'Предоплата', POSTPAY: 'Постоплата' };
const RECON: Record<string, string> = { ONE_OFF: 'Разовые сверки', SEMI_MONTHLY: '15-го и в конце месяца', MONTHLY: 'В конце месяца' };
const CONTRACT_STATUS: Record<string, [string, any]> = { DRAFT: ['Черновик', 'info'], AWAITING_SIGNATURES: ['Ждёт подписей', 'warn'], ACTIVE: ['Действует', 'ok'], EXPIRED: ['Истёк', 'warn'], TERMINATED: ['Расторгнут', 'info'] };

function Contracts() {
  const { tenantId, can } = useWs();
  const toast = useToast();
  const [edit, setEdit] = useState<any | null>(null);
  const [term, setTerm] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['fin-contracts', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/finance/contracts`) });
  const cmd = useMutation({
    mutationFn: ({ id, c, body }: { id: string; c: string; body?: any }) => api(`/t/${tenantId}/finance/contracts/${id}/${c}`, { body: body ?? {} }),
    onSuccess: () => { inv('fin-contracts', 'fin-lookups'); toast('Готово'); },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  return (
    <div className="card">
      <div className="row gap-8 wrap" style={{ padding: 16, borderBottom: '1px solid var(--ui-border)', justifyContent: 'space-between' }}>
        <span className="small muted">Договор определяет юрлицо, индивидуальные тарифы, постоплату (допуск к выдаче СВХ) и график сверок. Трёхсторонние соглашения тупика — в разделе «Тупик».</span>
        {can('contract.manage') && <Button size="sm" variant="primary" icon={<Plus />} onClick={() => setEdit({})}>Договор</Button>}
      </div>
      {q.isPending ? <TableSkeleton /> : q.isError ? <ErrorState error={q.error} /> : q.data.items.length === 0 ? <EmptyState icon={<FileText size={22} />} title="Договоров нет" text="Без договора клиент считается разовым: предоплата и сверка по каждой услуге." /> : (
        <div className="table-wrap"><table className="table table-cards">
          <thead><tr><th>Договор</th><th>Клиент</th><th>Расчёты</th><th>Срок</th><th>Статус</th><th /></tr></thead>
          <tbody>{q.data.items.map((k) => (
            <tr key={k.id}>
              <td className="cell-main">{k.number}<div className="xs fog">{k.legal_entity_name}{k.site_name && ` · ${k.site_name}`}</div></td>
              <td className="small" data-label="Клиент">{k.client_name}</td>
              <td className="small" data-label="Расчёты">{SETTLE[k.settlement]}{k.payment_terms_days != null && `, ${k.payment_terms_days} дн.`}<div className="xs fog">{RECON[k.reconciliation]}</div></td>
              <td className="small" data-label="Срок">{fmtDate(k.valid_from)} — {k.valid_to ? fmtDate(k.valid_to) : 'бессрочно'}{k.expiring && <div className="xs" style={{ color: 'var(--warn-fg)' }}>истекает в течение 30 дней</div>}</td>
              <td data-label="Статус"><S map={CONTRACT_STATUS} v={k.effective_status} /><div className="xs fog">подписи: клиент {k.signed_client_on ? '✓' : '—'}, мы {k.signed_provider_on ? '✓' : '—'}{k.scan_received && ' · скан'}</div></td>
              <td className="t-right">{can('contract.manage') && k.status !== 'TERMINATED' && (
                <div className="row gap-4 wrap" style={{ justifyContent: 'flex-end' }}>
                  {k.status === 'DRAFT' && <Button size="sm" onClick={() => cmd.mutate({ id: k.id, c: 'send' })}>На подпись</Button>}
                  {!k.signed_client_on && k.status !== 'DRAFT' && <Button size="sm" variant="ghost" onClick={() => cmd.mutate({ id: k.id, c: 'sign', body: { party: 'CLIENT', on: today(), scan: true } })}>Подписал клиент</Button>}
                  {!k.signed_provider_on && k.status !== 'DRAFT' && <Button size="sm" variant="ghost" onClick={() => cmd.mutate({ id: k.id, c: 'sign', body: { party: 'PROVIDER', on: today() } })}>Подписали мы</Button>}
                  {k.status === 'AWAITING_SIGNATURES' && k.signed_client_on && k.signed_provider_on && <Button size="sm" variant="primary" onClick={() => cmd.mutate({ id: k.id, c: 'activate' })}>Ввести в действие</Button>}
                  <Button size="sm" variant="ghost" onClick={() => setEdit(k)}>Изменить</Button>
                  <Button size="sm" variant="ghost" icon={<X />} aria-label="Расторгнуть" onClick={() => setTerm(k.id)} />
                </div>
              )}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {edit && <ContractDrawer item={edit} onClose={() => setEdit(null)} />}
      {term && <CmdConfirm title="Расторгнуть договор" url={`/t/${tenantId}/finance/contracts/${term}/terminate`} confirm="Расторгнуть" onClose={() => setTerm(null)} keys={['fin-contracts']} />}
    </div>
  );
}

function ContractDrawer({ item, onClose }: { item: any; onClose: () => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const lk = useLookups();
  const isNew = !item.id;
  const [f, setF] = useState({
    legalEntityId: item.legal_entity_id ?? '', clientId: item.client_id ?? '', number: item.number ?? '', siteId: item.site_id ?? '', validFrom: item.valid_from ?? today(), validTo: item.valid_to ?? '',
    settlement: item.settlement ?? 'PREPAY', paymentTermsDays: item.payment_terms_days != null ? String(item.payment_terms_days) : '', reconciliation: item.reconciliation ?? 'ONE_OFF',
    servicesNote: item.services_note ?? '', originalLocation: item.original_location ?? '', note: item.note ?? '',
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const body = { ...f, siteId: f.siteId || null, validTo: f.validTo || null, paymentTermsDays: f.paymentTermsDays === '' ? null : Number(f.paymentTermsDays), ...(isNew ? {} : { version: item.version }) };
  const m = useMutation({
    mutationFn: () => api(isNew ? `/t/${tenantId}/finance/contracts` : `/t/${tenantId}/finance/contracts/${item.id}`, { method: isNew ? 'POST' : 'PUT', body }),
    onSuccess: () => { inv('fin-contracts', 'fin-lookups'); toast(isNew ? 'Договор создан черновиком' : 'Договор сохранён'); onClose(); },
  });
  const err = m.error as ApiError | null;
  return (
    <Drawer open title={isNew ? 'Новый договор' : `Договор ${item.number}`} onClose={onClose} footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} disabled={!f.legalEntityId || !f.clientId || !f.number} onClick={() => m.mutate()}>Сохранить</Button></>}>
      {err && <Alert tone="err">{err.message}</Alert>}
      <Select label="Наше юрлицо" required value={f.legalEntityId} onChange={set('legalEntityId')} placeholder="Выберите" options={(lk.data?.legal ?? []).map((c: any) => ({ value: c.id, label: c.name }))} />
      <Select label="Клиент" required value={f.clientId} onChange={set('clientId')} placeholder="Выберите" options={(lk.data?.clients ?? []).map((c: any) => ({ value: c.id, label: c.name }))} />
      <div className="grid grid-2">
        <Input label="Номер" required value={f.number} onChange={set('number')} hint="Уникален в реестре юрлица" />
        <Select label="Объект" value={f.siteId} onChange={set('siteId')} placeholder="Все объекты" options={(lk.data?.sites ?? []).map((c: any) => ({ value: c.id, label: c.name }))} />
        <Input label="Действует с" type="date" required value={f.validFrom} onChange={set('validFrom')} />
        <Input label="по" type="date" value={f.validTo} onChange={set('validTo')} hint="Пусто — бессрочно" />
        <Select label="Расчёты" value={f.settlement} onChange={set('settlement')} options={[{ value: 'PREPAY', label: 'Предоплата' }, { value: 'POSTPAY', label: 'Постоплата' }]} />
        <Input label="Срок оплаты, дней" inputMode="numeric" value={f.paymentTermsDays} onChange={set('paymentTermsDays')} required={f.settlement === 'POSTPAY'} error={err?.fields?.paymentTermsDays} />
      </div>
      <Select label="Сверки" value={f.reconciliation} onChange={set('reconciliation')} options={Object.entries(RECON).map(([value, label]) => ({ value, label }))} />
      {f.settlement === 'POSTPAY' && <Alert tone="info">Постоплата допускает выдачу груза СВХ без оплаты каждого счёта; долг при этом учитывается отдельно.</Alert>}
      <Input label="Услуги по договору" value={f.servicesNote} onChange={set('servicesNote')} />
      <Input label="Где хранится оригинал" value={f.originalLocation} onChange={set('originalLocation')} />
      <Textarea label="Примечание" value={f.note} onChange={set('note')} rows={2} />
    </Drawer>
  );
}

// ═══════════ Услуги и тарифы ═══════════
function Tariffs() {
  const { tenantId, can } = useWs();
  const [add, setAdd] = useState<any | null>(null);
  const q = useQuery({ queryKey: ['fin-services', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/finance/services`) });
  const toast = useToast();
  const toggle = useMutation({
    mutationFn: (s: any) => api(`/t/${tenantId}/finance/services/${s.id}`, { method: 'PUT', body: { name: s.name, isActive: !s.is_active } }),
    onSuccess: () => { inv('fin-services'); toast('Сохранено'); },
  });
  return (
    <div className="stack gap-12">
      <Alert tone="info">Цена услуги — версия тарифа с датой начала. Новая версия закрывает предыдущую; уже рассчитанные начисления сохраняют свою версию. Индивидуальная цена по договору важнее общего прайса. Ставки задаёт владелец — демо-прайс помечен.</Alert>
      {q.isPending ? <TableSkeleton /> : q.isError ? <ErrorState error={q.error} /> : q.data.items.map((s) => {
        const current = s.tariffs.filter((t: any) => t.current);
        return (
          <div key={s.id} className="card" style={{ opacity: s.is_active ? 1 : 0.6 }}>
            <div className="card-head">
              <div><div className="card-title">{s.name} <span className="fog small">· {s.unit_label}</span></div><div className="card-sub">{s.category}{s.auto_source ? ' · собирается из операций автоматически' : ' · вносится вручную'}</div></div>
              {can('tariff.manage') && <div className="row gap-8"><Button size="sm" variant="ghost" onClick={() => toggle.mutate(s)}>{s.is_active ? 'Выключить' : 'Включить'}</Button>{s.is_active && <Button size="sm" icon={<Plus />} onClick={() => setAdd(s)}>Цена</Button>}</div>}
            </div>
            {s.tariffs.length === 0 ? <div className="small" style={{ padding: '12px 24px', color: s.is_active ? 'var(--warn-fg)' : undefined }}>{s.is_active ? 'Тариф не задан — начисления будут «ожидать тарифа»' : 'Услуга выключена'}</div> : (
              <div className="table-wrap"><table className="table"><tbody>{s.tariffs.map((t: any) => (
                <tr key={t.id} style={{ opacity: t.current ? 1 : 0.55 }}>
                  <td className="small"><b>{money(t.rate_minor)}</b> {s.unit_label}{t.free_units > 0 && ` · льгота ${Number(t.free_units)}`}{t.min_amount_minor && ` · минимум ${money(t.min_amount_minor)}`}</td>
                  <td className="small muted">{t.vat_mode === 'EXCLUDED' ? `+ НДС ${Number(t.vat_rate)}%` : t.vat_mode === 'INCLUDED' ? `НДС ${Number(t.vat_rate)}% внутри` : 'без НДС'}</td>
                  <td className="small">{t.contract_number ? `по договору ${t.contract_number} (${t.contract_client})` : t.site_name ?? 'все объекты'}<div className="xs fog">{t.legal_entity_name}</div></td>
                  <td className="small muted">{fmtDate(t.valid_from)} — {t.valid_to ? fmtDate(t.valid_to) : 'бессрочно'}</td>
                  <td className="t-right">{t.current ? <OkChip>Действует</OkChip> : <NeutralChip>Архив</NeutralChip>}{t.is_demo && <> <Chip tone="warn">демо</Chip></>}</td>
                </tr>
              ))}</tbody></table></div>
            )}
            {current.length === 0 && s.tariffs.length > 0 && s.is_active && <div className="xs" style={{ padding: '0 24px 12px', color: 'var(--warn-fg)' }}>Действующей версии на сегодня нет</div>}
          </div>
        );
      })}
      {add && <TariffDrawer service={add} onClose={() => setAdd(null)} />}
    </div>
  );
}

function TariffDrawer({ service, onClose }: { service: any; onClose: () => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const lk = useLookups();
  const [f, setF] = useState({ legalEntityId: '', siteId: '', contractId: '', rate: '', vatMode: 'EXCLUDED', vatRate: '12', freeUnits: '0', minAmount: '', validFrom: today(), note: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const m = useMutation({
    mutationFn: () => api(`/t/${tenantId}/finance/tariffs`, { body: { ...f, serviceId: service.id, siteId: f.siteId || null, contractId: f.contractId || null, minAmount: f.minAmount || null, vatRate: Number(f.vatRate), freeUnits: Number(f.freeUnits.replace(',', '.')) } }),
    onSuccess: () => { inv('fin-services'); toast('Новая версия тарифа сохранена'); onClose(); },
  });
  const err = m.error as ApiError | null;
  const contracts = (lk.data?.contracts ?? []).filter((k: any) => !f.legalEntityId || k.legal_entity_id === f.legalEntityId);
  return (
    <Drawer open title={`Цена: ${service.name}`} sub={service.unit_label} onClose={onClose} footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} disabled={!f.legalEntityId || !f.rate} onClick={() => m.mutate()}>Сохранить версию</Button></>}>
      {err && <Alert tone="err">{err.message}</Alert>}
      <Select label="Юрлицо, оказывающее услугу" required value={f.legalEntityId} onChange={set('legalEntityId')} placeholder="Выберите" options={(lk.data?.legal ?? []).map((c: any) => ({ value: c.id, label: c.name }))} />
      <div className="grid grid-2">
        <Select label="Объект" value={f.siteId} onChange={set('siteId')} placeholder="Все объекты" options={(lk.data?.sites ?? []).map((c: any) => ({ value: c.id, label: c.name }))} />
        <Select label="Индивидуально по договору" value={f.contractId} onChange={set('contractId')} placeholder="Общий прайс" options={contracts.map((k: any) => ({ value: k.id, label: `${k.number} · ${k.client_name}` }))} />
        <Input label={`Ставка, ₸ ${service.unit_label}`} required inputMode="decimal" value={f.rate} onChange={set('rate')} error={err?.fields?.rate} />
        <Input label="Действует с" type="date" required value={f.validFrom} onChange={set('validFrom')} />
        <Select label="НДС" value={f.vatMode} onChange={set('vatMode')} options={[{ value: 'EXCLUDED', label: 'Сверху ставки' }, { value: 'INCLUDED', label: 'Включён в ставку' }, { value: 'NONE', label: 'Без НДС' }]} />
        <Input label="Ставка НДС, %" inputMode="decimal" value={f.vatRate} onChange={set('vatRate')} />
        <Input label="Льготный объём" inputMode="decimal" value={f.freeUnits} onChange={set('freeUnits')} hint="Не оплачивается: сутки, тонны…" />
        <Input label="Минимальная сумма, ₸" inputMode="decimal" value={f.minAmount} onChange={set('minAmount')} />
      </div>
      <Textarea label="Примечание" value={f.note} onChange={set('note')} rows={2} />
    </Drawer>
  );
}

// ═══════════ Неустойки ═══════════
const PEN_STATUS: Record<string, [string, any]> = { PROPOSED: ['Предложена', 'warn'], APPROVED: ['Утверждена', 'info'], PRESENTED: ['Предъявлена', 'dark'], DISPUTED: ['Оспорена', 'err'], WAIVED: ['Отменена', 'info'] };
function Penalties() {
  const { tenantId, can } = useWs();
  const toast = useToast();
  const [add, setAdd] = useState(false);
  const [act, setAct] = useState<{ id: string; cmd: string } | null>(null);
  const q = useQuery({ queryKey: ['fin-penalties', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/finance/penalties`) });
  const cmd = useMutation({
    mutationFn: ({ id, c }: { id: string; c: string }) => api(`/t/${tenantId}/finance/penalties/${id}/${c}`, { body: {} }),
    onSuccess: () => { inv('fin-penalties', 'fin-charges'); toast('Готово'); },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  return (
    <div className="card">
      <div className="row gap-8 wrap" style={{ padding: 16, borderBottom: '1px solid var(--ui-border)', justifyContent: 'space-between' }}>
        <span className="small muted">Просрочка сама по себе не создаёт неустойку. Без договора, пункта-основания и суммы — только предупреждение.</span>
        {can('charge.approve', 'contract.manage') && <Button size="sm" icon={<Plus />} onClick={() => setAdd(true)}>Предложить</Button>}
      </div>
      {q.isPending ? <TableSkeleton /> : q.isError ? <ErrorState error={q.error} /> : q.data.items.length === 0 ? <EmptyState icon={<Gavel size={22} />} title="Неустоек нет" /> : (
        <div className="table-wrap"><table className="table table-cards">
          <thead><tr><th>Клиент</th><th>Основание</th><th className="t-right">Сумма</th><th>Статус</th><th /></tr></thead>
          <tbody>{q.data.items.map((p) => (
            <tr key={p.id}>
              <td className="cell-main">{p.client_name}<div className="xs fog">{p.contract_number ? `договор ${p.contract_number}` : 'без договора'}{p.period_from && ` · ${fmtDate(p.period_from)} — ${fmtDate(p.period_to)}`}</div></td>
              <td className="small" data-label="Основание">{p.basis ?? <span style={{ color: 'var(--warn-fg)' }}>не указано</span>}{p.rate_note && <div className="xs fog">{p.rate_note}</div>}{p.note && <div className="xs fog">{p.note}</div>}</td>
              <td className="t-right num" data-label="Сумма">{money(p.amount_minor)}</td>
              <td data-label="Статус"><S map={PEN_STATUS} v={p.status} /></td>
              <td className="t-right">{can('charge.approve') && (
                <div className="row gap-4" style={{ justifyContent: 'flex-end' }}>
                  {p.status === 'PROPOSED' && <Button size="sm" onClick={() => cmd.mutate({ id: p.id, c: 'approve' })}>Утвердить</Button>}
                  {p.status === 'APPROVED' && <Button size="sm" variant="primary" onClick={() => cmd.mutate({ id: p.id, c: 'present' })}>Предъявить</Button>}
                  {['APPROVED', 'PRESENTED'].includes(p.status) && <Button size="sm" variant="ghost" onClick={() => setAct({ id: p.id, cmd: 'dispute' })}>Оспорена</Button>}
                  {p.status !== 'WAIVED' && <Button size="sm" variant="ghost" icon={<X />} aria-label="Отменить" onClick={() => setAct({ id: p.id, cmd: 'waive' })} />}
                </div>
              )}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {add && <PenaltyDrawer onClose={() => setAdd(false)} />}
      {act && <CmdConfirm title={act.cmd === 'waive' ? 'Отменить неустойку' : 'Клиент оспорил неустойку'} url={`/t/${tenantId}/finance/penalties/${act.id}/${act.cmd}`} confirm="Сохранить" onClose={() => setAct(null)} keys={['fin-penalties', 'fin-charges']} />}
    </div>
  );
}

function PenaltyDrawer({ onClose }: { onClose: () => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const lk = useLookups();
  const [f, setF] = useState({ clientId: '', contractId: '', basis: '', periodFrom: '', periodTo: '', base: '', rateNote: '', amount: '', note: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const body = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v === '' ? null : v]));
  const m = useMutation({ mutationFn: () => api(`/t/${tenantId}/finance/penalties`, { body }), onSuccess: () => { inv('fin-penalties'); toast('Неустойка предложена'); onClose(); } });
  return (
    <Drawer open title="Предложить неустойку" onClose={onClose} footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} disabled={!f.clientId} onClick={() => m.mutate()}>Сохранить</Button></>}>
      {m.error && <Alert tone="err">{(m.error as ApiError).message}</Alert>}
      <Select label="Клиент" required value={f.clientId} onChange={set('clientId')} placeholder="Выберите" options={(lk.data?.clients ?? []).map((c: any) => ({ value: c.id, label: c.name }))} />
      <Select label="Договор" value={f.contractId} onChange={set('contractId')} placeholder="Не выбран" options={(lk.data?.contracts ?? []).filter((k: any) => !f.clientId || k.client_id === f.clientId).map((k: any) => ({ value: k.id, label: k.number }))} />
      <Input label="Основание (пункт договора)" value={f.basis} onChange={set('basis')} placeholder="п. 5.2" />
      <div className="grid grid-2">
        <Input label="Период с" type="date" value={f.periodFrom} onChange={set('periodFrom')} />
        <Input label="по" type="date" value={f.periodTo} onChange={set('periodTo')} />
        <Input label="База, ₸" inputMode="decimal" value={f.base} onChange={set('base')} />
        <Input label="Ставка" value={f.rateNote} onChange={set('rateNote')} placeholder="0,1% в день" />
      </div>
      <Input label="Сумма, ₸" inputMode="decimal" value={f.amount} onChange={set('amount')} />
      <Textarea label="Комментарий" value={f.note} onChange={set('note')} rows={2} />
      <p className="xs fog">Утвердить можно только при указанных договоре, основании и сумме. Предъявленная неустойка становится начислением.</p>
    </Drawer>
  );
}

export function FinanceLink({ children }: { children: ReactNode }) {
  const { base } = useWs();
  return <Link to={`${base}/finance`}>{children}</Link>;
}
