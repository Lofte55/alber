/**
 * Этап F — кабинет клиента /portal/:memberId. Отдельная раскладка и отдельный API (/api/portal/*):
 * клиент видит только свои грузы, вагоны, брони, счета и открытые ему документы; заявки — запрос, решение за предприятием.
 */
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, Navigate, Outlet, useNavigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  Bell, Boxes, ChevronDown, ChevronRight, ClipboardList, Download, FileText, Home, LayoutGrid, LogOut, Plus, Repeat, TrainFront, Users, Wallet,
  AlertTriangle, CheckCircle2, Clock, Paperclip, Inbox, UserPlus,
} from 'lucide-react';
import { api, ApiError, queryClient } from '../api';
import { useMe, logout, refreshMe, nextRoute, type Me } from '../auth';
import { AuthLayout, Brand, PasswordInput } from './public';
import {
  Alert, Button, Checkbox, Chip, ConfirmDialog, Drawer, EmptyState, ErrorState, Input, PageHeader, PageSkeleton, Select, TableSkeleton, Textarea, cx, initials, useToast,
} from '../ui';
import { fmtDate, fmtDateTime, fmtNum } from '../i18n';
import { money } from './finance';

interface PortalContext { memberId: string; tenantName: string; clientName: string; perms: string[]; sites: { id: string; name: string; modules: string[] }[]; unread: number }
interface PCtx { ctx: PortalContext; can: (p: string) => boolean; base: string; url: (p: string) => string }
const Ctx = createContext<PCtx>(null as any);
const useP = () => useContext(Ctx);
const inv = (...k: string[]) => k.forEach((x) => queryClient.invalidateQueries({ queryKey: [x] }));
const usePQ = <T = any,>(key: string, path: string, extra: unknown[] = []) => {
  const { url, ctx } = useP();
  return useQuery({ queryKey: [key, ctx.memberId, ...extra], queryFn: () => api<T>(url(path)) });
};

/** /portal без id: единственный кабинет — сразу в него, несколько — выбор. */
export function PortalIndex() {
  const me = useMe();
  if (me.isPending) return <PageSkeleton />;
  const p = me.data?.portals ?? [];
  if (p.length === 1) return <Navigate to={`/portal/${p[0].id}`} replace />;
  return <Navigate to={p.length ? '/select-workspace' : '/no-access'} replace />;
}

export function PortalLayout() {
  const { memberId } = useParams();
  const q = useQuery({ queryKey: ['pctx', memberId], queryFn: () => api<PortalContext>(`/portal/${memberId}/context`), retry: false });
  if (q.isPending) return <PageSkeleton />;
  if (q.isError) {
    const e = q.error as ApiError;
    if (e.code === 'UNAUTHENTICATED') return <Navigate to={`/login?expired=1&returnTo=${encodeURIComponent(`/portal/${memberId}`)}`} replace />;
    if (e.code === 'NO_ACCESS') return <Navigate to="/no-access" replace />;
    return <div className="center-page"><ErrorState error={e} onRetry={() => q.refetch()} /></div>;
  }
  const ctx = q.data!;
  const base = `/portal/${memberId}`;
  return (
    <Ctx.Provider value={{ ctx, can: (p) => ctx.perms.includes(p), base, url: (p) => `/portal/${memberId}${p}` }}>
      <PortalShell><Outlet /></PortalShell>
    </Ctx.Provider>
  );
}

function PortalShell({ children }: { children: ReactNode }) {
  const { ctx, can, base } = useP();
  const me = useMe();
  const [menu, setMenu] = useState(false);
  const many = (me.data?.portals?.length ?? 0) + (me.data?.workspaces?.length ?? 0) > 1;
  const nav = [
    { to: '', label: 'Главная', icon: <Home />, show: true, end: true },
    { to: '/cargo', label: 'Грузы', icon: <Boxes />, show: can('portal.cargo') },
    { to: '/wagons', label: 'Вагоны', icon: <TrainFront />, show: can('portal.cargo') && ctx.sites.some((s) => s.modules.includes('RAIL')) },
    { to: '/bookings', label: 'Брони', icon: <LayoutGrid />, show: can('portal.cargo') && ctx.sites.some((s) => s.modules.includes('PLACES')) },
    { to: '/requests', label: 'Заявки', icon: <ClipboardList />, show: can('portal.requests') || can('portal.cargo') },
    { to: '/documents', label: 'Документы', icon: <FileText />, show: can('portal.documents') },
    { to: '/finance', label: 'Финансы', icon: <Wallet />, show: can('portal.finance') },
    { to: '/team', label: 'Команда', icon: <Users />, show: can('portal.team') },
  ].filter((x) => x.show);
  return (
    <div className="portal">
      <header className="portal-top">
        <Link to={base} style={{ textDecoration: 'none' }} aria-label="Главная кабинета"><Brand /></Link>
        <div className="portal-who">
          <strong className="small">{ctx.clientName}</strong>
          <span className="xs fog">Кабинет клиента · {ctx.tenantName}</span>
        </div>
        <div className="flex-1" />
        {many && <Link to="/select-workspace" className="btn btn-ghost btn-sm desktop-only"><Repeat size={15} />Сменить</Link>}
        <Link to={`${base}/notifications`} className="btn btn-ghost btn-icon" style={{ position: 'relative' }} aria-label={`Уведомления${ctx.unread ? `, непрочитанных: ${ctx.unread}` : ''}`}>
          <Bell />{ctx.unread > 0 && <span className="dot">{ctx.unread}</span>}
        </Link>
        <div style={{ position: 'relative' }}>
          <button className="row gap-8" style={{ border: 0, background: 'none', cursor: 'pointer', padding: 2 }} onClick={() => setMenu(!menu)} aria-expanded={menu} aria-haspopup="menu">
            <span className="avatar">{initials(me.data?.user?.name ?? '?')}</span><ChevronDown size={16} className="fog desktop-only" />
          </button>
          {menu && (
            <>
              <div style={{ position: 'fixed', inset: 0, zIndex: 39 }} onClick={() => setMenu(false)} />
              <div className="pop" role="menu" style={{ right: 0, top: 46 }}>
                <div style={{ padding: '10px 12px' }} className="stack gap-4"><strong>{me.data?.user?.name}</strong><span className="small muted">{me.data?.user?.email}</span></div>
                <hr className="divider" style={{ margin: '4px 0' }} />
                {many && <Link className="pop-item" role="menuitem" to="/select-workspace"><Repeat />Другой кабинет</Link>}
                <button className="pop-item" role="menuitem" onClick={logout}><LogOut />Выйти</button>
              </div>
            </>
          )}
        </div>
      </header>
      <nav className="portal-nav" aria-label="Разделы кабинета">
        {nav.map((n) => (
          <NavLink key={n.to} to={`${base}${n.to}`} end={n.end} className={({ isActive }) => cx('portal-tab', isActive && 'active')}>{n.icon}<span>{n.label}</span></NavLink>
        ))}
      </nav>
      <main className="portal-main">{children}</main>
    </div>
  );
}

const Tone = ({ tone, children }: { tone: string; children: ReactNode }) => {
  const icon = tone === 'ok' ? <CheckCircle2 aria-hidden /> : tone === 'warn' ? <AlertTriangle aria-hidden /> : tone === 'err' ? <AlertTriangle aria-hidden /> : <Clock aria-hidden />;
  return <Chip tone={tone as any} icon={icon}>{children}</Chip>;
};
const Updated = ({ at }: { at?: string | null }) => at ? <span className="xs fog">обновлено {fmtDateTime(at)}</span> : null;
function Loading({ q, children }: { q: { isPending: boolean; isError: boolean; error: unknown; refetch: () => void }; children: () => ReactNode }) {
  if (q.isPending) return <div className="card"><TableSkeleton /></div>;
  if (q.isError) return <ErrorState error={q.error} onRetry={q.refetch} />;
  return <>{children()}</>;
}

// ═══════════ PORTAL-02. Главная ═══════════
export function PortalHomePage() {
  const { ctx, can, base } = useP();
  const q = usePQ('p-home', '/home');
  return (
    <div className="page">
      <PageHeader title={<>Здравствуйте, <em>{ctx.clientName}</em></>} sub="Статусы грузов и вагонов ведёт предприятие. Подтверждение таможенного выпуска, оплаты и подачи вагона делает только оно — здесь вы видите результат и подаёте заявки." />
      <PortalWelcome />
      <Loading q={q}>{() => {
        const d = q.data;
        return (
          <>
            {d.actions.length > 0 && (
              <div className="stack gap-8">
                {d.actions.map((a: any) => (
                  <Link key={a.kind} to={`${base}${a.link}`} className="portal-action"><AlertTriangle size={18} /><span className="flex-1">{a.title}</span><ChevronRight size={18} className="fog" /></Link>
                ))}
              </div>
            )}
            <section className="grid grid-4" aria-label="Сводка">
              {d.cargo && <M to="/cargo" label="Грузы на объекте" value={d.cargo.on_site} foot={d.cargo.released ? `выпуск отмечен: ${d.cargo.released}` : d.cargo.need_docs ? `нужны документы: ${d.cargo.need_docs}` : 'партий'} />}
              {d.wagons && ctx.sites.some((s) => s.modules.includes('RAIL')) && <M to="/wagons" label="Вагоны на путях" value={d.wagons.on_site} foot={d.wagons.expected ? `ожидается: ${d.wagons.expected}` : 'вагонов'} />}
              {d.bookings != null && ctx.sites.some((s) => s.modules.includes('PLACES')) && <M to="/bookings" label="Активные брони" value={d.bookings} foot="мест и площадок" />}
              {d.finance && <M to="/finance?tab=invoices" label="К оплате" value={money(d.finance.debtMinor)} foot={d.finance.overdueCount ? `просрочено счетов: ${d.finance.overdueCount}` : `неоплаченных счетов: ${d.finance.unpaidCount}`} tone={d.finance.overdueCount ? 'err' : undefined} />}
              {d.requests && !d.finance && <M to="/requests" label="Заявки в работе" value={d.requests.open} foot="ждут решения предприятия" />}
            </section>
            <div className="grid grid-2">
              {can('portal.requests') && (
                <div className="card">
                  <div className="card-head"><div><div className="card-title">Подать заявку</div><div className="card-sub">Предприятие рассмотрит и подтвердит; статус придёт уведомлением</div></div></div>
                  <div className="row gap-8 wrap">
                    {ctx.sites.some((s) => s.modules.includes('RAIL')) && <Link className="btn btn-secondary btn-sm" to={`${base}/requests?new=RAIL_SUPPLY`}><TrainFront size={15} />Подача вагонов</Link>}
                    {ctx.sites.some((s) => s.modules.includes('PLACES')) && <Link className="btn btn-secondary btn-sm" to={`${base}/requests?new=BOOKING`}><LayoutGrid size={15} />Бронь места</Link>}
                    <Link className="btn btn-secondary btn-sm" to={`${base}/requests?new=SERVICE`}><Plus size={15} />Услуга</Link>
                  </div>
                </div>
              )}
              <div className="card">
                <div className="card-head"><div className="card-title">Последние уведомления</div><Link className="link small" to={`${base}/notifications`}>Все</Link></div>
                {d.notifications.length === 0 ? <p className="small fog">Пока нет уведомлений</p> : (
                  <ul className="stack gap-8" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                    {d.notifications.map((n: any) => (
                      <li key={n.id} className="stack gap-4"><Link to={n.link ?? base} className={cx('small', !n.read_at && 'fw-strong')} style={{ color: 'inherit' }}>{n.title}</Link><span className="xs fog">{fmtDateTime(n.created_at)}</span></li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </>
        );
      }}</Loading>
    </div>
  );
}
/** Короткое знакомство с кабинетом клиента: показывается при первом входе, можно скрыть и открыть снова. */
function PortalWelcome() {
  const { ctx, can, base } = useP();
  const key = `portal-welcome:${ctx.memberId}`;
  const [open, setOpen] = useState(() => !localStorage.getItem(key));
  if (!open) return <button className="link small" style={{ alignSelf: 'flex-start' }} onClick={() => { localStorage.removeItem(key); setOpen(true); }}>Как пользоваться кабинетом</button>;
  const items = [
    can('portal.cargo') && { icon: <Boxes size={18} />, title: 'Грузы и вагоны', text: 'Статус словами и что нужно от вас — например, какие документы донести.', to: '/cargo' },
    can('portal.requests') && { icon: <ClipboardList size={18} />, title: 'Заявки', text: 'Подача вагонов, бронь места, услуга. Предприятие подтвердит — придёт уведомление.', to: '/requests' },
    can('portal.finance') && { icon: <Wallet size={18} />, title: 'Счета и сверки', text: 'Остаток к оплате, сроки и сверки — согласовать можно прямо здесь.', to: '/finance' },
    can('portal.documents') && { icon: <FileText size={18} />, title: 'Документы', text: 'Акты и договоры, которые предприятие вам открыло.', to: '/documents' },
  ].filter(Boolean) as { icon: ReactNode; title: string; text: string; to: string }[];
  return (
    <div className="card first-steps">
      <div className="card-head">
        <div><div className="card-title">Как устроен кабинет</div><div className="card-sub">Данные ведёт предприятие — здесь вы видите их сразу, без звонков</div></div>
        <Button size="sm" variant="ghost" onClick={() => { localStorage.setItem(key, '1'); setOpen(false); }}>Понятно</Button>
      </div>
      <div className="grid grid-2" style={{ padding: '0 20px 20px' }}>
        {items.map((i) => (
          <Link key={i.to} to={`${base}${i.to}`} className="doc-row" style={{ color: 'inherit', textDecoration: 'none', borderBottom: 0 }}>
            <span className="fs-badge" style={{ width: 32, height: 32 }}>{i.icon}</span>
            <span className="stack gap-4"><strong className="small">{i.title}</strong><span className="xs fog">{i.text}</span></span>
          </Link>
        ))}
      </div>
    </div>
  );
}

function M({ to, label, value, foot, tone }: { to: string; label: string; value: ReactNode; foot?: string; tone?: 'err' }) {
  const { base } = useP();
  return (
    <Link to={`${base}${to}`} className="card metric" style={{ color: 'inherit' }}>
      <span className="metric-label">{tone && <AlertTriangle style={{ color: 'var(--err-fg)' }} />}{label}</span>
      <span className="metric-value" style={{ fontSize: 28 }}>{value}</span>{foot && <span className="metric-foot">{foot}</span>}
    </Link>
  );
}

// ═══════════ PORTAL-04. Грузы ═══════════
export function PortalCargoPage() {
  const { base } = useP();
  const [sp, setSp] = useSearchParams();
  const scope = sp.get('scope') ?? 'active';
  const stage = sp.get('stage') ?? '';
  const q = usePQ('p-cargo', `/cargo?scope=${scope}`, [scope]);
  return (
    <div className="page">
      <PageHeader title="Грузы" sub="Партии вашей компании на складе временного хранения. Чужие партии в той же машине здесь не показываются." />
      <div className="row gap-8 wrap">
        <nav className="tabs"><button className="tab" aria-selected={scope === 'active'} onClick={() => setSp({ scope: 'active' })}>Текущие</button><button className="tab" aria-selected={scope === 'all'} onClick={() => setSp({ scope: 'all' })}>Все</button></nav>
        {stage && <Chip tone="warn">Только: нужны документы <button className="link xs" onClick={() => setSp({ scope })}>сбросить</button></Chip>}
      </div>
      <Loading q={q}>{() => {
        const items = q.data.items.filter((x: any) => !stage || x.stage === stage);
        if (!items.length) return <div className="card"><EmptyState icon={<Boxes size={22} />} title="Грузов нет" text="Когда ваш груз прибудет на объект, он появится здесь." /></div>;
        return (
          <div className="card"><div className="table-wrap"><table className="table table-cards">
            <thead><tr><th>Партия</th><th>Груз</th><th>Статус</th><th>Оформление</th><th className="t-right">Мест / вес</th><th>Прибыл</th></tr></thead>
            <tbody>{items.map((k: any) => (
              <tr key={k.id}>
                <td className="cell-main"><Link to={`${base}/cargo/${k.id}`} className="link">{k.number}</Link><div className="xs fog">{k.transport} · {k.siteName}</div></td>
                <td data-label="Груз">{k.goods}</td>
                <td data-label="Статус"><Tone tone={k.stageTone}>{k.stageLabel}</Tone>{k.missingDocuments.length > 0 && <div className="xs" style={{ color: 'var(--warn-fg)', marginTop: 4 }}>Не хватает: {k.missingDocuments.join(', ')}</div>}</td>
                <td data-label="Оформление" className="small">{k.clearance}{k.declarationNumber && <div className="xs fog">ДТ {k.declarationNumber}</div>}</td>
                <td className="t-right num" data-label="Мест / вес">{fmtNum(k.packages)} / {fmtNum(k.weightKg)} кг</td>
                <td data-label="Прибыл" className="small">{fmtDateTime(k.arrivedAt)}<div><Updated at={k.updatedAt} /></div></td>
              </tr>
            ))}</tbody>
          </table></div></div>
        );
      }}</Loading>
    </div>
  );
}

export function PortalCargoCardPage() {
  const { id } = useParams();
  const { base, can } = useP();
  const q = usePQ('p-cargo-card', `/cargo/${id}`, [id]);
  return (
    <div className="page page-narrow">
      <Link to={`${base}/cargo`} className="link small">← Все грузы</Link>
      <Loading q={q}>{() => {
        const k = q.data;
        return (
          <>
            <PageHeader title={<>Партия {k.number}</>} sub={k.goods} actions={<Tone tone={k.stageTone}>{k.stageLabel}</Tone>} />
            {k.missingDocuments.length > 0 && (
              <Alert tone="warn" title="Нужны документы">Передайте предприятию: {k.missingDocuments.join(', ')}. Без них оформление не продолжится.</Alert>
            )}
            <div className="card">
              <dl className="kv">
                <dt>Объект</dt><dd>{k.siteName}{k.storageName ? ` · ${k.storageName}` : ''}</dd>
                <dt>Транспорт</dt><dd>{k.transport}, прибыл {fmtDateTime(k.arrivedAt)}</dd>
                <dt>Мест / вес</dt><dd>{fmtNum(k.packages)} мест · {fmtNum(k.weightKg)} кг</dd>
                <dt>Оформление</dt><dd>{k.clearance}{k.declarationNumber ? ` · ДТ ${k.declarationNumber}` : ''}</dd>
                <dt>Транзит</dt><dd>{k.transit}</dd>
                {k.issue && <><dt>Выдача</dt><dd>{fmtDateTime(k.issue.issuedAt)} · получатель {k.issue.recipient}</dd></>}
                <dt>Обновлено</dt><dd>{fmtDateTime(k.updatedAt)}</dd>
              </dl>
            </div>
            <div className="card">
              <div className="card-head"><div className="card-title">История</div></div>
              <ol className="portal-timeline">
                {k.timeline.map((e: any, i: number) => <li key={i}><span className="xs fog">{fmtDateTime(e.at)}</span><span>{e.title}</span></li>)}
              </ol>
            </div>
            {can('portal.documents') && <DocsCard items={k.documents} title="Документы по партии" empty="Предприятие ещё не открыло документы по этой партии" />}
          </>
        );
      }}</Loading>
    </div>
  );
}

// ═══════════ Вагоны ═══════════
export function PortalWagonsPage() {
  const [sp, setSp] = useSearchParams();
  const scope = sp.get('scope') ?? 'active';
  const q = usePQ('p-wagons', `/wagons?scope=${scope}`, [scope]);
  const [open, setOpen] = useState<any>(null);
  return (
    <div className="page">
      <PageHeader title="Вагоны" sub="Ваши вагоны на ж/д тупике. Сутки считаются с даты подачи; лимит — по трёхстороннему соглашению." />
      <nav className="tabs"><button className="tab" aria-selected={scope === 'active'} onClick={() => setSp({ scope: 'active' })}>На путях и ожидаются</button><button className="tab" aria-selected={scope === 'all'} onClick={() => setSp({ scope: 'all' })}>Все</button></nav>
      <Loading q={q}>{() => q.data.items.length === 0 ? <div className="card"><EmptyState icon={<TrainFront size={22} />} title="Вагонов нет" /></div> : (
        <div className="card"><div className="table-wrap"><table className="table table-cards">
          <thead><tr><th>Вагон</th><th>Статус</th><th>Путь</th><th>Подан</th><th>Убран</th><th className="t-right">Суток</th></tr></thead>
          <tbody>{q.data.items.map((v: any) => (
            <tr key={v.id}>
              <td className="cell-main"><button className="link" onClick={() => setOpen(v)}>{v.number}</button><div className="xs fog">{v.wagonType ?? ''} {v.siteName}</div></td>
              <td data-label="Статус"><Tone tone={v.status === 'ON_SITE' ? (v.overLimit ? 'warn' : 'ok') : v.status === 'REMOVED' ? 'dark' : 'info'}>{v.statusLabel}</Tone>{v.removalRequested && v.status === 'ON_SITE' && <div className="xs fog">уборка запрошена</div>}</td>
              <td data-label="Путь">{v.trackName ?? '—'}</td>
              <td data-label="Подан">{v.suppliedOn ? fmtDate(v.suppliedOn) : v.plannedSupplyOn ? <span className="fog">план {fmtDate(v.plannedSupplyOn)}</span> : '—'}</td>
              <td data-label="Убран">{v.removedOn ? fmtDate(v.removedOn) : '—'}</td>
              <td className="t-right num" data-label="Суток">{v.daysOnSite ?? '—'}{v.stayLimitDays != null && <span className="fog"> / {v.stayLimitDays}</span>}{v.overLimit && <div className="xs" style={{ color: 'var(--warn-fg)' }}>сверх лимита</div>}</td>
            </tr>
          ))}</tbody>
        </table></div></div>
      )}</Loading>
      {open && <WagonDrawer v={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
function WagonDrawer({ v, onClose }: { v: any; onClose: () => void }) {
  const q = usePQ('p-wagon', `/wagons/${v.id}`, [v.id]);
  return (
    <Drawer open onClose={onClose} title={`Вагон ${v.number}`} sub={v.statusLabel}>
      <Loading q={q}>{() => q.data.events.length === 0 ? <p className="small fog">Событий пока нет</p> : (
        <ol className="portal-timeline">{q.data.events.map((e: any, i: number) => <li key={i}><span className="xs fog">{fmtDate(e.on)}{e.time ? ` ${e.time}` : ''}</span><span>{e.title}{e.track ? ` — ${e.track}` : ''}</span></li>)}</ol>
      )}</Loading>
    </Drawer>
  );
}

// ═══════════ Брони ═══════════
export function PortalBookingsPage() {
  const { base, can } = useP();
  const q = usePQ('p-bookings', '/bookings');
  return (
    <div className="page">
      <PageHeader title="Брони" sub="Запрошенная бронь не занимает место, пока предприятие её не подтвердит." actions={can('portal.requests') && <Link className="btn btn-primary" to={`${base}/requests?new=BOOKING`}><Plus size={16} />Запросить место</Link>} />
      <Loading q={q}>{() => q.data.items.length === 0 ? <div className="card"><EmptyState icon={<LayoutGrid size={22} />} title="Броней нет" /></div> : (
        <div className="card"><div className="table-wrap"><table className="table table-cards">
          <thead><tr><th>Место</th><th>Статус</th><th>Период</th><th>Услуга</th></tr></thead>
          <tbody>{q.data.items.map((b: any) => (
            <tr key={b.id}>
              <td className="cell-main">{b.resourceName}<div className="xs fog">{b.siteName}{b.quantity ? ` · ${fmtNum(b.quantity)} ${b.unit ?? ''}` : ''}</div></td>
              <td data-label="Статус"><Tone tone={b.status === 'CONFIRMED' || b.status === 'IN_USE' ? 'ok' : b.status === 'EXPIRED' || b.status === 'CANCELLED' ? 'dark' : 'info'}>{b.statusLabel}</Tone>{b.holdUntil && <div className="xs fog">резерв до {fmtDateTime(b.holdUntil)}</div>}</td>
              <td data-label="Период" className="small">{fmtDateTime(b.startAt)} — {fmtDateTime(b.endAt)}</td>
              <td data-label="Услуга" className="small">{b.service ?? '—'}</td>
            </tr>
          ))}</tbody>
        </table></div></div>
      )}</Loading>
    </div>
  );
}

// ═══════════ PORTAL-03. Заявки ═══════════
const KIND_OPTIONS: Record<string, string> = { RAIL_SUPPLY: 'Подача вагонов', RAIL_REMOVAL: 'Уборка вагонов', BOOKING: 'Бронь места', EXTENSION: 'Продление брони', SERVICE: 'Услуга', PAYMENT_PROOF: 'Подтверждение оплаты' };
const reqTone = (s: string) => (s === 'ACCEPTED' ? 'ok' : s === 'REJECTED' ? 'err' : s === 'CANCELLED' ? 'dark' : 'info');

export function PortalRequestsPage() {
  const { can } = useP();
  const [sp, setSp] = useSearchParams();
  const q = usePQ('p-requests', '/requests');
  const creating = sp.get('new');
  const [open, setOpen] = useState<any>(null);
  return (
    <div className="page">
      <PageHeader title="Заявки" sub="Заявка — это запрос. Предприятие проверит возможность и подтвердит; решение и комментарий появятся здесь и в уведомлениях."
        actions={can('portal.requests') && <Button variant="primary" icon={<Plus />} onClick={() => setSp({ new: 'SERVICE' })}>Новая заявка</Button>} />
      <Loading q={q}>{() => q.data.items.length === 0 ? <div className="card"><EmptyState icon={<Inbox size={22} />} title="Заявок пока нет" /></div> : (
        <div className="card"><div className="table-wrap"><table className="table table-cards">
          <thead><tr><th>Номер</th><th>Что</th><th>Статус</th><th>Дата</th><th>Решение</th></tr></thead>
          <tbody>{q.data.items.map((r: any) => (
            <tr key={r.id}>
              <td className="cell-main"><button className="link" onClick={() => setOpen(r)}>{r.number}</button><div className="xs fog">{fmtDateTime(r.createdAt)} · {r.createdByName}</div></td>
              <td data-label="Что">{r.kindLabel}{r.siteName && <div className="xs fog">{r.siteName}</div>}</td>
              <td data-label="Статус"><Tone tone={reqTone(r.status)}>{r.statusLabel}</Tone></td>
              <td data-label="Дата" className="small">{r.desiredFrom ? fmtDate(r.desiredFrom) : '—'}{r.desiredTo ? ` — ${fmtDate(r.desiredTo)}` : ''}</td>
              <td data-label="Решение" className="small">{r.decisionNote ?? <span className="fog">ждёт рассмотрения</span>}</td>
            </tr>
          ))}</tbody>
        </table></div></div>
      )}</Loading>
      {creating && <NewRequestDrawer kind={creating} onClose={() => setSp({})} />}
      {open && <RequestDrawer r={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function NewRequestDrawer({ kind: initialKind, onClose }: { kind: string; onClose: () => void }) {
  const { ctx, url, can } = useP();
  const toast = useToast();
  const [kind, setKind] = useState(KIND_OPTIONS[initialKind] ? initialKind : 'SERVICE');
  const [f, setF] = useState<any>({ siteId: '', desiredFrom: '', desiredTo: '', comment: '', wagons: '', expectedCount: '', area: '', service: '', bookingId: '', invoiceId: '', paymentReference: '', amount: '' });
  const [file, setFile] = useState<File | null>(null);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const kinds = Object.entries(KIND_OPTIONS).filter(([k]) =>
    (k.startsWith('RAIL_') ? ctx.sites.some((s) => s.modules.includes('RAIL')) : true)
    && (k === 'BOOKING' || k === 'EXTENSION' ? ctx.sites.some((s) => s.modules.includes('PLACES')) : true)
    && (k === 'PAYMENT_PROOF' ? can('portal.finance') : true));
  const sites = ctx.sites.filter((s) => (kind.startsWith('RAIL_') ? s.modules.includes('RAIL') : kind === 'BOOKING' ? s.modules.includes('PLACES') : true));
  useEffect(() => { if (sites.length === 1) setF((x: any) => ({ ...x, siteId: sites[0].id })); }, [kind]); // eslint-disable-line
  const bookings = usePQ('p-bookings', '/bookings');
  const finance = useQuery({ queryKey: ['p-finance', ctx.memberId], queryFn: () => api<any>(url('/finance')), enabled: kind === 'PAYMENT_PROOF' && can('portal.finance') });
  const m = useMutation({
    mutationFn: async () => {
      const wagonNumbers = f.wagons.split(/[\s,;]+/).map((x: string) => x.trim()).filter(Boolean);
      const r = await api<{ id: string }>(url('/requests'), { body: {
        kind, siteId: ['BOOKING', 'RAIL_SUPPLY', 'RAIL_REMOVAL'].includes(kind) ? f.siteId || null : null,
        desiredFrom: f.desiredFrom || null, desiredTo: f.desiredTo || null, comment: f.comment || null,
        details: {
          ...(kind.startsWith('RAIL_') ? { wagonNumbers, expectedCount: f.expectedCount ? Number(f.expectedCount) : null } : {}),
          ...(kind === 'BOOKING' ? { area: f.area ? Number(f.area) : null } : {}),
          ...(kind === 'SERVICE' || kind === 'BOOKING' ? { service: f.service || null } : {}),
          ...(kind === 'EXTENSION' ? { bookingId: f.bookingId || null } : {}),
          ...(kind === 'PAYMENT_PROOF' ? { invoiceId: f.invoiceId || null, paymentReference: f.paymentReference || null, amount: f.amount || null } : {}),
        },
      } });
      if (file) { const fd = new FormData(); fd.set('file', file); fd.set('title', kind === 'PAYMENT_PROOF' ? 'Подтверждение оплаты' : file.name); await api(url(`/requests/${r.id}/files`), { form: fd }); }
      return r;
    },
    onSuccess: () => { inv('p-requests', 'p-home'); toast('Заявка отправлена предприятию'); onClose(); },
  });
  const err = m.error as ApiError | null;
  const fe = err?.fields ?? {};
  const needDates = ['BOOKING', 'RAIL_SUPPLY', 'RAIL_REMOVAL', 'EXTENSION'].includes(kind);
  return (
    <Drawer open onClose={onClose} title="Новая заявка" sub="Отправка не означает подтверждение — решение примет предприятие" dirty={!!(f.comment || f.wagons || f.service)}
      footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>Отправить</Button></>}>
      <div className="stack gap-16">
        {err && !Object.keys(fe).length && <Alert tone="err">{err.message}</Alert>}
        <Select label="Что нужно" value={kind} onChange={(e) => setKind(e.target.value)} options={kinds.map(([value, label]) => ({ value, label }))} />
        {['BOOKING', 'RAIL_SUPPLY', 'RAIL_REMOVAL'].includes(kind) && (
          <Select label="Объект" required value={f.siteId} onChange={set('siteId')} placeholder="Выберите" options={sites.map((s) => ({ value: s.id, label: s.name }))} error={fe.siteId} />
        )}
        {needDates && (
          <div className="grid grid-2">
            <Input label={kind === 'EXTENSION' ? 'Продлить до' : kind === 'BOOKING' ? 'С какого числа' : 'Желаемая дата'} type="date" required value={f.desiredFrom} onChange={set('desiredFrom')} error={fe.desiredFrom} />
            {kind === 'BOOKING' && <Input label="По какое число" type="date" required value={f.desiredTo} onChange={set('desiredTo')} error={fe.desiredTo} />}
          </div>
        )}
        {kind.startsWith('RAIL_') && (
          <>
            <Textarea label="Номера вагонов" hint="Через пробел или запятую. Если номеров ещё нет — укажите количество" value={f.wagons} onChange={set('wagons')} rows={2} />
            <Input label="Количество вагонов" type="number" min={1} value={f.expectedCount} onChange={set('expectedCount')} error={fe.expectedCount} />
          </>
        )}
        {kind === 'BOOKING' && <Input label="Нужная площадь, м²" type="number" min={1} value={f.area} onChange={set('area')} />}
        {(kind === 'SERVICE' || kind === 'BOOKING') && <Input label={kind === 'SERVICE' ? 'Какая услуга' : 'Для чего (груз, условия)'} required={kind === 'SERVICE'} value={f.service} onChange={set('service')} error={fe.service} />}
        {kind === 'EXTENSION' && (
          <Select label="Бронь" required value={f.bookingId} onChange={set('bookingId')} placeholder="Выберите" error={fe.bookingId}
            options={(bookings.data?.items ?? []).filter((b: any) => ['HOLD', 'CONFIRMED', 'IN_USE'].includes(b.status)).map((b: any) => ({ value: b.id, label: `${b.resourceName}, до ${fmtDate(b.endAt)}` }))} />
        )}
        {kind === 'PAYMENT_PROOF' && (
          <>
            <Alert tone="info">Это не оплата и не её подтверждение: бухгалтерия предприятия сверит поступление на счёт и сама отметит оплату.</Alert>
            <Select label="Счёт" value={f.invoiceId} onChange={set('invoiceId')} placeholder="Не выбран"
              options={(finance.data?.invoices ?? []).filter((i: any) => i.payStatus !== 'Оплачен').map((i: any) => ({ value: i.id, label: `№ ${i.number ?? '—'} на ${money(i.totalMinor)}` }))} />
            <div className="grid grid-2">
              <Input label="Номер платёжного документа" required value={f.paymentReference} onChange={set('paymentReference')} error={fe.paymentReference} />
              <Input label="Сумма" value={f.amount} onChange={set('amount')} />
            </div>
          </>
        )}
        {(kind === 'PAYMENT_PROOF' || kind === 'SERVICE') && (
          <label className="field"><span className="field-label">Файл {kind === 'PAYMENT_PROOF' ? '(платёжное поручение)' : '(необязательно)'}</span>
            <input type="file" accept=".pdf,.jpg,.jpeg,.png,.docx,.xlsx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
        )}
        <Textarea label="Комментарий" value={f.comment} onChange={set('comment')} rows={3} />
      </div>
    </Drawer>
  );
}

function RequestDrawer({ r, onClose }: { r: any; onClose: () => void }) {
  const { url, can } = useP();
  const toast = useToast();
  const cancel = useMutation({ mutationFn: () => api(url(`/requests/${r.id}/cancel`), { body: {} }), onSuccess: () => { inv('p-requests'); toast('Заявка отменена'); onClose(); } });
  const d = r.details ?? {};
  return (
    <Drawer open onClose={onClose} title={`Заявка ${r.number}`} sub={r.kindLabel}
      footer={can('portal.requests') && ['NEW', 'IN_REVIEW'].includes(r.status) ? <Button variant="danger" loading={cancel.isPending} onClick={() => cancel.mutate()}>Отменить заявку</Button> : undefined}>
      <div className="stack gap-16">
        {cancel.error && <Alert tone="err">{(cancel.error as ApiError).message}</Alert>}
        <Tone tone={reqTone(r.status)}>{r.statusLabel}</Tone>
        <dl className="kv">
          {r.siteName && <><dt>Объект</dt><dd>{r.siteName}</dd></>}
          {r.desiredFrom && <><dt>Дата</dt><dd>{fmtDate(r.desiredFrom)}{r.desiredTo ? ` — ${fmtDate(r.desiredTo)}` : ''}</dd></>}
          {d.wagonNumbers?.length > 0 && <><dt>Вагоны</dt><dd>{d.wagonNumbers.join(', ')}</dd></>}
          {d.expectedCount && <><dt>Количество</dt><dd>{d.expectedCount}</dd></>}
          {d.area && <><dt>Площадь</dt><dd>{d.area} м²</dd></>}
          {d.service && <><dt>Услуга</dt><dd>{d.service}</dd></>}
          {d.paymentReference && <><dt>Платёжный документ</dt><dd>{d.paymentReference}{d.amount ? `, ${d.amount}` : ''}</dd></>}
          {r.comment && <><dt>Комментарий</dt><dd>{r.comment}</dd></>}
          <dt>Подана</dt><dd>{fmtDateTime(r.createdAt)} · {r.createdByName}</dd>
          {r.decidedAt && <><dt>Решение</dt><dd>{fmtDateTime(r.decidedAt)}: {r.decisionNote}</dd></>}
        </dl>
      </div>
    </Drawer>
  );
}

// ═══════════ PORTAL-05. Документы ═══════════
export function PortalDocumentsPage() {
  const q = usePQ('p-docs', '/documents');
  return (
    <div className="page page-narrow">
      <PageHeader title="Документы" sub="Договоры, акты и файлы, которые предприятие открыло вашей компании, и ваши вложения к заявкам. Ссылка на скачивание действует 5 минут." />
      <Loading q={q}>{() => <DocsCard items={q.data.items} empty="Предприятие ещё не открыло вам документы" />}</Loading>
    </div>
  );
}
function DocsCard({ items, title, empty }: { items: any[]; title?: string; empty: string }) {
  const { url } = useP();
  const [err, setErr] = useState('');
  const open = async (id: string) => {
    setErr('');
    try { const r = await api<{ url: string }>(url(`/documents/${id}/link`), { body: {} }); window.location.assign(r.url); } catch (e) { setErr((e as ApiError).message); }
  };
  return (
    <div className="card">
      {title && <div className="card-head"><div className="card-title">{title}</div></div>}
      {err && <Alert tone="err">{err}</Alert>}
      {items.length === 0 ? <EmptyState icon={<FileText size={22} />} title={empty} /> : (
        <ul className="stack gap-8" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {items.map((d) => (
            <li key={d.id} className="doc-row">
              <FileText size={18} className="fog" />
              <div className="flex-1 stack gap-4" style={{ minWidth: 0 }}>
                <strong className="small">{d.title}</strong>
                <span className="xs fog">{d.entity_number ? `${d.entity_type === 'portal_request' ? 'Заявка' : 'Партия'} ${d.entity_number} · ` : ''}{d.doc_number ? `№ ${d.doc_number} · ` : ''}{fmtDate(d.doc_date ?? d.created_at)} · {d.original_name}{d.uploaded_by_client ? ' · загружено вами' : ''}</span>
              </div>
              <Button size="sm" icon={<Download />} onClick={() => open(d.id)}>Скачать</Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ═══════════ PORTAL-06. Финансы ═══════════
export function PortalFinancePage() {
  const { base, can } = useP();
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') ?? 'invoices';
  const q = usePQ('p-finance', '/finance');
  const [rec, setRec] = useState<any>(null);
  return (
    <div className="page">
      <PageHeader title="Финансы" sub="Утверждённые начисления, выставленные счета и подтверждённые предприятием оплаты. Предварительные расчёты здесь не показываются."
        actions={can('portal.requests') && <Link className="btn btn-secondary" to={`${base}/requests?new=PAYMENT_PROOF`}><Paperclip size={16} />Отправить подтверждение оплаты</Link>} />
      <nav className="tabs">
        {[['invoices', 'Счета'], ['reconciliations', 'Сверки'], ['charges', 'Начисления'], ['payments', 'Оплаты']].map(([k, l]) => (
          <button key={k} className="tab" aria-selected={tab === k} onClick={() => setSp({ tab: k })}>{l}{k === 'reconciliations' && q.data?.reconciliations.some((r: any) => r.canRespond) && <span className="chip chip-accent" style={{ height: 18 }}>!</span>}</button>
        ))}
      </nav>
      <Loading q={q}>{() => {
        const d = q.data;
        if (tab === 'invoices') return d.invoices.length === 0 ? <div className="card"><EmptyState icon={<Wallet size={22} />} title="Выставленных счетов нет" /></div> : (
          <div className="card"><div className="table-wrap"><table className="table table-cards">
            <thead><tr><th>Счёт</th><th>Срок оплаты</th><th>Статус</th><th className="t-right">Сумма</th><th className="t-right">Оплачено</th><th className="t-right">Остаток</th></tr></thead>
            <tbody>{d.invoices.map((i: any) => (
              <tr key={i.id}>
                <td className="cell-main">№ {i.number ?? '—'}<div className="xs fog">от {fmtDate(i.issuedOn)} · {i.legalEntity}{i.contract ? ` · договор ${i.contract}` : ''}</div></td>
                <td data-label="Срок" style={{ color: i.overdue ? 'var(--err-fg)' : undefined }}>{i.dueOn ? fmtDate(i.dueOn) : '—'}{i.overdue && <div className="xs">просрочен</div>}</td>
                <td data-label="Статус"><Tone tone={i.payStatus === 'Оплачен' ? 'ok' : i.overdue ? 'err' : 'warn'}>{i.payStatus}</Tone></td>
                <td className="t-right num" data-label="Сумма">{money(i.totalMinor)}</td>
                <td className="t-right num" data-label="Оплачено">{money(i.paidMinor)}</td>
                <td className="t-right num" data-label="Остаток"><b>{money(i.remainingMinor)}</b></td>
              </tr>
            ))}</tbody>
          </table></div></div>
        );
        if (tab === 'reconciliations') return d.reconciliations.length === 0 ? <div className="card"><EmptyState icon={<ClipboardList size={22} />} title="Сверок нет" text="Когда предприятие отправит сверку на согласование, она появится здесь." /></div> : (
          <div className="card"><div className="table-wrap"><table className="table table-cards">
            <thead><tr><th>Сверка</th><th>Период</th><th>Статус</th><th className="t-right">Сумма</th><th /></tr></thead>
            <tbody>{d.reconciliations.map((r: any) => (
              <tr key={r.id}>
                <td className="cell-main">{r.number}</td>
                <td data-label="Период">{fmtDate(r.periodFrom)} — {fmtDate(r.periodTo)}</td>
                <td data-label="Статус"><Tone tone={r.canRespond ? 'warn' : r.status === 'DISPUTED' ? 'err' : 'ok'}>{r.statusLabel}</Tone></td>
                <td className="t-right num" data-label="Сумма">{money(r.totalMinor)}</td>
                <td className="t-right"><Button size="sm" variant={r.canRespond ? 'primary' : 'secondary'} onClick={() => setRec(r)}>{r.canRespond ? 'Проверить и ответить' : 'Открыть'}</Button></td>
              </tr>
            ))}</tbody>
          </table></div></div>
        );
        if (tab === 'charges') return d.charges.length === 0 ? <div className="card"><EmptyState icon={<Wallet size={22} />} title="Утверждённых начислений нет" /></div> : (
          <div className="card"><div className="table-wrap"><table className="table table-cards">
            <thead><tr><th>Дата</th><th>Услуга</th><th className="t-right">Кол-во</th><th>Статус</th><th className="t-right">Сумма</th></tr></thead>
            <tbody>{d.charges.map((x: any) => (
              <tr key={x.id}>
                <td data-label="Дата">{fmtDate(x.occurredOn)}</td>
                <td className="cell-main">{x.serviceName}<div className="xs fog">{x.kind}{x.source ? ` · ${x.source}` : ''}{Number(x.share) < 1 ? ` · ваша доля ${Math.round(Number(x.share) * 100)}%` : ''}</div></td>
                <td className="t-right num" data-label="Кол-во">{fmtNum(x.quantity, 3)}</td>
                <td data-label="Статус" className="small">{x.status}{x.invoiceNumber ? ` № ${x.invoiceNumber}` : ''}</td>
                <td className="t-right num" data-label="Сумма">{money(x.totalMinor)}</td>
              </tr>
            ))}</tbody>
          </table></div></div>
        );
        return d.payments.length === 0 ? <div className="card"><EmptyState icon={<Wallet size={22} />} title="Подтверждённых оплат нет" text="Оплата появляется здесь после того, как бухгалтерия предприятия подтвердит поступление." /></div> : (
          <div className="card"><div className="table-wrap"><table className="table table-cards">
            <thead><tr><th>Дата</th><th>Документ</th><th>Способ</th><th className="t-right">Сумма</th></tr></thead>
            <tbody>{d.payments.map((p: any) => (
              <tr key={p.id}><td data-label="Дата">{fmtDate(p.receivedOn)}</td><td className="cell-main">{p.reference}</td><td data-label="Способ">{p.method}</td><td className="t-right num" data-label="Сумма">{money(p.amountMinor)}</td></tr>
            ))}</tbody>
          </table></div></div>
        );
      }}</Loading>
      {rec && <ReconciliationDrawer r={rec} onClose={() => setRec(null)} />}
    </div>
  );
}
function ReconciliationDrawer({ r, onClose }: { r: any; onClose: () => void }) {
  const { url } = useP();
  const toast = useToast();
  const q = usePQ('p-rec', `/reconciliations/${r.id}`, [r.id]);
  const [note, setNote] = useState('');
  const m = useMutation({
    mutationFn: (cmd: 'agree' | 'dispute') => api(url(`/reconciliations/${r.id}/${cmd}`), { body: { note: note || undefined } }),
    onSuccess: (_d, cmd) => { inv('p-finance', 'p-home'); toast(cmd === 'agree' ? 'Сверка согласована' : 'Замечания отправлены'); onClose(); },
  });
  const err = m.error as ApiError | null;
  return (
    <Drawer open onClose={onClose} title={`Сверка ${r.number}`} sub={`${fmtDate(r.periodFrom)} — ${fmtDate(r.periodTo)} · ${money(r.totalMinor)}`}
      footer={r.canRespond ? <><Button variant="danger" loading={m.isPending && m.variables === 'dispute'} onClick={() => m.mutate('dispute')}>Есть замечания</Button><Button variant="primary" loading={m.isPending && m.variables === 'agree'} onClick={() => m.mutate('agree')}>Согласовать</Button></> : undefined}>
      <div className="stack gap-16">
        {err && <Alert tone="err">{err.message}</Alert>}
        {r.responseNote && <Alert tone="info">{r.responseNote}</Alert>}
        <Loading q={q}>{() => (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Дата</th><th>Услуга</th><th className="t-right">Кол-во</th><th className="t-right">Сумма</th></tr></thead>
            <tbody>{q.data.lines.map((l: any, i: number) => (
              <tr key={i}><td>{fmtDate(l.occurredOn)}</td><td>{l.serviceName}{l.source && <div className="xs fog">{l.source}</div>}</td><td className="t-right num">{fmtNum(l.quantity, 3)}</td><td className="t-right num">{money(l.totalMinor)}</td></tr>
            ))}</tbody>
          </table></div>
        )}</Loading>
        {r.canRespond && <Textarea label="Комментарий" hint="Для замечаний — обязательно: что именно не так" value={note} onChange={(e) => setNote(e.target.value)} rows={3} error={err?.fields?.note} />}
      </div>
    </Drawer>
  );
}

// ═══════════ PORTAL-07. Команда клиента ═══════════
export function PortalTeamPage() {
  const { url } = useP();
  const toast = useToast();
  const q = usePQ('p-team', '/team');
  const [inviting, setInviting] = useState(false);
  const [edit, setEdit] = useState<any>(null);
  const [revoke, setRevoke] = useState<any>(null);
  const rv = useMutation({ mutationFn: (id: string) => api(url(`/team/${id}/revoke`), { body: {} }), onSuccess: () => { inv('p-team'); toast('Доступ отозван'); setRevoke(null); } });
  const rvInv = useMutation({ mutationFn: (id: string) => api(url(`/team/invitations/${id}/revoke`), { body: {} }), onSuccess: () => inv('p-team') });
  return (
    <div className="page page-narrow">
      <PageHeader title="Команда" sub="Сотрудники вашей компании с доступом в кабинет. Каждый видит только разделы, которые вы ему открыли." actions={<Button variant="primary" icon={<UserPlus />} onClick={() => setInviting(true)}>Пригласить</Button>} />
      <Loading q={q}>{() => (
        <>
          <div className="card">
            <ul className="stack gap-8" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {q.data.members.map((m: any) => (
                <li key={m.id} className="doc-row">
                  <span className="avatar">{initials(m.name)}</span>
                  <div className="flex-1 stack gap-4" style={{ minWidth: 0 }}>
                    <strong className="small">{m.name}{m.is_me && <span className="fog"> (вы)</span>}</strong>
                    <span className="xs fog">{m.email} · {m.last_used_at ? `заходил(а) ${fmtDateTime(m.last_used_at)}` : 'ещё не заходил(а)'}</span>
                    <div className="row gap-4 wrap">{m.perms.map((p: string) => <Chip key={p}>{q.data.permissions[p] ?? p}</Chip>)}</div>
                  </div>
                  <Button size="sm" onClick={() => setEdit(m)}>Права</Button>
                  {!m.is_me && <Button size="sm" variant="ghost" onClick={() => setRevoke(m)}>Отозвать</Button>}
                </li>
              ))}
            </ul>
          </div>
          {q.data.invitations.length > 0 && (
            <div className="card">
              <div className="card-head"><div className="card-title">Приглашения</div></div>
              {q.data.invitations.map((i: any) => (
                <div key={i.id} className="doc-row"><div className="flex-1 stack gap-4"><strong className="small">{i.name ?? i.email}</strong><span className="xs fog">{i.email} · до {fmtDate(i.expires_at)}</span></div>
                  <Button size="sm" variant="ghost" loading={rvInv.isPending} onClick={() => rvInv.mutate(i.id)}>Отозвать</Button></div>
              ))}
            </div>
          )}
          {inviting && <MemberDrawer mode="invite" perms={q.data.permissions} templates={q.data.templates} onClose={() => setInviting(false)} />}
          {edit && <MemberDrawer mode="edit" member={edit} perms={q.data.permissions} templates={q.data.templates} onClose={() => setEdit(null)} />}
        </>
      )}</Loading>
      <ConfirmDialog open={!!revoke} title={`Отозвать доступ: ${revoke?.name}`} text="Человек сразу потеряет доступ к кабинету." confirmLabel="Отозвать"
        onConfirm={() => rv.mutate(revoke.id)} onClose={() => setRevoke(null)} loading={rv.isPending} error={(rv.error as ApiError | null)?.message} />
    </div>
  );
}

/** Права кабинета: шаблон + ручная настройка. Используется и в кабинете клиента, и в карточке клиента у сотрудника. */
export function PermsPicker({ perms, templates, value, onChange }: { perms: Record<string, string>; templates: { key: string; name: string; perms: string[] }[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="stack gap-8">
      <div className="row gap-8 wrap">{templates.map((t) => (
        <button key={t.key} type="button" className={cx('tag', t.perms.length === value.length && t.perms.every((p) => value.includes(p)) && 'tag-on')} onClick={() => onChange(t.perms)}>{t.name}</button>
      ))}</div>
      {Object.entries(perms).map(([k, l]) => (
        <Checkbox key={k} checked={value.includes(k)} onChange={(on) => onChange(on ? [...value, k] : value.filter((x) => x !== k))}>{l}</Checkbox>
      ))}
    </div>
  );
}

function MemberDrawer({ mode, member, perms, templates, onClose }: { mode: 'invite' | 'edit'; member?: any; perms: Record<string, string>; templates: any[]; onClose: () => void }) {
  const { url } = useP();
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [value, setValue] = useState<string[]>(member?.perms ?? templates[1]?.perms ?? []);
  const m = useMutation({
    mutationFn: () => mode === 'invite' ? api(url('/team/invite'), { body: { email, name: name || null, perms: value } }) : api(url(`/team/${member.id}`), { method: 'PUT', body: { perms: value } }),
    onSuccess: () => { inv('p-team'); toast(mode === 'invite' ? 'Приглашение отправлено на почту' : 'Права сохранены'); onClose(); },
  });
  const err = m.error as ApiError | null;
  return (
    <Drawer open onClose={onClose} title={mode === 'invite' ? 'Пригласить сотрудника' : `Права: ${member.name}`}
      footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" loading={m.isPending} disabled={!value.length || (mode === 'invite' && !email)} onClick={() => m.mutate()}>{mode === 'invite' ? 'Отправить приглашение' : 'Сохранить'}</Button></>}>
      <div className="stack gap-16">
        {err && <Alert tone="err">{err.message}</Alert>}
        {mode === 'invite' && <><Input label="Email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} error={err?.fields?.email} /><Input label="Имя" value={name} onChange={(e) => setName(e.target.value)} /></>}
        <PermsPicker perms={perms} templates={templates} value={value} onChange={setValue} />
      </div>
    </Drawer>
  );
}

// ═══════════ Уведомления ═══════════
export function PortalNotificationsPage() {
  const { url, ctx } = useP();
  const q = usePQ('p-notifs', '/notifications');
  useEffect(() => {
    if (ctx.unread) api(url('/notifications/read'), { body: {} }).then(() => inv('pctx')).catch(() => {});
  }, [ctx.unread]); // eslint-disable-line
  return (
    <div className="page page-narrow">
      <PageHeader title="Уведомления" />
      <Loading q={q}>{() => q.data.items.length === 0 ? <div className="card"><EmptyState icon={<Bell size={22} />} title="Уведомлений нет" /></div> : (
        <div className="card"><ul className="stack gap-12" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {q.data.items.map((n: any) => (
            <li key={n.id} className="stack gap-4">
              <Link to={n.link ?? '#'} className={cx('small', !n.read_at && 'fw-strong')} style={{ color: 'inherit' }}>{n.title}</Link>
              {n.body && <span className="small muted">{n.body}</span>}
              <span className="xs fog">{fmtDateTime(n.created_at)}</span>
            </li>
          ))}
        </ul></div>
      )}</Loading>
    </div>
  );
}

// ═══════════ PORTAL-01. Приглашение ═══════════
export function PortalInvitePage() {
  const { token } = useParams();
  const nav = useNavigate();
  const me = useMe();
  const q = useQuery({ queryKey: ['cinvite', token], queryFn: () => api<any>(`/auth/client-invitations/${token}`), retry: false });
  const [name, setName] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [terms, setTerms] = useState(false);
  useEffect(() => { if (q.data?.name) setName(q.data.name); }, [q.data?.name]);
  const accept = useMutation({
    mutationFn: () => api<{ memberId: string }>(`/auth/client-invitations/${token}/accept`, { body: { name, password: pw || undefined, acceptTerms: terms } }),
    onSuccess: async (r) => {
      const fresh = await api<Me>('/auth/me');
      await refreshMe();
      nav(nextRoute(fresh, `/portal/${r.memberId}`), { replace: true });
    },
  });
  if (q.isPending) return <PageSkeleton />;
  const d = q.data;
  const bad = !d || d.state !== 'VALID';
  const msg: Record<string, [string, string]> = {
    INVALID: ['Приглашение не найдено', 'Проверьте ссылку из письма целиком.'],
    EXPIRED: ['Срок приглашения истёк', 'Попросите отправить приглашение повторно.'],
    REVOKED: ['Приглашение отозвано', 'Обратитесь к тому, кто вас пригласил.'],
    ACCEPTED: ['Приглашение уже использовано', 'Войдите в аккаунт, которым приняли приглашение.'],
  };
  const err = accept.error as ApiError | null;
  const loggedAs = me.data?.user;
  return (
    <AuthLayout title={<>Кабинет клиента <span className="gray">— грузы, вагоны, счета онлайн</span></>} lead="Статусы ведёт предприятие; вы видите их сразу и подаёте заявки без звонков.">
      {bad ? (
        <div className="auth-card"><h1>{msg[d?.state ?? 'INVALID'][0]}</h1><p className="muted">{msg[d?.state ?? 'INVALID'][1]}</p><Link to="/login" className="btn btn-secondary">Ко входу</Link></div>
      ) : (
        <form className="auth-card" onSubmit={(e) => { e.preventDefault(); accept.mutate(); }}>
          <div className="stack gap-8">
            <span className="xs fog">Компания</span>
            <h1>{d.clientName}</h1>
            <span className="small muted">у предприятия «{d.tenantName}»</span>
            <div className="row gap-8 wrap">{d.perms.map((p: string) => <Chip key={p} tone="dark">{p}</Chip>)}</div>
          </div>
          <Input label="Email" value={d.email} readOnly />
          {err && <Alert tone="err">{err.message}</Alert>}
          {d.userExists ? (
            loggedAs?.email?.toLowerCase() === d.email ? <Alert tone="info">Вы вошли как {loggedAs?.email}. Доступ будет добавлен к этому аккаунту.</Alert> : (
              <Alert tone="warn" title="У вас уже есть аккаунт">Войдите под {d.email}, затем снова откройте ссылку из письма.
                <div style={{ marginTop: 8 }}><Link className="btn btn-secondary btn-sm" to={`/login?returnTo=${encodeURIComponent(`/portal`)}`}>Войти</Link></div></Alert>
            )
          ) : (
            <>
              <Input label="Ваше имя" required value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
              <PasswordInput label="Придумайте пароль" required autoComplete="new-password" hint="Не короче 10 символов" value={pw} onChange={(e) => setPw(e.target.value)} />
              <PasswordInput label="Повторите пароль" required autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} error={pw2 && pw !== pw2 ? 'Пароли не совпадают' : undefined} />
            </>
          )}
          <Checkbox checked={terms} onChange={setTerms}>Принимаю условия использования и политику обработки данных <span className="fog">(утверждённые документы подключаются до запуска)</span></Checkbox>
          <Button variant="primary" loading={accept.isPending} disabled={!terms || (d.userExists ? loggedAs?.email?.toLowerCase() !== d.email : name.trim().length < 2 || pw.length < 10 || pw !== pw2)}>
            Открыть кабинет
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}
