import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode, type InputHTMLAttributes, type SelectHTMLAttributes, type TextareaHTMLAttributes, type ButtonHTMLAttributes } from 'react';
import { AlertTriangle, CheckCircle2, CircleDashed, Info, LoaderCircle, RefreshCw, ShieldCheck, Ban, WifiOff, X, Lock } from 'lucide-react';
import { ApiError } from './api';
import { t } from './i18n';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

// ── Кнопка ──
type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; size?: 'sm' | 'md'; loading?: boolean; icon?: ReactNode; block?: boolean };
export function Button({ variant = 'secondary', size = 'md', loading, icon, block, children, className, disabled, ...rest }: BtnProps) {
  return (
    <button className={cx('btn', `btn-${variant}`, size === 'sm' && 'btn-sm', block && 'btn-block', className)} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {loading ? <LoaderCircle className="spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

// ── Поля ──
interface FieldProps { label?: ReactNode; hint?: ReactNode; error?: string; required?: boolean; children: (id: string, describedBy?: string) => ReactNode; className?: string }
export function Field({ label, hint, error, required, children, className }: FieldProps) {
  const id = useId();
  const desc = error ? `${id}-err` : hint ? `${id}-hint` : undefined;
  return (
    <div className={cx('field', className)}>
      {label && <label className="field-label" htmlFor={id}>{label}{required && <span className="req" aria-hidden>*</span>}</label>}
      {children(id, desc)}
      {error ? <div className="field-error" id={`${id}-err`} role="alert"><AlertTriangle size={14} aria-hidden />{error}</div> : hint ? <div className="field-hint" id={`${id}-hint`}>{hint}</div> : null}
    </div>
  );
}
type InputProps = InputHTMLAttributes<HTMLInputElement> & { label?: ReactNode; hint?: ReactNode; error?: string; addon?: ReactNode; fieldClass?: string };
export function Input({ label, hint, error, required, addon, fieldClass, className, ...rest }: InputProps) {
  return (
    <Field label={label} hint={hint} error={error} required={required} className={fieldClass}>
      {(id, d) => addon ? (
        <div className="input-wrap"><input id={id} className={cx('input', className)} aria-invalid={!!error || undefined} aria-describedby={d} required={required} {...rest} /><span className="input-addon">{addon}</span></div>
      ) : <input id={id} className={cx('input', className)} aria-invalid={!!error || undefined} aria-describedby={d} required={required} {...rest} />}
    </Field>
  );
}
type SelectProps = SelectHTMLAttributes<HTMLSelectElement> & { label?: ReactNode; hint?: ReactNode; error?: string; options: { value: string; label: string }[]; placeholder?: string; fieldClass?: string };
export function Select({ label, hint, error, required, options, placeholder, fieldClass, ...rest }: SelectProps) {
  return (
    <Field label={label} hint={hint} error={error} required={required} className={fieldClass}>
      {(id, d) => (
        <select id={id} className="select" aria-invalid={!!error || undefined} aria-describedby={d} required={required} {...rest}>
          {placeholder !== undefined && <option value="">{placeholder}</option>}
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      )}
    </Field>
  );
}
type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & { label?: ReactNode; hint?: ReactNode; error?: string; fieldClass?: string };
export function Textarea({ label, hint, error, required, fieldClass, ...rest }: TextareaProps) {
  return (
    <Field label={label} hint={hint} error={error} required={required} className={fieldClass}>
      {(id, d) => <textarea id={id} className="textarea" aria-invalid={!!error || undefined} aria-describedby={d} required={required} {...rest} />}
    </Field>
  );
}
export function Checkbox({ checked, onChange, children, disabled }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; disabled?: boolean }) {
  return <label className="check"><input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /><span>{children}</span></label>;
}

// ── Статусы ──
export function Chip({ tone = 'info', icon, children }: { tone?: 'ok' | 'warn' | 'err' | 'info' | 'dark' | 'accent'; icon?: ReactNode; children: ReactNode }) {
  return <span className={cx('chip', tone !== 'info' && `chip-${tone}`)}>{icon}{children}</span>;
}
export const OkChip = ({ children }: { children: ReactNode }) => <Chip tone="ok" icon={<CheckCircle2 aria-hidden />}>{children}</Chip>;
export const WarnChip = ({ children }: { children: ReactNode }) => <Chip tone="warn" icon={<AlertTriangle aria-hidden />}>{children}</Chip>;
export const ErrChip = ({ children }: { children: ReactNode }) => <Chip tone="err" icon={<Ban aria-hidden />}>{children}</Chip>;
export const NeutralChip = ({ children }: { children: ReactNode }) => <Chip icon={<CircleDashed aria-hidden />}>{children}</Chip>;

export function Alert({ tone = 'info', title, children, action }: { tone?: 'info' | 'warn' | 'err' | 'ok'; title?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  const Icon = tone === 'ok' ? CheckCircle2 : tone === 'info' ? Info : AlertTriangle;
  return (
    <div className={cx('alert', tone !== 'info' && `alert-${tone}`)} role={tone === 'err' ? 'alert' : 'status'}>
      <Icon aria-hidden />
      <div className="flex-1 stack gap-4">{title && <div className="alert-title">{title}</div>}{children && <div>{children}</div>}</div>
      {action}
    </div>
  );
}

// ── Состояния экранов ──
export function EmptyState({ icon, title, text, action }: { icon?: ReactNode; title: string; text?: ReactNode; action?: ReactNode }) {
  return <div className="empty"><div className="empty-icon">{icon ?? <CircleDashed size={22} />}</div><div className="empty-title">{title}</div>{text && <div className="empty-text">{text}</div>}{action}</div>;
}
export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const e = error instanceof ApiError ? error : null;
  if (e?.status === 403) return <EmptyState icon={<Lock size={22} />} title="Нет доступа" text={e.message} />;
  return (
    <EmptyState
      icon={e?.code === 'NETWORK' ? <WifiOff size={22} /> : <AlertTriangle size={22} />}
      title={e?.code === 'NETWORK' ? 'Нет соединения' : 'Не удалось загрузить'}
      text={<>{e?.message ?? t('error.SERVER_ERROR')}{(e as any)?.details?.reqId && <div className="xs fog mono">ID: {(e as any).details.reqId}</div>}</>}
      action={onRetry && <Button size="sm" icon={<RefreshCw />} onClick={onRetry}>{t('common.retry')}</Button>}
    />
  );
}
export function Skeleton({ h = 16, w = '100%', r }: { h?: number; w?: number | string; r?: number }) {
  return <div className="skeleton" style={{ height: h, width: w, borderRadius: r }} aria-hidden />;
}
export function TableSkeleton({ rows = 5 }: { rows?: number }) {
  return <div className="stack gap-12 card-pad" aria-busy="true" aria-label={t('common.loading')}>{Array.from({ length: rows }, (_, i) => <Skeleton key={i} h={20} w={`${90 - (i % 3) * 15}%`} />)}</div>;
}
export function PageSkeleton() {
  return (
    <div className="page" aria-busy="true" aria-label={t('common.loading')}>
      <Skeleton h={34} w={280} /><Skeleton h={16} w={420} />
      <div className="grid grid-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} h={128} r={20} />)}</div>
      <Skeleton h={280} r={20} />
    </div>
  );
}

export function PageHeader({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return <div className="page-head"><div className="flex-1"><h1 className="page-title">{title}</h1>{sub && <p className="page-sub">{sub}</p>}</div>{actions && <div className="row gap-8 wrap">{actions}</div>}</div>;
}

// ── Drawer и подтверждение ──
function useEsc(onClose: () => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
}
function useFocusTrap(open: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const first = el?.querySelector<HTMLElement>('input:not([type=hidden]), select, textarea, button:not([data-close])');
    (first ?? el)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !el) return;
      const items = [...el.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled), select, textarea, [tabindex]:not([tabindex="-1"])')];
      if (!items.length) return;
      const [a, z] = [items[0], items[items.length - 1]];
      if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
      else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [open]);
  return ref;
}
export function Drawer({ open, onClose, title, sub, children, footer, dirty }: { open: boolean; onClose: () => void; title: ReactNode; sub?: ReactNode; children: ReactNode; footer?: ReactNode; dirty?: boolean }) {
  const close = useCallback(() => { if (!dirty || window.confirm(t('common.unsaved'))) onClose(); }, [dirty, onClose]);
  useEsc(close);
  const ref = useFocusTrap(open);
  if (!open) return null;
  return (
    <>
      <div className="overlay" onClick={close} />
      <div className="drawer" role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined} ref={ref} tabIndex={-1}>
        <div className="drawer-head"><div><div className="section-title">{title}</div>{sub && <div className="small muted" style={{ marginTop: 4 }}>{sub}</div>}</div><Button variant="ghost" className="btn-icon" onClick={close} aria-label={t('common.close')} data-close><X /></Button></div>
        <div className="drawer-body">{children}</div>
        {footer && <div className="drawer-foot">{footer}</div>}
      </div>
    </>
  );
}

/** Подтверждение опасного действия с обязательной причиной. */
export function ConfirmDialog({ open, title, text, confirmLabel, reasonLabel, onConfirm, onClose, loading, error }: {
  open: boolean; title: string; text?: ReactNode; confirmLabel: string; reasonLabel?: string; loading?: boolean; error?: string;
  onConfirm: (reason: string) => void; onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  useEsc(onClose);
  const ref = useFocusTrap(open);
  useEffect(() => { if (open) setReason(''); }, [open]);
  if (!open) return null;
  const needReason = !!reasonLabel;
  return (
    <>
      <div className="overlay" onClick={onClose} />
      <div className="dialog" role="alertdialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="section-title">{title}</div>
        {text && <div className="muted">{text}</div>}
        {needReason && <Textarea label={reasonLabel} required value={reason} onChange={(e) => setReason(e.target.value)} rows={3} />}
        {error && <Alert tone="err">{error}</Alert>}
        <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={loading} disabled={needReason && reason.trim().length < 3} onClick={() => onConfirm(reason.trim())}>{confirmLabel}</Button>
        </div>
      </div>
    </>
  );
}

// ── Тосты ──
const ToastCtx = createContext<(msg: string, tone?: 'ok' | 'err') => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<{ id: number; msg: string; tone: 'ok' | 'err' }[]>([]);
  const push = useCallback((msg: string, tone: 'ok' | 'err' = 'ok') => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { id, msg, tone }]);
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), 4200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">{items.map((i) => <div key={i.id} className={cx('toast', i.tone === 'err' && 'err')}>{i.tone === 'ok' ? <CheckCircle2 /> : <AlertTriangle />}{i.msg}</div>)}</div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

export function Stepper({ steps, current, onSelect }: { steps: string[]; current: number; onSelect?: (i: number) => void }) {
  return (
    <div className="stepper" role="list">
      {steps.map((s, i) => (
        <button key={s} type="button" role="listitem" className={cx('step', i < current && 'done', i === current && 'current')} onClick={() => onSelect?.(i)} aria-current={i === current ? 'step' : undefined}>
          <div className="step-bar" /><div className="step-label">{i + 1}. {s}</div>
        </button>
      ))}
    </div>
  );
}

export function MfaBadge({ on }: { on: boolean }) {
  return on ? <Chip tone="ok" icon={<ShieldCheck aria-hidden />}>MFA</Chip> : <Chip icon={<CircleDashed aria-hidden />}>Без MFA</Chip>;
}

export const initials = (s: string) => s.replace(/[«»"()]/g, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

/** Простое состояние формы с ошибками полей от сервера. */
export function useForm<T extends Record<string, any>>(initial: T) {
  const [values, setValues] = useState<T>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const set = <K extends keyof T>(k: K, v: T[K]) => { setValues((p) => ({ ...p, [k]: v })); setDirty(true); setErrors((e) => ({ ...e, [k as string]: '' })); };
  const bind = (k: keyof T) => ({ value: (values[k] ?? '') as string, onChange: (e: { target: { value: string } }) => set(k, e.target.value as any), error: errors[k as string] || undefined });
  const fromError = (e: unknown) => { if (e instanceof ApiError) setErrors(e.fields); };
  const reset = (v: T) => { setValues(v); setErrors({}); setDirty(false); };
  return { values, set, bind, errors, setErrors, fromError, dirty, setDirty, reset };
}

export function useUnsavedGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);
}
