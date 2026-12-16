import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Siren, Inbox, Compass } from 'lucide-react';
import { QuickNewButton, Tour, WalkthroughPanel, TrainingBar, TrainingButton, BottomBar, startTour, useQuickActions } from './guide';
import {
  Bell, Building2, Briefcase, ChevronDown, FileText, History, LayoutDashboard, LayoutGrid, LogOut, Menu, PanelLeftClose, PanelLeftOpen,
  Search, Settings, ShieldCheck, TrainFront, Users, Wallet, Warehouse, ChartColumn, ArrowRight, MapPin, KeyRound, Repeat,
} from 'lucide-react';
import { api, ApiError } from './api';
import { useMe, logout } from './auth';
import { Brand } from './pages/public';
import { Button, ErrorState, PageSkeleton, cx, initials } from './ui';
import { t, fmtDateTime } from './i18n';

export interface TenantCtx {
  tenant: { id: string; name: string; city: string | null; contact_phone: string | null; contact_email: string | null; timezone: string; onboarding_step: number; onboarding_completed_at: string | null; version: number };
  roles: { id: string; key: string; name: string }[];
  permissions: string[];
  allSites: boolean;
  sites: { id: string; name: string; code: string; modules: string[]; is_active: boolean; station?: string | null }[];
  modules: string[];
  isOwner: boolean;
  unreadNotifications: number;
  support?: { id: string; expiresAt: string; reason: string } | null;
}
interface WS { tenantId: string; ctx: TenantCtx; can: (...p: string[]) => boolean; base: string; siteId: string; setSiteId: (s: string) => void; refetch: () => void }
const WsCtx = createContext<WS>(null as any);
export const useWs = () => useContext(WsCtx);

/** Ссылка внутри рабочего пространства. */
export const useHref = () => { const { base } = useWs(); return (p: string) => `${base}${p}`; };

export function WorkspaceLayout() {
  const { tenantId } = useParams();
  const loc = useLocation();
  const q = useQuery({ queryKey: ['ctx', tenantId], queryFn: () => api<TenantCtx>(`/t/${tenantId}/context`), retry: false });
  const [siteId, setSiteIdState] = useState(() => localStorage.getItem(`site:${tenantId}`) ?? '');
  const setSiteId = (s: string) => { setSiteIdState(s); localStorage.setItem(`site:${tenantId}`, s); };

  if (q.isPending) return <PageSkeleton />;
  if (q.isError) {
    const e = q.error as ApiError;
    if (e.code === 'UNAUTHENTICATED') return <Navigate to={`/login?expired=1&returnTo=${encodeURIComponent(loc.pathname)}`} replace />;
    if (e.code === 'MFA_SETUP_REQUIRED' || e.code === 'MFA_REQUIRED') return <Navigate to={`/mfa?setup=1&returnTo=${encodeURIComponent(loc.pathname)}`} replace />;
    if (e.code === 'NO_ACCESS') return <Navigate to="/no-access" replace />;
    return <div className="center-page"><ErrorState error={e} onRetry={() => q.refetch()} /></div>;
  }
  const ctx = q.data!;
  const can = (...p: string[]) => p.some((x) => ctx.permissions.includes(x));
  const base = `/app/${tenantId}`;
  // Первый вход владельца — мастер настройки (можно вернуться к нему позже из обзора).
  if (!ctx.tenant.onboarding_completed_at && can('tenant.manage') && !loc.pathname.includes('/onboarding') && !sessionStorage.getItem(`skip-onb:${tenantId}`)) {
    return <Navigate to={`${base}/onboarding`} replace />;
  }
  const validSite = ctx.sites.some((s) => s.id === siteId) ? siteId : '';
  return (
    <WsCtx.Provider value={{ tenantId: tenantId!, ctx, can, base, siteId: validSite, setSiteId, refetch: () => q.refetch() }}>
      <Shell><Outlet /></Shell>
    </WsCtx.Provider>
  );
}

interface NavItem { to: string; label: string; icon: ReactNode; show: boolean; pending?: boolean; badge?: number; tour?: string }

function useNav(): { group?: string; items: NavItem[] }[] {
  const { ctx, can } = useWs();
  const admin = can('tenant.manage');
  const mod = (m: string) => ctx.modules.includes(m);
  // Модули этапов B–E: пока не подключены — видны только администратору с нейтральной пометкой (ТЗ §1).
  return [
    { items: [
      { to: '/dashboard', label: t('nav.overview'), icon: <LayoutDashboard />, show: true },
      { to: '/notifications', label: t('nav.notifications'), icon: <Bell />, show: true, badge: ctx.unreadNotifications },
      { to: '/problems', label: 'Очередь проблем', icon: <Siren />, show: can('rail.observe', 'svh.read', 'finance.read') },
    ] },
    { group: t('nav.ops'), items: [
      { to: '/svh', label: t('nav.svh'), icon: <Warehouse />, show: mod('SVH') && can('svh.read'), tour: 'nav-svh' },
      { to: '/rail', label: t('nav.rail'), icon: <TrainFront />, show: mod('RAIL') && can('rail.observe'), tour: 'nav-rail' },
      { to: '/bookings', label: t('nav.places'), icon: <LayoutGrid />, show: (mod('PLACES') || mod('RAIL')) && can('booking.read') },
    ] },
    { group: t('nav.directory'), items: [
      { to: '/clients', label: t('nav.clients'), icon: <Briefcase />, show: can('client.read'), tour: 'nav-clients' },
      { to: '/brokers', label: t('nav.brokers'), icon: <FileText />, show: can('client.read', 'broker.manage') },
      { to: '/client-requests', label: 'Заявки клиентов', icon: <Inbox />, show: can('client.manage', 'booking.create', 'booking.confirm', 'rail.reconcile', 'rail.confirm_event', 'payment.confirm', 'invoice.record') },
    ] },
    { group: t('nav.money'), items: [
      { to: '/finance', label: t('nav.finance'), icon: <Wallet />, show: can('finance.read', 'contract.manage', 'tariff.manage'), tour: 'nav-finance' },
      { to: '/reports', label: t('nav.reports'), icon: <ChartColumn />, show: can('report.read', 'report.finance.read', 'audit.read'), tour: 'nav-reports' },
    ] },
    { group: t('nav.admin'), items: [
      { to: '/settings/organization', label: t('nav.organization'), icon: <Building2 />, show: can('tenant.manage', 'legal.manage'), tour: 'nav-settings' },
      { to: '/settings/sites', label: t('nav.sites'), icon: <MapPin />, show: can('site.manage', 'resource.manage') },
      { to: '/settings/team', label: t('nav.team'), icon: <Users />, show: can('member.invite', 'member.manage', 'tenant.manage') },
      { to: '/settings/roles', label: t('nav.roles'), icon: <ShieldCheck />, show: can('tenant.manage', 'member.manage') },
      { to: '/audit', label: t('nav.audit'), icon: <History />, show: can('audit.read') },
    ] },
  ].map((g) => ({ ...g, items: g.items.filter((i) => i.show) })).filter((g) => g.items.length);
}

function Shell({ children }: { children: ReactNode }) {
  const { ctx, base } = useWs();
  const me = useMe();
  const nav = useNav();
  const loc = useLocation();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('sidebar') === 'collapsed');
  const [drawer, setDrawer] = useState(false);
  useEffect(() => setDrawer(false), [loc.pathname]);
  useEffect(() => localStorage.setItem('sidebar', collapsed ? 'collapsed' : 'open'), [collapsed]);
  const multi = (me.data?.workspaces?.length ?? 0) > 1;

  return (
    <div className={cx('shell', collapsed && 'collapsed', drawer && 'drawer-open')}>
      {drawer && <div className="overlay mobile-only" style={{ zIndex: 65 }} onClick={() => setDrawer(false)} />}
      <aside className="sidebar" aria-label="Навигация">
        <div className="row between"><Link to={`${base}/dashboard`} style={{ textDecoration: 'none' }}><Brand /></Link></div>
        <Link to={multi ? '/select-workspace' : `${base}/dashboard`} className="ws-switch" style={{ textDecoration: 'none' }} title={ctx.tenant.name}>
          <div className="ws-avatar">{initials(ctx.tenant.name)}</div>
          <div className="ws-meta flex-1 stack" style={{ minWidth: 0 }}>
            <strong className="small" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{ctx.tenant.name}</strong>
            <span className="xs fog" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{ctx.roles.map((r) => r.name).join(', ')}</span>
          </div>
          {multi && <Repeat size={15} className="fog ws-meta" aria-label="Сменить предприятие" />}
        </Link>
        <nav className="nav">
          {nav.map((g, i) => (
            <div key={i} className="stack gap-4">
              {g.group && <div className="nav-group">{g.group}</div>}
              {g.items.map((it) => (
                <NavLink key={it.to} to={`${base}${it.to}`} className={({ isActive }) => cx('nav-item', isActive && 'active', it.pending && 'pending')} title={it.label} data-tour={it.tour}>
                  {it.icon}<span className="nav-label">{it.label}</span>
                  {it.pending && <span className="nav-badge xs fog">скоро</span>}
                  {!!it.badge && <span className="nav-badge chip chip-accent" style={{ height: 20 }}>{it.badge}</span>}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <NavLink to={`${base}/profile`} className={({ isActive }) => cx('nav-item', isActive && 'active')} title={t('nav.profile')}><KeyRound /><span className="nav-label">{t('nav.profile')}</span></NavLink>
          <button className="nav-item desktop-only" style={{ border: 0, background: 'none', cursor: 'pointer', width: '100%' }} onClick={() => setCollapsed(!collapsed)} aria-label={collapsed ? 'Развернуть меню' : 'Свернуть меню'}>
            {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}<span className="nav-label">Свернуть</span>
          </button>
        </div>
      </aside>
      <div className="main">
        <Topbar onMenu={() => setDrawer(true)} />
        <TrainingBar />
        {ctx.support && (
          <div className="support-bar" role="status">
            <strong>Режим поддержки платформы — только просмотр</strong>
            <span>до {fmtDateTime(ctx.support.expiresAt)} · {ctx.support.reason}</span>
            <Link to={`/platform-admin/tenants/${ctx.tenant.id}`} className="btn btn-sm btn-secondary">Вернуться в админку</Link>
          </div>
        )}
        {children}
      </div>
      <BottomBar onMenu={() => setDrawer(true)} />
      <Tour />
      <WalkthroughPanel />
    </div>
  );
}

const CRUMB: Record<string, string> = {
  dashboard: t('nav.overview'), notifications: t('nav.notifications'), clients: t('nav.clients'), brokers: t('nav.brokers'), audit: t('nav.audit'),
  problems: 'Очередь проблем', 'client-requests': 'Заявки клиентов',
  profile: t('nav.profile'), onboarding: t('nav.onboarding'), organization: t('nav.organization'), sites: t('nav.sites'), team: t('nav.team'), roles: t('nav.roles'),
  settings: t('nav.settings'), module: 'Модули', svh: t('nav.svh'), rail: t('nav.rail'), places: t('nav.places'), finance: t('nav.finance'), reports: t('nav.reports'),
  arrivals: 'Прибытия', consignments: 'Партии', new: 'Новое', wagons: 'Вагоны', requests: 'Заявки', reconciliation: 'Перепись', weighings: 'Взвешивания', agreements: 'Соглашения', bookings: t('nav.places'),
};

function Topbar({ onMenu }: { onMenu: () => void }) {
  const { ctx, base, siteId, setSiteId } = useWs();
  const loc = useLocation();
  const nav = useNavigate();
  const parts = loc.pathname.replace(base, '').split('/').filter(Boolean);
  const me = useMe();
  const [menu, setMenu] = useState(false);
  return (
    <header className="topbar">
      <Button variant="ghost" className="btn-icon mobile-only" onClick={onMenu} aria-label="Открыть меню"><Menu /></Button>
      <nav className="crumbs flex-1" aria-label="Хлебные крошки">
        <Link to={`${base}/dashboard`} className="desktop-only">{ctx.tenant.name}</Link>
        {parts.map((p, i) => (
          <span key={i} className="row gap-4" style={{ minWidth: 0 }}>
            <span className="desktop-only" aria-hidden>/</span>
            <span className={i === parts.length - 1 ? 'cur' : ''}>{CRUMB[p] ?? (/^[0-9a-f-]{36}$/.test(p) ? 'Карточка' : p)}</span>
          </span>
        ))}
      </nav>
      {ctx.sites.length > 1 && (
        <select data-tour="site" className="select desktop-only" style={{ width: 220, height: 40, borderRadius: 12, borderColor: 'var(--ui-border)' }} value={siteId} onChange={(e) => setSiteId(e.target.value)} aria-label="Объект">
          <option value="">Все объекты</option>
          {ctx.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      )}
      <GlobalSearch />
      <span className="desktop-only"><QuickNewButton /></span>
      <Link to={`${base}/notifications`} data-tour="bell" className="btn btn-ghost btn-icon" style={{ position: 'relative' }} aria-label={`Уведомления${ctx.unreadNotifications ? `, непрочитанных: ${ctx.unreadNotifications}` : ''}`}>
        <Bell />{ctx.unreadNotifications > 0 && <span className="dot">{ctx.unreadNotifications}</span>}
      </Link>
      <div style={{ position: 'relative' }}>
        <button className="row gap-8" style={{ border: 0, background: 'none', cursor: 'pointer', padding: 2 }} onClick={() => setMenu(!menu)} aria-expanded={menu} aria-haspopup="menu">
          <span className="avatar">{initials(me.data?.user?.name ?? '?')}</span><ChevronDown size={16} className="fog desktop-only" />
        </button>
        {menu && (
          <>
            <div style={{ position: 'fixed', inset: 0, zIndex: 39 }} onClick={() => setMenu(false)} />
            <div className="pop" role="menu" style={{ right: 0, top: 46 }}>
              <div style={{ padding: '10px 12px' }} className="stack gap-4">
                <strong>{me.data?.user?.name}</strong><span className="small muted">{me.data?.user?.email}</span>
              </div>
              <hr className="divider" style={{ margin: '4px 0' }} />
              <Link className="pop-item" role="menuitem" to={`${base}/profile`} onClick={() => setMenu(false)}><KeyRound />Профиль и безопасность</Link>
              <button className="pop-item" role="menuitem" onClick={() => { setMenu(false); if (!loc.pathname.endsWith('/dashboard')) nav(`${base}/dashboard`); setTimeout(startTour, 400); }}><Compass />Как пользоваться кабинетом</button>
              <TrainingButton />
              {(me.data?.workspaces?.length ?? 0) > 1 && <Link className="pop-item" role="menuitem" to="/select-workspace"><Repeat />Сменить предприятие</Link>}
              {me.data?.user?.isPlatformAdmin && <Link className="pop-item" role="menuitem" to="/platform-admin"><Settings />Администрирование платформы</Link>}
              <button className="pop-item" role="menuitem" onClick={logout}><LogOut />Выйти</button>
            </div>
          </>
        )}
      </div>
    </header>
  );
}

function GlobalSearch() {
  const { tenantId, base } = useWs();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  const [debounced, setDebounced] = useState('');
  useEffect(() => { const h = setTimeout(() => setDebounced(q.trim()), 200); return () => clearTimeout(h); }, [q]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); ref.current?.focus(); } };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  const res = useQuery({ queryKey: ['search', tenantId, debounced], queryFn: () => api<{ items: any[] }>(`/t/${tenantId}/search?q=${encodeURIComponent(debounced)}`), enabled: debounced.length >= 2 });
  const actions = useQuickActions();
  const ql = q.trim().toLowerCase();
  const actionHits = ql.length >= 2 ? actions.filter((a) => a.label.toLowerCase().includes(ql) || a.words.split(' ').some((w) => w.startsWith(ql))).slice(0, 4) : [];
  const items = [...actionHits.map((a) => ({ type: 'action', id: a.key, title: a.label, subtitle: a.hint, link: a.to })), ...(res.data?.items ?? [])];
  const go = (link: string) => { setOpen(false); setQ(''); nav(`${base}${link}`); };
  const LABEL: Record<string, string> = { client: 'Клиент', site: 'Объект', resource: 'Ресурс', action: 'Действие' };
  return (
    <div className="search desktop-only" data-tour="search">
      <Search aria-hidden />
      <input ref={ref} className="input" placeholder="Клиент, путь или действие…" value={q} role="combobox" aria-expanded={open && debounced.length >= 2} aria-label="Глобальный поиск"
        onChange={(e) => { setQ(e.target.value); setOpen(true); setActive(0); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, items.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          if (e.key === 'Enter' && items[active]) go(items[active].link);
          if (e.key === 'Escape') { setOpen(false); ref.current?.blur(); }
        }} />
      {!q && <kbd>⌘K</kbd>}
      {open && debounced.length >= 2 && (
        <div className="pop" role="listbox" style={{ left: 0, right: 0, top: 46 }}>
          {res.isPending && !actionHits.length ? <div className="pop-item fog">{t('common.loading')}</div> : items.length ? items.map((it, i) => (
            <button key={it.type + it.id} className="pop-item" role="option" aria-selected={i === active} onMouseDown={() => go(it.link)}>
              <span className="tag" style={{ minWidth: 64, justifyContent: 'center' }}>{LABEL[it.type]}</span>
              <span className="flex-1 stack"><span>{it.title}</span>{it.subtitle && <span className="xs fog">{it.subtitle}</span>}</span>
              <ArrowRight />
            </button>
          )) : <div className="pop-item fog">Ничего не найдено</div>}
          <div className="xs fog" style={{ padding: '6px 12px' }}>Ищет клиентов, объекты, пути и действия. Попробуйте «перепись», «прибытие», «оплата».</div>
        </div>
      )}
    </div>
  );
}
