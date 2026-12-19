import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { Briefcase, Download, FileText, Pencil, Plus, Search, Upload, History, ArrowLeft, ChevronLeft, ChevronRight, ShieldAlert, Eye, EyeOff, UserPlus, MonitorSmartphone } from 'lucide-react';
import { PermsPicker } from './portal';
import { ConfirmDialog } from '../ui';
import { api, ApiError, queryClient } from '../api';
import { useWs } from '../shell';
import { Alert, Button, Checkbox, Chip, Drawer, EmptyState, ErrorState, Input, NeutralChip, OkChip, PageHeader, PageSkeleton, Select, TableSkeleton, Textarea, useForm, useToast, cx, ErrChip } from '../ui';
import { t, fmtDate, fmtDateTime, fmtNum } from '../i18n';

const inv = (k: string, tenantId: string) => queryClient.invalidateQueries({ queryKey: [k, tenantId] });
const COUNTRIES = [{ value: 'KZ', label: 'Казахстан' }, { value: 'RU', label: 'Россия' }, { value: 'CN', label: 'Китай' }, { value: 'UZ', label: 'Узбекистан' }, { value: 'KG', label: 'Кыргызстан' }];

function Pager({ page, total, size, onPage }: { page: number; total: number; size: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages <= 1) return null;
  return (
    <div className="row between" style={{ padding: '12px 16px', borderTop: '1px solid var(--ui-border)' }}>
      <span className="small muted">Стр. {page} из {pages} · всего {fmtNum(total)}</span>
      <div className="row gap-4"><Button size="sm" variant="ghost" icon={<ChevronLeft />} disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Назад" /><Button size="sm" variant="ghost" icon={<ChevronRight />} disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Вперёд" /></div>
    </div>
  );
}

// ════════════ Клиенты ════════════
export function ClientsPage() {
  const { tenantId, base, can } = useWs();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const [q, setQ] = useState(sp.get('q') ?? '');
  const page = Number(sp.get('page') ?? 1);
  const active = sp.get('active') ?? 'true';
  useEffect(() => { const h = setTimeout(() => setSp((p) => { const n = new URLSearchParams(p); q ? n.set('q', q) : n.delete('q'); n.delete('page'); return n; }, { replace: true }), 250); return () => clearTimeout(h); }, [q]);
  const list = useQuery({
    queryKey: ['clients', tenantId, sp.get('q') ?? '', page, active],
    queryFn: () => api<any>(`/t/${tenantId}/clients?q=${encodeURIComponent(sp.get('q') ?? '')}&page=${page}&active=${active}`),
    placeholderData: keepPreviousData,
  });
  const [create, setCreate] = useState(sp.get('new') === '1');
  const filtered = !!sp.get('q') || active !== 'true';
  return (
    <div className="page">
      <PageHeader title={t('nav.clients')} sub="Карточка клиента нужна, чтобы раскрашивать его вагоны на схеме, считать «подано / убрано» по клиентам, выставлять счета и видеть долги, открыть клиенту личный кабинет. Контрагент — это тот же клиент (компания или ИП): бухгалтер выписывает на него документы."
        actions={can('client.manage') && <Button variant="primary" icon={<Plus />} onClick={() => setCreate(true)}>Новый клиент</Button>} />
      <div className="card">
        <div className="row gap-12 wrap" style={{ padding: 16, borderBottom: '1px solid var(--ui-border)' }}>
          <div className="search flex-1" style={{ maxWidth: 420 }}><Search aria-hidden /><input className="input" placeholder="Наименование, БИН/ИИН, контакт" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Поиск клиентов" /></div>
          <div className="tabs" role="tablist">
            {[['true', 'Активные'], ['false', 'Архив'], ['all', 'Все']].map(([v, l]) => (
              <button key={v} className="tab" role="tab" aria-selected={active === v} onClick={() => setSp((p) => { const n = new URLSearchParams(p); n.set('active', v); n.delete('page'); return n; })}>{l}</button>
            ))}
          </div>
        </div>
        {list.isPending ? <TableSkeleton /> : list.isError ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : list.data.items.length === 0 ? (
          filtered ? <EmptyState icon={<Search size={22} />} title="Ничего не найдено" text="Измените запрос или фильтр." action={<Button size="sm" onClick={() => { setQ(''); setSp({}); }}>Сбросить</Button>} />
            : <EmptyState icon={<Briefcase size={22} />} title="Клиентов пока нет" text="Добавьте контрагентов вручную. Импорт из Excel с предпросмотром и контролем дублей появится на этапе переноса данных." action={can('client.manage') && <Button size="sm" variant="primary" icon={<Plus />} onClick={() => setCreate(true)}>Новый клиент</Button>} />
        ) : (
          <div className="table-wrap" style={{ opacity: list.isPlaceholderData ? 0.6 : 1 }}>
            <table className="table table-cards">
              <thead><tr><th>Наименование</th><th>Идентификатор</th><th>Контакт</th><th>Ответственный</th><th>Статус</th></tr></thead>
              <tbody>{list.data.items.map((c: any) => (
                <tr key={c.id} className={cx('clickable', !c.is_active && 'inactive')} onClick={() => nav(`${base}/clients/${c.id}`)}>
                  <td className="cell-main"><Link to={`${base}/clients/${c.id}`} style={{ textDecoration: 'none' }} onClick={(e) => e.stopPropagation()}>{c.legal_name}</Link><div className="xs fog">{t(`party.${c.party_type}`)} · {c.country}</div></td>
                  <td className="mono" data-label="ID">{c.identifier ?? '—'}</td>
                  <td className="small" data-label="Контакт">{c.contact_name ?? '—'}{c.contact_phone && <div className="xs fog">{c.contact_phone}</div>}</td>
                  <td className="small muted" data-label="Ответственный">{c.responsible_name ?? '—'}</td>
                  <td>{c.is_active ? <OkChip>{t('common.active')}</OkChip> : <NeutralChip>{t('common.archived')}</NeutralChip>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {list.data && <Pager page={page} total={list.data.total} size={list.data.pageSize} onPage={(p) => setSp((s) => { const n = new URLSearchParams(s); n.set('page', String(p)); return n; })} />}
      </div>
      {create && <ClientDrawer item={{}} onClose={() => setCreate(false)} onSaved={(c) => nav(`${base}/clients/${c.id}`)} />}
    </div>
  );
}

function ClientDrawer({ item, onClose, onSaved }: { item: any; onClose: () => void; onSaved?: (c: any) => void }) {
  const { tenantId, can } = useWs();
  const toast = useToast();
  const isNew = !item.id;
  const f = useForm({
    partyType: item.party_type ?? 'LEGAL', country: item.country ?? 'KZ', legalName: item.legal_name ?? '', identifier: item.identifier ?? '', kpp: item.kpp ?? '',
    address: item.address ?? '', contactName: item.contact_name ?? '', contactPhone: item.contact_phone ?? '', contactEmail: item.contact_email ?? '',
    responsibleUserId: item.responsible_user_id ?? '', note: item.note ?? '', isActive: item.is_active ?? true, isRegular: item.is_regular ?? false,
  });
  const [brokerIds, setBrokerIds] = useState<string[]>(item.brokers?.map((b: any) => b.id) ?? []);
  const [dup, setDup] = useState<any[] | null>(null);
  const brokers = useQuery({ queryKey: ['brokers', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/brokers`) });
  const members = useQuery({ queryKey: ['members', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/members`), enabled: can('member.invite', 'member.manage', 'tenant.manage'), retry: false });
  const m = useMutation({
    mutationFn: (confirmDuplicate: boolean) => api(isNew ? `/t/${tenantId}/clients` : `/t/${tenantId}/clients/${item.id}`, {
      method: isNew ? 'POST' : 'PUT',
      body: { ...f.values, kpp: f.values.country === 'KZ' ? null : f.values.kpp, responsibleUserId: f.values.responsibleUserId || null, brokerIds, confirmDuplicate, version: item.version },
    }),
    onSuccess: (c) => { inv('clients', tenantId); inv('client', tenantId); inv('dashboard', tenantId); toast(isNew ? 'Клиент добавлен' : 'Сохранено'); onClose(); onSaved?.(c); },
    onError: (e) => { const err = e as ApiError; if (err.code === 'DUPLICATE_SUSPECTED') setDup(err.details?.matches ?? []); else f.fromError(e); },
  });
  const kz = f.values.country === 'KZ';
  const idLabel = kz ? (f.values.partyType === 'LEGAL' ? 'БИН' : 'ИИН') : 'ИНН / идентификатор';
  const err = m.error as ApiError | null;
  return (
    <Drawer open title={isNew ? 'Новый клиент' : 'Клиент'} onClose={onClose} dirty={f.dirty}
      footer={<><Button onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={m.isPending} disabled={f.values.legalName.trim().length < 2} onClick={() => m.mutate(false)}>{t('common.save')}</Button></>}>
      {dup && (
        <Alert tone="warn" title="Возможный дубль" action={<Button size="sm" loading={m.isPending} onClick={() => m.mutate(true)}>Это другой клиент</Button>}>
          С этим идентификатором уже есть: {dup.map((d) => d.legal_name).join(', ')}. Записи не объединяются автоматически.
        </Alert>
      )}
      {err && err.code !== 'DUPLICATE_SUSPECTED' && !Object.keys(err.fields).length && <Alert tone="err">{err.message}</Alert>}
      <div className="grid grid-2">
        <Select label="Тип лица" options={['LEGAL', 'SOLE_PROPRIETOR', 'INDIVIDUAL'].map((v) => ({ value: v, label: t(`party.${v}`) }))} {...f.bind('partyType')} />
        <Select label="Страна" options={COUNTRIES} {...f.bind('country')} />
      </div>
      <Input label="Юридическое наименование" required {...f.bind('legalName')} />
      <div className="grid grid-2">
        <Input label={idLabel} inputMode={kz ? 'numeric' : 'text'} hint={kz ? '12 цифр' : undefined} {...f.bind('identifier')} />
        {!kz && f.values.country === 'RU' && f.values.partyType === 'LEGAL' && <Input label="КПП" hint="Только где применимо" {...f.bind('kpp')} />}
      </div>
      <Input label="Адрес" {...f.bind('address')} />
      <div className="grid grid-2">
        <Input label="Контактное лицо" {...f.bind('contactName')} />
        <Input label="Телефон" type="tel" {...f.bind('contactPhone')} />
        <Input label="Email" type="email" fieldClass="span-2" {...f.bind('contactEmail')} />
      </div>
      {members.data && <Select label="Ответственный" placeholder="— не назначен —" options={members.data.items.filter((x) => x.status === 'ACTIVE').map((x) => ({ value: x.user_id, label: x.name }))} {...f.bind('responsibleUserId')} />}
      {(brokers.data?.items.length ?? 0) > 0 && (
        <div className="field"><span className="field-label">Брокеры</span>
          <div className="stack gap-8">{brokers.data!.items.map((b) => <Checkbox key={b.id} checked={brokerIds.includes(b.id)} onChange={(v) => { setBrokerIds((x) => (v ? [...x, b.id] : x.filter((y) => y !== b.id))); f.setDirty(true); }}>{b.name} <span className="fog small">{b.organization}</span></Checkbox>)}</div>
        </div>
      )}
      <Textarea label="Примечание" rows={2} {...f.bind('note')} />
      <Checkbox checked={f.values.isRegular} onChange={(v) => f.set('isRegular', v)}>Постоянный клиент — на схеме путей его вагоны с жирной рамкой, в «Подано / Убрано» он виден по имени (остальные считаются «залётными»)</Checkbox>
      {!isNew && <Checkbox checked={f.values.isActive} onChange={(v) => f.set('isActive', v)}>Активный клиент</Checkbox>}
    </Drawer>
  );
}

export function ClientCardPage() {
  const { id } = useParams();
  const { tenantId, base, can } = useWs();
  const q = useQuery({ queryKey: ['client', tenantId, id], queryFn: () => api<any>(`/t/${tenantId}/clients/${id}`), retry: false });
  const [tab, setTab] = useState<'overview' | 'documents' | 'portal' | 'history'>('overview');
  const [edit, setEdit] = useState(false);
  if (q.isPending) return <PageSkeleton />;
  if (q.isError) return <div className="page"><Link to={`${base}/clients`} className="link small"><ArrowLeft size={14} style={{ verticalAlign: -2 }} /> Клиенты</Link><div className="card"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div></div>;
  const c = q.data;
  return (
    <div className="page">
      <Link to={`${base}/clients`} className="link small" style={{ alignSelf: 'flex-start' }}><ArrowLeft size={14} style={{ verticalAlign: -2 }} /> Клиенты</Link>
      <PageHeader title={c.legal_name} sub={<span className="row gap-8 wrap">{c.is_active ? <OkChip>{t('common.active')}</OkChip> : <NeutralChip>{t('common.archived')}</NeutralChip>}<span className="tag">{t(`party.${c.party_type}`)}</span><span className="tag">{c.country}</span>{c.identifier && <span className="tag mono">{c.identifier}</span>}</span>}
        actions={can('client.manage') && <Button icon={<Pencil />} onClick={() => setEdit(true)}>{t('common.edit')}</Button>} />
      <div className="tabs" role="tablist">
        <button className="tab" role="tab" aria-selected={tab === 'overview'} onClick={() => setTab('overview')}>Обзор</button>
        {can('document.read') && <button className="tab" role="tab" aria-selected={tab === 'documents'} onClick={() => setTab('documents')}><FileText size={15} />Документы</button>}
        <button className="tab" role="tab" aria-selected={tab === 'portal'} onClick={() => setTab('portal')}><MonitorSmartphone size={15} />Кабинет клиента</button>
        {c.history && <button className="tab" role="tab" aria-selected={tab === 'history'} onClick={() => setTab('history')}><History size={15} />История</button>}
      </div>
      {tab === 'overview' && (
        <div className="grid grid-2" style={{ alignItems: 'start' }}>
          <div className="card card-pad">
            <dl className="kv">
              <dt>Адрес</dt><dd>{c.address ?? '—'}</dd>
              <dt>Контакт</dt><dd>{c.contact_name ?? '—'}</dd>
              <dt>Телефон</dt><dd>{c.contact_phone ? <a href={`tel:${c.contact_phone}`}>{c.contact_phone}</a> : '—'}</dd>
              <dt>Email</dt><dd>{c.contact_email ?? '—'}</dd>
              <dt>Ответственный</dt><dd>{c.responsible_name ?? '—'}</dd>
              {c.kpp && <><dt>КПП</dt><dd>{c.kpp}</dd></>}
              <dt>Создан</dt><dd>{fmtDateTime(c.created_at)}</dd>
            </dl>
            {c.note && <p className="small muted" style={{ marginTop: 16 }}>{c.note}</p>}
          </div>
          <div className="stack gap-16">
            <div className="card">
              <div className="card-head"><div className="card-title">Брокеры</div></div>
              {c.brokers.length ? c.brokers.map((b: any) => <div key={b.id} className="row between" style={{ padding: '12px 24px', borderBottom: '1px solid var(--ui-border)' }}><span>{b.name}<div className="xs fog">{b.organization}</div></span><span className="small muted">{b.phone}</span></div>)
                : <EmptyState title="Брокеры не привязаны" />}
            </div>
            <div className="card card-pad stack gap-8">
              <div className="card-title">Договоры, операции и расчёты</div>
              <p className="small muted">Договоры и режим расчётов по каждому договору — этап D; грузы, вагоны и услуги клиента появятся с модулями тупика и СВХ.</p>
            </div>
          </div>
        </div>
      )}
      {tab === 'documents' && <DocumentsCard entityType="client" entityId={c.id} />}
      {tab === 'portal' && <PortalAccessCard clientId={c.id} active={c.is_active} />}
      {tab === 'history' && (
        <div className="card">
          {c.history.length ? (
            <table className="table"><tbody>{c.history.map((h: any, i: number) => <tr key={i}><td className="small">{AUDIT_LABEL[h.action] ?? h.action}</td><td className="small muted">{h.actor ?? 'Система'}</td><td className="small fog t-right">{fmtDateTime(h.created_at)}</td></tr>)}</tbody></table>
          ) : <EmptyState title="Изменений нет" />}
        </div>
      )}
      {edit && <ClientDrawer item={c} onClose={() => setEdit(false)} />}
    </div>
  );
}

export function DocumentsCard({ entityType, entityId, docTypes, title, sub }: { entityType: string; entityId: string; docTypes?: string[]; title?: string; sub?: string }) {
  const { tenantId, can } = useWs();
  const toast = useToast();
  const q = useQuery({ queryKey: ['docs', tenantId, entityType, entityId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/documents?entityType=${entityType}&entityId=${entityId}`) });
  const [open, setOpen] = useState(false);
  const download = useMutation({
    mutationFn: (id: string) => api<{ url: string }>(`/t/${tenantId}/documents/${id}/link`, { body: {} }),
    onSuccess: (r) => { window.location.href = r.url; },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  const share = useMutation({
    mutationFn: (v: { id: string; visible: boolean }) => api(`/t/${tenantId}/documents/${v.id}/client-visible`, { body: { visible: v.visible } }),
    onSuccess: (_r, v) => { queryClient.invalidateQueries({ queryKey: ['docs', tenantId] }); toast(v.visible ? 'Документ открыт в кабинете клиента' : 'Документ скрыт от клиента'); },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  const expired = (d: any) => d.valid_until && new Date(d.valid_until) < new Date();
  return (
    <div className="card">
      <div className="card-head">
        <div><div className="card-title">{title ?? 'Документы'}</div><div className="card-sub">{sub ?? 'Доверенности, договоры и другие файлы. Хранятся приватно; ссылка на скачивание живёт 5 минут.'}</div></div>
        {can('document.upload', 'client.manage') && <Button size="sm" icon={<Upload />} onClick={() => setOpen(true)}>Загрузить</Button>}
      </div>
      {q.isPending ? <TableSkeleton rows={2} /> : q.isError ? <ErrorState error={q.error} /> : q.data.items.length === 0 ? (
        <EmptyState icon={<FileText size={22} />} title="Документов нет" text="Для представителей по доверенности загрузите файл и укажите срок действия." />
      ) : (
        <div className="table-wrap">
          <table className="table table-cards">
            <thead><tr><th>Документ</th><th>Тип</th><th>Номер / дата</th><th>Действует до</th><th>Файл</th><th>Клиенту</th><th /></tr></thead>
            <tbody>{q.data.items.map((d) => (
              <tr key={d.id}>
                <td className="cell-main">{d.title}<div className="xs fog">{d.uploaded_by_name} · {fmtDateTime(d.created_at)}</div></td>
                <td data-label="Тип">{t(`doc.${d.doc_type}`)}</td>
                <td className="small" data-label="Номер">{d.doc_number ?? '—'}{d.doc_date && <div className="xs fog">{fmtDate(d.doc_date)}</div>}</td>
                <td data-label="До">{d.valid_until ? (expired(d) ? <ErrChip>Истёк {fmtDate(d.valid_until)}</ErrChip> : fmtDate(d.valid_until)) : '—'}</td>
                <td className="xs fog" data-label="Файл">{d.original_name}<div>{fmtNum(d.size_bytes / 1024)} КБ · {d.scan_status === 'NOT_SCANNED' ? 'антивирус не подключён' : d.scan_status}</div></td>
                <td data-label="Клиенту">{d.uploaded_by_client ? <Chip tone="accent">от клиента</Chip> : d.shareable ? (
                  can('document.upload', 'client.manage') ? (
                    <Button size="sm" variant={d.client_visible ? 'secondary' : 'ghost'} icon={d.client_visible ? <Eye /> : <EyeOff />} loading={share.isPending && share.variables?.id === d.id}
                      onClick={() => share.mutate({ id: d.id, visible: !d.client_visible })} title={d.client_visible ? 'Открыт в кабинете клиента — нажмите, чтобы скрыть' : 'Скрыт от клиента — нажмите, чтобы открыть'}>
                      {d.client_visible ? 'Открыт' : 'Скрыт'}</Button>
                  ) : d.client_visible ? <Chip tone="ok">Открыт</Chip> : <span className="xs fog">скрыт</span>
                ) : <span className="xs fog">—</span>}</td>
                <td className="t-right"><Button size="sm" variant="ghost" icon={<Download />} loading={download.isPending && download.variables === d.id} onClick={() => download.mutate(d.id)} aria-label={`Скачать ${d.title}`} /></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {open && <UploadDrawer entityType={entityType} entityId={entityId} docTypes={docTypes} onClose={() => setOpen(false)} />}
    </div>
  );
}

function UploadDrawer({ entityType, entityId, onClose, docTypes = ['POWER_OF_ATTORNEY', 'CONTRACT', 'REGISTRATION', 'OTHER'] }: { entityType: string; entityId: string; onClose: () => void; docTypes?: string[] }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const f = useForm({ docType: docTypes[0], title: '', docNumber: '', docDate: '', validUntil: '' });
  const m = useMutation({
    mutationFn: () => {
      const fd = new FormData();
      Object.entries({ ...f.values, entityType, entityId }).forEach(([k, v]) => fd.append(k, String(v)));
      fd.append('file', file!);
      return api(`/t/${tenantId}/documents`, { form: fd });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['docs', tenantId] }); toast('Документ загружен'); onClose(); },
    onError: f.fromError,
  });
  const tooBig = file && file.size > 25 * 1024 * 1024;
  return (
    <Drawer open title="Загрузить документ" onClose={onClose} dirty={!!file}
      footer={<><Button onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={m.isPending} disabled={!file || !!tooBig || f.values.title.trim().length < 2} onClick={() => m.mutate()} icon={<Upload />}>Загрузить</Button></>}>
      {!!m.error && <Alert tone="err">{(m.error as ApiError).message}</Alert>}
      <Select label="Тип документа" options={docTypes.map((v) => ({ value: v, label: t(`doc.${v}`) }))} {...f.bind('docType')} />
      <Input label="Название" required {...f.bind('title')} placeholder="Доверенность на получение груза" />
      <div className="grid grid-2">
        <Input label="Номер" {...f.bind('docNumber')} />
        <Input label="Дата документа" type="date" {...f.bind('docDate')} />
      </div>
      {f.values.docType === 'POWER_OF_ATTORNEY' && <Input label="Действует до" type="date" {...f.bind('validUntil')} hint="Объём полномочий укажите в названии или файле" />}
      <div className="field">
        <span className="field-label">Файл<span className="req">*</span></span>
        <input ref={fileRef} type="file" accept=".pdf,.jpg,.jpeg,.png,.docx,.xlsx" className="sr-only" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <button type="button" className="option-card" onClick={() => fileRef.current?.click()} style={{ borderStyle: 'dashed', justifyContent: 'center', padding: 24 }}>
          <span className="stack gap-4" style={{ alignItems: 'center', textAlign: 'center' }}>
            <Upload size={20} />
            <strong>{file ? file.name : 'Выбрать файл'}</strong>
            <span className="xs fog">{file ? `${fmtNum(file.size / 1024)} КБ` : 'PDF, JPEG, PNG, DOCX, XLSX · до 25 МБ'}</span>
          </span>
        </button>
        {tooBig && <div className="field-error">Файл больше 25 МБ</div>}
        <span className="field-hint">Тип проверяется по содержимому файла, а не по расширению.</span>
      </div>
    </Drawer>
  );
}

// ════════════ Кабинет клиента: доступы (этап F) ════════════
function PortalAccessCard({ clientId, active }: { clientId: string; active: boolean }) {
  const { tenantId, can } = useWs();
  const toast = useToast();
  const key = ['client-portal', tenantId, clientId];
  const q = useQuery({ queryKey: key, queryFn: () => api<any>(`/t/${tenantId}/clients/${clientId}/portal`) });
  const [invite, setInvite] = useState(false);
  const [edit, setEdit] = useState<any>(null);
  const [revoke, setRevoke] = useState<any>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  const rv = useMutation({ mutationFn: (reason: string) => api(`/t/${tenantId}/clients/${clientId}/portal/members/${revoke.id}/revoke`, { body: { reason } }), onSuccess: () => { refresh(); toast('Доступ отозван'); setRevoke(null); } });
  const rvInv = useMutation({ mutationFn: (id: string) => api(`/t/${tenantId}/clients/${clientId}/portal/invitations/${id}/revoke`, { body: {} }), onSuccess: refresh });
  const manage = can('client.manage');
  if (q.isPending) return <div className="card"><TableSkeleton rows={2} /></div>;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;
  return (
    <div className="stack gap-16">
      <div className="card">
        <div className="card-head">
          <div><div className="card-title">Доступ в кабинет клиента</div><div className="card-sub">Сотрудники клиента видят только свои грузы, вагоны, брони, утверждённые начисления, счета и документы, которые вы явно открыли. Подтверждать Кеден, выпуск, оплату и подачу вагонов они не могут.</div></div>
          {manage && <Button size="sm" variant="primary" icon={<UserPlus />} disabled={!active} onClick={() => setInvite(true)}>Пригласить</Button>}
        </div>
        {!active && <Alert tone="warn">Клиент в архиве — кабинет закрыт.</Alert>}
        {d.members.length === 0 ? <EmptyState icon={<MonitorSmartphone size={22} />} title="Доступа пока нет" text="Пригласите руководителя компании клиента — он сам добавит логистов и бухгалтера." /> : (
          <div className="table-wrap"><table className="table table-cards">
            <thead><tr><th>Человек</th><th>Разделы</th><th>Последний вход</th><th /></tr></thead>
            <tbody>{d.members.map((m: any) => (
              <tr key={m.id}>
                <td className="cell-main">{m.name}<div className="xs fog">{m.email}</div></td>
                <td data-label="Разделы"><div className="row gap-4 wrap">{m.perms.map((p: string) => <Chip key={p}>{d.permissions[p] ?? p}</Chip>)}</div></td>
                <td data-label="Вход" className="small">{m.last_used_at ? fmtDateTime(m.last_used_at) : <span className="fog">не заходил(а)</span>}</td>
                <td className="t-right">{manage && <div className="row gap-4" style={{ justifyContent: 'flex-end' }}><Button size="sm" onClick={() => setEdit(m)}>Права</Button><Button size="sm" variant="ghost" onClick={() => setRevoke(m)}>Отозвать</Button></div>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      {d.invitations.length > 0 && (
        <div className="card">
          <div className="card-head"><div className="card-title">Отправленные приглашения</div></div>
          <div className="table-wrap"><table className="table table-cards"><tbody>{d.invitations.map((i: any) => (
            <tr key={i.id}><td className="cell-main">{i.name ?? i.email}<div className="xs fog">{i.email}</div></td>
              <td className="small" data-label="Кто">{i.invited_from === 'CLIENT' ? 'пригласил клиент' : i.invited_by_name}</td>
              <td className="small fog" data-label="До">до {fmtDate(i.expires_at)}</td>
              <td className="t-right">{manage && <Button size="sm" variant="ghost" loading={rvInv.isPending} onClick={() => rvInv.mutate(i.id)}>Отозвать</Button>}</td></tr>
          ))}</tbody></table></div>
        </div>
      )}
      {(invite || edit) && <PortalMemberDrawer clientId={clientId} member={edit} perms={d.permissions} templates={d.templates} onClose={() => { setInvite(false); setEdit(null); }} onDone={refresh} />}
      <ConfirmDialog open={!!revoke} title={`Отозвать доступ: ${revoke?.name}`} text="Человек сразу потеряет доступ к кабинету клиента." confirmLabel="Отозвать" reasonLabel="Причина"
        onConfirm={(reason) => rv.mutate(reason)} onClose={() => setRevoke(null)} loading={rv.isPending} error={(rv.error as ApiError | null)?.message} />
    </div>
  );
}

function PortalMemberDrawer({ clientId, member, perms, templates, onClose, onDone }: { clientId: string; member?: any; perms: Record<string, string>; templates: any[]; onClose: () => void; onDone: () => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [value, setValue] = useState<string[]>(member?.perms ?? templates[0]?.perms ?? []);
  const m = useMutation({
    mutationFn: () => member
      ? api(`/t/${tenantId}/clients/${clientId}/portal/members/${member.id}`, { method: 'PUT', body: { perms: value } })
      : api(`/t/${tenantId}/clients/${clientId}/portal/invite`, { body: { email, name: name || null, perms: value } }),
    onSuccess: () => { onDone(); toast(member ? 'Права сохранены' : 'Приглашение отправлено на почту'); onClose(); },
  });
  const err = m.error as ApiError | null;
  return (
    <Drawer open onClose={onClose} title={member ? `Права: ${member.name}` : 'Пригласить в кабинет клиента'} sub={member ? undefined : 'Ссылка действует 7 дней и работает один раз'}
      footer={<><Button onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={m.isPending} disabled={!value.length || (!member && !email)} onClick={() => m.mutate()}>{member ? 'Сохранить' : 'Пригласить'}</Button></>}>
      {err && <Alert tone="err">{err.message}</Alert>}
      {!member && <><Input label="Email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} error={err?.fields?.email} /><Input label="Имя" value={name} onChange={(e) => setName(e.target.value)} /></>}
      <PermsPicker perms={perms} templates={templates} value={value} onChange={setValue} />
    </Drawer>
  );
}

// ════════════ Брокеры ════════════
export function BrokersPage() {
  const { tenantId, can } = useWs();
  const q = useQuery({ queryKey: ['brokers', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/brokers`) });
  const [edit, setEdit] = useState<any | null>(null);
  return (
    <div className="page">
      <PageHeader title={t('nav.brokers')} sub="Брокеры и внешние контакты. Доступ к контактам ограничен рабочей необходимостью."
        actions={can('broker.manage') && <Button variant="primary" icon={<Plus />} onClick={() => setEdit({})}>Новый брокер</Button>} />
      <div className="card">
        {q.isPending ? <TableSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data.items.length === 0 ? (
          <EmptyState icon={<FileText size={22} />} title="Брокеров пока нет" action={can('broker.manage') && <Button size="sm" variant="primary" icon={<Plus />} onClick={() => setEdit({})}>Новый брокер</Button>} />
        ) : (
          <div className="table-wrap">
            <table className="table table-cards">
              <thead><tr><th>Имя</th><th>Организация</th><th>Контакты</th><th>Зона / станция</th><th className="t-right">Клиентов</th><th /></tr></thead>
              <tbody>{q.data.items.map((b) => (
                <tr key={b.id}>
                  <td className="cell-main">{b.name}</td>
                  <td data-label="Организация">{b.organization ?? '—'}</td>
                  <td className="small" data-label="Контакты">{b.phone ?? '—'}{b.email && <div className="xs fog">{b.email}</div>}</td>
                  <td className="small muted" data-label="Зона">{b.zone ?? '—'}</td>
                  <td className="t-right num" data-label="Клиентов">{b.clients_count}</td>
                  <td className="t-right">{can('broker.manage') && <Button size="sm" variant="ghost" icon={<Pencil />} onClick={() => setEdit(b)} aria-label={`Изменить ${b.name}`} />}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
      {edit && <BrokerDrawer item={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function BrokerDrawer({ item, onClose }: { item: any; onClose: () => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const isNew = !item.id;
  const f = useForm({ name: item.name ?? '', organization: item.organization ?? '', phone: item.phone ?? '', email: item.email ?? '', zone: item.zone ?? '', note: item.note ?? '' });
  const m = useMutation({
    mutationFn: () => api(isNew ? `/t/${tenantId}/brokers` : `/t/${tenantId}/brokers/${item.id}`, { method: isNew ? 'POST' : 'PUT', body: f.values }),
    onSuccess: () => { inv('brokers', tenantId); toast('Сохранено'); onClose(); },
    onError: f.fromError,
  });
  return (
    <Drawer open title={isNew ? 'Новый брокер' : 'Брокер'} onClose={onClose} dirty={f.dirty}
      footer={<><Button onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>{t('common.save')}</Button></>}>
      {!!m.error && !Object.keys((m.error as ApiError).fields).length && <Alert tone="err">{(m.error as ApiError).message}</Alert>}
      <Input label="Имя" required {...f.bind('name')} />
      <Input label="Организация" {...f.bind('organization')} />
      <div className="grid grid-2"><Input label="Телефон" type="tel" {...f.bind('phone')} /><Input label="Email" type="email" {...f.bind('email')} /></div>
      <Input label="Зона / станция" {...f.bind('zone')} />
      <Textarea label="Примечание" rows={2} {...f.bind('note')} />
    </Drawer>
  );
}

// ════════════ Журнал действий ════════════
export const AUDIT_LABEL: Record<string, string> = {
  'tenant.updated': 'Изменены данные предприятия', 'tenant.onboarding_completed': 'Завершена настройка предприятия', 'tenant.seeded': 'Созданы демо-данные',
  'legal_entity.created': 'Добавлено юрлицо', 'legal_entity.updated': 'Изменено юрлицо',
  'site.created': 'Добавлен объект', 'site.updated': 'Изменён объект', 'resource.created': 'Добавлен ресурс', 'resource.updated': 'Изменён ресурс',
  'invitation.created': 'Отправлено приглашение', 'invitation.resent': 'Приглашение отправлено повторно', 'invitation.revoked': 'Приглашение отозвано', 'invitation.accepted': 'Приглашение принято', 'invitation.denied': 'Отклонена попытка приглашения',
  'member.access_changed': 'Изменены права сотрудника', 'member.mfa_reset': 'Сброшена MFA сотрудника', 'member.access_denied': 'Отклонена попытка изменить права', 'member.revoked': 'Отозван доступ сотрудника',
  'client.created': 'Добавлен клиент', 'client.updated': 'Изменён клиент', 'broker.created': 'Добавлен брокер', 'broker.updated': 'Изменён брокер',
  'document.uploaded': 'Загружен документ', 'document.link_issued': 'Выдана ссылка на документ',
  'platform.tenant_created': 'Предприятие подключено платформой', 'platform.tenant_suspended': 'Предприятие приостановлено', 'platform.tenant_activated': 'Предприятие активировано',
  'platform.tenant_updated': 'Платформа изменила данные предприятия', 'platform.request_rejected': 'Отклонена заявка на подключение',
  'platform.password_reset_sent': 'Платформа отправила ссылку на смену пароля', 'platform.mfa_reset': 'Платформа сбросила MFA',
  'platform.user_locked': 'Платформа заблокировала учётку', 'platform.user_unlocked': 'Платформа разблокировала учётку', 'platform.sessions_revoked': 'Платформа завершила сессии',
  'support.access_started': 'Поддержка платформы открыла просмотр', 'support.access_ended': 'Поддержка платформы закрыла просмотр',
  'auth.login': 'Вход', 'auth.login_failed': 'Неудачный вход',
  'report.generated': 'Сформирована версия отчёта', 'report.exported': 'Выгрузка отчёта в Excel', 'problem.assign': 'Назначен ответственный за проблему', 'problem.start': 'Проблема взята в работу', 'problem.note': 'Комментарий к проблеме', 'problem.dismiss': 'Проблема снята',
  'platform.job_morning': 'Запуск утренних задач', 'platform.job_evening': 'Запуск вечерних задач',
  'finance.tariff_created': 'Новая версия тарифа', 'finance.service_updated': 'Изменена услуга', 'finance.contract_created': 'Создан договор', 'finance.contract_updated': 'Изменён договор',
  'finance.contract_send': 'Договор на подписи', 'finance.contract_sign': 'Подпись договора', 'finance.contract_activate': 'Договор введён в действие', 'finance.contract_terminate': 'Договор расторгнут',
  'finance.event_created': 'Записана услуга', 'finance.event_confirm': 'Подтверждена услуга', 'finance.event_void': 'Аннулирована услуга', 'finance.event_not-billable': 'Услуга не к оплате',
  'finance.collected': 'Собраны услуги из операций', 'finance.charges_approved': 'Утверждены начисления', 'finance.charges_recalculated': 'Пересчитаны начисления', 'finance.charge_void': 'Аннулировано начисление', 'finance.charge_adjust': 'Корректировка начисления',
  'finance.penalty_proposed': 'Предложена неустойка', 'finance.penalty_approve': 'Утверждена неустойка', 'finance.penalty_present': 'Предъявлена неустойка', 'finance.penalty_dispute': 'Неустойка оспорена', 'finance.penalty_waive': 'Неустойка отменена',
  'finance.reconciliations_run': 'Сформированы сверки', 'finance.reconciliation_created': 'Создана сверка', 'finance.reconciliation_send': 'Сверка отправлена клиенту', 'finance.reconciliation_agree': 'Клиент согласовал сверку',
  'finance.reconciliation_dispute': 'Клиент оспорил сверку', 'finance.reconciliation_hand-over': 'Сверка передана бухгалтеру', 'finance.reconciliation_close': 'Сверка закрыта', 'finance.reconciliation_remove-charge': 'Строка исключена из сверки',
  'finance.invoice_drafted': 'Черновик счёта', 'finance.invoice_issue': 'Зарегистрирован выставленный счёт', 'finance.invoice_cancel': 'Счёт отменён',
  'finance.payment_registered': 'Зарегистрирован платёж', 'finance.payment_confirm': 'Платёж подтверждён', 'finance.payment_reverse': 'Сторно платежа', 'finance.payment_allocate': 'Оплата разнесена', 'finance.allocation_reversed': 'Отменено распределение оплаты',
};

export function AuditPage() {
  const { tenantId } = useWs();
  const [sp, setSp] = useSearchParams();
  const page = Number(sp.get('page') ?? 1);
  const action = sp.get('action') ?? '';
  const outcome = sp.get('outcome') ?? '';
  const q = useQuery({ queryKey: ['audit', tenantId, page, action, outcome], queryFn: () => api<any>(`/t/${tenantId}/audit?page=${page}&action=${action}&outcome=${outcome}`), placeholderData: keepPreviousData });
  const [open, setOpen] = useState<any | null>(null);
  const set = (k: string, v: string) => setSp((p) => { const n = new URLSearchParams(p); v ? n.set(k, v) : n.delete(k); n.delete('page'); return n; });
  return (
    <div className="page">
      <PageHeader title={t('nav.audit')} sub="Кто, когда и что изменил — с прежним и новым значением и основанием. Записи не редактируются и не удаляются." />
      <div className="card">
        <div className="row gap-12 wrap" style={{ padding: 16, borderBottom: '1px solid var(--ui-border)' }}>
          <select className="select" style={{ width: 240 }} value={action} onChange={(e) => set('action', e.target.value)} aria-label="Раздел">
            <option value="">Все действия</option><option value="member">Команда и права</option><option value="invitation">Приглашения</option>
            <option value="site">Объекты</option><option value="resource">Ресурсы</option><option value="client">Клиенты</option><option value="document">Документы</option><option value="tenant">Предприятие</option>
          </select>
          <div className="tabs" role="tablist">
            {[['', 'Все'], ['DENIED', 'Отклонённые']].map(([v, l]) => <button key={v} className="tab" role="tab" aria-selected={outcome === v} onClick={() => set('outcome', v)}>{l}</button>)}
          </div>
        </div>
        {q.isPending ? <TableSkeleton rows={8} /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data.items.length === 0 ? <EmptyState icon={<History size={22} />} title="Записей нет" /> : (
          <div className="table-wrap">
            <table className="table table-cards">
              <thead><tr><th>Когда</th><th>Действие</th><th>Кто</th><th>Основание</th></tr></thead>
              <tbody>{q.data.items.map((a: any) => (
                <tr key={a.id} className="clickable" onClick={() => setOpen(a)}>
                  <td className="small num" data-label="Когда">{fmtDateTime(a.created_at)}</td>
                  <td className="cell-main"><span className="row gap-8">{a.outcome === 'DENIED' && <ShieldAlert size={16} style={{ color: 'var(--err-fg)' }} aria-label="Отклонено" />}{AUDIT_LABEL[a.action] ?? a.action}</span><div className="xs fog mono">{a.action}</div></td>
                  <td className="small" data-label="Кто">{a.actor_name ?? 'Система'}{a.actor_email && <div className="xs fog">{a.actor_email}</div>}</td>
                  <td className="small muted" data-label="Основание">{a.reason ?? '—'}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {q.data && <Pager page={page} total={q.data.total} size={q.data.pageSize} onPage={(p) => setSp((s) => { const n = new URLSearchParams(s); n.set('page', String(p)); return n; })} />}
      </div>
      {open && (
        <Drawer open title={AUDIT_LABEL[open.action] ?? open.action} sub={fmtDateTime(open.created_at)} onClose={() => setOpen(null)}>
          <dl className="kv">
            <dt>Кто</dt><dd>{open.actor_name ?? 'Система'}</dd>
            <dt>Результат</dt><dd>{open.outcome === 'DENIED' ? <ErrChip>Отклонено</ErrChip> : <OkChip>Выполнено</OkChip>}</dd>
            <dt>Сущность</dt><dd className="mono">{open.entity_type ?? '—'} {open.entity_id ?? ''}</dd>
            <dt>Основание</dt><dd>{open.reason ?? '—'}</dd>
            <dt>Correlation ID</dt><dd className="mono">{open.correlation_id ?? '—'}</dd>
          </dl>
          {open.changes && <pre className="mono" style={{ background: 'var(--ui-subtle)', border: '1px solid var(--ui-border)', borderRadius: 14, padding: 14, whiteSpace: 'pre-wrap', margin: 0 }}>{JSON.stringify(open.changes, null, 2)}</pre>}
        </Drawer>
      )}
    </div>
  );
}

export { Chip };
