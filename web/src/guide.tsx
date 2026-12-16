/**
 * Онбординг и упрощение навигации:
 *  - «Мои задачи на сегодня» и «Первые шаги» (данные — /api/t/:id/guide, отмечаются по фактам);
 *  - кнопка «+ Новое» и действия в поиске (QUICK_ACTIONS — один список для обоих);
 *  - тур по кабинету (подсветка элементов с data-tour) — свой для роли;
 *  - «Пройти вместе»: панель-подсказчик, шаги закрываются фактами (/guide/walkthrough/:key);
 *  - учебный объект и нижняя панель на телефоне.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ArrowRight, Bell, Check, CheckCircle2, ChevronDown, CircleDashed, ClipboardCheck, GraduationCap, LayoutDashboard, ListChecks, Menu, Plus,
  Sparkles, TrainFront, Truck, UserPlus, Scale, CalendarPlus, Briefcase, FileSpreadsheet, X, Compass, Inbox, Wallet, Siren,
} from 'lucide-react';
import { api, ApiError, queryClient } from './api';
import { useWs } from './shell';
import { Alert, Button, Chip, cx, useToast } from './ui';

// ═══════════ Быстрые действия ═══════════
export interface QuickAction { key: string; label: string; hint: string; to: string; icon: ReactNode; words: string }
export function useQuickActions(): QuickAction[] {
  const { ctx, can } = useWs();
  const mod = (m: string) => ctx.modules.includes(m);
  return [
    mod('SVH') && can('svh.receive') && { key: 'arrival', label: 'Прибытие машины', hint: 'Регистрация транспорта и партий', to: '/svh/arrivals/new', icon: <Truck />, words: 'прибытие машина фура транспорт приём въезд свх' },
    mod('RAIL') && can('rail.reconcile') && { key: 'census', label: 'Перепись путей', hint: 'Номера вагонов по путям', to: '/rail/reconciliation?new=1', icon: <ClipboardCheck />, words: 'перепись пути вагоны утро обход' },
    mod('RAIL') && can('rail.reconcile', 'rail.confirm_event') && { key: 'rail-request', label: 'Заявка на подачу или уборку', hint: 'От станции, клиента или охраны', to: '/rail/requests?new=1', icon: <TrainFront />, words: 'заявка подача уборка вагон станция' },
    mod('RAIL') && can('rail.confirm_event', 'rail.reconcile') && { key: 'visit', label: 'Вагон прибыл', hint: 'Регистрация визита вагона', to: '/rail/wagons?new=1', icon: <TrainFront />, words: 'вагон визит прибыл подан' },
    mod('RAIL') && can('rail.confirm_event', 'rail.reconcile') && { key: 'weighing', label: 'Взвешивание', hint: 'Из карточки вагона', to: '/rail/wagons', icon: <Scale />, words: 'весы взвешивание вес тара' },
    (mod('PLACES') || mod('RAIL')) && can('booking.create') && { key: 'booking', label: 'Бронь места', hint: 'Проверка пересечений и ёмкости', to: '/bookings?new=1', icon: <CalendarPlus />, words: 'бронь место площадка резерв' },
    can('client.manage') && { key: 'client', label: 'Новый клиент', hint: 'Карточка контрагента', to: '/clients?new=1', icon: <Briefcase />, words: 'клиент контрагент компания' },
    can('client.manage', 'booking.create', 'rail.reconcile', 'payment.confirm') && { key: 'client-requests', label: 'Заявки клиентов', hint: 'Из кабинета клиента', to: '/client-requests', icon: <Inbox />, words: 'заявки клиентов кабинет портал' },
    can('charge.approve', 'invoice.record') && { key: 'reconciliation', label: 'Сверка с клиентом', hint: 'Утверждённые начисления за период', to: '/finance?tab=reconciliations', icon: <Wallet />, words: 'сверка акт клиент деньги' },
    can('payment.confirm') && { key: 'payment', label: 'Оплата поступила', hint: 'Внести и подтвердить платёж', to: '/finance?tab=payments', icon: <Wallet />, words: 'оплата платёж деньги поступление' },
    can('member.invite') && { key: 'invite', label: 'Пригласить сотрудника', hint: 'Роль и объекты', to: '/settings/team?invite=1', icon: <UserPlus />, words: 'пригласить сотрудник команда доступ' },
    can('rail.observe', 'svh.read', 'finance.read') && { key: 'problems', label: 'Очередь проблем', hint: 'Что требует решения', to: '/problems', icon: <Siren />, words: 'проблемы очередь срочно' },
    can('client.manage', 'tenant.manage') && { key: 'import', label: 'Загрузить из Excel', hint: 'Клиенты, вагоны, остатки — скоро', to: '/clients', icon: <FileSpreadsheet />, words: 'excel импорт загрузить таблица база' },
  ].filter(Boolean) as QuickAction[];
}

export function QuickNewButton({ compact }: { compact?: boolean }) {
  const { base } = useWs();
  const actions = useQuickActions().filter((a) => !['problems', 'client-requests'].includes(a.key));
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  if (!actions.length) return null;
  return (
    <div style={{ position: 'relative' }} data-tour="new">
      <Button variant="primary" size={compact ? 'sm' : 'md'} icon={<Plus />} onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu" className={compact ? 'btn-icon-sm' : undefined}>
        {!compact && <>Новое<ChevronDown size={15} /></>}
      </Button>
      {open && (
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 39 }} onClick={() => setOpen(false)} />
          <div className="pop" role="menu" style={{ right: 0, top: 46, width: 300 }}>
            {actions.map((a) => (
              <button key={a.key} className="pop-item" role="menuitem" onClick={() => { setOpen(false); nav(`${base}${a.to}`); }}>
                {a.icon}<span className="flex-1 stack" style={{ alignItems: 'flex-start' }}><span>{a.label}</span><span className="xs fog">{a.hint}</span></span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ═══════════ Данные подсказок ═══════════
export interface GuideData {
  today: string; tasks: any[]; firstSteps: any[]; firstStepsHidden: boolean; tourDone: boolean; walkthroughsDone: string[]; isTraining: boolean;
}
export function useGuide() {
  const { tenantId, ctx } = useWs();
  return useQuery({ queryKey: ['guide', tenantId], queryFn: () => api<GuideData>(`/t/${tenantId}/guide`), enabled: !ctx.support, staleTime: 20_000 });
}
const refreshGuide = (tenantId: string) => queryClient.invalidateQueries({ queryKey: ['guide', tenantId] });

const AREA_LABEL: Record<string, string> = { RAIL: 'Тупик', SVH: 'СВХ', PLACES: 'Места', FINANCE: 'Финансы', CLIENTS: 'Клиенты', CONTROL: 'Контроль' };

/** «Мои задачи на сегодня»: рутина по регламенту для роли; задача закрывается сама, когда сделан факт. */
export function TodayTasks() {
  const { tenantId, base } = useWs();
  const g = useGuide();
  const [showDone, setShowDone] = useState(false);
  const mark = useMutation({ mutationFn: (v: { key: string; done: boolean }) => api(`/t/${tenantId}/guide/mark`, { body: v }), onSuccess: () => refreshGuide(tenantId) });
  if (!g.data || !g.data.tasks.length) return null;
  const tasks = g.data.tasks;
  const done = tasks.filter((t) => t.done);
  const open = [...tasks.filter((t) => !t.done)].sort((a, b) => Number(!!b.urgent) - Number(!!a.urgent));
  return (
    <section className="card" data-tour="today" aria-label="Мои задачи на сегодня">
      <div className="card-head">
        <div><div className="card-title">Мои задачи на сегодня</div><div className="card-sub">Рутина по регламенту для вашей роли. Задача отмечается сама, когда действие сделано в системе.</div></div>
        <div className="today-progress" aria-label={`Сделано ${done.length} из ${tasks.length}`}><span className="num">{done.length}/{tasks.length}</span><div className="today-bar"><i style={{ width: `${(done.length / tasks.length) * 100}%` }} /></div></div>
      </div>
      {open.length === 0 ? (
        <div className="today-done"><CheckCircle2 /> Всё сделано на сегодня. Новые задачи появятся, когда придут машины, вагоны или заявки.</div>
      ) : (
        <ul className="today-list">
          {open.map((t) => (
            <li key={t.key} className={cx('today-item', t.urgent && 'urgent')}>
              <span className="today-check" aria-hidden>{t.manual ? null : <CircleDashed />}</span>
              {t.manual && <input type="checkbox" className="today-box" checked={false} onChange={() => mark.mutate({ key: t.key, done: true })} aria-label={`Отметить «${t.title}» выполненной`} />}
              <div className="flex-1 stack gap-4" style={{ minWidth: 0 }}>
                <span className="row gap-8 wrap"><strong>{t.title}</strong>{t.count != null && t.count > 0 && <Chip tone={t.urgent ? 'err' : 'warn'}>{t.count}</Chip>}<span className="tag">{AREA_LABEL[t.area]}</span></span>
                <span className="xs fog">{t.why}</span>
              </div>
              <Link to={`${base}${t.link}`} className={cx('btn btn-sm', t.urgent ? 'btn-primary' : 'btn-secondary')}>{t.cta}<ArrowRight /></Link>
            </li>
          ))}
        </ul>
      )}
      {done.length > 0 && (
        <div style={{ padding: '0 20px 16px' }}>
          <button className="link small" onClick={() => setShowDone(!showDone)}>{showDone ? 'Скрыть выполненные' : `Выполнено: ${done.length}`}</button>
          {showDone && <ul className="today-list" style={{ marginTop: 8 }}>{done.map((t) => (
            <li key={t.key} className="today-item done">
              <CheckCircle2 className="ok-ic" aria-hidden />
              <span className="flex-1 muted">{t.title}</span>
              {t.manual && <button className="link xs" onClick={() => mark.mutate({ key: t.key, done: false })}>Снять отметку</button>}
            </li>
          ))}</ul>}
        </div>
      )}
    </section>
  );
}

/** «Первые шаги»: короткий чек-лист для новичка; исчезает, когда всё сделано или скрыт. */
export function FirstSteps() {
  const { tenantId, base } = useWs();
  const g = useGuide();
  const nav = useNavigate();
  const hide = useMutation({ mutationFn: () => api(`/t/${tenantId}/guide/hide-first-steps`, { body: {} }), onSuccess: () => refreshGuide(tenantId) });
  const { start } = useWalkthrough();
  if (!g.data || g.data.firstStepsHidden || !g.data.firstSteps.length) return null;
  const steps = g.data.firstSteps;
  const done = steps.filter((s) => s.done).length;
  const next = steps.find((s) => !s.done);
  return (
    <section className="card first-steps" data-tour="first-steps" aria-label="Первые шаги">
      <div className="card-head">
        <div className="row gap-12"><span className="fs-badge"><Sparkles size={18} /></span><div><div className="card-title">Первые шаги</div><div className="card-sub">{done} из {steps.length} · отмечается само, когда сделаете</div></div></div>
        <Button size="sm" variant="ghost" onClick={() => hide.mutate()}>Скрыть</Button>
      </div>
      <ol className="fs-list">
        {steps.map((s, i) => (
          <li key={s.key} className={cx('fs-item', s.done && 'done', s === next && 'next')}>
            <span className="fs-num">{s.done ? <Check size={14} /> : i + 1}</span>
            <div className="flex-1 stack gap-4" style={{ minWidth: 0 }}><strong className="small">{s.title}</strong>{!s.done && <span className="xs fog">{s.why}</span>}</div>
            {!s.done && (s.key === 'tour'
              ? <Button size="sm" variant={s === next ? 'primary' : 'secondary'} icon={<Compass />} onClick={() => startTour()}>{s.cta}</Button>
              : s.walkthrough
                ? <Button size="sm" variant={s === next ? 'primary' : 'secondary'} icon={<GraduationCap />} onClick={() => { start(s.walkthrough); }}>{s.cta}</Button>
                : <Button size="sm" variant={s === next ? 'primary' : 'secondary'} onClick={() => nav(`${base}${s.link}`)}>{s.cta}<ArrowRight /></Button>)}
          </li>
        ))}
      </ol>
    </section>
  );
}

// ═══════════ Тур по кабинету ═══════════
interface TourStep { target?: string; title: string; text: string }
const TOUR_EVENT = 'alber:tour';
export const startTour = () => window.dispatchEvent(new Event(TOUR_EVENT));

function useTourSteps(): TourStep[] {
  const { ctx, can } = useWs();
  const mod = (m: string) => ctx.modules.includes(m);
  const role = can('svh.receive') ? 'svh' : can('rail.reconcile') ? 'rail' : can('charge.approve', 'payment.confirm') ? 'fin' : can('client.manage') ? 'clients' : can('tenant.manage') ? 'owner' : 'manager';
  const roleStep: Record<string, TourStep> = {
    svh: { target: 'nav-svh', title: 'СВХ — ваш основной раздел', text: 'Прибытия, партии, решения инспектора и выдача. Кнопки недоступны, пока не выполнено условие, — рядом написано, чего не хватает.' },
    rail: { target: 'nav-rail', title: 'Тупик — ваш основной раздел', text: 'Схема путей, вагоны, заявки и перепись. Каждое утро — перепись: система сама сравнит её с прошлым положением.' },
    fin: { target: 'nav-finance', title: 'Финансы', text: 'Начисления из операций, сверки с клиентами, счета и оплаты. Выдача груза зависит от подтверждённой оплаты.' },
    clients: { target: 'nav-clients', title: 'Клиенты', text: 'Карточки, документы и личный кабинет клиента — там он сам видит грузы и подаёт заявки.' },
    owner: { target: 'nav-settings', title: 'Настройки предприятия', text: 'Объекты, пути, зоны, места и команда. Рабочие роли себе можно добавить в «Команде».' },
    manager: { target: 'nav-reports', title: 'Отчёты', text: 'Утренний и вечерний отчёты формируются сами. Любую цифру можно открыть до записей.' },
  };
  return [
    { title: 'Добро пожаловать в ALBER', text: `Кабинет «${ctx.tenant.name}». Покажу главное за минуту — дальше разберётесь сами. Тур можно пройти снова в меню профиля.` },
    { target: 'today', title: 'Мои задачи на сегодня', text: 'Рутина по регламенту для вашей роли. Кнопка справа открывает нужный экран. Задача отмечается сама, когда вы сделали действие.' },
    { target: 'new', title: 'Кнопка «Новое»', text: 'Все частые действия в одном месте: прибытие машины, перепись, заявка, бронь — по вашим правам.' },
    roleStep[role],
    { target: 'search', title: 'Поиск и команды', text: 'Ищет клиентов, объекты и пути, а ещё действия: наберите «перепись» или «прибытие». Быстрый вызов — ⌘K / Ctrl+K.' },
    { target: 'bell', title: 'Уведомления', text: 'Заявки клиентов, готовые отчёты, критичные проблемы и назначенные вам задачи.' },
    ...(mod('RAIL') || mod('SVH') ? [{ target: 'site', title: 'Объект', text: 'Если объектов несколько — выберите, какой смотреть. «Все объекты» — общая картина.' }] : []),
    { target: 'first-steps', title: 'Первые шаги и обучение', text: '«Пройти вместе» ведёт по первой операции шаг за шагом. Потренироваться без риска можно в учебном объекте — в меню профиля.' },
  ].filter(Boolean) as TourStep[];
}

export function Tour() {
  const { tenantId, ctx } = useWs();
  const g = useGuide();
  const steps = useTourSteps();
  const [i, setI] = useState<number | null>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const loc = useLocation();
  const done = useMutation({ mutationFn: () => api(`/t/${tenantId}/guide/tour-done`, { body: {} }), onSuccess: () => refreshGuide(tenantId) });
  useEffect(() => {
    const h = () => setI(0);
    window.addEventListener(TOUR_EVENT, h);
    return () => window.removeEventListener(TOUR_EVENT, h);
  }, []);
  // Первый вход — тур запускается сам (только на сводке и не в режиме поддержки)
  useEffect(() => {
    if (g.data && !g.data.tourDone && !ctx.support && loc.pathname.endsWith('/dashboard') && !sessionStorage.getItem(`tour-skip:${tenantId}`)) setTimeout(() => setI((x) => x ?? 0), 700);
  }, [g.data?.tourDone, loc.pathname]); // eslint-disable-line
  const visibleSteps = useMemo(() => steps.filter((s) => !s.target || isVisible(s.target)), [steps, i]); // eslint-disable-line
  const step = i == null ? null : visibleSteps[Math.min(i, visibleSteps.length - 1)];
  const measure = useCallback(() => {
    if (!step?.target) { setRect(null); return; }
    const el = document.querySelector(`[data-tour="${step.target}"]`) as HTMLElement | null;
    if (!el) { setRect(null); return; }
    el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    setRect(el.getBoundingClientRect());
  }, [step?.target]);
  useLayoutEffect(() => { measure(); }, [measure]);
  useEffect(() => {
    if (i == null) return;
    const h = () => measure();
    window.addEventListener('resize', h); window.addEventListener('scroll', h, true);
    const t = setTimeout(measure, 350);
    return () => { window.removeEventListener('resize', h); window.removeEventListener('scroll', h, true); clearTimeout(t); };
  }, [i, measure]);
  useEffect(() => {
    if (i == null) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') finish(); if (e.key === 'ArrowRight') next(); if (e.key === 'ArrowLeft') setI((x) => Math.max(0, (x ?? 0) - 1)); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }); // eslint-disable-line
  if (i == null || !step) return null;
  const last = i >= visibleSteps.length - 1;
  function finish() { setI(null); sessionStorage.setItem(`tour-skip:${tenantId}`, '1'); done.mutate(); }
  function next() { if (last) finish(); else setI((x) => (x ?? 0) + 1); }
  const pad = 8;
  const pos = rect ? placePopover(rect) : null;
  return (
    <div className="tour" role="dialog" aria-modal="true" aria-label={`Знакомство с кабинетом, шаг ${i + 1} из ${visibleSteps.length}`}>
      {rect ? <div className="tour-hole" style={{ top: rect.top - pad, left: rect.left - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 }} /> : <div className="tour-dim" />}
      <div className={cx('tour-pop', !rect && 'center')} style={pos ?? undefined}>
        <div className="row between"><span className="xs fog">Шаг {i + 1} из {visibleSteps.length}</span><button className="btn btn-ghost btn-icon btn-sm" onClick={finish} aria-label="Закрыть тур"><X size={16} /></button></div>
        <strong className="tour-title">{step.title}</strong>
        <p className="small muted" style={{ margin: 0 }}>{step.text}</p>
        <div className="tour-dots" aria-hidden>{visibleSteps.map((_, k) => <i key={k} className={cx(k === i && 'on')} />)}</div>
        <div className="row between">
          <button className="link small" onClick={finish}>Пропустить</button>
          <div className="row gap-8">
            {i > 0 && <Button size="sm" onClick={() => setI(i - 1)}>Назад</Button>}
            <Button size="sm" variant="primary" onClick={next} autoFocus>{last ? 'Понятно' : 'Дальше'}</Button>
          </div>
        </div>
      </div>
    </div>
  );
}
function isVisible(target: string) {
  const el = document.querySelector(`[data-tour="${target}"]`) as HTMLElement | null;
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}
function placePopover(r: DOMRect): React.CSSProperties {
  const W = 340, H = 220, vw = window.innerWidth, vh = window.innerHeight;
  if (vw < 640) return { left: 12, right: 12, bottom: 16 };
  let top = r.bottom + 14, left = r.left;
  if (top + H > vh) top = Math.max(12, r.top - H - 14);
  if (r.right + W + 20 < vw && r.height > vh * 0.4) { top = Math.min(r.top, vh - H - 12); left = r.right + 16; }
  left = Math.min(Math.max(12, left), vw - W - 12);
  return { top, left, width: W };
}

// ═══════════ «Пройти вместе» ═══════════
interface WStep { key: string; title: string; text: string; to?: string; target?: string }
interface WFlow { title: string; steps: WStep[]; doneText: string; refLink?: (ref: string) => string }
const FLOWS: Record<string, WFlow> = {
  svh_arrival: {
    title: 'Приём машины на СВХ',
    doneText: 'Машина принята и зарегистрирована. Дальше — партии: документы, Кеден, решение инспектора, выгрузка, выдача.',
    refLink: (id) => `/svh/arrivals/${id}`,
    steps: [
      { key: 'open', title: 'Откройте форму прибытия', text: 'Кнопка «Новое» → «Прибытие машины». Или нажмите «Перейти».', to: '/svh/arrivals/new' },
      { key: 'created', title: 'Заполните машину и партии', text: 'Номер машины, пломба (или причина, что её нет), для каждого получателя — своя партия. Транзит дальше отметьте отдельно. Сохраните.', target: 'arrival-form' },
      { key: 'zone', title: 'Подтвердите въезд в зону', text: 'В карточке прибытия — «Въехал в зону». С этого момента идёт 2-часовой таймер регистрации.', target: 'arrival-actions' },
      { key: 'registered', title: 'Подтвердите регистрацию', text: 'Когда прибытие зарегистрировано у таможни — «Регистрация подтверждена». Таймер остановится.', target: 'arrival-actions' },
    ],
  },
  rail_census: {
    title: 'Утренняя перепись путей',
    doneText: 'Перепись применена: положение вагонов подтверждено, сутки простоя считаются от фактов.',
    refLink: (id) => `/rail/reconciliation/${id}`,
    steps: [
      { key: 'open', title: 'Откройте перепись', text: 'Раздел «Тупик» → «Перепись» → «Новая перепись» на сегодня.', to: '/rail/reconciliation?new=1' },
      { key: 'created', title: 'Создайте перепись на сегодня', text: 'Выберите объект и смену. Система подставит последнее подтверждённое положение.', target: 'census-form' },
      { key: 'checked', title: 'Отметьте пути', text: 'По каждому пути — номера вагонов, которые стоят. Пустой путь тоже отметьте проверенным.', target: 'census-tracks' },
      { key: 'applied', title: 'Проверьте и примените', text: 'Система покажет: подан, убран, переставлен, расхождение. Проверьте и нажмите «Применить».', target: 'census-apply' },
    ],
  },
  fin_reconciliation: {
    title: 'Сверка с клиентом',
    doneText: 'Сверка отправлена. Клиент ответит в своём кабинете или вы внесёте его ответ; после согласования — счёт.',
    steps: [
      { key: 'open', title: 'Откройте сверки', text: 'Финансы → «Сверки». Перед этим убедитесь, что начисления за период утверждены.', to: '/finance?tab=reconciliations' },
      { key: 'created', title: 'Создайте сверку', text: 'Клиент, юрлицо и период. В неё попадут только утверждённые начисления.', target: 'rec-new' },
      { key: 'sent', title: 'Отправьте клиенту', text: 'Откройте сверку, проверьте строки и нажмите «Отправить клиенту».' },
    ],
  },
  client_portal: {
    title: 'Личный кабинет клиента',
    doneText: 'Приглашение отправлено. Клиент увидит свои грузы, вагоны, счета и сможет подавать заявки.',
    refLink: (id) => `/clients/${id}`,
    steps: [
      { key: 'open', title: 'Откройте клиента', text: 'Справочники → «Клиенты» → карточка нужной компании.', to: '/clients' },
      { key: 'invited', title: 'Пригласите руководителя клиента', text: 'Вкладка «Кабинет клиента» → «Пригласить»: почта и разделы. Он сам добавит логистов и бухгалтера.' },
    ],
  },
};
const WKEY = 'alber:walkthrough';
interface WState { key: string; since: string; tenantId: string }
const WEVENT = 'alber:walkthrough-change';

export function useWalkthrough() {
  const { tenantId, base } = useWs();
  const nav = useNavigate();
  const start = (key: string) => {
    const s: WState = { key, since: new Date(Date.now() - 5_000).toISOString(), tenantId };
    localStorage.setItem(WKEY, JSON.stringify(s));
    window.dispatchEvent(new Event(WEVENT));
    const first = FLOWS[key]?.steps[0];
    if (first?.to) nav(`${base}${first.to}`);
  };
  return { start };
}
function readW(): WState | null { try { return JSON.parse(localStorage.getItem(WKEY) ?? 'null'); } catch { return null; } }

export function WalkthroughPanel() {
  const { tenantId, base } = useWs();
  const nav = useNavigate();
  const toast = useToast();
  const [w, setW] = useState<WState | null>(readW);
  const [min, setMin] = useState(false);
  useEffect(() => {
    const h = () => setW(readW());
    window.addEventListener(WEVENT, h); window.addEventListener('storage', h);
    return () => { window.removeEventListener(WEVENT, h); window.removeEventListener('storage', h); };
  }, []);
  const active = w && w.tenantId === tenantId ? w : null;
  const flow = active ? FLOWS[active.key] : null;
  const q = useQuery({
    queryKey: ['walkthrough', tenantId, active?.key, active?.since],
    queryFn: () => api<{ done: Record<string, boolean>; ref?: string | null }>(`/t/${tenantId}/guide/walkthrough/${active!.key}?since=${encodeURIComponent(active!.since)}`),
    enabled: !!flow, refetchInterval: 3000,
  });
  const done = useMutation({ mutationFn: () => api(`/t/${tenantId}/guide/walkthrough/${active!.key}/done`, { body: {} }), onSuccess: () => refreshGuide(tenantId) });
  const stop = () => { localStorage.removeItem(WKEY); setW(null); };
  const curIdx = flow ? flow.steps.findIndex((s) => !q.data?.done[s.key]) : -1;
  const finished = !!flow && !!q.data && curIdx === -1;
  useEffect(() => { if (finished) { done.mutate(); toast('Готово! Сценарий пройден'); } }, [finished]); // eslint-disable-line
  const cur = flow && curIdx >= 0 ? flow.steps[curIdx] : null;
  // Подсветка элемента текущего шага
  useEffect(() => {
    document.querySelectorAll('.wt-target').forEach((e) => e.classList.remove('wt-target'));
    if (!cur?.target || min) return;
    const t = setInterval(() => { const el = document.querySelector(`[data-tour="${cur.target}"]`); if (el) el.classList.add('wt-target'); }, 500);
    return () => { clearInterval(t); document.querySelectorAll('.wt-target').forEach((e) => e.classList.remove('wt-target')); };
  }, [cur?.target, min]);
  if (!flow) return null;
  if (min) return <button className="wt-mini" onClick={() => setMin(false)}><GraduationCap size={16} />{flow.title}: {finished ? 'готово' : `шаг ${curIdx + 1} из ${flow.steps.length}`}</button>;
  return (
    <aside className="wt" aria-label={`Пройти вместе: ${flow.title}`}>
      <div className="row between gap-8">
        <span className="row gap-8"><GraduationCap size={18} className="accent-ic" /><strong className="small">{flow.title}</strong></span>
        <span className="row gap-4"><button className="btn btn-ghost btn-icon btn-sm" onClick={() => setMin(true)} aria-label="Свернуть"><ChevronDown size={16} /></button><button className="btn btn-ghost btn-icon btn-sm" onClick={stop} aria-label="Завершить"><X size={16} /></button></span>
      </div>
      <ol className="wt-steps">
        {flow.steps.map((s, k) => {
          const ok = !!q.data?.done[s.key];
          return (
            <li key={s.key} className={cx(ok && 'ok', k === curIdx && 'cur')}>
              <span className="wt-num">{ok ? <Check size={13} /> : k + 1}</span>
              <div className="stack gap-4" style={{ minWidth: 0 }}>
                <span className="small">{s.title}</span>
                {k === curIdx && <span className="xs muted">{s.text}</span>}
                {k === curIdx && s.to && <Button size="sm" onClick={() => nav(`${base}${s.to}`)}>Перейти<ArrowRight /></Button>}
              </div>
            </li>
          );
        })}
      </ol>
      {finished && (
        <Alert tone="ok" title="Готово">{flow.doneText}
          <div className="row gap-8" style={{ marginTop: 8 }}>
            {q.data?.ref && flow.refLink && <Button size="sm" onClick={() => nav(`${base}${flow.refLink!(q.data!.ref!)}`)}>Открыть</Button>}
            <Button size="sm" variant="primary" onClick={stop}>Закончить</Button>
          </div>
        </Alert>
      )}
      {!finished && <span className="xs fog">Шаг отметится сам, когда вы сделаете действие.</span>}
    </aside>
  );
}

// ═══════════ Учебный объект ═══════════
export function TrainingButton({ variant = 'menu' }: { variant?: 'menu' | 'card' }) {
  const nav = useNavigate();
  const toast = useToast();
  const m = useMutation({
    mutationFn: () => api<{ tenantId: string; created: boolean }>('/auth/training', { body: { role: 'all' } }),
    onSuccess: async (r) => { await queryClient.invalidateQueries({ queryKey: ['me'] }); toast(r.created ? 'Учебный объект создан' : 'Открываю учебный объект'); nav(`/app/${r.tenantId}/dashboard`); },
    onError: (e) => toast((e as ApiError).message, 'err'),
  });
  if (variant === 'card') return <Button icon={<GraduationCap />} loading={m.isPending} onClick={() => m.mutate()}>Учебный объект</Button>;
  return <button className="pop-item" role="menuitem" onClick={() => m.mutate()} disabled={m.isPending}><GraduationCap />Учебный объект (тренировка)</button>;
}

export function TrainingBar() {
  const { ctx } = useWs();
  const nav = useNavigate();
  const reset = useMutation({ mutationFn: () => api('/auth/training/reset', { body: {} }), onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['me'] }); nav('/'); } });
  if (!(ctx.tenant as any).is_training) return null;
  return (
    <div className="training-bar" role="status">
      <GraduationCap size={18} />
      <strong>Учебный объект</strong>
      <span className="flex-1">данные не настоящие — пробуйте что угодно, рабочие предприятия это не затронет</span>
      <button className="link small" onClick={() => { if (window.confirm('Закрыть учебный объект? В следующий раз создастся новый с чистыми данными.')) reset.mutate(); }}>Начать заново</button>
      <Link to="/" className="btn btn-sm btn-secondary">Выйти из обучения</Link>
    </div>
  );
}

// ═══════════ Нижняя панель на телефоне ═══════════
export function BottomBar({ onMenu }: { onMenu: () => void }) {
  const { base, ctx } = useWs();
  const actions = useQuickActions().filter((a) => !['problems', 'client-requests', 'import', 'invite'].includes(a.key));
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  return (
    <>
      <nav className="bottom-bar mobile-only" aria-label="Быстрая навигация">
        <NavLink to={`${base}/dashboard`} className={({ isActive }) => cx('bb-item', isActive && 'active')}><LayoutDashboard /><span>Главная</span></NavLink>
        <NavLink to={`${base}/dashboard#today`} className="bb-item" onClick={(e) => { e.preventDefault(); nav(`${base}/dashboard`); setTimeout(() => document.querySelector('[data-tour="today"]')?.scrollIntoView({ behavior: 'smooth' }), 300); }}><ListChecks /><span>Задачи</span></NavLink>
        {actions.length > 0 && <button className="bb-item bb-plus" onClick={() => setOpen(true)} aria-label="Новое действие"><Plus /></button>}
        <NavLink to={`${base}/notifications`} className={({ isActive }) => cx('bb-item', isActive && 'active')}><span style={{ position: 'relative' }}><Bell />{ctx.unreadNotifications > 0 && <span className="dot">{ctx.unreadNotifications}</span>}</span><span>Уведомл.</span></NavLink>
        <button className="bb-item" onClick={onMenu}><Menu /><span>Меню</span></button>
      </nav>
      {open && (
        <>
          <div className="overlay" style={{ zIndex: 99 }} onClick={() => setOpen(false)} />
          <div className="bb-sheet" role="menu">
            <div className="row between"><strong>Новое</strong><button className="btn btn-ghost btn-icon btn-sm" onClick={() => setOpen(false)} aria-label="Закрыть"><X size={16} /></button></div>
            {actions.map((a) => <button key={a.key} className="pop-item" role="menuitem" onClick={() => { setOpen(false); nav(`${base}${a.to}`); }}>{a.icon}<span className="flex-1 stack" style={{ alignItems: 'flex-start' }}><span>{a.label}</span><span className="xs fog">{a.hint}</span></span></button>)}
          </div>
        </>
      )}
    </>
  );
}
