import { Link, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRight, Bell, Briefcase, CheckCircle2, CircleDashed, LayoutGrid, MapPin, TrainFront, Users, Warehouse, Wallet, ChartColumn, ShieldCheck, LogOut, KeyRound, Check } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError, queryClient } from '../api';
import { useMe, logout } from '../auth';
import { useWs } from '../shell';
import { DashboardOccupancy } from './occupancy';
import { Workdesk } from './reports';
import { FirstSteps, TodayTasks } from '../guide';
import { Alert, Button, Chip, EmptyState, ErrorState, Input, OkChip, PageHeader, PageSkeleton, Skeleton, useToast, cx } from '../ui';
import { t, fmtDateTime, fmtNum, plural } from '../i18n';

const MOD_ICON: Record<string, any> = { SVH: Warehouse, RAIL: TrainFront, PLACES: LayoutGrid };
const MOD_KPI: Record<string, string[]> = {
  RAIL: ['занятые и непроверенные пути', 'вагоны на объекте', 'ожидаемые подачи и уборки', 'расхождения переписи'],
  SVH: ['транспорт вне и в зоне', 'партии на оформлении', 'превышение 2 часов', 'готовность к выдаче'],
  PLACES: ['занятые и свободные места', 'брони на интервал', 'конфликты броней'],
};
const MOD_STAGE: Record<string, string> = { RAIL: 'этап B', SVH: 'этап C', PLACES: 'этап B' };

function greeting() {
  const h = Number(new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Almaty', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  return h < 5 ? 'Доброй ночи' : h < 12 ? 'Доброе утро' : h < 18 ? 'Добрый день' : 'Добрый вечер';
}

export function DashboardPage() {
  const { tenantId, ctx, base, can } = useWs();
  const me = useMe();
  const q = useQuery({ queryKey: ['dashboard', tenantId], queryFn: () => api<any>(`/t/${tenantId}/dashboard`) });
  const first = me.data?.user?.name.split(' ')[0] ?? '';
  return (
    <div className="page">
      <PageHeader
        title={`${greeting()}, ${first}`}
        sub={<>{ctx.tenant.name} · сводка на {fmtDateTime(new Date().toISOString(), ctx.tenant.timezone)} ({ctx.tenant.timezone === 'Asia/Almaty' ? 'Алматы' : ctx.tenant.timezone})</>}
        actions={can('member.invite') && <Link to={`${base}/settings/team?invite=1`} className="btn btn-primary"><Users />Пригласить сотрудника</Link>}
      />
      {q.isPending ? (
        <div className="grid grid-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} h={128} r={20} />)}</div>
      ) : q.isError ? <div className="card"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div> : (
        <>
          {!q.data.onboardingCompleted && (
            can('tenant.manage')
              ? <Alert tone="warn" title="Настройка предприятия не завершена" action={<Link to={`${base}/onboarding`} className="btn btn-sm btn-secondary">Продолжить<ArrowRight /></Link>}>Операционные функции станут доступны после заполнения обязательных справочников.</Alert>
              : <Alert tone="info">Администратор ещё настраивает предприятие. Часть разделов появится позже.</Alert>
          )}
          <SelfWorkCard />
          <FirstSteps />
          <TodayTasks />
          <section className="grid grid-4" aria-label="Показатели">
            <Link to={`${base}/settings/sites`} className="card metric">
              <span className="metric-label"><MapPin />Объекты</span>
              <span className="metric-value">{fmtNum(q.data.sites)}</span>
              <span className="metric-foot">{q.data.modules.map((m: string) => t(`module.${m}`)).join(' · ') || 'Модули не выбраны'}</span>
            </Link>
            <Link to={`${base}/settings/sites`} className="card metric">
              <span className="metric-label"><LayoutGrid />Ресурсы</span>
              <span className="metric-value">{fmtNum(Object.values<number>(q.data.resourcesByType).reduce((a, b) => a + b, 0))}</span>
              <span className="metric-foot">{Object.entries<number>(q.data.resourcesByType).map(([k, v]) => `${t(`resource.${k}`)}: ${v}`).slice(0, 3).join(' · ') || 'Ресурсы не внесены'}</span>
            </Link>
            <Link to={`${base}/settings/team`} className="card metric">
              <span className="metric-label"><Users />Команда</span>
              <span className="metric-value">{fmtNum(q.data.team)}</span>
              <span className="metric-foot">{q.data.pendingInvites ? `${q.data.pendingInvites} ${plural(q.data.pendingInvites, 'приглашение ожидает', 'приглашения ожидают', 'приглашений ожидают')} ответа` : 'Нет открытых приглашений'}</span>
            </Link>
            {q.data.clients !== null ? (
              <Link to={`${base}/clients`} className="card metric">
                <span className="metric-label"><Briefcase />Клиенты</span>
                <span className="metric-value">{fmtNum(q.data.clients)}</span>
                <span className="metric-foot">Активные карточки</span>
              </Link>
            ) : (
              <div className="card metric"><span className="metric-label"><Briefcase />Клиенты</span><span className="metric-value na">Нет доступа к справочнику</span></div>
            )}
          </section>

          <Workdesk />
          <DashboardOccupancy tenantId={tenantId} base={base} />

          <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.6fr) minmax(0, 1fr)', alignItems: 'start' }} data-grid="dash">
            <section className="stack gap-16">
              <div className="row between wrap gap-8"><h2 className="section-title">Модули</h2><span className="xs fog">Показатели строятся только по реальным данным</span></div>
              {q.data.modules.length === 0 ? (
                <div className="card"><EmptyState title="Модули ещё не выбраны" text="Добавьте объект и отметьте, что на нём работает: СВХ, тупик или места." action={can('site.manage') && <Link to={`${base}/settings/sites`} className="btn btn-sm btn-secondary">Добавить объект</Link>} /></div>
              ) : q.data.modules.map((m: string) => {
                const Icon = MOD_ICON[m];
                const live = (m === 'RAIL' && q.data.rail) || (m === 'PLACES' && q.data.bookings) || (m === 'SVH' && q.data.svh);
                const link = m === 'RAIL' ? '/rail' : m === 'PLACES' ? '/bookings' : '/svh';
                const r = q.data.rail, b = q.data.bookings, sv = q.data.svh;
                return (
                  <div key={m} className="card card-pad stack gap-16">
                    <div className="row gap-12 wrap">
                      <div className="empty-icon" style={{ width: 44, height: 44, borderRadius: 14 }}><Icon size={20} /></div>
                      <div className="flex-1" style={{ minWidth: 200 }}><div className="card-title">{t(`module.${m}`)}</div><div className="card-sub">{t(`module.${m}.desc`)}</div></div>
                      {live && link ? <Link to={`${base}${link}`} className="btn btn-sm btn-secondary">Открыть<ArrowRight /></Link> : <Chip icon={<CircleDashed aria-hidden />}>Подключается · {MOD_STAGE[m]}</Chip>}
                    </div>
                    {m === 'RAIL' && r ? (
                      <div className="grid grid-4" style={{ gap: 10 }}>
                        <Mini label="Вагонов на объекте" value={r.wagonsOnSite} foot={`путей занято ${r.occupied} из ${r.tracks}`} />
                        <Mini label="Подано сегодня" value={r.suppliedToday} foot={`за месяц ${r.suppliedMonth}`} />
                        <Mini label="Убрано сегодня" value={r.removedToday} foot={`за месяц ${r.removedMonth}`} />
                        <Mini label="Расхождения" value={r.openDiscrepancies} warn={r.openDiscrepancies > 0} foot="перепись не сходится" />
                      </div>
                    ) : m === 'SVH' && sv ? (
                      <div className="grid grid-4" style={{ gap: 10 }}>
                        <Mini label="Транспорт в зоне" value={sv.vehiclesInZone} foot={`вне зоны ${sv.vehiclesOutsideZone}`} />
                        <Mini label="Превышение 2 часов" value={sv.over2h} warn={sv.over2h > 0} foot="без регистрации" />
                        <Mini label="Грузы на складе" value={sv.storedConsignments} foot={`${fmtNum(sv.storedWeightKg / 1000, 1)} т`} />
                        <Mini label="Готовы / проблемы" value={sv.readyToIssue} warn={sv.discrepancies > 0} foot={`проблем ${sv.discrepancies} · ждут инспектора ${sv.awaitingInspector}`} />
                      </div>
                    ) : m === 'PLACES' && b ? (
                      <div className="grid grid-4" style={{ gap: 10 }}>
                        <Mini label="Используется" value={b.in_use} foot="брони в работе" />
                        <Mini label="Подтверждено" value={b.confirmed} foot="действующие" />
                        <Mini label="Ждут решения" value={b.pending} warn={b.pending > 0} foot="запросы и резервы" />
                        <Mini label="Не освобождено" value={b.overdue_release} warn={b.overdue_release > 0} foot="просрочка выезда" />
                      </div>
                    ) : (
                      <div className="small muted">{m === 'SVH' ? <>Здесь появятся: {MOD_KPI[m].join(', ')}. До подключения модуля показатели не выводятся — чтобы не показывать «0» там, где данных ещё нет.</> : 'Нет доступа к показателям модуля для вашей роли.'}</div>
                    )}
                  </div>
                );
              })}
            </section>
            <section className="card">
              <div className="card-head"><div><div className="card-title">Готовность к работе</div><div className="card-sub">{q.data.checklist.filter((c: any) => c.done).length} из {q.data.checklist.length}</div></div></div>
              <ul className="stack" style={{ listStyle: 'none', margin: 0, padding: 8 }}>
                {q.data.checklist.map((c: any) => (
                  <li key={c.key}>
                    {(() => {
                      const inner = <>{c.done ? <CheckCircle2 style={{ color: 'var(--ok-fg)' }} aria-label="Готово" /> : <CircleDashed aria-label="Не готово" />}
                        <span className={cx('flex-1', c.done && 'muted')}>{c.label}</span>{!c.done && can('tenant.manage') && <ArrowRight />}</>;
                      // Ссылки в настройки — только тем, кто может их менять.
                      return can('tenant.manage')
                        ? <Link to={`${base}${c.link}`} className="pop-item" style={{ padding: '12px' }}>{inner}</Link>
                        : <div className="pop-item" style={{ padding: '12px', cursor: 'default' }}>{inner}</div>;
                    })()}
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </>
      )}
    </div>
  );
}

function Mini({ label, value, foot, warn }: { label: string; value: number; foot?: string; warn?: boolean }) {
  return (
    <div className="stack gap-4" style={{ padding: 12, borderRadius: 14, background: warn ? 'var(--warn-bg)' : 'var(--ui-subtle)', border: `1px solid ${warn ? 'var(--warn-bd)' : 'var(--ui-border)'}` }}>
      <span className="xs" style={{ color: warn ? 'var(--warn-fg)' : 'var(--ui-muted)' }}>{warn && '⚠ '}{label}</span>
      <span className="num" style={{ fontSize: 24, fontWeight: 600 }}>{fmtNum(value)}</span>
      {foot && <span className="xs fog">{foot}</span>}
    </div>
  );
}

export function NotificationsPage() {
  const { tenantId, base, refetch } = useWs();
  const q = useQuery({ queryKey: ['notifications', tenantId], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/notifications`) });
  const readAll = useMutation({
    mutationFn: () => api(`/t/${tenantId}/notifications/read`, { body: {} }),
    onSuccess: () => { q.refetch(); refetch(); },
  });
  const unread = q.data?.items.filter((n) => !n.read_at).length ?? 0;
  return (
    <div className="page page-narrow">
      <PageHeader title={t('nav.notifications')} sub="Внутренний inbox: события, которые требуют внимания. Уведомление не подтверждает выполнение операции."
        actions={unread > 0 && <Button icon={<Check />} loading={readAll.isPending} onClick={() => readAll.mutate()}>Отметить все прочитанными</Button>} />
      <div className="card">
        {q.isPending ? <Skeleton h={200} r={20} /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data.items.length === 0 ? (
          <EmptyState icon={<Bell size={22} />} title="Уведомлений нет" text="Здесь появятся принятые приглашения, а с подключением модулей — прибытия, сроки, расхождения и готовые отчёты." />
        ) : q.data.items.map((n) => (
          <Link key={n.id} to={n.link ? `${base}${n.link}` : '#'} className="pop-item" style={{ borderRadius: 0, padding: '16px 20px', borderBottom: '1px solid var(--ui-border)' }}>
            <span style={{ width: 8, height: 8, borderRadius: 4, background: n.read_at ? 'transparent' : 'var(--ui-accent)', flex: 'none' }} aria-label={n.read_at ? undefined : 'Не прочитано'} />
            <span className="flex-1 stack gap-4"><span style={{ fontWeight: n.read_at ? 400 : 600 }}>{n.title}</span>{n.body && <span className="small muted">{n.body}</span>}</span>
            <span className="xs fog">{fmtDateTime(n.created_at)}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}

const MODULE_INFO: Record<string, { title: string; icon: any; stage: string; items: string[] }> = {
  svh: { title: 'СВХ', icon: Warehouse, stage: 'C', items: ['Прибытия и размещение в зоне таможенного хранения', 'Партии, декларации, номер краткой (ручная отметка Кеден)', 'Подтверждения инспектора на выгрузку и выпуск — отдельными записями', 'Хранение, остатки, проверка ДТ, чек-лист выдачи'] },
  rail: { title: 'Ж/д тупик', icon: TrainFront, stage: 'B', items: ['Реестр вагонов и визитов (повторный приезд — новый визит)', 'Заявки подачи/уборки и трёхсторонние соглашения', 'Ежедневная перепись по путям и сверка с предложениями событий', 'Стоянка, взвешивания, акты'] },
  places: { title: 'Места и брони', icon: LayoutGrid, stage: 'B', items: ['Календарь броней день/неделя', 'Проверка пересечений и ёмкости на сервере', 'План и факт размещения отдельно'] },
  finance: { title: 'Финансы', icon: Wallet, stage: 'D', items: ['Договоры и версии тарифов', 'Журнал услуг и начисления без float', 'Сверки 15-го и в конце месяца, счета и оплаты'] },
  reports: { title: 'Отчёты', icon: ChartColumn, stage: 'E', items: ['Утренний за вчера и вечерний за сегодня', 'Вагонное положение, журнал СВХ, должники', 'Экспорт XLSX/PDF по правам, история версий'] },
};

/** Нейтральное состояние неподключённого модуля — только для администраторов (ТЗ §1). */
export function ModuleStubPage() {
  const { module } = useParams();
  const info = MODULE_INFO[module ?? ''];
  if (!info) return <div className="page"><EmptyState title="Раздел не найден" /></div>;
  const Icon = info.icon;
  return (
    <div className="page page-narrow">
      <PageHeader title={info.title} />
      <div className="card card-pad stack gap-16">
        <div className="row gap-12"><div className="empty-icon"><Icon size={22} /></div><div><div className="card-title">Модуль ещё не подключён</div><div className="card-sub">Этап {info.stage}. Раздел видят только администраторы; сотрудникам он не показывается.</div></div></div>
        <div className="small muted">Что войдёт в модуль:</div>
        <ul className="stack gap-8" style={{ margin: 0, paddingLeft: 18 }}>{info.items.map((i) => <li key={i}>{i}</li>)}</ul>
        <Alert tone="info">Справочники, которые вы заполняете сейчас (объекты, ресурсы, клиенты, команда), модуль подхватит без повторного ввода.</Alert>
      </div>
    </div>
  );
}

export function ProfilePage() {
  const me = useMe();
  const toast = useToast();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const pw = useMutation({
    mutationFn: () => api('/auth/change-password', { body: { current: cur, next } }),
    onSuccess: () => { setCur(''); setNext(''); toast('Пароль изменён. Другие сессии завершены.'); },
  });
  const others = useMutation({ mutationFn: () => api('/auth/sessions/revoke-others', { body: {} }), onSuccess: () => toast('Остальные сессии завершены') });
  const u = me.data?.user;
  if (!u) return <PageSkeleton />;
  return (
    <div className="page page-narrow">
      <PageHeader title={t('nav.profile')} />
      <div className="card card-pad">
        <dl className="kv">
          <dt>Имя</dt><dd>{u.name}</dd>
          <dt>Email</dt><dd>{u.email}</dd>
          <dt>Двухфакторная защита</dt><dd>{u.mfaEnabled ? <OkChip>Включена</OkChip> : <Chip>Не включена</Chip>}</dd>
          <dt>Язык</dt><dd>Русский <span className="xs fog">— казахский появится после полного перевода интерфейса</span></dd>
        </dl>
      </div>
      <form className="card" onSubmit={(e) => { e.preventDefault(); pw.mutate(); }}>
        <div className="card-head"><div><div className="card-title">Смена пароля</div><div className="card-sub">После смены остальные сессии будут завершены</div></div></div>
        <div className="card-pad stack gap-16">
          {!!pw.error && <Alert tone="err">{(pw.error as ApiError).message}</Alert>}
          <div className="grid grid-2">
            <Input label="Текущий пароль" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} />
            <Input label="Новый пароль" type="password" autoComplete="new-password" hint="Не короче 10 символов" value={next} onChange={(e) => setNext(e.target.value)} />
          </div>
          <div className="row gap-8"><Button variant="primary" icon={<KeyRound />} loading={pw.isPending} disabled={!cur || next.length < 10}>Сменить пароль</Button></div>
        </div>
      </form>
      <div className="card card-pad row between gap-16 wrap">
        <div><div className="card-title">Сессии</div><div className="card-sub">Выйти на всех устройствах, кроме этого</div></div>
        <div className="row gap-8"><Button icon={<ShieldCheck />} loading={others.isPending} onClick={() => others.mutate()}>Завершить другие</Button><Button variant="ghost" icon={<LogOut />} onClick={logout}>Выйти</Button></div>
      </div>
    </div>
  );
}

export function useInvalidate() {
  const { tenantId } = useWs();
  return (...keys: string[]) => keys.forEach((k) => queryClient.invalidateQueries({ queryKey: [k, tenantId] }));
}
export { useNavigate };

/**
 * Владелец сам вносит факты: одной кнопкой берёт себе роли диспетчера тупика и оператора СВХ (решение владельца 19.12.2026).
 * Показывается владельцу, у которого есть модуль, но нет прав вносить данные.
 */
function SelfWorkCard() {
  const { tenantId, ctx, can, base } = useWs();
  const toast = useToast();
  const rail = ctx.modules.includes('RAIL') && !can('rail.reconcile');
  const svh = ctx.modules.includes('SVH') && !can('svh.receive');
  const m = useMutation({
    mutationFn: () => api<{ added: string[] }>(`/t/${tenantId}/me/work-roles`, { body: { roles: [...(rail ? ['rail_dispatcher'] : []), ...(svh ? ['svh_operator'] : [])] } }),
    onSuccess: () => { queryClient.invalidateQueries(); toast('Готово: теперь вы можете вносить вагоны и машины сами'); },
  });
  if (!ctx.isOwner || (!rail && !svh)) return null;
  return (
    <div className="card card-pad row gap-16 wrap" style={{ alignItems: 'center' }}>
      <div className="empty-icon" style={{ width: 44, height: 44, borderRadius: 14 }}><KeyRound size={20} /></div>
      <div className="flex-1 stack gap-4" style={{ minWidth: 240 }}>
        <div className="card-title">Хотите сами вносить данные?</div>
        <div className="small muted">Сейчас у вас права руководителя: вы видите сводку, но не можете добавить {[rail && 'вагон (подали, убрали, перепись путей)', svh && 'машину или груз на СВХ'].filter(Boolean).join(' и ')}. Добавьте себе права {[rail && 'диспетчера тупика', svh && 'оператора СВХ'].filter(Boolean).join(' и ')} — в этой же учётке. Снять их можно в «Настройки → Команда».</div>
        {m.isError && <span className="small" style={{ color: 'var(--err-fg)' }}>{(m.error as ApiError).message}</span>}
      </div>
      <div className="row gap-8">
        <Link to={`${base}/settings/team`} className="btn btn-ghost btn-sm">Команда</Link>
        <Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>Добавить себе права</Button>
      </div>
    </div>
  );
}
