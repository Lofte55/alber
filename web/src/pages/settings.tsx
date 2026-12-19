import { Fragment, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Archive, Building2, Check, Mail, MapPin, Pencil, Plus, RefreshCw, ShieldCheck, Undo2, UserPlus, Users, Ban, Warehouse, TrainFront, LayoutGrid, Clock } from 'lucide-react';
import { api, ApiError, queryClient } from '../api';
import { useWs } from '../shell';
import {
  Alert, Button, Checkbox, Chip, ConfirmDialog, Drawer, EmptyState, ErrorState, Input, MfaBadge, OkChip, PageHeader, Select, Skeleton, TableSkeleton,
  Textarea, WarnChip, useForm, useToast, cx, useUnsavedGuard, NeutralChip,
} from '../ui';
import { t, fmtDate, fmtDateTime, fmtNum } from '../i18n';

const inv = (k: string, tenantId: string) => queryClient.invalidateQueries({ queryKey: [k, tenantId] });
const MODS = [{ k: 'SVH', icon: Warehouse }, { k: 'RAIL', icon: TrainFront }, { k: 'PLACES', icon: LayoutGrid }];
export const RESOURCE_TYPES = ['TRACK', 'GATE', 'CUSTOMS_ZONE', 'COVERED_WAREHOUSE', 'OPEN_YARD', 'PLACE', 'HANDLING_SLOT'];
const UNIT_HINT: Record<string, string> = { TRACK: 'вагон', CUSTOMS_ZONE: 'машиномест', COVERED_WAREHOUSE: 'м²', OPEN_YARD: 'м²', PLACE: 'м²', GATE: '', HANDLING_SLOT: '' };

// ════════════ Организация и юрлица ════════════
export function OrganizationPage() {
  const { tenantId, ctx, can, refetch } = useWs();
  const toast = useToast();
  const f = useForm({ name: ctx.tenant.name, city: ctx.tenant.city ?? '', contactPhone: ctx.tenant.contact_phone ?? '', contactEmail: ctx.tenant.contact_email ?? '', timezone: ctx.tenant.timezone });
  useUnsavedGuard(f.dirty);
  const save = useMutation({
    mutationFn: () => api(`/t/${tenantId}/organization`, { method: 'PUT', body: { ...f.values, version: ctx.tenant.version } }),
    onSuccess: () => { f.setDirty(false); toast('Сохранено'); refetch(); },
    onError: f.fromError,
  });
  const editable = can('tenant.manage');
  return (
    <div className="page page-narrow">
      <PageHeader title={t('nav.organization')} sub="Рабочее пространство и юридические лица, от имени которых оказываются услуги. Предприятие, юрлицо-исполнитель и клиент — разные сущности." />
      <form className="card" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <div className="card-head"><div className="card-title">Рабочее пространство</div></div>
        <div className="card-pad stack gap-16">
          {!!save.error && !Object.keys((save.error as ApiError).fields).length && <Alert tone="err">{(save.error as ApiError).message}</Alert>}
          <div className="grid grid-2">
            <Input label="Название" required disabled={!editable} fieldClass="span-2" {...f.bind('name')} />
            <Input label="Город" disabled={!editable} {...f.bind('city')} />
            <Select label="Часовой пояс" disabled={!editable} options={[{ value: 'Asia/Almaty', label: 'Asia/Almaty (UTC+5)' }, { value: 'Asia/Aqtobe', label: 'Asia/Aqtobe (UTC+5)' }]} {...f.bind('timezone')} hint="Время хранится в UTC, показывается в этом поясе" />
            <Input label="Телефон" type="tel" disabled={!editable} {...f.bind('contactPhone')} />
            <Input label="Email" type="email" disabled={!editable} {...f.bind('contactEmail')} />
          </div>
          {editable && <div className="row gap-8"><Button variant="primary" loading={save.isPending} disabled={!f.dirty}>Сохранить</Button></div>}
        </div>
      </form>
      <LegalEntities />
    </div>
  );
}

export function LegalEntities({ compact }: { compact?: boolean }) {
  const { tenantId, can } = useWs();
  const q = useQuery({ queryKey: ['legal', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/legal-entities`) });
  const [edit, setEdit] = useState<any | null>(null);
  return (
    <div className="card">
      <div className="card-head">
        <div><div className="card-title">Юридические лица</div><div className="card-sub">Несколько юрлиц могут оказывать разные услуги</div></div>
        {can('legal.manage') && <Button size="sm" icon={<Plus />} onClick={() => setEdit({})}>Добавить</Button>}
      </div>
      {q.isPending ? <TableSkeleton rows={2} /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data.items.length === 0 ? (
        <EmptyState icon={<Building2 size={22} />} title="Юрлица ещё не добавлены" text="Они понадобятся для договоров, начислений и пакета бухгалтеру." action={can('legal.manage') && <Button size="sm" variant="primary" icon={<Plus />} onClick={() => setEdit({})}>Добавить юрлицо</Button>} />
      ) : (
        <div className="table-wrap">
          <table className="table table-cards">
            <thead><tr><th>Наименование</th><th>БИН / идентификатор</th>{!compact && <th>Адрес</th>}<th>Статус</th><th /></tr></thead>
            <tbody>{q.data.items.map((l) => (
              <tr key={l.id} className={cx(!l.is_active && 'inactive')}>
                <td className="cell-main">{l.name}<div className="xs fog">{t(`party.${l.entity_type}`)} · {l.country}</div></td>
                <td className="num mono" data-label="БИН">{l.identifier ?? '—'}</td>
                {!compact && <td className="small muted" data-label="Адрес">{l.address ?? '—'}</td>}
                <td>{l.is_active ? <OkChip>{t('common.active')}</OkChip> : <NeutralChip>{t('common.archived')}</NeutralChip>}</td>
                <td className="t-right">{can('legal.manage') && <Button size="sm" variant="ghost" icon={<Pencil />} onClick={() => setEdit(l)} aria-label={`Изменить ${l.name}`} />}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {edit && <LegalDrawer item={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function LegalDrawer({ item, onClose }: { item: any; onClose: () => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const isNew = !item.id;
  const f = useForm({ name: item.name ?? '', country: item.country ?? 'KZ', entityType: item.entity_type ?? 'LEGAL', identifier: item.identifier ?? '', address: item.address ?? '', bankDetails: item.bank_details ?? '', isActive: item.is_active ?? true });
  const m = useMutation({
    mutationFn: () => api(isNew ? `/t/${tenantId}/legal-entities` : `/t/${tenantId}/legal-entities/${item.id}`, { method: isNew ? 'POST' : 'PUT', body: { ...f.values, version: item.version } }),
    onSuccess: () => { inv('legal', tenantId); inv('dashboard', tenantId); toast(isNew ? 'Юрлицо добавлено' : 'Сохранено'); onClose(); },
    onError: f.fromError,
  });
  return (
    <Drawer open title={isNew ? 'Новое юрлицо' : 'Юрлицо'} onClose={onClose} dirty={f.dirty}
      footer={<><Button onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>{t('common.save')}</Button></>}>
      {!!m.error && !Object.keys((m.error as ApiError).fields).length && <Alert tone="err">{(m.error as ApiError).message}</Alert>}
      <Input label="Наименование" required {...f.bind('name')} placeholder="ТОО «…»" />
      <div className="grid grid-2">
        <Select label="Страна" options={[{ value: 'KZ', label: 'Казахстан' }, { value: 'RU', label: 'Россия' }, { value: 'CN', label: 'Китай' }, { value: 'UZ', label: 'Узбекистан' }]} {...f.bind('country')} />
        <Select label="Тип" options={['LEGAL', 'SOLE_PROPRIETOR', 'INDIVIDUAL'].map((v) => ({ value: v, label: t(`party.${v}`) }))} {...f.bind('entityType')} />
      </div>
      <Input label={f.values.country === 'KZ' ? 'БИН / ИИН' : 'Идентификатор'} inputMode={f.values.country === 'KZ' ? 'numeric' : 'text'} hint={f.values.country === 'KZ' ? '12 цифр' : 'По стране регистрации'} {...f.bind('identifier')} />
      <Input label="Адрес" {...f.bind('address')} />
      <Textarea label="Банковские реквизиты" rows={3} hint="При необходимости — для счетов" {...f.bind('bankDetails')} />
      {!isNew && <Checkbox checked={f.values.isActive} onChange={(v) => f.set('isActive', v)}>Активно</Checkbox>}
    </Drawer>
  );
}

// ════════════ Объекты и ресурсы ════════════
export function SitesPage() {
  const { tenantId, can, siteId, setSiteId, refetch } = useWs();
  const [sp] = useSearchParams();
  const q = useQuery({ queryKey: ['sites', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/sites`) });
  const [editSite, setEditSite] = useState<any | null>(null);
  const sites = q.data?.items ?? [];
  const selected = sites.find((s) => s.id === (sp.get('site') ?? siteId)) ?? sites[0];
  return (
    <div className="page">
      <PageHeader title={t('nav.sites')} sub="Объект — это база с адресом; на нём включаются модули СВХ, тупик, места. Ресурсы — пути, ворота, зоны и места внутри объекта."
        actions={can('site.manage') && <Button variant="primary" icon={<Plus />} onClick={() => setEditSite({})}>Добавить объект</Button>} />
      {q.isPending ? <Skeleton h={160} r={20} /> : q.isError ? <div className="card"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div> : sites.length === 0 ? (
        <div className="card"><EmptyState icon={<MapPin size={22} />} title="Объектов пока нет" text="Добавьте базу и выберите, какие модули на ней работают." action={can('site.manage') && <Button variant="primary" size="sm" icon={<Plus />} onClick={() => setEditSite({})}>Добавить объект</Button>} /></div>
      ) : (
        <>
          <div className="grid grid-3">
            {sites.map((s) => (
              <button key={s.id} className={cx('card card-pad stack gap-12')} style={{ textAlign: 'left', cursor: 'pointer', borderColor: selected?.id === s.id ? 'var(--ui-primary)' : undefined, boxShadow: selected?.id === s.id ? '0 0 0 1px var(--ui-primary)' : undefined }}
                onClick={() => setSiteId(s.id)} aria-pressed={selected?.id === s.id}>
                <div className="row between gap-8"><strong>{s.name}</strong>{s.is_active ? <span className="tag mono">{s.code}</span> : <NeutralChip>{t('common.archived')}</NeutralChip>}</div>
                <div className="small muted">{s.address ?? 'Адрес не указан'}</div>
                <div className="row gap-8 wrap">{s.modules.map((m: string) => <Chip key={m} tone="dark">{t(`module.${m}`)}</Chip>)}</div>
                <div className="xs fog">Ресурсов: {s.resources_count}</div>
              </button>
            ))}
          </div>
          {selected && <ResourcesCard site={selected} onEditSite={() => setEditSite(selected)} />}
        </>
      )}
      {editSite && <SiteDrawer item={editSite} onClose={() => setEditSite(null)} onSaved={(s) => { setSiteId(s.id); refetch(); }} />}
    </div>
  );
}

export function SiteDrawer({ item, onClose, onSaved }: { item: any; onClose: () => void; onSaved?: (s: any) => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const isNew = !item.id;
  const f = useForm({ name: item.name ?? '', code: item.code ?? '', address: item.address ?? '', station: item.station ?? '', isActive: item.is_active ?? true });
  const [modules, setModules] = useState<string[]>(item.modules ?? []);
  const m = useMutation({
    mutationFn: () => api(isNew ? `/t/${tenantId}/sites` : `/t/${tenantId}/sites/${item.id}`, { method: isNew ? 'POST' : 'PUT', body: { ...f.values, modules, version: item.version } }),
    onSuccess: (s) => { inv('sites', tenantId); inv('dashboard', tenantId); inv('ctx', tenantId); toast(isNew ? 'Объект добавлен' : 'Сохранено'); onSaved?.(s); onClose(); },
    onError: f.fromError,
  });
  const toggle = (k: string) => { setModules((x) => (x.includes(k) ? x.filter((y) => y !== k) : [...x, k])); f.setDirty(true); };
  return (
    <Drawer open title={isNew ? 'Новый объект' : 'Объект'} onClose={onClose} dirty={f.dirty}
      footer={<><Button onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={m.isPending} disabled={!modules.length} onClick={() => m.mutate()}>{t('common.save')}</Button></>}>
      {!!m.error && !Object.keys((m.error as ApiError).fields).length && <Alert tone="err">{(m.error as ApiError).message}</Alert>}
      <Input label="Название" required {...f.bind('name')} placeholder="Например: Основная база" />
      <Input label="Внутренний код" required hint="Короткий, без пробелов: MAIN, NORTH-1" {...f.bind('code')} />
      <Input label="Адрес" {...f.bind('address')} />
      {modules.includes('RAIL') && <Input label="Станция примыкания" {...f.bind('station')} hint="Подставляется в соглашения и заявки; локальная настройка объекта" />}
      <div className="field">
        <span className="field-label">Модули на объекте<span className="req">*</span></span>
        <div className="stack gap-8">
          {MODS.map(({ k, icon: Icon }) => (
            <button key={k} type="button" className="option-card" aria-pressed={modules.includes(k)} onClick={() => toggle(k)}>
              <span className="oc-icon"><Icon size={18} /></span>
              <span className="stack gap-4"><strong>{t(`module.${k}`)}</strong><span className="small muted">{t(`module.${k}.desc`)}</span></span>
            </button>
          ))}
        </div>
        {f.errors.modules && <div className="field-error">{f.errors.modules}</div>}
        <span className="field-hint">Модуль с активными данными нельзя отключить — сначала нужно завершить или архивировать их.</span>
      </div>
      {!isNew && <Checkbox checked={f.values.isActive} onChange={(v) => f.set('isActive', v)}>Объект активен</Checkbox>}
    </Drawer>
  );
}

function ResourcesCard({ site, onEditSite }: { site: any; onEditSite: () => void }) {
  const { tenantId, can } = useWs();
  const q = useQuery({ queryKey: ['resources', tenantId, site.id], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/resources?siteId=${site.id}`) });
  const [edit, setEdit] = useState<any | null>(null);
  const [type, setType] = useState('');
  const items = (q.data?.items ?? []).filter((r) => !type || r.type === type);
  const types = [...new Set((q.data?.items ?? []).map((r) => r.type))];
  return (
    <div className="card">
      <div className="card-head">
        <div><div className="card-title">Ресурсы · {site.name}</div><div className="card-sub">Ёмкость указывается в своей единице; разные единицы не суммируются</div></div>
        <div className="row gap-8">
          {can('site.manage') && <Button size="sm" variant="ghost" icon={<Pencil />} onClick={onEditSite}>Объект</Button>}
          {can('resource.manage') && <Button size="sm" icon={<Plus />} onClick={() => setEdit({ site_id: site.id })}>Добавить ресурс</Button>}
        </div>
      </div>
      {types.length > 1 && (
        <div style={{ padding: '12px 24px 0' }}>
          <div className="tabs" role="tablist">
            <button className="tab" role="tab" aria-selected={!type} onClick={() => setType('')}>Все</button>
            {types.map((tp) => <button key={tp} className="tab" role="tab" aria-selected={type === tp} onClick={() => setType(tp)}>{t(`resource.${tp}`)}</button>)}
          </div>
        </div>
      )}
      {q.isPending ? <TableSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : items.length === 0 ? (
        <EmptyState icon={<LayoutGrid size={22} />} title="Ресурсов пока нет" text={site.modules.includes('RAIL') ? 'Начните с путей тупика: код, название и условная ёмкость в вагонах.' : 'Добавьте зону таможенного хранения, склад, площадку или места.'}
          action={can('resource.manage') && <Button size="sm" variant="primary" icon={<Plus />} onClick={() => setEdit({ site_id: site.id })}>Добавить ресурс</Button>} />
      ) : (
        <div className="table-wrap">
          <table className="table table-cards">
            <thead><tr><th>Код</th><th>Название</th><th>Тип</th><th className="t-right">Ёмкость</th><th>Ограничения</th><th>Статус</th><th /></tr></thead>
            <tbody>{items.map((r) => (
              <tr key={r.id} className={cx(!r.is_active && 'inactive')}>
                <td className="mono">{r.code}</td>
                <td className="cell-main">{r.name}{r.parent_name && <div className="xs fog">в составе: {r.parent_name}</div>}</td>
                <td data-label="Тип">{t(`resource.${r.type}`)}</td>
                <td className="t-right num" data-label="Ёмкость">{r.capacity_value != null ? <>{fmtNum(r.capacity_value, 3)} <span className="fog small">{r.capacity_unit}</span></> : <span className="fog">—</span>}</td>
                <td className="small muted" data-label="Ограничения" style={{ maxWidth: 260 }}>{r.constraints_note ?? '—'}</td>
                <td>{r.is_active ? <OkChip>{t('common.active')}</OkChip> : <NeutralChip>{t('common.archived')}</NeutralChip>}</td>
                <td className="t-right">{can('resource.manage') && <Button size="sm" variant="ghost" icon={<Pencil />} onClick={() => setEdit(r)} aria-label={`Изменить ${r.code}`} />}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {edit && <ResourceDrawer item={edit} siteModules={site.modules} parents={(q.data?.items ?? []).filter((r) => r.id !== edit.id)} onClose={() => setEdit(null)} />}
    </div>
  );
}

export function ResourceDrawer({ item, siteModules, parents, onClose }: { item: any; siteModules: string[]; parents: any[]; onClose: () => void }) {
  const { tenantId } = useWs();
  const toast = useToast();
  const isNew = !item.id;
  const defaultType = item.type ?? (siteModules.includes('RAIL') ? 'TRACK' : siteModules.includes('SVH') ? 'CUSTOMS_ZONE' : 'PLACE');
  const f = useForm({
    type: defaultType, code: item.code ?? '', name: item.name ?? '', parentId: item.parent_id ?? '', capacityUnit: item.capacity_unit ?? UNIT_HINT[defaultType] ?? '',
    capacityValue: item.capacity_value != null ? String(Number(item.capacity_value)) : '', constraintsNote: item.constraints_note ?? '', note: item.note ?? '', sortOrder: String(item.sort_order ?? 0), isActive: item.is_active ?? true,
    layout: item.layout ?? '', branchOfId: item.branch_of_id ?? '',
  });
  const isTrack = f.values.type === 'TRACK';
  const layoutSlots = isTrack && f.values.layout.trim() ? f.values.layout.split(/[;\n]/).reduce((n: number, x: string) => n + (Number(/^\s*(\d+)/.exec(x)?.[1]) || 0), 0) : null;
  const tracks = parents.filter((p) => p.type === 'TRACK');
  const m = useMutation({
    mutationFn: () => api(isNew ? `/t/${tenantId}/resources` : `/t/${tenantId}/resources/${item.id}`, {
      method: isNew ? 'POST' : 'PUT',
      body: { ...f.values, siteId: item.site_id, parentId: f.values.parentId || null, capacityValue: f.values.capacityValue === '' ? null : Number(String(f.values.capacityValue).replace(',', '.')), capacityUnit: f.values.capacityValue === '' ? null : f.values.capacityUnit || null, sortOrder: Number(f.values.sortOrder) || 0, version: item.version,
        layout: isTrack ? f.values.layout || null : null, branchOfId: isTrack ? f.values.branchOfId || null : null },
    }),
    onSuccess: () => { inv('resources', tenantId); inv('sites', tenantId); inv('dashboard', tenantId); inv('analytics', tenantId); toast(isNew ? 'Ресурс добавлен' : 'Сохранено'); onClose(); },
    onError: f.fromError,
  });
  return (
    <Drawer open title={isNew ? 'Новый ресурс' : `Ресурс ${item.code}`} onClose={onClose} dirty={f.dirty}
      footer={<>
        {!isNew && <Button variant={f.values.isActive ? 'danger' : 'secondary'} icon={f.values.isActive ? <Archive /> : <Undo2 />} style={{ marginRight: 'auto' }} onClick={() => f.set('isActive', !f.values.isActive)}>{f.values.isActive ? 'В архив' : 'Вернуть из архива'}</Button>}
        <Button onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>{t('common.save')}</Button>
      </>}>
      {!!m.error && !Object.keys((m.error as ApiError).fields).length && <Alert tone="err">{(m.error as ApiError).message}</Alert>}
      {!f.values.isActive && <Alert tone="warn">Ресурс будет переведён в архив после сохранения. История сохраняется.</Alert>}
      <Select label="Тип" options={RESOURCE_TYPES.map((v) => ({ value: v, label: t(`resource.${v}`) }))} value={f.values.type}
        onChange={(e) => { f.set('type', e.target.value); if (!f.values.capacityUnit || Object.values(UNIT_HINT).includes(f.values.capacityUnit)) f.set('capacityUnit', UNIT_HINT[e.target.value] ?? ''); }} />
      <div className="grid grid-2">
        <Input label="Код" required {...f.bind('code')} placeholder={f.values.type === 'TRACK' ? 'П-1' : f.values.type === 'GATE' ? 'В-1' : 'СК-1'} />
        <Input label="Порядок" type="number" {...f.bind('sortOrder')} />
      </div>
      <Input label="Название" required {...f.bind('name')} placeholder={f.values.type === 'TRACK' ? 'Путь 1' : f.values.type === 'CUSTOMS_ZONE' ? 'Зона таможенного хранения («синяя сетка»)' : ''} />
      {isTrack && (
        <>
          <Textarea label="Участки пути (для схемы)" rows={3} {...f.bind('layout')} placeholder="2 Заход; весы; 5 Зона СВХ; 1 Пандус; стрелка; 1 Контейнерная площадка; 16"
            hint={<>Через «;» по порядку от захода. Число — места под вагоны, слова «весы» и «стрелка» — отметки без мест.{layoutSlots != null && <> Итого мест: <strong>{layoutSlots}</strong> — это станет ёмкостью пути.</>}</>} />
          {tracks.length > 0 && <Select label="Отходит от пути (после стрелки)" placeholder="— нет, самостоятельный путь —" options={tracks.map((p) => ({ value: p.id, label: `${p.code} · ${p.name}` }))} {...f.bind('branchOfId')} hint="На схеме путь начнётся под стрелкой выбранного пути" />}
        </>
      )}
      {f.values.type !== 'GATE' && !(isTrack && f.values.layout.trim()) && (
        <div className="grid grid-2">
          <Input label="Ёмкость" inputMode="decimal" {...f.bind('capacityValue')} hint={f.values.type === 'TRACK' ? 'Условные вагономеста' : undefined} />
          <Input label="Единица" {...f.bind('capacityUnit')} hint="вагон, м², т, паллето-место…" />
        </div>
      )}
      {parents.length > 0 && <Select label="Входит в состав" placeholder="— нет —" options={parents.map((p) => ({ value: p.id, label: `${p.code} · ${p.name}` }))} {...f.bind('parentId')} hint="Иерархия не удваивает ёмкость в подсчётах" />}
      <Textarea label="Физические ограничения" rows={2} {...f.bind('constraintsNote')} hint={f.values.type === 'TRACK' ? 'Полезная длина, совместимость, техника — вводит ответственный' : undefined} />
      <Textarea label="Примечание" rows={2} {...f.bind('note')} />
    </Drawer>
  );
}

// ════════════ Команда ════════════
export function TeamPage() {
  const { tenantId, ctx, can } = useWs();
  const [sp, setSp] = useSearchParams();
  const toast = useToast();
  const members = useQuery({ queryKey: ['members', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/members`) });
  const invites = useQuery({ queryKey: ['invitations', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/invitations`) });
  const roles = useQuery({ queryKey: ['roles', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/roles`) });
  const [inviteOpen, setInviteOpen] = useState(sp.get('invite') === '1');
  const [access, setAccess] = useState<any | null>(null);
  const [revoke, setRevoke] = useState<any | null>(null);
  const [mfaReset, setMfaReset] = useState<any | null>(null);
  const mfaResetM = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api(`/t/${tenantId}/members/${id}/reset-mfa`, { body: { reason } }),
    onSuccess: () => { inv('members', tenantId); setMfaReset(null); toast('MFA сброшена: сотрудник настроит её заново при входе'); },
  });
  const roleName = (id: string) => roles.data?.items.find((r) => r.id === id)?.name ?? '…';
  const resend = useMutation({ mutationFn: (id: string) => api(`/t/${tenantId}/invitations/${id}/resend`, { body: {} }), onSuccess: () => { inv('invitations', tenantId); toast('Приглашение отправлено повторно'); }, onError: (e) => toast((e as ApiError).message, 'err') });
  const cancelInv = useMutation({ mutationFn: (id: string) => api(`/t/${tenantId}/invitations/${id}/revoke`, { body: {} }), onSuccess: () => { inv('invitations', tenantId); toast('Приглашение отозвано'); }, onError: (e) => toast((e as ApiError).message, 'err') });
  const revokeM = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api(`/t/${tenantId}/members/${id}/revoke`, { body: { reason } }),
    onSuccess: () => { inv('members', tenantId); setRevoke(null); toast('Доступ отозван'); },
  });
  const active = (members.data?.items ?? []).filter((m) => m.status === 'ACTIVE');
  const revoked = (members.data?.items ?? []).filter((m) => m.status !== 'ACTIVE');
  return (
    <div className="page">
      <PageHeader title={t('nav.team')} sub="Доступ выдаётся только по приглашениям. Один человек может совмещать роли — проверки и журнал при этом сохраняются. Общие логины на смену не используются."
        actions={can('member.invite') && <Button variant="primary" icon={<UserPlus />} onClick={() => setInviteOpen(true)}>Пригласить</Button>} />
      <div className="card">
        <div className="card-head"><div className="card-title">Сотрудники · {active.length}</div></div>
        {members.isPending ? <TableSkeleton /> : members.isError ? <ErrorState error={members.error} onRetry={() => members.refetch()} /> : (
          <div className="table-wrap">
            <table className="table table-cards">
              <thead><tr><th>Сотрудник</th><th>Роли</th><th>Объекты</th><th>Защита</th><th>В команде с</th><th /></tr></thead>
              <tbody>{active.map((m) => (
                <tr key={m.id}>
                  <td className="cell-main">{m.name}{m.isMe && <span className="xs fog"> (вы)</span>}<div className="xs fog">{m.email}</div></td>
                  <td data-label="Роли"><div className="row gap-4 wrap">{m.roles.map((r: any) => <Chip key={r.id} tone={r.key === 'owner' ? 'dark' : 'info'}>{r.name}</Chip>)}</div></td>
                  <td className="small" data-label="Объекты">{m.all_sites ? <span className="muted">Все объекты</span> : m.sites.map((s: any) => s.name).join(', ')}</td>
                  <td><MfaBadge on={m.mfa_enabled} /></td>
                  <td className="small muted" data-label="В команде с">{fmtDate(m.created_at)}</td>
                  <td className="t-right">
                    {m.isMe && ctx.isOwner && <Button size="sm" variant="ghost" icon={<ShieldCheck />} onClick={() => setAccess(m)}>Мои роли</Button>}
                    {can('member.manage') && !m.isMe && (
                      <div className="row gap-4" style={{ justifyContent: 'flex-end' }}>
                        <Button size="sm" variant="ghost" icon={<ShieldCheck />} onClick={() => setAccess(m)}>Права</Button>
                        {m.mfa_enabled && <Button size="sm" variant="ghost" onClick={() => setMfaReset(m)}>Сбросить MFA</Button>}
                        <Button size="sm" variant="ghost" icon={<Ban />} onClick={() => setRevoke(m)} aria-label={`Отозвать доступ ${m.name}`} />
                      </div>
                    )}
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
      <div className="card">
        <div className="card-head"><div><div className="card-title">Приглашения</div><div className="card-sub">Ссылка одноразовая и действует 7 дней</div></div></div>
        {invites.isPending ? <TableSkeleton rows={2} /> : invites.isError ? <ErrorState error={invites.error} /> : invites.data.items.length === 0 ? (
          <EmptyState icon={<Mail size={22} />} title="Открытых приглашений нет" />
        ) : (
          <div className="table-wrap">
            <table className="table table-cards">
              <thead><tr><th>Email</th><th>Роль</th><th>Статус</th><th>Отправлено</th><th /></tr></thead>
              <tbody>{invites.data.items.map((i) => (
                <tr key={i.id}>
                  <td className="cell-main">{i.email}{i.name && <div className="xs fog">{i.name}</div>}</td>
                  <td data-label="Роль">{i.role_ids.map(roleName).join(', ')}</td>
                  <td>{i.expired ? <WarnChip>Срок истёк</WarnChip> : <Chip icon={<Clock aria-hidden />}>Ожидает · до {fmtDate(i.expires_at)}</Chip>}</td>
                  <td className="small muted" data-label="Отправлено">{fmtDateTime(i.last_sent_at)}{i.send_count > 1 && ` (×${i.send_count})`}<div className="xs fog">{i.invited_by_name}</div></td>
                  <td className="t-right">
                    {can('member.invite') && (
                      <div className="row gap-4" style={{ justifyContent: 'flex-end' }}>
                        <Button size="sm" variant="ghost" icon={<RefreshCw />} loading={resend.isPending && resend.variables === i.id} onClick={() => resend.mutate(i.id)}>Повторить</Button>
                        <Button size="sm" variant="ghost" icon={<Ban />} onClick={() => cancelInv.mutate(i.id)} aria-label="Отозвать приглашение" />
                      </div>
                    )}
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
      {revoked.length > 0 && (
        <details className="card">
          <summary className="card-head" style={{ cursor: 'pointer', borderBottom: 0 }}><span className="card-title">Отозванный доступ · {revoked.length}</span></summary>
          <div className="table-wrap"><table className="table"><tbody>{revoked.map((m) => <tr key={m.id} className="inactive"><td>{m.name}<div className="xs">{m.email}</div></td><td className="small">Отозван {fmtDate(m.revoked_at)}</td></tr>)}</tbody></table></div>
        </details>
      )}
      {inviteOpen && <AccessDrawer mode="invite" roles={roles.data?.items ?? []} onClose={() => { setInviteOpen(false); if (sp.get('invite')) setSp({}); }} />}
      {access && <AccessDrawer mode="edit" member={access} roles={roles.data?.items ?? []} onClose={() => setAccess(null)} />}
      <ConfirmDialog open={!!mfaReset} title={`Сбросить MFA: ${mfaReset?.name ?? ''}`} text="Например, сотрудник потерял телефон. Все его сессии будут завершены; при следующем входе он настроит приложение-аутентификатор заново. Действие попадёт в журнал."
        reasonLabel="Причина" confirmLabel="Сбросить MFA" loading={mfaResetM.isPending} error={(mfaResetM.error as ApiError)?.message}
        onClose={() => { setMfaReset(null); mfaResetM.reset(); }} onConfirm={(reason) => mfaResetM.mutate({ id: mfaReset.id, reason })} />
      <ConfirmDialog open={!!revoke} title={`Отозвать доступ: ${revoke?.name ?? ''}`} text="Сотрудник сразу потеряет доступ к предприятию. История его действий сохранится."
        reasonLabel="Причина" confirmLabel="Отозвать доступ" loading={revokeM.isPending} error={(revokeM.error as ApiError)?.message}
        onClose={() => { setRevoke(null); revokeM.reset(); }} onConfirm={(reason) => revokeM.mutate({ id: revoke.id, reason })} />
    </div>
  );
}

export function AccessDrawer({ mode, member, roles, onClose }: { mode: 'invite' | 'edit'; member?: any; roles: any[]; onClose: () => void }) {
  const { tenantId, ctx, can, refetch } = useWs();
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [roleIds, setRoleIds] = useState<string[]>(member?.roles.map((r: any) => r.id) ?? []);
  const [allSites, setAllSites] = useState<boolean>(member?.all_sites ?? ctx.allSites);
  const [siteIds, setSiteIds] = useState<string[]>(member?.sites.map((s: any) => s.id) ?? []);
  const [err, setErr] = useState<ApiError | null>(null);
  const m = useMutation({
    mutationFn: () => mode === 'invite'
      ? api(`/t/${tenantId}/invitations`, { body: { email, name, roleIds, allSites, siteIds } })
      : api(`/t/${tenantId}/members/${member.id}/access`, { method: 'PUT', body: { roleIds, allSites, siteIds } }),
    onSuccess: () => { inv('members', tenantId); inv('invitations', tenantId); inv('dashboard', tenantId); if (mode === 'edit' && member?.isMe) refetch(); toast(mode === 'invite' ? `Приглашение отправлено на ${email}` : 'Права обновлены'); onClose(); },
    onError: (e) => setErr(e as ApiError),
  });
  const myPerms = new Set(ctx.permissions);
  // Подсказка в UI; окончательно решает сервер.
  const self = mode === 'edit' && !!member?.isMe;
  const grantable = (r: any) => (self && r.key === 'owner') ? false : r.key === 'owner' ? ctx.isOwner : (can('tenant.manage') || r.permissions.every((p: string) => myPerms.has(p)));
  const toggleRole = (id: string) => setRoleIds((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
  const highRisk = roles.filter((r) => roleIds.includes(r.id)).some((r) => r.permissions.some((p: string) => ['tenant.manage', 'member.invite', 'member.manage', 'tariff.manage', 'charge.approve', 'invoice.record', 'payment.confirm', 'report.finance.read', 'svh.release.verify', 'svh.issue'].includes(p)));
  return (
    <Drawer open title={mode === 'invite' ? 'Пригласить сотрудника' : `Права: ${member.name}`} sub={mode === 'edit' ? member.email : 'Сотрудник получит письмо со ссылкой и сам задаст пароль'} onClose={onClose}
      footer={<><Button onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={m.isPending} disabled={!roleIds.length || (mode === 'invite' && !email) || (!allSites && !siteIds.length)} onClick={() => m.mutate()}>{mode === 'invite' ? 'Отправить приглашение' : t('common.save')}</Button></>}>
      {err && <Alert tone="err">{err.message}</Alert>}
      {self && <Alert tone="info" title="Ваши роли">Добавьте себе рабочие роли — например, «Диспетчер тупика» или «Оператор СВХ», — чтобы самому вести вагоны, взвешивания и грузы. Роль владельца и доступ ко всем объектам остаются; изменение попадёт в журнал.</Alert>}
      {mode === 'invite' && (
        <div className="grid grid-2">
          <Input label="Email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} fieldClass="span-2" error={err?.fields.email} />
          <Input label="Имя" value={name} onChange={(e) => setName(e.target.value)} fieldClass="span-2" hint="Необязательно — сотрудник подтвердит при входе" />
        </div>
      )}
      <div className="field">
        <span className="field-label">Роли<span className="req">*</span></span>
        <div className="stack gap-8">
          {roles.map((r) => {
            const ok = grantable(r);
            return (
              <label key={r.id} className="option-card" style={{ cursor: ok ? 'pointer' : 'not-allowed', opacity: ok ? 1 : 0.5 }} aria-pressed={roleIds.includes(r.id)}>
                <input type="checkbox" className="sr-only" checked={roleIds.includes(r.id)} disabled={!ok} onChange={() => toggleRole(r.id)} />
                <span className="oc-icon">{roleIds.includes(r.id) ? <Check size={18} /> : <Users size={18} />}</span>
                <span className="stack gap-4"><strong>{r.name}</strong><span className="small muted">{r.description}</span>{!ok && <span className="xs">{self && r.key === 'owner' ? 'Роль владельца у себя не снимается' : 'Нельзя выдать права, которых нет у вас'}</span>}</span>
              </label>
            );
          })}
        </div>
      </div>
      {highRisk && <Alert tone="info" title="Потребуется двухфакторная защита">У выбранных ролей есть полномочия высокого риска — при входе сотрудник настроит приложение-аутентификатор.</Alert>}
      <div className="field">
        <span className="field-label">Доступ к объектам</span>
        <Checkbox checked={allSites} disabled={!ctx.allSites || self} onChange={setAllSites}>Все объекты, включая будущие</Checkbox>
        {!allSites && (
          <div className="stack gap-8" style={{ paddingLeft: 28 }}>
            {ctx.sites.map((s) => <Checkbox key={s.id} checked={siteIds.includes(s.id)} onChange={(v) => setSiteIds((x) => (v ? [...x, s.id] : x.filter((y) => y !== s.id)))}>{s.name} <span className="fog small">({s.modules.map((m) => t(`module.${m}`)).join(', ')})</span></Checkbox>)}
          </div>
        )}
      </div>
    </Drawer>
  );
}

// ════════════ Роли и права ════════════
const PERM_GROUPS: [string, string[]][] = [
  ['Администрирование', ['tenant.manage', 'member.invite', 'member.manage', 'site.manage', 'resource.manage', 'legal.manage', 'audit.read']],
  ['Справочники и документы', ['client.read', 'client.manage', 'broker.manage', 'document.read', 'document.upload']],
  ['Тупик и брони', ['rail.observe', 'rail.reconcile', 'rail.confirm_event', 'booking.read', 'booking.create', 'booking.confirm']],
  ['СВХ', ['svh.read', 'svh.receive', 'svh.customs.record', 'svh.customs.verify', 'svh.handling.execute', 'svh.release.verify', 'svh.issue']],
  ['Финансы и отчёты', ['finance.read', 'contract.manage', 'tariff.manage', 'charge.approve', 'invoice.record', 'payment.confirm', 'report.read', 'report.finance.read', 'report.export']],
];

export function RolesPage() {
  const { tenantId } = useWs();
  const q = useQuery({ queryKey: ['roles', tenantId], queryFn: () => api<{ items: any[]; catalog: Record<string, string> }>(`/t/${tenantId}/roles`) });
  const roles = q.data?.items ?? [];
  const has = useMemo(() => new Map(roles.map((r) => [r.id, new Set<string>(r.permissions)])), [roles]);
  return (
    <div className="page">
      <PageHeader title={t('nav.roles')} sub="Роли — это шаблоны наборов прав; должности в бизнес-логику не зашиты. Владелец получает операционные права только при отдельном назначении: доступ к настройкам не равен праву подтверждать выпуск." />
      <Alert tone="info">Матрица соответствует предварительной версии ТЗ. Редактирование ролей появится после получения окончательного списка должностей от пилотного предприятия.</Alert>
      <div className="card">
        {q.isPending ? <TableSkeleton rows={8} /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (
          <div className="table-wrap">
            <table className="table" style={{ fontSize: 13 }}>
              <thead>
                <tr><th style={{ position: 'sticky', left: 0, minWidth: 260 }}>Право</th>{roles.map((r) => <th key={r.id} style={{ textAlign: 'center', whiteSpace: 'normal', minWidth: 96 }}>{r.name}</th>)}</tr>
              </thead>
              <tbody>
                {PERM_GROUPS.map(([g, perms]) => (
                  <Fragment key={g}>
                    <tr><td colSpan={roles.length + 1} style={{ background: 'var(--ui-subtle)', fontWeight: 600, height: 36 }}>{g}</td></tr>
                    {perms.map((p) => (
                      <tr key={p}>
                        <td style={{ position: 'sticky', left: 0, background: '#fff' }}>{q.data!.catalog[p]}<div className="xs fog mono">{p}</div></td>
                        {roles.map((r) => <td key={r.id} style={{ textAlign: 'center' }}>{has.get(r.id)?.has(p) ? <Check size={16} aria-label="Есть" style={{ color: 'var(--ok-fg)' }} /> : <span className="fog" aria-label="Нет">—</span>}</td>)}
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export { useEffect };
