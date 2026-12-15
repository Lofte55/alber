import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, LayoutGrid, MapPin, Plus, UserPlus, Pencil } from 'lucide-react';
import { api, ApiError, queryClient } from '../api';
import { useWs } from '../shell';
import { Alert, Button, Chip, EmptyState, Input, Select, Stepper, Skeleton, useForm, useToast, OkChip } from '../ui';
import { t, fmtNum } from '../i18n';
import { LegalEntities, SiteDrawer, ResourceDrawer, AccessDrawer } from './settings';

const STEPS = ['Пространство', 'Юрлица', 'Объекты', 'Ресурсы', 'Команда'];

/**
 * Мастер настройки из пяти шагов (ТЗ ORG-01). Каждый шаг сохраняет данные сразу через рабочие API —
 * черновик не теряется; можно выйти и продолжить позже. Предприятие только с тупиком не обязано настраивать таможенные зоны.
 */
export function OnboardingPage() {
  const { tenantId, ctx, base, refetch } = useWs();
  const nav = useNavigate();
  const [step, setStep] = useState(Math.min(Math.max(ctx.tenant.onboarding_step - 1, 0), 4));
  const saveStep = useMutation({ mutationFn: (s: number) => api(`/t/${tenantId}/onboarding`, { body: { step: s + 1 } }) });
  const finish = useMutation({
    mutationFn: () => api(`/t/${tenantId}/onboarding`, { body: { step: 5, complete: true } }),
    onSuccess: async () => { await refetch(); queryClient.invalidateQueries({ queryKey: ['me'] }); nav(`${base}/dashboard`, { replace: true }); },
  });
  const go = (s: number) => { setStep(s); saveStep.mutate(s); window.scrollTo({ top: 0 }); };
  const later = () => { sessionStorage.setItem(`skip-onb:${tenantId}`, '1'); nav(`${base}/dashboard`); };
  const done = !!ctx.tenant.onboarding_completed_at;
  return (
    <div className="page page-narrow">
      <div className="card card-pad stack gap-24" style={{ borderRadius: 'var(--ui-radius-hero)', padding: 32 }}>
        <div className="row between gap-16 wrap">
          <div className="stack gap-8">
            <span className="row gap-8"><Chip tone="accent">Настройка</Chip><span className="xs fog">Шаг {step + 1} из 5 · прогресс сохраняется</span></span>
            <h1 className="page-title">{ctx.tenant.name}</h1>
          </div>
          {!done && <Button variant="ghost" onClick={later}>Завершить позже</Button>}
        </div>
        <Stepper steps={STEPS} current={step} onSelect={go} />
      </div>
      {step === 0 && <StepWorkspace onNext={() => go(1)} />}
      {step === 1 && <><LegalEntities compact /><Nav onBack={() => go(0)} onNext={() => go(2)} /></>}
      {step === 2 && <StepSites onBack={() => go(1)} onNext={() => go(3)} />}
      {step === 3 && <StepResources onBack={() => go(2)} onNext={() => go(4)} />}
      {step === 4 && (
        <>
          <StepTeam />
          {!!finish.error && <Alert tone="err">{(finish.error as ApiError).message}</Alert>}
          <div className="row between">
            <Button icon={<ArrowLeft />} onClick={() => go(3)}>{t('common.back')}</Button>
            <Button variant="primary" icon={<Check />} loading={finish.isPending} onClick={() => finish.mutate()}>Открыть рабочий стол</Button>
          </div>
        </>
      )}
    </div>
  );
}

function Nav({ onBack, onNext, nextDisabled, hint }: { onBack?: () => void; onNext: () => void; nextDisabled?: boolean; hint?: string }) {
  return (
    <div className="row between gap-12 wrap">
      {onBack ? <Button icon={<ArrowLeft />} onClick={onBack}>{t('common.back')}</Button> : <span />}
      <div className="row gap-12">{hint && <span className="small muted">{hint}</span>}<Button variant="primary" onClick={onNext} disabled={nextDisabled}>{t('common.next')}<ArrowRight /></Button></div>
    </div>
  );
}

function StepWorkspace({ onNext }: { onNext: () => void }) {
  const { tenantId, ctx, refetch } = useWs();
  const f = useForm({ name: ctx.tenant.name, city: ctx.tenant.city ?? '', contactPhone: ctx.tenant.contact_phone ?? '', contactEmail: ctx.tenant.contact_email ?? '', timezone: ctx.tenant.timezone });
  const m = useMutation({
    mutationFn: () => api(`/t/${tenantId}/organization`, { method: 'PUT', body: { ...f.values, version: ctx.tenant.version } }),
    onSuccess: async () => { await refetch(); onNext(); },
    onError: f.fromError,
  });
  return (
    <form className="stack gap-16" onSubmit={(e) => { e.preventDefault(); f.dirty ? m.mutate() : onNext(); }}>
      <div className="card">
        <div className="card-head"><div><div className="card-title">Рабочее пространство</div><div className="card-sub">Название, контакты, часовой пояс. Логотип можно добавить позже.</div></div></div>
        <div className="card-pad grid grid-2">
          {!!m.error && !Object.keys((m.error as ApiError).fields).length && <Alert tone="err">{(m.error as ApiError).message}</Alert>}
          <Input label="Название предприятия" required fieldClass="span-2" {...f.bind('name')} />
          <Input label="Город" {...f.bind('city')} />
          <Select label="Часовой пояс" options={[{ value: 'Asia/Almaty', label: 'Asia/Almaty (UTC+5)' }, { value: 'Asia/Aqtobe', label: 'Asia/Aqtobe (UTC+5)' }]} {...f.bind('timezone')} />
          <Input label="Телефон" type="tel" {...f.bind('contactPhone')} />
          <Input label="Email" type="email" {...f.bind('contactEmail')} />
        </div>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end' }}><Button variant="primary" loading={m.isPending}>{f.dirty ? 'Сохранить и далее' : t('common.next')}<ArrowRight /></Button></div>
    </form>
  );
}

function StepSites({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  const { tenantId, refetch } = useWs();
  const q = useQuery({ queryKey: ['sites', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/sites`) });
  const [edit, setEdit] = useState<any | null>(null);
  const sites = q.data?.items ?? [];
  return (
    <>
      <div className="card">
        <div className="card-head">
          <div><div className="card-title">Объекты и модули</div><div className="card-sub">Один объект может иметь все три модуля. Включайте только то, что реально работает.</div></div>
          <Button size="sm" icon={<Plus />} onClick={() => setEdit({})}>Добавить объект</Button>
        </div>
        {q.isPending ? <div className="card-pad"><Skeleton h={80} /></div> : sites.length === 0 ? (
          <EmptyState icon={<MapPin size={22} />} title="Добавьте первый объект" text="Например, «Тупик №1» с модулем «Ж/д тупик» — таможенные зоны настраивать не придётся." action={<Button variant="primary" size="sm" icon={<Plus />} onClick={() => setEdit({})}>Добавить объект</Button>} />
        ) : sites.map((s) => (
          <div key={s.id} className="row between gap-12 wrap" style={{ padding: '16px 24px', borderBottom: '1px solid var(--ui-border)' }}>
            <div className="stack gap-4"><strong>{s.name} <span className="tag mono" style={{ marginLeft: 6 }}>{s.code}</span></strong><span className="small muted">{s.address ?? 'Адрес не указан'}</span></div>
            <div className="row gap-8 wrap">{s.modules.map((m: string) => <Chip key={m} tone="dark">{t(`module.${m}`)}</Chip>)}<Button size="sm" variant="ghost" icon={<Pencil />} onClick={() => setEdit(s)} aria-label="Изменить" /></div>
          </div>
        ))}
      </div>
      <Nav onBack={onBack} onNext={onNext} nextDisabled={!sites.length} hint={!sites.length ? 'Нужен хотя бы один объект' : undefined} />
      {edit && <SiteDrawer item={edit} onClose={() => setEdit(null)} onSaved={() => refetch()} />}
    </>
  );
}

const MIN_HINT: Record<string, string> = { RAIL: 'пути', SVH: 'зону таможенного хранения («синяя сетка») и ворота', PLACES: 'места или площадки' };

function StepResources({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  const { tenantId } = useWs();
  const sites = useQuery({ queryKey: ['sites', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/sites`) });
  const res = useQuery({ queryKey: ['resources', tenantId, 'all'], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/resources`) });
  const [edit, setEdit] = useState<{ item: any; site: any } | null>(null);
  return (
    <>
      <Alert tone="info">Внесите минимальный набор — массовый импорт из Excel будет доступен позже. Ёмкость путей — условная; полезную длину и ограничения вводит ответственный.</Alert>
      {(sites.data?.items ?? []).map((s) => {
        const items = (res.data?.items ?? []).filter((r) => r.site_id === s.id && r.is_active);
        return (
          <div key={s.id} className="card">
            <div className="card-head">
              <div><div className="card-title">{s.name}</div><div className="card-sub">Минимум: {s.modules.map((m: string) => MIN_HINT[m]).join('; ')}</div></div>
              <Button size="sm" icon={<Plus />} onClick={() => setEdit({ item: { site_id: s.id }, site: s })}>Ресурс</Button>
            </div>
            {items.length === 0 ? <EmptyState icon={<LayoutGrid size={22} />} title="Ресурсов пока нет" /> : (
              <div className="table-wrap"><table className="table"><tbody>{items.map((r) => (
                <tr key={r.id} className="clickable" onClick={() => setEdit({ item: r, site: s })}>
                  <td className="mono" style={{ width: 90 }}>{r.code}</td><td className="cell-main">{r.name}</td><td className="small muted">{t(`resource.${r.type}`)}</td>
                  <td className="t-right num small">{r.capacity_value != null ? `${fmtNum(r.capacity_value, 3)} ${r.capacity_unit}` : '—'}</td>
                </tr>
              ))}</tbody></table></div>
            )}
          </div>
        );
      })}
      <Nav onBack={onBack} onNext={onNext} />
      {edit && <ResourceDrawer item={edit.item} siteModules={edit.site.modules} parents={(res.data?.items ?? []).filter((r) => r.site_id === edit.site.id && r.id !== edit.item.id)} onClose={() => setEdit(null)} />}
    </>
  );
}

function StepTeam() {
  const { tenantId } = useWs();
  const roles = useQuery({ queryKey: ['roles', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/roles`) });
  const invites = useQuery({ queryKey: ['invitations', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/invitations`) });
  const [open, setOpen] = useState(false);
  return (
    <div className="card">
      <div className="card-head">
        <div><div className="card-title">Команда</div><div className="card-sub">Пригласите сотрудников и назначьте роли. Шаг можно пропустить.</div></div>
        <Button size="sm" icon={<UserPlus />} onClick={() => setOpen(true)}>Пригласить</Button>
      </div>
      {(invites.data?.items.length ?? 0) === 0 ? <EmptyState icon={<UserPlus size={22} />} title="Приглашений пока нет" text="Каждый сотрудник получает свой вход — без общих логинов на смену." /> : invites.data!.items.map((i) => (
        <div key={i.id} className="row between" style={{ padding: '14px 24px', borderBottom: '1px solid var(--ui-border)' }}>
          <span>{i.email}{i.name && <span className="fog small"> · {i.name}</span>}</span><OkChip>Приглашение отправлено</OkChip>
        </div>
      ))}
      {open && <AccessDrawer mode="invite" roles={roles.data?.items ?? []} onClose={() => setOpen(false)} />}
    </div>
  );
}

export { useToast };
