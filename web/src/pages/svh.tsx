import { useState, type ReactNode } from 'react';
import { Link, NavLink, useNavigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  AlertTriangle, ArrowLeft, ArrowRight, Ban, Check, CheckCircle2, CircleDashed, Clock, FileText, History, Lock, Package, Plus, Search, ShieldCheck, Timer, Trash2, Truck, Warehouse,
} from 'lucide-react';
import { api, ApiError, queryClient } from '../api';
import { useWs } from '../shell';
import {
  Alert, Button, Checkbox, Chip, ConfirmDialog, Drawer, EmptyState, ErrorState, Input, PageHeader, PageSkeleton, Select, Skeleton, TableSkeleton, Textarea, useForm, useToast, cx,
  OkChip, WarnChip, ErrChip, NeutralChip, useUnsavedGuard,
} from '../ui';
import { fmtDateTime, fmtNum, fmtDate } from '../i18n';
import { DocumentsCard, AUDIT_LABEL } from './directory';
import { SvhOccupancyLive } from './occupancy';

type Tone = 'ok' | 'warn' | 'err' | 'info' | 'dark';
const STATE: Record<string, [string, Tone]> = {
  WAITING_DOCUMENTS: ['Ожидает документов', 'warn'], WAITING_UNLOAD: ['Ожидает выгрузки', 'warn'], WAITING_RELEASE: ['Ожидает выпуска', 'warn'],
  WAITING_PAYMENT: ['Ожидает оплаты', 'warn'], READY: ['Готов к выдаче', 'ok'], ISSUED: ['Выдан', 'info'], ONWARD: ['Транзит дальше', 'info'], PROBLEM: ['Проблема', 'err'],
};
const ARRIVAL_PLACEMENT: Record<string, string> = { OUTSIDE_SITE: 'Вне территории', ON_SITE_OUTSIDE_CUSTOMS_ZONE: 'На территории, вне зоны', IN_CUSTOMS_ZONE: 'В зоне СВХ', LEFT_SITE: 'Убыл' };
const PLACEMENT: Record<string, string> = { EXPECTED: 'Ожидается', IN_TRANSPORT: 'В транспорте', STORED: 'На хранении', PARTIALLY_ISSUED: 'Частично выдан', ISSUED: 'Выдан', ONWARD_TRANSIT: 'Транзит дальше' };
const CLEARANCE: Record<string, string> = { DRAFT: 'Черновик', WAITING_DOCUMENTS: 'Ожидает документов', DOCUMENTS_CHECKED: 'Документы проверены', KEDEN_RECORDED: 'Зарегистрировано в Кеден' };
const CONF: Record<string, [string, Tone]> = { NOT_REQUESTED: ['Не запрошено', 'info'], PENDING: ['Ждёт инспектора', 'warn'], CONFIRMED: ['Подтверждено', 'ok'], DENIED: ['Отказано', 'err'], REVOKED: ['Отозвано', 'err'] };
const SAFE: Record<string, string> = { NOT_APPLICABLE: 'Не применяется', SEALED: 'Запечатан', TRANSFERRED_TO_AUTHORIZED_PERSON: 'Передан уполномоченному', OPENED_BY_INSPECTOR_CONFIRMED: 'Вскрыт инспектором', RETURNED_DOCUMENTS: 'Документы возвращены' };
const FIN: Record<string, [string, Tone]> = { NOT_CHECKED: ['Не подтверждено', 'warn'], PAID_CONFIRMED: ['Оплата подтверждена', 'ok'], POSTPAY_CONTRACT: ['Постоплата по договору', 'ok'], BLOCKED: ['Заблокировано', 'err'] };
const CHECK_LABEL: Record<string, string> = {
  SCAN_BEFORE_PRINT: 'Сканы документов до печати', REQUISITES_VERIFIED: 'Сверены реквизиты, транспорт, ТН ВЭД, вес, количество', COPIES_PREPARED: 'Подготовлены копии транзитной декларации / CMR / описи',
  PRINT_MARKS: 'Отметки на оригинале и копиях (дата, номер краткой)', SCAN_AFTER_PRINT: 'Скан после печати', ARCHIVE_COPY: 'Архивная копия', ORIGINALS_RETURNED: 'Оригиналы возвращены / переданы', PHOTOS_TO_INSPECTOR: 'Фото номеров и пломбы переданы инспектору',
};
const inv = (...k: string[]) => k.forEach((x) => queryClient.invalidateQueries({ queryKey: [x] }));
const S = ({ map, v }: { map: Record<string, [string, Tone]>; v: string }) => {
  const [l, t] = map[v] ?? [v, 'info'];
  return <Chip tone={t} icon={t === 'ok' ? <CheckCircle2 aria-hidden /> : t === 'warn' ? <Clock aria-hidden /> : t === 'err' ? <AlertTriangle aria-hidden /> : <CircleDashed aria-hidden />}>{l}</Chip>;
};
const kg = (v: any) => (v == null ? '—' : `${fmtNum(v, 3)} кг`);

export function TimerChip({ timer }: { timer: any }) {
  if (!timer || timer.state === 'NOT_STARTED') return <NeutralChip>Таймер не запущен</NeutralChip>;
  if (timer.state === 'DONE') return timer.late ? <WarnChip>Зарегистрировано с опозданием</WarnChip> : <OkChip>Зарегистрировано в срок</OkChip>;
  const m = Math.abs(timer.minutesLeft);
  const txt = `${Math.floor(m / 60)} ч ${m % 60} мин`;
  return timer.state === 'OVERDUE' ? <ErrChip>2 ч превышены на {txt}</ErrChip> : timer.state === 'WARNING' ? <Chip tone="warn" icon={<Timer aria-hidden />}>Осталось {txt}</Chip> : <Chip icon={<Timer aria-hidden />}>Осталось {txt}</Chip>;
}

function useSvhSite() {
  const { ctx, siteId } = useWs();
  const sites = ctx.sites.filter((s) => s.is_active && s.modules.includes('SVH'));
  const current = sites.find((s) => s.id === siteId) ?? sites[0];
  return { sites, current, filter: siteId && sites.some((s) => s.id === siteId) ? `siteId=${siteId}` : '' };
}

/** Универсальная форма команды: поля описываются списком, отправка — в одну команду сервера. */
type FieldSpec = { name: string; label: string; type?: 'text' | 'date' | 'number' | 'select' | 'textarea' | 'checkbox' | 'datetime'; options?: { value: string; label: string }[]; required?: boolean; hint?: string; initial?: any };
function CmdDrawer({ title, sub, fields, url, extra, submit, onClose, note, danger }: {
  title: string; sub?: ReactNode; fields: FieldSpec[]; url: string; extra?: Record<string, unknown>; submit?: string; onClose: () => void; note?: ReactNode; danger?: boolean;
}) {
  const toast = useToast();
  const init = Object.fromEntries(fields.map((f) => [f.name, f.initial ?? (f.type === 'checkbox' ? false : '')]));
  const f = useForm<Record<string, any>>(init);
  const m = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = { ...extra };
      for (const fs of fields) {
        const v = f.values[fs.name];
        body[fs.name] = fs.type === 'number' ? (v === '' ? null : Number(String(v).replace(',', '.'))) : v === '' ? null : v;
      }
      if ('equipmentText' in body) {
        body.equipment = String(body.equipmentText ?? '').split(',').map((x) => x.trim()).filter(Boolean);
        delete body.equipmentText;
      }
      return api(url, { body });
    },
    onSuccess: () => { inv('svh-k', 'svh-arrival', 'svh-list', 'svh-overview', 'svh-arrivals', 'dashboard'); toast('Сохранено'); onClose(); },
    onError: f.fromError,
  });
  const err = m.error as ApiError | null;
  return (
    <Drawer open title={title} sub={sub} onClose={onClose} dirty={f.dirty}
      footer={<><Button onClick={onClose}>Отмена</Button><Button variant={danger ? 'danger' : 'primary'} loading={m.isPending} onClick={() => m.mutate()}>{submit ?? 'Сохранить'}</Button></>}>
      {err && !Object.keys(err.fields).length && <Alert tone={err.status === 409 ? 'warn' : 'err'}>{err.message}{Array.isArray(err.details?.checks) && <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{err.details.checks.filter((c: any) => !c.ok).map((c: any) => <li key={c.key}>{c.label}: {c.reason}</li>)}</ul>}</Alert>}
      {note}
      {fields.map((fs) => fs.type === 'select' ? <Select key={fs.name} label={fs.label} required={fs.required} hint={fs.hint} placeholder={fs.required ? '— выберите —' : '—'} options={fs.options ?? []} {...f.bind(fs.name)} />
        : fs.type === 'textarea' ? <Textarea key={fs.name} label={fs.label} required={fs.required} hint={fs.hint} rows={3} {...f.bind(fs.name)} />
          : fs.type === 'checkbox' ? <Checkbox key={fs.name} checked={!!f.values[fs.name]} onChange={(v) => f.set(fs.name, v)}>{fs.label}</Checkbox>
            : <Input key={fs.name} label={fs.label} required={fs.required} hint={fs.hint} type={fs.type === 'date' ? 'date' : 'text'} inputMode={fs.type === 'number' ? 'decimal' : undefined} {...f.bind(fs.name)} />)}
    </Drawer>
  );
}

function SvhTabs({ counts }: { counts?: Record<string, number> }) {
  const { base } = useWs();
  const [sp] = useSearchParams();
  const tab = sp.get('tab') ?? 'arrivals';
  const tabs: [string, string][] = [['arrivals', 'Прибытия'], ['clearance', 'На оформлении'], ['unload', 'Ожидает выгрузки'], ['stored', 'На хранении'], ['release', 'К выпуску'], ['issued', 'Выданные'], ['problems', 'Проблемы'], ['transit', 'Транзит дальше']];
  return (
    <nav className="tabs" aria-label="Фильтры СВХ">
      {tabs.map(([k, l]) => <NavLink key={k} to={`${base}/svh?tab=${k}`} className={cx('tab', tab === k && 'active')}>{l}{counts?.[k] ? <span className="chip" style={{ height: 20, padding: '0 7px' }}>{counts[k]}</span> : null}</NavLink>)}
    </nav>
  );
}

// ════════════ SVH-08. Экран СВХ ════════════
export function SvhOverviewPage() {
  const { tenantId, base, can } = useWs();
  const { sites, filter } = useSvhSite();
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const tab = sp.get('tab') ?? 'arrivals';
  const [qs, setQs] = useState('');
  const ov = useQuery({ queryKey: ['svh-overview', tenantId, filter], queryFn: () => api<any>(`/t/${tenantId}/svh/overview?${filter}`), refetchInterval: 60_000 });
  const arrivals = useQuery({ queryKey: ['svh-arrivals', tenantId, filter], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/svh/arrivals?${filter}`), enabled: tab === 'arrivals', refetchInterval: 60_000 });
  const list = useQuery({ queryKey: ['svh-list', tenantId, filter, tab, qs], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/svh/consignments?tab=${tab}&q=${encodeURIComponent(qs)}&${filter}`), enabled: tab !== 'arrivals' });
  if (!sites.length) return <div className="page"><PageHeader title="СВХ" /><div className="card"><EmptyState icon={<Warehouse size={22} />} title="Нет объекта с модулем СВХ" /></div></div>;
  const k = ov.data?.kpi;
  const go = (t: string) => nav(`${base}/svh?tab=${t}`);
  return (
    <div className="page">
      <PageHeader title="СВХ" sub="Прибытие транспорта, товарные партии, таможенные подтверждения, хранение и выдача. Отметки Кеден и решения инспектора вносятся по факту — сервис их не отправляет и не заменяет."
        actions={can('svh.receive') && <Link to={`${base}/svh/arrivals/new`} className="btn btn-primary"><Plus />Новое прибытие</Link>} />
      {ov.isPending ? <div className="grid grid-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} h={110} r={20} />)}</div> : ov.isError ? <div className="card"><ErrorState error={ov.error} /></div> : (
        <section className="grid grid-4" aria-label="Показатели СВХ">
          <KpiCard label="Транспорт вне / в зоне" value={`${k.vehiclesOutsideZone} / ${k.vehiclesInZone}`} onClick={() => go('arrivals')} />
          <KpiCard label="Превышение 2 часов" value={k.over2h} tone={k.over2h ? 'err' : undefined} foot="без подтверждённой регистрации" onClick={() => go('arrivals')} />
          <KpiCard label="Партии на оформлении" value={k.inClearance} onClick={() => go('clearance')} />
          <KpiCard label="Ждут инспектора" value={k.awaitingInspector} tone={k.awaitingInspector ? 'warn' : undefined} foot="выгрузка или выпуск" onClick={() => go('clearance')} />
          <KpiCard label="Грузы на складе" value={k.storedConsignments} foot={`${fmtNum(k.storedWeightKg / 1000, 3)} т · ${fmtNum(k.storedPackages)} мест`} onClick={() => go('stored')} />
          <KpiCard label="Готовы к выдаче" value={k.readyToIssue} tone={k.readyToIssue ? 'ok' : undefined} onClick={() => go('release')} />
          <KpiCard label="Расхождения и проблемы" value={k.discrepancies} tone={k.discrepancies ? 'err' : undefined} onClick={() => go('problems')} />
          <KpiCard label="Транзит дальше" value={k.onwardTransit} foot="не считается грузом СВХ" onClick={() => go('transit')} />
        </section>
      )}
      <SvhOccupancyLive tenantId={tenantId} filter={filter} base={base} />
      <SvhTabs counts={ov.data?.tabs} />
      <div className="card">
        {tab === 'arrivals' ? (
          arrivals.isPending ? <TableSkeleton /> : arrivals.isError ? <ErrorState error={arrivals.error} /> : arrivals.data.items.length === 0 ? <EmptyState icon={<Truck size={22} />} title="Транспорта на объекте нет" /> : (
            <div className="table-wrap">
              <table className="table table-cards">
                <thead><tr><th>Прибытие</th><th>Транспорт</th><th>Клиенты</th><th>Размещение</th><th>Ворота</th><th>Таймер 2 ч</th></tr></thead>
                <tbody>{arrivals.data.items.map((a) => (
                  <tr key={a.id} className="clickable" onClick={() => nav(`${base}/svh/arrivals/${a.id}`)}>
                    <td className="cell-main">{a.number}<div className="xs fog">{fmtDateTime(a.arrived_at)}</div></td>
                    <td className="mono" data-label="Транспорт">{a.kind === 'TRUCK' ? `${a.truck_number}${a.trailer_number ? ` / ${a.trailer_number}` : ''}` : a.kind === 'WAGON' ? `Вагон ${a.wagon_number}` : 'Посылка'}</td>
                    <td className="small" data-label="Клиенты">{a.clients}<div className="xs fog">партий: {a.consignments_count}</div></td>
                    <td data-label="Размещение">{a.placement === 'IN_CUSTOMS_ZONE' ? <Chip tone="dark">{ARRIVAL_PLACEMENT[a.placement]}</Chip> : <Chip>{ARRIVAL_PLACEMENT[a.placement]}</Chip>}{a.reseal_required && <div className="xs fog">нужна новая пломба</div>}</td>
                    <td className="small" data-label="Ворота">{a.gate_name ?? '—'}</td>
                    <td data-label="Таймер"><TimerChip timer={a.timer} /></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )
        ) : (
          <>
            <div style={{ padding: 16, borderBottom: '1px solid var(--ui-border)' }}>
              <div className="search" style={{ maxWidth: 360 }}><Search aria-hidden /><input className="input" placeholder="Номер партии, краткой, машины, клиент" value={qs} onChange={(e) => setQs(e.target.value)} aria-label="Поиск партий" /></div>
            </div>
            {list.isPending ? <TableSkeleton /> : list.isError ? <ErrorState error={list.error} /> : list.data.items.length === 0 ? <EmptyState icon={<Package size={22} />} title="Партий нет" /> : <ConsignmentTable items={list.data.items} />}
          </>
        )}
      </div>
    </div>
  );
}

function KpiCard({ label, value, foot, tone, onClick }: { label: string; value: ReactNode; foot?: string; tone?: 'ok' | 'warn' | 'err'; onClick?: () => void }) {
  return (
    <button className="card metric" onClick={onClick} style={{ textAlign: 'left', cursor: 'pointer', borderColor: tone === 'err' ? 'var(--err-bd)' : tone === 'warn' ? 'var(--warn-bd)' : undefined }}>
      <span className="metric-label">{tone === 'err' || tone === 'warn' ? <AlertTriangle style={{ color: tone === 'err' ? 'var(--err-fg)' : 'var(--warn-fg)' }} /> : tone === 'ok' ? <CheckCircle2 style={{ color: 'var(--ok-fg)' }} /> : null}{label}</span>
      <span className="metric-value">{typeof value === 'number' ? fmtNum(value) : value}</span>{foot && <span className="metric-foot">{foot}</span>}
    </button>
  );
}

function ConsignmentTable({ items }: { items: any[] }) {
  const { base } = useWs();
  const nav = useNavigate();
  return (
    <div className="table-wrap">
      <table className="table table-cards">
        <thead><tr><th>Партия</th><th>Клиент</th><th>Товар</th><th className="t-right">Вес / места</th><th>Краткая</th><th>Где</th><th>Состояние</th></tr></thead>
        <tbody>{items.map((k) => (
          <tr key={k.id} className="clickable" onClick={() => nav(`${base}/svh/consignments/${k.id}`)}>
            <td className="cell-main">{k.number}<div className="xs fog">{k.arrival_number}{k.truck_number && ` · ${k.truck_number}`}</div></td>
            <td className="small" data-label="Клиент">{k.client_name}</td>
            <td className="small" data-label="Товар" style={{ maxWidth: 220 }}>{k.goods}</td>
            <td className="t-right num small" data-label="Вес">{k.placement === 'STORED' ? `${fmtNum(k.stored_weight_kg)} кг / ${k.stored_packages}` : `${fmtNum(k.declared_weight_kg)} кг / ${k.packages ?? '—'}`}</td>
            <td className="mono small" data-label="Краткая">{k.short_decl_number ?? '—'}</td>
            <td className="small" data-label="Где">{k.placement === 'STORED' ? k.storage_code : PLACEMENT[k.placement]}</td>
            <td><S map={STATE} v={k.state} />{k.timer?.state === 'OVERDUE' && <div><ErrChip>2 ч превышены</ErrChip></div>}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

// ════════════ SVH-01. Новое прибытие ════════════
type KRow = { clientId: string; kind: string; goods: string; hsCodes: string; weightKg: string; packages: string; brokerId: string; payerClientId: string };
const emptyRow = (): KRow => ({ clientId: '', kind: 'FOR_SVH', goods: '', hsCodes: '', weightKg: '', packages: '', brokerId: '', payerClientId: '' });

export function NewArrivalPage() {
  const { tenantId, base } = useWs();
  const { sites, current } = useSvhSite();
  const nav = useNavigate();
  const toast = useToast();
  const [siteId, setSiteId] = useState(current?.id ?? '');
  const nowLocal = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Almaty', dateStyle: 'short', timeStyle: 'short' }).format(new Date());
  const f = useForm({ kind: 'TRUCK', truckNumber: '', trailerNumber: '', driverName: '', driverPhone: '', wagonVisitId: '', arrivedDate: nowLocal.slice(0, 10), arrivedTime: nowLocal.slice(11, 16),
    placement: 'ON_SITE_OUTSIDE_CUSTOMS_ZONE', zoneResourceId: '', gateResourceId: '', sealNumber: '', sealAbsentReason: '', parcelMatches: true as boolean, note: '' });
  const [rows, setRows] = useState<KRow[]>([emptyRow()]);
  useUnsavedGuard(f.dirty);
  const res = useQuery({ queryKey: ['svh-gates', tenantId, siteId], queryFn: () => api<any>(`/t/${tenantId}/svh/gates?siteId=${siteId}`), enabled: !!siteId });
  const clients = useQuery({ queryKey: ['clients-all', tenantId], queryFn: () => api<any>(`/t/${tenantId}/clients?page=1`), select: (d) => d.items as any[] });
  const brokers = useQuery({ queryKey: ['brokers', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/brokers`), retry: false });
  const wagons = useQuery({ queryKey: ['rail-visits', tenantId, 'svh', siteId], queryFn: () => api<any>(`/t/${tenantId}/rail/visits?status=ON_SITE&siteId=${siteId}`), enabled: f.values.kind === 'WAGON' && !!siteId, retry: false });
  const m = useMutation({
    mutationFn: () => api<{ id: string }>(`/t/${tenantId}/svh/arrivals`, {
      body: {
        siteId, kind: f.values.kind, truckNumber: f.values.truckNumber || null, trailerNumber: f.values.trailerNumber || null, driverName: f.values.driverName || null, driverPhone: f.values.driverPhone || null,
        wagonVisitId: f.values.wagonVisitId || null, arrivedAt: `${f.values.arrivedDate}T${f.values.arrivedTime}:00+05:00`, placement: f.values.placement,
        zoneResourceId: f.values.zoneResourceId || null, gateResourceId: f.values.gateResourceId || res.data?.suggested || null,
        sealNumber: f.values.sealNumber || null, sealAbsentReason: f.values.sealAbsentReason || null, parcelMatchesDocument: f.values.kind === 'PARCEL' ? f.values.parcelMatches : null, note: f.values.note || null,
        consignments: rows.map((r) => ({
          clientId: r.clientId, kind: r.kind, goods: r.goods, hsCodes: r.hsCodes.split(/[\s,;]+/).filter(Boolean), weightKg: r.weightKg ? Number(r.weightKg.replace(',', '.')) : null,
          packages: r.packages ? Number(r.packages) : null, brokerId: r.brokerId || null, payerClientId: r.payerClientId || null,
        })),
      },
    }),
    onSuccess: (r) => { f.setDirty(false); inv('svh-overview', 'svh-arrivals'); toast('Прибытие зарегистрировано'); nav(`${base}/svh/arrivals/${r.id}`); },
    onError: f.fromError,
  });
  const err = m.error as ApiError | null;
  const setRow = (i: number, k: keyof KRow, v: string) => { setRows((x) => x.map((r, j) => (j === i ? { ...r, [k]: v } : r))); f.setDirty(true); };
  const clientOpts = (clients.data ?? []).map((c) => ({ value: c.id, label: c.legal_name }));
  return (
    <div className="page page-narrow">
      <Link to={`${base}/svh`} className="link small" style={{ alignSelf: 'flex-start' }}><ArrowLeft size={14} style={{ verticalAlign: -2 }} /> СВХ</Link>
      <PageHeader title="Новое прибытие" sub="Один транспорт может везти несколько партий разных клиентов: для каждого получателя — отдельная партия. Груз, следующий дальше транзитом, отмечается отдельно и не попадает в остаток СВХ." />
      {err && !Object.keys(err.fields).length && <Alert tone="err">{err.message}</Alert>}
      <section className="card card-pad stack gap-16" data-tour="arrival-form">
        <div className="section-title">1. Транспорт</div>
        {sites.length > 1 && <Select label="Объект" options={sites.map((s) => ({ value: s.id, label: s.name }))} value={siteId} onChange={(e) => setSiteId(e.target.value)} />}
        <div className="tabs" role="tablist">
          {[['TRUCK', 'Автомобиль'], ['WAGON', 'Вагон'], ['PARCEL', 'Почтовая посылка']].map(([v, l]) => <button key={v} type="button" className="tab" role="tab" aria-selected={f.values.kind === v} onClick={() => f.set('kind', v)}>{l}</button>)}
        </div>
        {f.values.kind === 'TRUCK' && (
          <div className="grid grid-2">
            <Input label="Номер тягача" required className="mono" {...f.bind('truckNumber')} />
            <Input label="Номер прицепа" className="mono" {...f.bind('trailerNumber')} />
            <Input label="Водитель" {...f.bind('driverName')} />
            <Input label="Телефон водителя" type="tel" {...f.bind('driverPhone')} />
          </div>
        )}
        {f.values.kind === 'WAGON' && <Select label="Вагон на объекте" required options={(wagons.data?.items ?? []).map((v: any) => ({ value: v.id, label: `${v.number} · путь ${v.track_code ?? '—'}` }))} {...f.bind('wagonVisitId')} hint="Связь с тупиком — физический вагон не дублируется" />}
        {f.values.kind === 'PARCEL' && <Checkbox checked={f.values.parcelMatches} onChange={(v) => f.set('parcelMatches', v)}>Посылка соответствует документу</Checkbox>}
        <div className="grid grid-2">
          <Input label="Дата прибытия" type="date" required {...f.bind('arrivedDate')} />
          <Input label="Время" type="time" required {...f.bind('arrivedTime')} />
        </div>
      </section>
      <section className="card card-pad stack gap-16">
        <div className="section-title">2. Размещение и ворота</div>
        <Select label="Где сейчас" options={Object.entries(ARRIVAL_PLACEMENT).filter(([k]) => k !== 'LEFT_SITE').map(([value, label]) => ({ value, label }))} {...f.bind('placement')}
          hint="2-часовой таймер стартует только с подтверждённого размещения в зоне СВХ" />
        {f.values.placement === 'IN_CUSTOMS_ZONE' && <Select label="Зона" required options={(res.data?.zones ?? []).map((z: any) => ({ value: z.id, label: `${z.code} · ${z.name}` }))} {...f.bind('zoneResourceId')} />}
        <Select label="Ворота" options={(res.data?.gates ?? []).map((g: any) => ({ value: g.id, label: `${g.name}${g.busy_by ? ` — занято ${g.busy_by}` : ''}${g.constraints_note ? ` (${g.constraints_note})` : ''}` }))}
          value={f.values.gateResourceId || res.data?.suggested || ''} onChange={(e) => f.set('gateResourceId', e.target.value)} hint="Предложены первые свободные ворота; правила объекта — в примечании ворот" />
        {f.values.kind !== 'PARCEL' && (
          <div className="grid grid-2">
            <Input label="Номер пломбы" {...f.bind('sealNumber')} />
            <Input label="Если пломбы нет — причина" {...f.bind('sealAbsentReason')} />
          </div>
        )}
        <p className="xs fog">Фото переднего и заднего номера и пломбы загружаются в карточке прибытия. Передача фото инспектору отмечается вручную — сервис не отправляет сообщения в мессенджеры.</p>
      </section>
      <section className="stack gap-12">
        <div className="row between"><div className="section-title">3. Грузовые партии</div><Button size="sm" icon={<Plus />} onClick={() => setRows((x) => [...x, emptyRow()])}>Партия</Button></div>
        {rows.map((r, i) => (
          <div key={i} className="card card-pad stack gap-12">
            <div className="row between"><strong>Партия {i + 1}</strong>{rows.length > 1 && <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={() => setRows((x) => x.filter((_, j) => j !== i))} aria-label="Удалить партию" />}</div>
            <div className="tabs" role="tablist">
              <button type="button" className="tab" role="tab" aria-selected={r.kind === 'FOR_SVH'} onClick={() => setRow(i, 'kind', 'FOR_SVH')}>На СВХ</button>
              <button type="button" className="tab" role="tab" aria-selected={r.kind === 'ONWARD_TRANSIT'} onClick={() => setRow(i, 'kind', 'ONWARD_TRANSIT')}>Следует дальше транзитом</button>
            </div>
            <div className="grid grid-2">
              <Select label="Получатель / клиент" required placeholder="— выберите —" options={clientOpts} value={r.clientId} onChange={(e) => setRow(i, 'clientId', e.target.value)} />
              <Select label="Плательщик, если другой" placeholder="—" options={clientOpts} value={r.payerClientId} onChange={(e) => setRow(i, 'payerClientId', e.target.value)} />
            </div>
            <Input label="Наименование товаров" required value={r.goods} onChange={(e) => setRow(i, 'goods', e.target.value)} />
            <div className="grid grid-3">
              <Input label="Вес, кг" inputMode="decimal" value={r.weightKg} onChange={(e) => setRow(i, 'weightKg', e.target.value)} />
              <Input label="Грузовых мест" inputMode="numeric" value={r.packages} onChange={(e) => setRow(i, 'packages', e.target.value)} />
              <Input label="Коды ТН ВЭД" className="mono" value={r.hsCodes} onChange={(e) => setRow(i, 'hsCodes', e.target.value)} hint="Через пробел" />
            </div>
            {(brokers.data?.items.length ?? 0) > 0 && <Select label="Брокер" placeholder="—" options={brokers.data!.items.map((b) => ({ value: b.id, label: `${b.name}${b.organization ? ` (${b.organization})` : ''}` }))} value={r.brokerId} onChange={(e) => setRow(i, 'brokerId', e.target.value)} />}
          </div>
        ))}
      </section>
      <Textarea label="Примечание" rows={2} {...f.bind('note')} />
      <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
        <Link to={`${base}/svh`} className="btn btn-secondary">Отмена</Link>
        <Button variant="primary" icon={<Check />} loading={m.isPending} disabled={!siteId || rows.some((r) => !r.clientId || r.goods.trim().length < 2)} onClick={() => m.mutate()}>Зарегистрировать прибытие</Button>
      </div>
    </div>
  );
}

// ════════════ Карточка прибытия ════════════
export function ArrivalCardPage() {
  const { id } = useParams();
  const { tenantId, base, can } = useWs();
  const q = useQuery({ queryKey: ['svh-arrival', tenantId, id], queryFn: () => api<any>(`/t/${tenantId}/svh/arrivals/${id}`), refetchInterval: 60_000 });
  const gates = useQuery({ queryKey: ['svh-gates', tenantId, q.data?.site_id], queryFn: () => api<any>(`/t/${tenantId}/svh/gates?siteId=${q.data.site_id}`), enabled: !!q.data });
  const [drawer, setDrawer] = useState<string | null>(null);
  const toast = useToast();
  const simple = useMutation({
    mutationFn: (cmd: string) => api(`/t/${tenantId}/svh/arrivals/${id}/${cmd}`, { body: {} }),
    onSuccess: () => { inv('svh-arrival', 'svh-arrivals', 'svh-overview'); toast('Сохранено'); },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  if (q.isPending) return <PageSkeleton />;
  if (q.isError) return <div className="page"><div className="card"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div></div>;
  const a = q.data;
  const open = a.placement !== 'LEFT_SITE';
  const url = (cmd: string) => `/t/${tenantId}/svh/arrivals/${id}/${cmd}`;
  return (
    <div className="page">
      <Link to={`${base}/svh`} className="link small" style={{ alignSelf: 'flex-start' }}><ArrowLeft size={14} style={{ verticalAlign: -2 }} /> СВХ</Link>
      <PageHeader title={`Прибытие ${a.number}`}
        sub={<span className="row gap-8 wrap"><Chip tone={a.placement === 'IN_CUSTOMS_ZONE' ? 'dark' : 'info'}>{ARRIVAL_PLACEMENT[a.placement]}</Chip><TimerChip timer={a.timer} /><span className="tag mono">{a.kind === 'TRUCK' ? `${a.truck_number}${a.trailer_number ? ` / ${a.trailer_number}` : ''}` : a.kind === 'WAGON' ? `Вагон ${a.wagon_number}` : 'Посылка'}</span></span>}
        actions={open && <div className="row gap-8 wrap" data-tour="arrival-actions">
          {a.placement !== 'IN_CUSTOMS_ZONE' && can('svh.receive') && <Button variant="primary" icon={<Warehouse />} onClick={() => setDrawer('enter-zone')}>Размещён в зоне СВХ</Button>}
          {a.zone_entered_at && !a.registration_confirmed_at && can('svh.customs.record') && <Button variant="primary" icon={<ShieldCheck />} loading={simple.isPending} onClick={() => simple.mutate('confirm-registration')}>Регистрация подтверждена</Button>}
          {can('svh.receive') && <Button icon={<Truck />} onClick={() => setDrawer('leave')}>Выезд</Button>}
        </div>} />
      {a.timer.state === 'OVERDUE' && <Alert tone="err" title="2 часа с момента размещения в зоне истекли">Это предупреждение о сроке, а не таможенное решение. Подтвердите регистрацию, когда она фактически выполнена.</Alert>}
      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <div className="card card-pad">
          <dl className="kv">
            <dt>Прибыл</dt><dd>{fmtDateTime(a.arrived_at)}</dd>
            <dt>В зоне СВХ с</dt><dd>{a.zone_entered_at ? <>{fmtDateTime(a.zone_entered_at)} · {a.zone_name}</> : <span className="fog">не размещён</span>}</dd>
            <dt>Срок регистрации</dt><dd>{a.timer.deadline ? fmtDateTime(a.timer.deadline) : '—'}</dd>
            <dt>Регистрация</dt><dd>{a.registration_confirmed_at ? fmtDateTime(a.registration_confirmed_at) : <span className="fog">не подтверждена</span>}</dd>
            <dt>Ворота</dt><dd>{a.gate_name ?? '—'} {open && can('svh.receive') && <button className="link small" onClick={() => setDrawer('set-gate')}>изменить</button>}</dd>
            <dt>Водитель</dt><dd>{a.driver_name ?? '—'}{a.driver_phone && ` · ${a.driver_phone}`}</dd>
            <dt>Пломба</dt><dd>{a.seal_number ?? <span className="fog">нет — {a.seal_absent_reason}</span>}</dd>
            <dt>Фото инспектору</dt><dd>{a.photos_sent_at ? `${fmtDateTime(a.photos_sent_at)} · ${a.photos_sent_channel} · ${a.photos_sent_to}` : open && can('svh.receive') ? <Button size="sm" onClick={() => setDrawer('photos-sent')}>Отметить передачу</Button> : '—'}</dd>
            {a.left_at && <><dt>Убыл</dt><dd>{fmtDateTime(a.left_at)}</dd></>}
          </dl>
        </div>
        <div className="card">
          <div className="card-head"><div><div className="card-title">Контроль выезда</div><div className="card-sub">Выезд транспорта не равен выдаче партий</div></div></div>
          <ChecksList checks={a.exitChecks} />
          {a.reseal_required && open && (
            <div className="row gap-8 wrap" style={{ padding: '0 24px 20px' }}>
              {!a.new_seal_number && <Button size="sm" onClick={() => setDrawer('reseal-seal')}>Новая пломба</Button>}
              {a.new_seal_number && !a.reseal_photo_sent_at && <Button size="sm" loading={simple.isPending} onClick={() => simple.mutate('reseal-photo-sent')}>Фото пломбы передано</Button>}
              {a.reseal_photo_sent_at && !a.reseal_registered_at && can('svh.customs.record') && <Button size="sm" loading={simple.isPending} onClick={() => simple.mutate('reseal-registered')}>Зарегистрирована у инспектора</Button>}
              {!a.docs_to_driver_at && <Button size="sm" variant="ghost" loading={simple.isPending} onClick={() => simple.mutate('docs-to-driver')}>Документы переданы водителю</Button>}
            </div>
          )}
        </div>
      </div>
      <div className="card">
        <div className="card-head"><div className="card-title">Партии · {a.consignments.length}</div></div>
        <div className="table-wrap">
          <table className="table table-cards">
            <thead><tr><th>Партия</th><th>Клиент</th><th>Товар</th><th>Тип</th><th>Оформление</th><th>Размещение</th></tr></thead>
            <tbody>{a.consignments.map((k: any) => (
              <tr key={k.id}>
                <td className="cell-main"><Link className="link" to={`${base}/svh/consignments/${k.id}`}>{k.number}</Link></td>
                <td className="small" data-label="Клиент">{k.client_name}{!k.client_notified_at && <div><WarnChip>Клиент не уведомлён</WarnChip></div>}</td>
                <td className="small" data-label="Товар">{k.goods}<div className="xs fog">{fmtNum(k.declared_weight_kg)} кг · {k.packages ?? '—'} мест</div></td>
                <td data-label="Тип">{k.kind === 'FOR_SVH' ? 'На СВХ' : <Chip>Транзит дальше</Chip>}</td>
                <td className="small" data-label="Оформление">{CLEARANCE[k.clearance_status]}</td>
                <td className="small" data-label="Размещение">{PLACEMENT[k.placement]}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </div>
      <DocumentsCard entityType="svh_arrival" entityId={a.id} docTypes={['PHOTO_FRONT', 'PHOTO_REAR', 'PHOTO_SEAL', 'OTHER']} title="Фото номеров и пломбы" sub="Загрузите с телефона; при ошибке загрузки можно повторить." />
      {drawer === 'enter-zone' && <CmdDrawer title="Размещение в зоне СВХ" url={url('enter-zone')} onClose={() => setDrawer(null)} submit="Подтвердить размещение"
        note={<Alert tone="info">С этого момента запускается 2-часовой таймер регистрации.</Alert>}
        fields={[{ name: 'zoneResourceId', label: 'Зона', type: 'select', required: true, options: (gates.data?.zones ?? []).map((z: any) => ({ value: z.id, label: `${z.code} · ${z.name}` })) }]} />}
      {drawer === 'set-gate' && <CmdDrawer title="Ворота" url={url('set-gate')} onClose={() => setDrawer(null)}
        fields={[{ name: 'gateResourceId', label: 'Ворота', type: 'select', required: true, options: (gates.data?.gates ?? []).map((g: any) => ({ value: g.id, label: `${g.name}${g.busy_by ? ` — занято ${g.busy_by}` : ''}${g.constraints_note ? ` (${g.constraints_note})` : ''}` })) }]} />}
      {drawer === 'photos-sent' && <CmdDrawer title="Фото переданы инспектору" url={url('photos-sent')} onClose={() => setDrawer(null)}
        fields={[{ name: 'channel', label: 'Канал', required: true, hint: 'Например: мессенджер, лично' }, { name: 'recipient', label: 'Кому', required: true }]} />}
      {drawer === 'reseal-seal' && <CmdDrawer title="Повторное пломбирование" url={url('reseal-seal')} onClose={() => setDrawer(null)} fields={[{ name: 'newSealNumber', label: 'Номер новой пломбы', required: true }]} />}
      {drawer === 'leave' && <CmdDrawer title="Выезд транспорта" url={url('leave')} onClose={() => setDrawer(null)} submit="Зафиксировать выезд" fields={[]}
        note={<><ChecksList checks={a.exitChecks} /><p className="xs fog">Партии, выгруженные на склад, остаются на хранении и в отчётах.</p></>} />}
    </div>
  );
}

function ChecksList({ checks }: { checks: { key: string; label: string; ok: boolean; reason?: string }[] }) {
  return (
    <ul className="stack" style={{ listStyle: 'none', margin: 0, padding: '8px 12px' }}>
      {checks.map((c) => (
        <li key={c.key} className="row gap-12" style={{ padding: '10px 12px', alignItems: 'flex-start' }}>
          {c.ok ? <CheckCircle2 size={18} style={{ color: 'var(--ok-fg)', flex: 'none', marginTop: 1 }} aria-label="Выполнено" /> : <Ban size={18} style={{ color: 'var(--err-fg)', flex: 'none', marginTop: 1 }} aria-label="Не выполнено" />}
          <span className="stack"><span style={{ fontWeight: 500 }}>{c.label}</span>{!c.ok && c.reason && <span className="small" style={{ color: 'var(--err-fg)' }}>{c.reason}</span>}</span>
        </li>
      ))}
    </ul>
  );
}

// ════════════ Карточка партии (SVH-02…07) ════════════
export function ConsignmentCardPage() {
  const { id } = useParams();
  const { tenantId, base, can } = useWs();
  const q = useQuery({ queryKey: ['svh-k', tenantId, id], queryFn: () => api<any>(`/t/${tenantId}/svh/consignments/${id}`), retry: false });
  const members = useQuery({ queryKey: ['svh-members', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/svh/members`), enabled: can('svh.handling.execute', 'svh.issue'), retry: false });
  const gates = useQuery({ queryKey: ['svh-gates', tenantId, q.data?.site_id], queryFn: () => api<any>(`/t/${tenantId}/svh/gates?siteId=${q.data.site_id}`), enabled: !!q.data });
  const [tab, setTab] = useState<'clearance' | 'customs' | 'release' | 'docs' | 'history'>('clearance');
  const [drawer, setDrawer] = useState<string | null>(null);
  const [resolveInc, setResolveInc] = useState<any | null>(null);
  const toast = useToast();
  const quick = useMutation({
    mutationFn: ({ cmd, body }: { cmd: string; body?: any }) => api(`/t/${tenantId}/svh/consignments/${id}/${cmd}`, { body: body ?? {} }),
    onSuccess: () => { inv('svh-k', 'svh-list', 'svh-overview'); toast('Сохранено'); },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  const resolve = useMutation({
    mutationFn: ({ incId, resolution }: { incId: string; resolution: string }) => api(`/t/${tenantId}/svh/incidents/${incId}/resolve`, { body: { resolution } }),
    onSuccess: () => { inv('svh-k', 'svh-list', 'svh-overview'); setResolveInc(null); toast('Инцидент закрыт'); },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  if (q.isPending) return <PageSkeleton />;
  if (q.isError) return <div className="page"><Link to={`${base}/svh`} className="link small">← СВХ</Link><div className="card"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div></div>;
  const k = q.data;
  const closed = k.placement === 'ISSUED';
  const url = (cmd: string) => `/t/${tenantId}/svh/consignments/${id}/${cmd}`;
  const memberOpts = (members.data?.items ?? []).map((m) => ({ value: m.id, label: m.name }));
  const storageOpts = (gates.data?.storage ?? []).map((r: any) => ({ value: r.id, label: `${r.code} · ${r.name}${r.capacity_unit === 'м²' && r.capacity_value != null ? ` (${fmtNum(r.capacity_value)} м²)` : ''}`, unit: r.capacity_unit as string | null }));
  const done = new Set(k.checks.map((c: any) => c.item));
  const openInc = k.incidents.filter((i: any) => i.status !== 'RESOLVED');
  const startedOp = k.operations.find((o: any) => o.status === 'STARTED');
  const issueReady = k.issueChecks.every((c: any) => c.ok);
  return (
    <div className="page">
      <Link to={`${base}/svh?tab=all`} className="link small" style={{ alignSelf: 'flex-start' }}><ArrowLeft size={14} style={{ verticalAlign: -2 }} /> Партии</Link>
      <PageHeader title={`Партия ${k.number}`}
        sub={<span className="row gap-8 wrap"><S map={STATE} v={k.state} /><span className="tag">{k.client_name}</span>{k.kind === 'ONWARD_TRANSIT' && <Chip>Следует дальше транзитом</Chip>}<Link className="tag" to={`${base}/svh/arrivals/${k.arrival_id}`}>{k.arrival_number}{k.truck_number && ` · ${k.truck_number}`}</Link>{k.kind === 'FOR_SVH' && <TimerChip timer={k.timer} />}</span>} />
      {openInc.length > 0 && (
        <div className="stack gap-8">
          {openInc.map((i: any) => (
            <Alert key={i.id} tone="err" title={`${{ DAMAGE: 'Повреждение', QUANTITY_MISMATCH: 'Расхождение мест', WEIGHT_MISMATCH: 'Расхождение веса', DT_MISMATCH: 'Расхождение ДТ', PROCEDURE: 'Нарушение процедуры', OTHER: 'Инцидент' }[i.kind as string]}${i.blocking ? ' · блокирует выдачу' : ''}`}
              action={can('svh.release.verify', 'svh.customs.verify') && <Button size="sm" onClick={() => setResolveInc(i)}>Закрыть</Button>}>
              {i.description}<div className="xs" style={{ opacity: 0.8 }}>{i.created_by_name} · {fmtDateTime(i.created_at)}</div>
            </Alert>
          ))}
        </div>
      )}
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 320px) minmax(0, 1fr)', alignItems: 'start' }} data-grid="dash">
        <aside className="card">
          <div className="card-head"><div className="card-title">Статусы</div></div>
          <dl className="stack" style={{ margin: 0, padding: '8px 20px 16px' }}>
            {([
              ['Оформление', <Chip key="a" tone={k.clearance_status === 'KEDEN_RECORDED' ? 'ok' : 'warn'}>{CLEARANCE[k.clearance_status]}</Chip>],
              ['Сейф-пакет', <span key="b" className="small">{SAFE[k.safe_package]}</span>],
              ['Транзит', <Chip key="c" tone={k.transit_status === 'CLOSED_CONFIRMED' ? 'ok' : 'info'}>{{ UNKNOWN: 'Не указано', OPEN: 'Открыт', CLOSED_CONFIRMED: 'Закрыт в Кеден' }[k.transit_status as string]}</Chip>],
              ['Разрешение выгрузки', <S key="d" map={CONF} v={k.unload_status} />],
              ['Размещение', <span key="e" className="small">{PLACEMENT[k.placement]}{k.storage_code && ` · ${k.storage_code}`}</span>],
              ['Проверка ДТ', <Chip key="f" tone={k.dt_check === 'MATCHED' ? 'ok' : k.dt_check === 'MISMATCH' ? 'err' : 'info'}>{{ NOT_CHECKED: 'Не сверена', MATCHED: 'Совпадает', MISMATCH: 'Не совпадает' }[k.dt_check as string]}</Chip>],
              ['Разрешение выпуска', <S key="g" map={CONF} v={k.release_status} />],
              ['Отметка Кеден о выпуске', k.keden_release_mark_at ? <OkChip key="h">{fmtDateTime(k.keden_release_mark_at)}</OkChip> : <NeutralChip key="h">Нет</NeutralChip>],
              ['Финансы', <S key="i" map={FIN} v={k.finance_status} />],
            ] as [string, ReactNode][]).map(([l, v]) => (
              <div key={l} className="stack gap-4" style={{ padding: '8px 0', borderBottom: '1px solid var(--ui-border)' }}><dt className="xs fog">{l}</dt><dd style={{ margin: 0 }}>{v}</dd></div>
            ))}
          </dl>
          <div style={{ padding: '0 20px 20px' }} className="stack gap-4 small">
            <span><span className="fog">Заявлено:</span> {kg(k.declared_weight_kg)} · {k.packages ?? '—'} мест</span>
            {k.actual_weight_kg != null && <span><span className="fog">Факт:</span> {kg(k.actual_weight_kg)} · {k.actual_packages} мест</span>}
            {k.placement === 'STORED' && <span><span className="fog">На складе:</span> <strong>{kg(k.stored_weight_kg)} · {k.stored_packages} мест</strong></span>}
            {k.short_decl_number && <span><span className="fog">Краткая:</span> <span className="mono">{k.short_decl_number}</span> от {fmtDate(k.short_decl_date)}</span>}
            {k.broker_name && <span><span className="fog">Брокер:</span> {k.broker_name} {k.broker_phone}</span>}
          </div>
        </aside>
        <div className="stack gap-16">
          <div className="tabs" role="tablist">
            {([['clearance', 'Оформление'], ['customs', 'Выгрузка и хранение'], ['release', 'Выпуск и выдача'], ['docs', 'Документы'], ['history', 'История']] as const).map(([v, l]) => (
              <button key={v} className="tab" role="tab" aria-selected={tab === v} onClick={() => setTab(v)}>{l}{v === 'release' && !closed && <span className={cx('chip', issueReady ? 'chip-ok' : '')} style={{ height: 20, padding: '0 7px' }}>{k.issueChecks.filter((c: any) => c.ok).length}/{k.issueChecks.length}</span>}</button>
            ))}
          </div>

          {tab === 'clearance' && (
            <>
              <div className="card">
                <div className="card-head"><div><div className="card-title">Уведомление клиента</div><div className="card-sub">Канал, время и результат</div></div>
                  {!k.client_notified_at && !closed && can('svh.receive') && <Button size="sm" onClick={() => setDrawer('notify-client')}>Отметить</Button>}</div>
                <div className="card-pad small">{k.client_notified_at ? `${fmtDateTime(k.client_notified_at)} · ${k.client_notified_channel} · ${k.client_notified_result}` : <span className="fog">Клиент ещё не уведомлён о прибытии</span>}</div>
              </div>
              <div className="card">
                <div className="card-head"><div><div className="card-title">Сейф-пакет</div><div className="card-sub">Вскрывает только инспектор. Действия «открыть сотрудником» нет.</div></div><Chip>{SAFE[k.safe_package]}</Chip></div>
                {!closed && can('svh.customs.record') && (
                  <div className="card-pad row gap-8 wrap">
                    {k.safe_package === 'NOT_APPLICABLE' && <Button size="sm" onClick={() => quick.mutate({ cmd: 'safe-package', body: { to: 'SEALED' } })}>Есть сейф-пакет</Button>}
                    {k.safe_package === 'SEALED' && <Button size="sm" onClick={() => setDrawer('safe-transfer')}>Передан уполномоченному</Button>}
                    {k.safe_package === 'TRANSFERRED_TO_AUTHORIZED_PERSON' && <Button size="sm" onClick={() => setDrawer('safe-opened')}>Вскрыт инспектором</Button>}
                    {k.safe_package === 'OPENED_BY_INSPECTOR_CONFIRMED' && <Button size="sm" onClick={() => quick.mutate({ cmd: 'safe-package', body: { to: 'RETURNED_DOCUMENTS' } })}>Документы получены обратно</Button>}
                    {k.safe_package === 'RETURNED_DOCUMENTS' && <span className="small muted">Цикл сейф-пакета завершён</span>}
                  </div>
                )}
              </div>
              <div className="card">
                <div className="card-head"><div><div className="card-title">Чек-лист оформления</div><div className="card-sub">Исходные значения первичных документов не исправляются</div></div></div>
                {k.missing_documents.length > 0 && <div style={{ padding: '12px 24px 0' }}><Alert tone="warn" title="Ожидаются документы">{k.missing_documents.join(', ')}</Alert></div>}
                <ul className="stack" style={{ listStyle: 'none', margin: 0, padding: 8 }}>
                  {Object.entries(CHECK_LABEL).map(([item, label]) => {
                    const c = k.checks.find((x: any) => x.item === item);
                    return (
                      <li key={item} className="row gap-12" style={{ padding: '10px 16px' }}>
                        {c ? <CheckCircle2 size={18} style={{ color: 'var(--ok-fg)' }} aria-label="Выполнено" /> : <CircleDashed size={18} className="fog" aria-label="Не выполнено" />}
                        <span className="flex-1">{label}{c && <div className="xs fog">{c.done_by_name} · {fmtDateTime(c.done_at)}</div>}</span>
                        {!c && can('svh.receive', 'svh.customs.record') && <Button size="sm" variant="ghost" onClick={() => quick.mutate({ cmd: 'check', body: { item } })}>Отметить</Button>}
                      </li>
                    );
                  })}
                </ul>
                {!closed && (
                  <div className="row gap-8 wrap" style={{ padding: '0 24px 20px' }}>
                    {can('svh.receive', 'svh.customs.record') && k.clearance_status !== 'KEDEN_RECORDED' && <Button size="sm" variant="ghost" onClick={() => setDrawer('missing')}>Не хватает документов</Button>}
                    {can('svh.customs.record') && ['DRAFT', 'WAITING_DOCUMENTS'].includes(k.clearance_status) && <Button size="sm" variant="primary" disabled={!done.has('SCAN_BEFORE_PRINT') || !done.has('REQUISITES_VERIFIED')} onClick={() => quick.mutate({ cmd: 'documents-checked' })}>Документы проверены</Button>}
                    {can('svh.customs.record') && k.clearance_status === 'DOCUMENTS_CHECKED' && <Button size="sm" variant="primary" onClick={() => setDrawer('keden-record')}>Зарегистрировано в Кеден</Button>}
                  </div>
                )}
              </div>
              <div className="card">
                <div className="card-head"><div><div className="card-title">Декларации и сопроводительные документы</div><div className="card-sub">Одна декларация может относиться к нескольким партиям — без копий</div></div>
                  {!closed && can('svh.customs.record', 'svh.receive') && <Button size="sm" icon={<Plus />} onClick={() => setDrawer('declaration')}>Добавить</Button>}</div>
                {k.declarations.length === 0 ? <EmptyState icon={<FileText size={22} />} title="Не добавлены" /> : (
                  <table className="table"><tbody>{k.declarations.map((d: any) => (
                    <tr key={d.id}><td>{{ TRANSIT: 'Транзитная декларация', CMR: 'CMR', TIR: 'Книжка МДП (TIR)', INVENTORY: 'Опись', INVOICE: 'Инвойс', PACKING_LIST: 'Упаковочный лист', DT: 'ДТ (выпуск)' }[d.kind as string]}</td><td className="mono">{d.number}</td><td className="small">{fmtDate(d.doc_date)}</td><td className="small fog">{d.weight_kg != null ? `${fmtNum(d.weight_kg)} кг · ${d.packages} мест` : ''}{d.linked_count > 1 ? ` · на ${d.linked_count} партии` : ''}</td></tr>
                  ))}</tbody></table>
                )}
              </div>
            </>
          )}

          {tab === 'customs' && (
            <>
              <div className="card">
                <div className="card-head"><div><div className="card-title">Перед выгрузкой</div><div className="card-sub">Закрытие транзита и разрешение инспектора — две отдельные записи</div></div></div>
                <ChecksList checks={k.unloadChecks} />
                {!closed && k.kind === 'FOR_SVH' && k.placement === 'IN_TRANSPORT' && (
                  <div className="row gap-8 wrap" style={{ padding: '0 24px 20px' }}>
                    {k.transit_status !== 'CLOSED_CONFIRMED' && can('svh.customs.record') && <Button size="sm" onClick={() => setDrawer('transit-close')}>Транзит закрыт в Кеден</Button>}
                    {['NOT_REQUESTED', 'DENIED', 'REVOKED'].includes(k.unload_status) && can('svh.customs.record') && <Button size="sm" onClick={() => quick.mutate({ cmd: 'customs-request', body: { type: 'UNLOAD' } })}>Запросить у инспектора</Button>}
                    {k.unload_status === 'PENDING' && can('svh.customs.verify') && <Button size="sm" onClick={() => setDrawer('decision-UNLOAD')}>Решение инспектора</Button>}
                    {!startedOp && can('svh.handling.execute') && <Button size="sm" variant="primary" icon={<Truck />} disabled={!k.unloadChecks.every((c: any) => c.ok)} onClick={() => setDrawer('op-UNLOAD')}>Начать выгрузку</Button>}
                  </div>
                )}
              </div>
              {startedOp && (
                <Alert tone="info" title={`Идёт операция: ${{ UNLOAD: 'выгрузка', MOVE: 'перемещение', INSPECTION: 'осмотр', LOAD: 'погрузка' }[startedOp.kind as string]}`}
                  action={can('svh.handling.execute') && <Button size="sm" variant="primary" onClick={() => setDrawer('op-finish')}>Завершить</Button>}>
                  Представитель СВХ: {startedOp.representative_name}. Начата {fmtDateTime(startedOp.started_at)}.
                </Alert>
              )}
              <div className="card">
                <div className="card-head"><div className="card-title">Грузовые операции</div>
                  {!startedOp && !closed && can('svh.handling.execute') && <div className="row gap-8">{k.placement === 'STORED' && <Button size="sm" onClick={() => setDrawer('op-MOVE')}>Перемещение</Button>}<Button size="sm" variant="ghost" onClick={() => setDrawer('op-INSPECTION')}>Осмотр</Button></div>}</div>
                {k.operations.length === 0 ? <EmptyState icon={<Package size={22} />} title="Операций не было" /> : (
                  <div className="table-wrap"><table className="table table-cards">
                    <thead><tr><th>Операция</th><th>Когда</th><th>Куда</th><th>Факт</th><th>Представители</th><th>Состояние</th></tr></thead>
                    <tbody>{k.operations.map((o: any) => (
                      <tr key={o.id}>
                        <td className="cell-main">{{ UNLOAD: 'Выгрузка', MOVE: 'Перемещение', INSPECTION: 'Осмотр', LOAD: 'Погрузка' }[o.kind as string]}<div className="xs fog">{o.equipment.join(', ')}</div></td>
                        <td className="small">{fmtDateTime(o.started_at)}{o.finished_at && <> — {fmtDateTime(o.finished_at)}</>}</td>
                        <td className="small mono">{o.from_code ? `${o.from_code} → ` : ''}{o.to_code ?? '—'}</td>
                        <td className="small">{o.weight_kg != null ? `${fmtNum(o.weight_kg)} кг · ${o.packages} мест` : '—'}</td>
                        <td className="small">СВХ: {o.representative_name}<div className="xs fog">клиент: {{ PRESENT: 'присутствовал', ABSENT: 'отсутствовал', UNKNOWN: 'не установлено' }[o.client_rep_presence as string]}</div></td>
                        <td>{o.status === 'STARTED' ? <WarnChip>Идёт</WarnChip> : o.condition === 'DAMAGED' ? <ErrChip>Повреждение</ErrChip> : <OkChip>В порядке</OkChip>}{o.condition_note && <div className="xs fog">{o.condition_note}</div>}</td>
                      </tr>
                    ))}</tbody>
                  </table></div>
                )}
              </div>
              {k.movements.length > 0 && (
                <div className="card">
                  <div className="card-head"><div className="card-title">Движения остатка</div></div>
                  <table className="table"><tbody>{k.movements.map((m: any) => <tr key={m.id}><td>{{ IN: 'Приход на склад', MOVE: 'Перемещение', OUT: 'Выдача' }[m.kind as string]}</td><td className="mono small">{m.from_code ?? ''}{m.from_code && m.to_code ? ' → ' : ''}{m.to_code ?? ''}</td><td className="num small">{fmtNum(m.weight_kg)} кг · {m.packages} мест</td><td className="small fog">{fmtDateTime(m.moved_at)}</td></tr>)}</tbody></table>
                </div>
              )}
            </>
          )}

          {tab === 'release' && (
            <>
              {closed && k.issue ? (
                <Alert tone="ok" title={`Выдано ${fmtDateTime(k.issue.issued_at)}`}>
                  Получатель: {k.issue.recipient_name}{k.issue.recipient_basis && ` (${k.issue.recipient_basis})`} · {fmtNum(k.issue.weight_kg)} кг · {k.issue.packages} мест · представитель СВХ {k.issue.representative_name}.
                  {k.issue.act_status === 'PENDING' && <div style={{ marginTop: 6 }}><strong>Задача:</strong> загрузить подписанный акт выдачи во вкладке «Документы».</div>}
                </Alert>
              ) : k.kind !== 'FOR_SVH' ? <Alert>Груз следует дальше транзитом и со склада не выдаётся.</Alert> : (
                <>
                  <div className="card">
                    <div className="card-head"><div><div className="card-title">Проверка выпуска</div><div className="card-sub">ДТ сверяется с партией; подтверждение выпуска — отдельная запись инспектора</div></div></div>
                    <div className="card-pad row gap-8 wrap">
                      {can('svh.customs.record', 'svh.release.verify') && <Button size="sm" onClick={() => setDrawer('dt-check')}>{k.dt_check === 'NOT_CHECKED' ? 'Внести и сверить ДТ' : 'Сверить новую ДТ'}</Button>}
                      {['NOT_REQUESTED', 'DENIED', 'REVOKED'].includes(k.release_status) && can('svh.customs.record') && <Button size="sm" onClick={() => quick.mutate({ cmd: 'customs-request', body: { type: 'RELEASE' } })}>ДТ отправлена инспектору</Button>}
                      {k.release_status === 'PENDING' && can('svh.customs.verify') && <Button size="sm" onClick={() => setDrawer('decision-RELEASE')}>Решение инспектора по выпуску</Button>}
                      {k.release_status === 'CONFIRMED' && can('svh.customs.verify') && <Button size="sm" variant="danger" onClick={() => setDrawer('revoke-RELEASE')}>Выпуск отозван</Button>}
                      {k.release_status === 'CONFIRMED' && !k.keden_release_mark_at && can('svh.release.verify') && <Button size="sm" variant="primary" onClick={() => quick.mutate({ cmd: 'keden-release-mark' })}>Отметка о выпуске в Кеден сделана</Button>}
                    </div>
                  </div>
                  <div className="card">
                    <div className="card-head"><div><div className="card-title">Финансы и получатель</div><div className="card-sub">До этапа D оплату подтверждает уполномоченный сотрудник вручную, с основанием. Фото платёжки от клиента — не подтверждение.</div></div></div>
                    <div className="card-pad stack gap-8 small">
                      <div className="row between gap-8 wrap"><span><S map={FIN} v={k.finance_status} />{k.finance_basis && <span className="fog"> · {k.finance_basis}</span>}</span>{can('payment.confirm') && <Button size="sm" onClick={() => setDrawer('finance')}>Подтвердить</Button>}</div>
                      <div className="row between gap-8 wrap"><span>Получатель: {k.recipient_check === 'NOT_CHECKED' ? <span className="fog">не проверен</span> : k.recipient_check === 'NOT_REQUIRED' ? 'проверка не требуется' : `${k.recipient_name} · ${k.recipient_basis}`}</span>{can('svh.release.verify', 'svh.issue') && <Button size="sm" onClick={() => setDrawer('recipient')}>Указать</Button>}</div>
                    </div>
                  </div>
                  <div className="card">
                    <div className="card-head"><div><div className="card-title">Готовность к выдаче</div><div className="card-sub">Сервер повторяет все проверки в момент подтверждения</div></div>{issueReady ? <OkChip>Готово</OkChip> : <WarnChip>Есть блокировки</WarnChip>}</div>
                    <ChecksList checks={k.issueChecks} />
                    {can('svh.issue') && (
                      <div style={{ padding: '0 24px 20px' }}>
                        <Button variant="primary" icon={issueReady ? <Check /> : <Lock />} disabled={!issueReady} onClick={() => setDrawer('issue')}>Подтвердить выдачу</Button>
                        {!issueReady && <span className="small muted" style={{ marginLeft: 12 }}>Обхода проверок нет — исключения оформляются отдельным утверждённым процессом.</span>}
                      </div>
                    )}
                  </div>
                </>
              )}
            </>
          )}

          {tab === 'docs' && <DocumentsCard entityType="svh_consignment" entityId={k.id} docTypes={['SCAN_BEFORE_PRINT', 'SCAN_AFTER_PRINT', 'DT', 'ISSUE_ACT', 'INSPECTION_ACT', 'POWER_OF_ATTORNEY', 'OTHER']} title="Сканы и акты" sub="Скан до печати и после печати хранятся отдельно; оригинал — физический документ, его передача отмечается в чек-листе." />}

          {tab === 'history' && (
            <div className="card">
              {k.history.length === 0 ? <EmptyState icon={<History size={22} />} title="Нет записей" /> : (
                <ol className="stack" style={{ listStyle: 'none', margin: 0, padding: 8 }}>
                  {k.history.map((h: any, i: number) => (
                    <li key={i} className="row gap-12" style={{ padding: '10px 16px', alignItems: 'flex-start' }}>
                      {h.outcome === 'DENIED' ? <Ban size={16} style={{ color: 'var(--err-fg)', marginTop: 3 }} /> : <span style={{ width: 8, height: 8, borderRadius: 4, background: 'var(--ui-primary)', marginTop: 7 }} />}
                      <span className="flex-1 stack"><span>{SVH_ACTION[h.action] ?? AUDIT_LABEL[h.action] ?? h.action}</span>{h.reason && <span className="small muted">{h.reason}</span>}</span>
                      <span className="xs fog">{h.actor} · {fmtDateTime(h.created_at)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog open={!!resolveInc} title="Закрыть инцидент" text={resolveInc?.description} reasonLabel="Как решено" confirmLabel="Закрыть инцидент"
        loading={resolve.isPending} error={(resolve.error as ApiError)?.message} onClose={() => setResolveInc(null)} onConfirm={(resolution) => resolve.mutate({ incId: resolveInc.id, resolution })} />
      {drawer === 'notify-client' && <CmdDrawer title="Клиент уведомлён о прибытии" url={url('notify-client')} onClose={() => setDrawer(null)} fields={[{ name: 'channel', label: 'Канал', required: true, hint: 'Телефон, email, мессенджер' }, { name: 'result', label: 'Результат', required: true, hint: 'Например: принял, брокер — Бауыржан' }]} />}
      {drawer === 'safe-transfer' && <CmdDrawer title="Сейф-пакет передан" url={url('safe-package')} extra={{ to: 'TRANSFERRED_TO_AUTHORIZED_PERSON' }} onClose={() => setDrawer(null)} fields={[{ name: 'who', label: 'Кому: клиент или представитель по доверенности', required: true }]} />}
      {drawer === 'safe-opened' && <CmdDrawer title="Сейф-пакет вскрыт инспектором" url={url('safe-package')} extra={{ to: 'OPENED_BY_INSPECTOR_CONFIRMED' }} onClose={() => setDrawer(null)} fields={[{ name: 'who', label: 'Инспектор', required: true }]} />}
      {drawer === 'missing' && <MissingDocsDrawer url={url('set-missing-docs')} initial={k.missing_documents} onClose={() => setDrawer(null)} />}
      {drawer === 'keden-record' && <CmdDrawer title="Регистрация в Кеден (ручная отметка)" url={url('keden-record')} onClose={() => setDrawer(null)}
        note={<Alert tone="info">Внесите то, что уже сделано в Кеден. Сервис не отправляет сведения в Кеден.</Alert>}
        fields={[{ name: 'shortNumber', label: 'Номер краткой', required: true }, { name: 'shortDate', label: 'Дата', type: 'date', required: true, initial: new Date().toISOString().slice(0, 10) }, { name: 'source', label: 'Кто и как зарегистрировал', required: true }, { name: 'confirmDuplicate', label: 'Связанные партии одной краткой — подтверждаю', type: 'checkbox' }]} />}
      {drawer === 'declaration' && <CmdDrawer title="Документ партии" url={url('declaration')} onClose={() => setDrawer(null)}
        fields={[{ name: 'kind', label: 'Вид', type: 'select', required: true, options: [['TRANSIT', 'Транзитная декларация'], ['CMR', 'CMR'], ['TIR', 'Книжка МДП (TIR)'], ['INVENTORY', 'Опись'], ['INVOICE', 'Инвойс'], ['PACKING_LIST', 'Упаковочный лист']].map(([value, label]) => ({ value, label })) },
          { name: 'number', label: 'Номер', required: true, hint: 'Если такой документ уже есть — партия будет привязана к нему' }, { name: 'docDate', label: 'Дата', type: 'date' }, { name: 'weightKg', label: 'Вес по документу, кг', type: 'number' }, { name: 'packages', label: 'Мест по документу', type: 'number' }]} />}
      {drawer === 'transit-close' && <CmdDrawer title="Транзит закрыт" url={url('transit-close')} onClose={() => setDrawer(null)} fields={[{ name: 'source', label: 'Источник: кто подтвердил закрытие в Кеден', required: true }]} />}
      {(drawer === 'decision-UNLOAD' || drawer === 'decision-RELEASE') && <CmdDrawer title={drawer === 'decision-UNLOAD' ? 'Решение инспектора по выгрузке' : 'Решение инспектора по выпуску'} url={url('customs-decision')} extra={{ type: drawer.split('-')[1] }} onClose={() => setDrawer(null)}
        note={<Alert tone="warn">Сообщение клиента или брокера само по себе не заменяет подтверждение инспектора.</Alert>}
        fields={[{ name: 'status', label: 'Решение', type: 'select', required: true, options: [{ value: 'CONFIRMED', label: 'Подтверждено' }, { value: 'DENIED', label: 'Отказано' }] }, { name: 'inspector', label: 'Инспектор', required: true }, { name: 'evidence', label: 'Как получено подтверждение', required: true, hint: 'Звонок инспектора, отметка в системе, письмо…' }, { name: 'note', label: 'Примечание', type: 'textarea' }]} />}
      {drawer === 'revoke-RELEASE' && <CmdDrawer title="Подтверждение выпуска отозвано" url={url('customs-decision')} extra={{ type: 'RELEASE', status: 'REVOKED' }} onClose={() => setDrawer(null)} danger submit="Зафиксировать отзыв"
        fields={[{ name: 'inspector', label: 'Инспектор', required: true }, { name: 'evidence', label: 'Источник', required: true }]} />}
      {drawer?.startsWith('op-') && drawer !== 'op-finish' && <CmdDrawer title={{ 'op-UNLOAD': 'Начать выгрузку', 'op-MOVE': 'Перемещение', 'op-INSPECTION': 'Осмотр' }[drawer]!} url={url('operation-start')} extra={{ kind: drawer.slice(3) }} onClose={() => setDrawer(null)} submit="Начать"
        note={<Alert tone="info">Представитель СВХ обязателен при каждой погрузке и выгрузке. Присутствие представителя клиента фиксируется как факт.</Alert>}
        fields={[{ name: 'svhRepresentativeId', label: 'Представитель СВХ', type: 'select', required: true, options: memberOpts },
          { name: 'clientRepPresence', label: 'Представитель клиента', type: 'select', required: true, options: [{ value: 'PRESENT', label: 'Присутствовал' }, { value: 'ABSENT', label: 'Отсутствовал' }, { value: 'UNKNOWN', label: 'Не установлено' }] },
          ...(drawer !== 'op-INSPECTION' ? [{ name: 'toResourceId', label: 'Место хранения', type: 'select' as const, required: true, options: storageOpts }] : []),
          { name: 'equipmentText', label: 'Техника', hint: 'погрузчик, грузчики, кран, КамАЗ — через запятую' }]} />}
      {drawer === 'op-finish' && startedOp && <OpFinishDrawer url={url('operation-finish')} op={startedOp} k={k} storageOpts={storageOpts} onClose={() => setDrawer(null)} />}
      {drawer === 'dt-check' && <CmdDrawer title="Сверка ДТ" url={url('dt-check')} onClose={() => setDrawer(null)}
        note={<Alert tone="info">Сравнение с {k.placement === 'STORED' ? `фактом на складе: ${fmtNum(k.stored_weight_kg)} кг, ${k.stored_packages} мест` : `заявленным: ${fmtNum(k.declared_weight_kg)} кг, ${k.packages} мест`}. Несовпадение заблокирует выдачу и создаст задачу.</Alert>}
        fields={[{ name: 'number', label: 'Номер ДТ', required: true }, { name: 'docDate', label: 'Дата', type: 'date', required: true, initial: new Date().toISOString().slice(0, 10) }, { name: 'weightKg', label: 'Вес по ДТ, кг', type: 'number', required: true }, { name: 'packages', label: 'Мест по ДТ', type: 'number', required: true }]} />}
      {drawer === 'finance' && <CmdDrawer title="Финансовая готовность" url={url('finance-check')} onClose={() => setDrawer(null)}
        fields={[{ name: 'status', label: 'Решение', type: 'select', required: true, options: [{ value: 'PAID_CONFIRMED', label: 'Оплата подтверждена' }, { value: 'POSTPAY_CONTRACT', label: 'Действует постоплата по договору' }, { value: 'BLOCKED', label: 'Заблокировать выдачу' }, { value: 'NOT_CHECKED', label: 'Сбросить' }] },
          { name: 'basis', label: 'Основание', type: 'textarea', required: true, hint: 'Номер счёта и платежа или договор с условием постоплаты' }]} />}
      {drawer === 'recipient' && <CmdDrawer title="Получатель" url={url('recipient')} onClose={() => setDrawer(null)}
        fields={[{ name: 'check', label: 'Проверка полномочий', type: 'select', required: true, options: [{ value: 'CONFIRMED', label: 'Полномочия подтверждены' }, { value: 'NOT_REQUIRED', label: 'Не требуется (получает сам клиент)' }] }, { name: 'name', label: 'Получатель' }, { name: 'basis', label: 'Основание: доверенность №, дата, срок' }]} />}
      {drawer === 'issue' && <CmdDrawer title="Подтверждение выдачи" sub={`${k.number} · ${k.client_name}`} url={url('issue')} onClose={() => setDrawer(null)} submit="Выдать"
        note={<><ChecksList checks={k.issueChecks} /><p className="xs fog">Выдаётся весь остаток: {k.placement === 'STORED' ? `${fmtNum(k.stored_weight_kg)} кг · ${k.stored_packages} мест` : 'из транспорта'}. Частичная выдача в пилоте выключена.</p></>}
        fields={[{ name: 'recipientName', label: 'Кому выдано', required: true, initial: k.recipient_name ?? '' }, { name: 'recipientBasis', label: 'Основание (доверенность)', initial: k.recipient_basis ?? '' },
          { name: 'svhRepresentativeId', label: 'Представитель СВХ при погрузке', type: 'select', required: true, options: memberOpts }, { name: 'vehicle', label: 'Транспорт получателя' },
          { name: 'cmrPrinted', label: 'Водитель запросил CMR — распечатана', type: 'checkbox' }, { name: 'onwardAddress', label: 'Адрес дальнейшей выгрузки уточнён у клиента', hint: 'Если водитель не знает адрес' }]} />}
    </div>
  );
}

function MissingDocsDrawer({ url, initial, onClose }: { url: string; initial: string[]; onClose: () => void }) {
  const toast = useToast();
  const [text, setText] = useState(initial.join('\n'));
  const m = useMutation({
    mutationFn: () => api(url, { body: { missing: text.split('\n').map((x) => x.trim()).filter(Boolean) } }),
    onSuccess: () => { inv('svh-k', 'svh-list', 'svh-overview'); toast('Сохранено'); onClose(); },
  });
  return (
    <Drawer open title="Не хватает документов" onClose={onClose} footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>Сохранить</Button></>}>
      {m.error && <Alert tone="err">{(m.error as ApiError).message}</Alert>}
      <Textarea label="Перечень (по строке на документ)" rows={5} value={text} onChange={(e) => setText(e.target.value)} hint="Пусто — все документы получены. Черновик партии сохраняется." />
    </Drawer>
  );
}

function OpFinishDrawer({ url, op, k, storageOpts, onClose }: { url: string; op: any; k: any; storageOpts: { value: string; label: string; unit?: string | null }[]; onClose: () => void }) {
  const toast = useToast();
  const f = useForm({ weightKg: k.declared_weight_kg != null ? String(Number(k.declared_weight_kg)) : '', packages: k.packages != null ? String(k.packages) : '', condition: 'OK', conditionNote: '', toResourceId: op.to_resource_id ?? '', areaM2: k.stored_area_m2 != null ? String(Number(k.stored_area_m2)) : '' });
  const byArea = ['UNLOAD', 'MOVE'].includes(op.kind) && storageOpts.find((o) => o.value === f.values.toResourceId)?.unit === 'м²';
  const m = useMutation({
    mutationFn: () => api(url, { body: { weightKg: f.values.weightKg === '' ? null : Number(f.values.weightKg.replace(',', '.')), packages: f.values.packages === '' ? null : Number(f.values.packages), condition: f.values.condition, conditionNote: f.values.conditionNote || null, toResourceId: f.values.toResourceId || null, areaM2: f.values.areaM2 === '' ? null : Number(f.values.areaM2.replace(',', '.')) } }),
    onSuccess: () => { inv('svh-k', 'svh-list', 'svh-overview'); toast('Операция завершена'); onClose(); },
    onError: f.fromError,
  });
  const err = m.error as ApiError | null;
  return (
    <Drawer open title="Завершить операцию" onClose={onClose} dirty={f.dirty} footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>Завершить</Button></>}>
      {err && !Object.keys(err.fields).length && <Alert tone="err">{err.message}</Alert>}
      {op.kind !== 'INSPECTION' && <Select label="Место хранения" required options={storageOpts} {...f.bind('toResourceId')} />}
      {byArea && <Input label="Занятая площадь, м²" required inputMode="decimal" {...f.bind('areaM2')} hint="Сколько места занял груз — из этого строится заполненность склада" />}
      {op.kind === 'UNLOAD' && (
        <div className="grid grid-2">
          <Input label="Фактический вес, кг" required inputMode="decimal" {...f.bind('weightKg')} hint={`По документам: ${fmtNum(k.declared_weight_kg)}`} />
          <Input label="Фактически мест" required inputMode="numeric" {...f.bind('packages')} hint={`По документам: ${k.packages ?? '—'}`} />
        </div>
      )}
      <div className="tabs" role="tablist">
        <button type="button" className="tab" role="tab" aria-selected={f.values.condition === 'OK'} onClick={() => f.set('condition', 'OK')}>Груз в порядке</button>
        <button type="button" className="tab" role="tab" aria-selected={f.values.condition === 'DAMAGED'} onClick={() => f.set('condition', 'DAMAGED')}>Есть повреждения</button>
      </div>
      {f.values.condition === 'DAMAGED' && <><Textarea label="Описание повреждения" required {...f.bind('conditionNote')} /><Alert tone="warn">Будет создан инцидент и уведомление ответственным. Фото и акт осмотра загрузите во вкладке «Документы».</Alert></>}
      <p className="xs fog">Расхождение с документами по количеству или весу создаёт инцидент — документы при этом не исправляются.</p>
    </Drawer>
  );
}

const SVH_ACTION: Record<string, string> = {
  'svh_consignment.notify-client': 'Клиент уведомлён', 'svh_consignment.set-missing-docs': 'Перечень недостающих документов', 'svh_consignment.check': 'Отметка чек-листа', 'svh_consignment.safe-package': 'Сейф-пакет',
  'svh_consignment.documents-checked': 'Документы проверены', 'svh_consignment.keden-record': 'Регистрация в Кеден (ручная отметка)', 'svh_consignment.transit-close': 'Транзит закрыт', 'svh_consignment.declaration': 'Добавлен документ',
  'svh_consignment.customs-request': 'Запрос инспектору', 'svh_consignment.customs-decision': 'Решение инспектора', 'svh_consignment.operation-start': 'Начата операция', 'svh_consignment.operation-finish': 'Операция завершена',
  'svh_consignment.dt-check': 'Сверка ДТ', 'svh_consignment.keden-release-mark': 'Отметка о выпуске в Кеден', 'svh_consignment.finance-check': 'Финансовая проверка', 'svh_consignment.recipient': 'Получатель',
  'svh_consignment.issue': 'Груз выдан', 'svh_consignment.issue_denied': 'Выдача отклонена сервером', 'svh_consignment.unload_denied': 'Выгрузка отклонена сервером', 'svh_consignment.incident': 'Инцидент',
  'svh_consignment.incident_resolved': 'Инцидент закрыт',
};

export { ArrowRight };
