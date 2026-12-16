import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRight, Building2, CheckCircle2, ChevronRight, Eye, EyeOff, KeyRound, LogOut, Mail, ShieldCheck, TrainFront, Warehouse, LayoutGrid, Lock, Inbox, Copy } from 'lucide-react';
import { api, ApiError } from '../api';
import { useMe, refreshMe, nextRoute, logout, safeReturnTo, type Me } from '../auth';
import { Alert, Button, Checkbox, Chip, Input, Select, Textarea, PageSkeleton, initials, useForm, EmptyState, cx } from '../ui';
import { t, fmtDateTime } from '../i18n';

export function Brand({ compact }: { compact?: boolean }) {
  return (
    <div className="brand" aria-label={t('app.name')}>
      {/* Логотип ALBER из лендинга: в свёрнутом меню — знак, иначе — словесный знак */}
      <img className="brand-mark-svg brand-compact" src="/favicon.svg" alt="" aria-hidden style={{ display: compact ? 'block' : undefined }} />
      {!compact && <img className="brand-word brand-name" src="/alber.svg" alt={t('app.name')} />}
    </div>
  );
}

/** Редакционная раскладка в духе Awesomic: крупный заголовок слева, форма справа. */
export function AuthLayout({ title, lead, children }: { title: ReactNode; lead?: ReactNode; children: ReactNode }) {
  return (
    <div className="auth">
      <div className="auth-side">
        <Link to="/login" style={{ textDecoration: 'none' }}><Brand /></Link>
        <div className="auth-hero">
          <h2 className="auth-title">{title}</h2>
          {lead && <p className="auth-lead">{lead}</p>}
          <div className="auth-points">
            <span className="tag"><Warehouse size={14} style={{ marginRight: 6 }} />СВХ</span>
            <span className="tag"><TrainFront size={14} style={{ marginRight: 6 }} />Ж/д тупик</span>
            <span className="tag"><LayoutGrid size={14} style={{ marginRight: 6 }} />Места и брони</span>
          </div>
        </div>
        <div className="auth-foot desktop-only"><span>© {new Date().getFullYear()} {t('app.name')}</span><span>Казахстан</span></div>
      </div>
      <div className="auth-form-side">{children}</div>
    </div>
  );
}

export function PasswordInput(props: Parameters<typeof Input>[0]) {
  const [show, setShow] = useState(false);
  return (
    <Input {...props} type={show ? 'text' : 'password'}
      addon={<Button type="button" variant="ghost" className="btn-icon" onClick={() => setShow(!show)} aria-label={show ? 'Скрыть пароль' : 'Показать пароль'}>{show ? <EyeOff /> : <Eye />}</Button>} />
  );
}

// ── Вход ──
export function LoginPage() {
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const me = useMe();
  const returnTo = safeReturnTo(sp.get('returnTo'));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const m = useMutation({
    mutationFn: () => api<{ mfaPending: boolean }>('/auth/login', { body: { email, password, returnTo } }),
    onSuccess: async () => {
      const fresh = await api<Me>('/auth/me');
      await refreshMe();
      nav(nextRoute(fresh, returnTo), { replace: true });
    },
  });
  if (me.data?.user && !m.isPending && !m.isSuccess) return <Navigate to={nextRoute(me.data, returnTo)} replace />;
  const err = m.error as ApiError | null;
  const submit = (e: FormEvent) => { e.preventDefault(); m.mutate(); };
  return (
    <AuthLayout title={<>Вагоны, грузы и деньги — <span className="gray">в одном кабинете</span></>}
      lead="Вводите факт один раз — он появляется во всех связанных реестрах. Руководитель видит загрузку, сроки и расчёты с телефона.">
      <form className="auth-card" onSubmit={submit} noValidate>
        <div className="stack gap-8"><h1>Вход в кабинет</h1><p className="muted">Для сотрудников подключённых предприятий</p></div>
        {sp.get('expired') && !err && <Alert tone="warn">{t('error.UNAUTHENTICATED')}</Alert>}
        {sp.get('reset') && <Alert tone="ok">Пароль изменён. Войдите с новым паролем.</Alert>}
        {err && <Alert tone="err">{err.message}</Alert>}
        <Input label="Рабочий email" type="email" autoComplete="username" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        <PasswordInput label="Пароль" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <div className="row between"><Link to="/forgot-password" className="link small">Забыли пароль?</Link></div>
        <Button variant="primary" block loading={m.isPending} disabled={!email || !password} icon={<ArrowRight />}>Войти</Button>
        <hr className="divider" />
        <div className="stack gap-8 small">
          <span className="muted">Предприятие ещё не подключено?</span>
          <Link to="/connect" className="btn btn-secondary btn-block"><Building2 />Подключить предприятие</Link>
        </div>
        {import.meta.env.DEV && <Link to="/dev/mail" className="xs fog link" style={{ alignSelf: 'center' }}>Dev: почтовый ящик</Link>}
      </form>
    </AuthLayout>
  );
}

// ── Заявка на подключение ──
export function ConnectPage() {
  const f = useForm({ companyName: '', partyType: 'LEGAL', identifier: '', city: '', contactName: '', email: '', phone: '', comment: '' });
  const [modules, setModules] = useState<string[]>([]);
  const [consent, setConsent] = useState(false);
  const m = useMutation({
    mutationFn: () => api('/auth/connect-requests', { body: { ...f.values, modules, consent } }),
    onError: f.fromError,
  });
  const toggle = (k: string) => setModules((x) => (x.includes(k) ? x.filter((y) => y !== k) : [...x, k]));
  if (m.isSuccess) {
    return (
      <AuthLayout title={<>Заявка <span className="gray">отправлена</span></>}>
        <div className="auth-card">
          <div className="empty-icon" style={{ background: 'var(--ok-bg)', color: 'var(--ok-fg)' }}><CheckCircle2 /></div>
          <h1>Спасибо! Мы проверим заявку</h1>
          <p className="muted">Администратор платформы свяжется с контактным лицом и отправит приглашение владельцу на {f.values.email}. Доступ сотрудникам выдаёт владелец — по приглашениям.</p>
          <Link to="/login" className="btn btn-secondary">Вернуться ко входу</Link>
        </div>
      </AuthLayout>
    );
  }
  const err = m.error as ApiError | null;
  const MOD = [
    { k: 'SVH', icon: <Warehouse size={18} /> }, { k: 'RAIL', icon: <TrainFront size={18} /> }, { k: 'PLACES', icon: <LayoutGrid size={18} /> },
  ];
  return (
    <AuthLayout title={<>Подключите <span className="gray">своё предприятие</span></>}
      lead="СВХ и тупик могут работать отдельно или вместе. Подключение подтверждает администратор платформы, затем владелец получает приглашение.">
      <form className="auth-card auth-card-wide" onSubmit={(e) => { e.preventDefault(); m.mutate(); }} noValidate>
        <div className="stack gap-8"><h1>Заявка на подключение</h1><p className="muted">Ответим по рабочему email или телефону</p></div>
        {err && !Object.keys(err.fields).length && <Alert tone="err">{err.message}</Alert>}
        <div className="grid grid-2">
          <Input label="Наименование" required fieldClass="span-2" {...f.bind('companyName')} placeholder="ТОО «…»" />
          <Select label="Тип контрагента" options={[{ value: 'LEGAL', label: 'Юрлицо РК' }, { value: 'SOLE_PROPRIETOR', label: 'ИП РК' }, { value: 'FOREIGN', label: 'Иностранная компания' }]} {...f.bind('partyType')} />
          <Input label={f.values.partyType === 'FOREIGN' ? 'Идентификатор' : 'БИН / ИИН'} inputMode={f.values.partyType === 'FOREIGN' ? 'text' : 'numeric'} hint={f.values.partyType === 'FOREIGN' ? 'По стране регистрации' : '12 цифр'} {...f.bind('identifier')} />
          <Input label="Город" required {...f.bind('city')} />
          <Input label="Контактное лицо" required {...f.bind('contactName')} />
          <Input label="Рабочий email" type="email" required {...f.bind('email')} />
          <Input label="Телефон" type="tel" required {...f.bind('phone')} placeholder="+7" />
        </div>
        <div className="field">
          <span className="field-label">Нужные модули<span className="req">*</span></span>
          <div className="chips-select" role="group">
            {MOD.map((x) => <button key={x.k} type="button" className="chip-toggle" aria-pressed={modules.includes(x.k)} onClick={() => toggle(x.k)}>{x.icon}{t(`module.${x.k}`)}</button>)}
          </div>
          {f.errors.modules && <div className="field-error">{f.errors.modules}</div>}
        </div>
        <Textarea label="Комментарий" rows={3} {...f.bind('comment')} placeholder="Сколько путей, есть ли зона таможенного хранения, сколько сотрудников" />
        <Checkbox checked={consent} onChange={setConsent}>
          Согласен на обработку указанных данных для рассмотрения заявки. <span className="fog">(Текст согласия заменяется утверждённым юридическим документом до запуска.)</span>
        </Checkbox>
        <Button variant="primary" loading={m.isPending} disabled={!consent || !modules.length}>Отправить заявку</Button>
        <div className="small muted">Уже есть доступ? <Link to="/login" className="link">Войти</Link></div>
      </form>
    </AuthLayout>
  );
}

// ── Восстановление пароля ──
export function ForgotPage() {
  const [email, setEmail] = useState('');
  const m = useMutation({ mutationFn: () => api('/auth/forgot', { body: { email } }) });
  return (
    <AuthLayout title={<>Восстановим <span className="gray">доступ</span></>}>
      <form className="auth-card" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <h1>Восстановление пароля</h1>
        {m.isSuccess ? (
          <Alert tone="ok" title="Проверьте почту">Если аккаунт с таким email существует, мы отправили ссылку для смены пароля. Она действует 1 час.</Alert>
        ) : (
          <>
            <p className="muted">Укажите рабочий email — пришлём одноразовую ссылку.</p>
            {!!m.error && <Alert tone="err">{(m.error as ApiError).message}</Alert>}
            <Input label="Email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
            <Button variant="primary" loading={m.isPending} disabled={!email}>Отправить ссылку</Button>
          </>
        )}
        <Link to="/login" className="link small">← Ко входу</Link>
      </form>
    </AuthLayout>
  );
}

export function ResetPage() {
  const { token } = useParams();
  const nav = useNavigate();
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const m = useMutation({ mutationFn: () => api('/auth/reset', { body: { token, password: pw } }), onSuccess: () => nav('/login?reset=1', { replace: true }) });
  const mismatch = pw2.length > 0 && pw !== pw2;
  return (
    <AuthLayout title={<>Новый <span className="gray">пароль</span></>}>
      <form className="auth-card" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <h1>Смена пароля</h1>
        <p className="muted">После смены пароля все активные сессии будут завершены.</p>
        {!!m.error && <Alert tone="err">{(m.error as ApiError).message}</Alert>}
        <PasswordInput label="Новый пароль" autoComplete="new-password" hint="Не короче 10 символов" value={pw} onChange={(e) => setPw(e.target.value)} />
        <PasswordInput label="Повторите пароль" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} error={mismatch ? 'Пароли не совпадают' : undefined} />
        <Button variant="primary" loading={m.isPending} disabled={pw.length < 10 || pw !== pw2}>Сохранить пароль</Button>
      </form>
    </AuthLayout>
  );
}

// ── Приглашение ──
export function InvitePage() {
  const { token } = useParams();
  const nav = useNavigate();
  const me = useMe();
  const inv = useQuery({ queryKey: ['invite', token], queryFn: () => api<any>(`/auth/invitations/${token}`), retry: false });
  const [name, setName] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [terms, setTerms] = useState(false);
  useEffect(() => { if (inv.data?.name) setName(inv.data.name); }, [inv.data?.name]);
  const accept = useMutation({
    mutationFn: () => api<{ tenantId: string }>(`/auth/invitations/${token}/accept`, { body: { name, password: pw || undefined, acceptTerms: terms } }),
    onSuccess: async (r) => {
      const fresh = await api<Me>('/auth/me');
      await refreshMe();
      nav(nextRoute(fresh, `/app/${r.tenantId}/dashboard`), { replace: true });
    },
  });
  if (inv.isPending) return <PageSkeleton />;
  const d = inv.data;
  const bad = !d || d.state !== 'VALID';
  const msg: Record<string, [string, string]> = {
    INVALID: ['Приглашение не найдено', 'Проверьте ссылку из письма целиком.'],
    EXPIRED: ['Срок приглашения истёк', 'Попросите администратора предприятия отправить приглашение повторно.'],
    REVOKED: ['Приглашение отозвано', 'Обратитесь к администратору предприятия.'],
    ACCEPTED: ['Приглашение уже использовано', 'Войдите в аккаунт, которым приняли приглашение.'],
  };
  const err = accept.error as ApiError | null;
  const loggedAs = me.data?.user;
  return (
    <AuthLayout title={<>Вас пригласили <span className="gray">в рабочее пространство</span></>}>
      {bad ? (
        <div className="auth-card">
          <h1>{msg[d?.state ?? 'INVALID'][0]}</h1>
          <p className="muted">{msg[d?.state ?? 'INVALID'][1]}</p>
          <Link to="/login" className="btn btn-secondary">Ко входу</Link>
        </div>
      ) : (
        <form className="auth-card" onSubmit={(e) => { e.preventDefault(); accept.mutate(); }}>
          <div className="stack gap-8">
            <span className="xs fog">Предприятие</span>
            <h1>{d.tenantName}</h1>
            <div className="row gap-8 wrap">{d.roles.map((r: string) => <Chip key={r} tone="dark">{r}</Chip>)}</div>
            <span className="xs fog">Роль назначил администратор; изменить её может только он.</span>
          </div>
          <Input label="Email" value={d.email} readOnly />
          {err && <Alert tone="err">{err.message}{err.code === 'LOGIN_REQUIRED' && <> <Link className="link" to={`/login?returnTo=${encodeURIComponent('/select-workspace')}`}>Войти</Link></>}</Alert>}
          {d.userExists ? (
            loggedAs?.email?.toLowerCase() === d.email ? (
              <Alert tone="info">Вы вошли как {loggedAs?.email}. Приглашение будет добавлено к этому аккаунту.</Alert>
            ) : (
              <Alert tone="warn" title="У вас уже есть аккаунт">Войдите под {d.email}, затем снова откройте ссылку из письма.
                <div style={{ marginTop: 8 }}><Link className="btn btn-secondary btn-sm" to="/login">Войти</Link></div></Alert>
            )
          ) : (
            <>
              <Input label="Ваше имя" required value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
              <PasswordInput label="Придумайте пароль" required autoComplete="new-password" hint="Не короче 10 символов" value={pw} onChange={(e) => setPw(e.target.value)} />
              <PasswordInput label="Повторите пароль" required autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} error={pw2 && pw !== pw2 ? 'Пароли не совпадают' : undefined} />
            </>
          )}
          <Checkbox checked={terms} onChange={setTerms}>Принимаю условия использования и политику обработки данных <span className="fog">(утверждённые документы подключаются до запуска)</span></Checkbox>
          <Button variant="primary" loading={accept.isPending}
            disabled={!terms || (d.userExists ? loggedAs?.email?.toLowerCase() !== d.email : name.trim().length < 2 || pw.length < 10 || pw !== pw2)}>
            Принять приглашение
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}

// ── MFA: настройка и проверка ──
export function MfaPage() {
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const me = useMe();
  const [code, setCode] = useState('');
  const setupMode = !!me.data?.mfaSetupRequired && !me.data?.mfaPending;
  const setup = useQuery({ queryKey: ['mfa-setup'], queryFn: () => api<{ secret: string; qr: string }>('/auth/mfa/setup', { body: {} }), enabled: setupMode, staleTime: Infinity, retry: false });
  const m = useMutation({
    mutationFn: () => api(setupMode ? '/auth/mfa/enable' : '/auth/mfa/verify', { body: { code } }),
    onSuccess: async () => {
      const fresh = await api<Me>('/auth/me');
      await refreshMe();
      nav(nextRoute(fresh, sp.get('returnTo')), { replace: true });
    },
    onError: () => setCode(''),
  });
  if (me.isPending) return <PageSkeleton />;
  if (!me.data?.user) return <Navigate to="/login" replace />;
  if (!me.data.mfaPending && !me.data.mfaSetupRequired) return <Navigate to={nextRoute(me.data, sp.get('returnTo'))} replace />;
  return (
    <AuthLayout title={<>Двухфакторная <span className="gray">защита</span></>} lead="Для владельца, администраторов и финансовых полномочий вход подтверждается кодом из приложения-аутентификатора.">
      <form className="auth-card" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <div className="row gap-12"><div className="empty-icon"><ShieldCheck size={22} /></div><h1>{setupMode ? 'Настройте вход по коду' : 'Подтвердите вход'}</h1></div>
        {setupMode ? (
          <>
            <ol className="muted small stack gap-8" style={{ paddingLeft: 18, margin: 0 }}>
              <li>Установите приложение-аутентификатор (Google Authenticator, Microsoft Authenticator, 1Password и т. п.).</li>
              <li>Отсканируйте QR-код или введите ключ вручную.</li>
              <li>Введите 6-значный код из приложения.</li>
            </ol>
            {setup.isPending ? <div className="qr skeleton" /> : setup.data ? (
              <div className="row gap-16 wrap">
                <img className="qr" src={setup.data.qr} alt="QR-код для приложения-аутентификатора" />
                <div className="stack gap-8 flex-1" style={{ minWidth: 180 }}>
                  <span className="xs fog">Ключ для ручного ввода</span>
                  <code className="mono" style={{ wordBreak: 'break-all' }} data-testid="mfa-secret">{setup.data.secret.match(/.{1,4}/g)?.join(' ')}</code>
                  <Button type="button" size="sm" icon={<Copy />} onClick={() => navigator.clipboard?.writeText(setup.data!.secret)}>Скопировать</Button>
                </div>
              </div>
            ) : <Alert tone="err">{(setup.error as ApiError)?.message}</Alert>}
          </>
        ) : <p className="muted">Введите 6-значный код из приложения-аутентификатора для {me.data.user.email}.</p>}
        {!!m.error && <Alert tone="err">{(m.error as ApiError).message}</Alert>}
        <Input label="Код" className="code-input" inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code} onChange={(e) => setCode(e.target.value.replace(/[^\d]/g, '').slice(0, 6))} autoFocus />
        <Button variant="primary" loading={m.isPending} disabled={code.length !== 6} icon={<KeyRound />}>{setupMode ? 'Включить и продолжить' : 'Подтвердить'}</Button>
        <button type="button" className="link small" onClick={logout} style={{ alignSelf: 'flex-start' }}>Выйти из аккаунта</button>
      </form>
    </AuthLayout>
  );
}

// ── Выбор предприятия ──
export function SelectWorkspacePage() {
  const me = useMe();
  const nav = useNavigate();
  if (me.isPending) return <PageSkeleton />;
  const ws = me.data?.workspaces ?? [];
  const portals = me.data?.portals ?? [];
  const open = async (id: string) => {
    await api(`/auth/workspaces/${id}/touch`, { body: {} }).catch(() => {});
    nav(`/app/${id}/dashboard`);
  };
  return (
    <div className="center-page">
      <Brand />
      <div className="auth-card auth-card-wide">
        <div className="stack gap-8"><h1>{portals.length && !ws.length ? 'Выберите кабинет' : 'Выберите предприятие'}</h1><p className="muted">{me.data?.user?.email}</p></div>
        {portals.length > 0 && (
          <div className="stack gap-8">
            {ws.length > 0 && <span className="xs fog">Кабинеты клиента</span>}
            {portals.map((p) => (
              <button key={p.id} className="ws-card" onClick={() => nav(`/portal/${p.id}`)}>
                <div className="ws-avatar">{initials(p.clientName)}</div>
                <div className="flex-1 stack gap-4">
                  <div className="row gap-8 wrap"><strong>{p.clientName}</strong><Chip tone="accent">Кабинет клиента</Chip></div>
                  <span className="small muted">у предприятия «{p.tenantName}»</span>
                </div>
                <ChevronRight size={18} className="fog" />
              </button>
            ))}
            {ws.length > 0 && <span className="xs fog">Предприятия</span>}
          </div>
        )}
        {ws.length === 0 && portals.length === 0 ? (
          <EmptyState icon={<Lock size={22} />} title="Нет активных рабочих пространств" text="Попросите администратора предприятия отправить приглашение." />
        ) : ws.length === 0 ? null : (
          <div className="stack gap-8">
            {ws.map((w, i) => (
              <button key={w.id} className="ws-card" onClick={() => open(w.id)} disabled={w.status !== 'ACTIVE'}>
                <div className="ws-avatar">{initials(w.name)}</div>
                <div className="flex-1 stack gap-4">
                  <div className="row gap-8 wrap"><strong>{w.name}</strong>{i === 0 && w.lastUsedAt && <Chip>Последнее</Chip>}{w.status !== 'ACTIVE' && <Chip tone="warn">Приостановлено</Chip>}</div>
                  <span className="small muted">{w.roles.join(', ')}{w.sites.length ? ` · ${w.sites.join(', ')}` : ''}</span>
                </div>
                <ChevronRight size={18} className="fog" />
              </button>
            ))}
          </div>
        )}
        <div className="row between wrap gap-8">
          {me.data?.user?.isPlatformAdmin && <Link to="/platform-admin" className="link small">Администрирование платформы</Link>}
          <button className="link small" onClick={logout}><LogOut size={14} style={{ verticalAlign: -2 }} /> Сменить аккаунт</button>
        </div>
      </div>
    </div>
  );
}

export function NoAccessPage() {
  const me = useMe();
  return (
    <div className="center-page">
      <Brand />
      <div className="auth-card">
        <div className="empty-icon"><Lock size={22} /></div>
        <h1>Нет доступа</h1>
        <p className="muted">У аккаунта {me.data?.user?.email ?? ''} нет активного доступа к рабочему пространству — либо его отозвали, либо приглашение ещё не принято. Обратитесь к администратору своего предприятия.</p>
        <div className="row gap-8 wrap">
          <Button onClick={logout} icon={<LogOut />}>Сменить аккаунт</Button>
          <Link to="/connect" className="btn btn-ghost">Подключить предприятие</Link>
        </div>
      </div>
    </div>
  );
}

/** Только для разработки: письма из outbox (в production отправляются по SMTP). */
export function DevMailPage() {
  const q = useQuery({ queryKey: ['devmail'], queryFn: () => api<{ items: any[] }>('/dev/mail'), refetchInterval: 3000 });
  return (
    <div className="page page-narrow">
      <div className="row between"><Brand /><Link to="/login" className="link small">Ко входу</Link></div>
      <div className="stack gap-8"><h1 className="page-title">Dev: исходящая почта</h1><p className="page-sub">Письма, которые в production уйдут по SMTP. Страница недоступна в production-сборке.</p></div>
      <div className="card">
        {q.data?.items.length ? q.data.items.map((m) => (
          <div key={m.id} className="card-pad stack gap-8" style={{ borderBottom: '1px solid var(--ui-border)' }}>
            <div className="row between gap-8 wrap"><strong>{m.subject}</strong><span className="xs fog">{fmtDateTime(m.created_at)}</span></div>
            <div className="small muted"><Mail size={13} style={{ verticalAlign: -2 }} /> {m.to_email}</div>
            <div className="small">{m.body}</div>
            {m.link && <a className={cx('link', 'small')} href={m.link.replace(/^https?:\/\/[^/]+/, '')}>{m.link}</a>}
          </div>
        )) : <EmptyState icon={<Inbox size={22} />} title="Писем пока нет" />}
      </div>
    </div>
  );
}
