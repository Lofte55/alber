import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, Clock, LogOut, ShieldAlert } from 'lucide-react';
import { fmtNum } from './i18n';

/**
 * Визуальная занятость (skill dataviz): полосы заполненности (meter), схема путей, ряды по дням, сетка мест.
 * Цвет занятости — акцент ALBER; отклонения — статусные цвета, всегда с иконкой и подписью.
 */
export const VIZ = {
  accent: '#ff5800', accentSoft: '#ffc7a8', ink: '#27272a', track: '#f4f4f5', grid: '#e7e7e9', axis: '#98989f',
  warning: '#fbb315', serious: '#f18a59', critical: '#dc3c3d',
};
const pct = (used: number, cap: number) => (cap > 0 ? used / cap : 0);
const dd = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;

// ── Полоса заполненности ──
export function Meter({ label, used, capacity, unit, foot, href }: { label: ReactNode; used: number | null; capacity: number | null; unit?: string | null; foot?: ReactNode; href?: string }) {
  const known = used != null && capacity != null && capacity > 0;
  const p = known ? pct(used!, capacity!) : 0;
  const over = p > 1;
  const tone = over || p >= 0.9 ? VIZ.critical : VIZ.accent;
  const body = (
    <>
      <div className="meter-head">
        <span className="meter-label">{label}</span>
        <span className="meter-figure">{known ? <>{fmtNum(used, 1)} <span className="fog">из {fmtNum(capacity)} {unit}</span></> : <span className="fog">ёмкость не указана</span>}</span>
      </div>
      <div className="meter-track" role="meter" aria-valuemin={0} aria-valuemax={capacity ?? 0} aria-valuenow={used ?? 0} aria-label={typeof label === 'string' ? label : undefined}>
        <span style={{ width: `${Math.min(100, p * 100)}%`, background: tone }} />
      </div>
      <div className="meter-foot">
        {known && <span style={{ color: over || p >= 0.9 ? VIZ.critical : undefined }}>{over ? <><AlertTriangle size={12} /> переполнено · </> : p >= 0.9 ? <><AlertTriangle size={12} /> почти заполнено · </> : null}{Math.round(p * 100)}%</span>}
        {foot && <span className="fog">{foot}</span>}
      </div>
    </>
  );
  return href ? <Link to={href} className="meter">{body}</Link> : <div className="meter">{body}</div>;
}

// ── Схема путей ──
const WAGON_STATE: Record<string, { label: string; color: string; icon: ReactNode }> = {
  OK: { label: 'В норме', color: VIZ.ink, icon: null },
  REMOVAL: { label: 'Запрошена уборка', color: VIZ.warning, icon: <LogOut size={11} /> },
  INCIDENT: { label: 'Инцидент', color: VIZ.serious, icon: <ShieldAlert size={11} /> },
  OVERDUE: { label: 'Сверх нормы простоя', color: VIZ.critical, icon: <Clock size={11} /> },
};
export function TrackLegend() {
  return (
    <div className="viz-legend">
      {Object.values(WAGON_STATE).map((s) => <span key={s.label}><i style={{ background: s.color }} />{s.icon}{s.label}</span>)}
      <span><i className="free" />Свободно</span>
    </div>
  );
}
export function TrackSchema({ tracks, unplaced = [], wagonHref }: { tracks: any[]; unplaced?: any[]; wagonHref?: (visitId: string) => string }) {
  if (!tracks.length) return <div className="small fog">Пути не заведены</div>;
  return (
    <div className="tracks">
      {tracks.map((t) => {
        const cap = t.capacity ?? t.wagons.length;
        const slots = Math.max(cap, t.wagons.length);
        return (
          <div key={t.id} className="track-row">
            <span className="track-code" title={t.name}>{t.code}</span>
            <div className="track-slots" style={{ gridTemplateColumns: `repeat(${Math.max(slots, 1)}, minmax(0, 1fr))` }}>
              {Array.from({ length: slots }, (_, i) => {
                const w = t.wagons[i];
                const over = i >= cap;
                if (!w) return <span key={i} className="slot free" aria-label="Свободно" />;
                const s = WAGON_STATE[w.state] ?? WAGON_STATE.OK;
                const tip = [w.number, w.client, w.daysOnSite != null && `${w.daysOnSite} сут.${w.stayLimit ? ` при норме ${w.stayLimit}` : ''}`, s.label, over && 'сверх ёмкости пути'].filter(Boolean).join(' · ');
                const cls = `slot busy${over ? ' over' : ''}`;
                const inner = <>{s.icon}</>;
                return w.visitId && wagonHref
                  ? <Link key={i} to={wagonHref(w.visitId)} className={cls} style={{ background: s.color }} title={tip} aria-label={tip}>{inner}</Link>
                  : <span key={i} className={cls} style={{ background: s.color }} title={tip} aria-label={tip}>{inner}</span>;
              })}
            </div>
            <span className="track-count">{t.wagons.length}{t.capacity != null && <span className="fog"> / {t.capacity}</span>}</span>
          </div>
        );
      })}
      {unplaced.length > 0 && <div className="xs fog">Без пути: {unplaced.length} ваг.</div>}
    </div>
  );
}

/** Ширина контейнера в пикселях: график рисуется в реальных пикселях, чтобы подписи не сжимались. */
function useWidth<T extends HTMLElement>(fallback = 640) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(fallback);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

// ── Ряд по дням: линия с подложкой + пунктир ёмкости, наведение показывает день ──
export function TrendChart({ dates, values, capacity, label, height = 160 }: { dates: string[]; values: number[]; capacity?: number | null; label: string; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const [box, W] = useWidth<HTMLDivElement>();
  const H = height, L = 28, R = 12, T = 12, B = 22;
  const max = Math.max(1, capacity ?? 0, ...values) * 1.1;
  const x = (i: number) => L + (i * (W - L - R)) / Math.max(1, dates.length - 1);
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${x(i)},${y(v)}`).join('');
  const ticks = [0, Math.round(max / 2), Math.round(max * 0.9)];
  return (
    <div className="trend" ref={box} onMouseLeave={() => setHover(null)}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}: ${values.map((v, i) => `${dd(dates[i])} — ${v}`).join(', ')}`}
        onMouseMove={(e) => { const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect(); const px = ((e.clientX - r.left) / r.width) * W; setHover(Math.max(0, Math.min(dates.length - 1, Math.round(((px - L) / (W - L - R)) * (dates.length - 1))))); }}>
        {ticks.map((t) => <g key={t}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke={VIZ.grid} /><text x={L - 6} y={y(t) + 4} textAnchor="end" fontSize="10" fill={VIZ.axis}>{t}</text></g>)}
        {capacity != null && <g><line x1={L} x2={W - R} y1={y(capacity)} y2={y(capacity)} stroke={VIZ.axis} strokeWidth="1.5" strokeDasharray="6 4" /><text x={W - R} y={y(capacity) - 4} textAnchor="end" fontSize="10" fill={VIZ.axis}>вместимость {capacity}</text></g>}
        <path d={`${line}L${x(values.length - 1)},${y(0)}L${x(0)},${y(0)}Z`} fill={VIZ.accent} opacity="0.1" />
        <path d={line} fill="none" stroke={VIZ.accent} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        {dates.map((d, i) => (i % Math.ceil(dates.length / 7) === 0 || i === dates.length - 1) && <text key={d} x={x(i)} y={H - 6} textAnchor="middle" fontSize="10" fill={VIZ.axis}>{dd(d)}</text>)}
        {hover != null && <g><line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} stroke={VIZ.axis} /><circle cx={x(hover)} cy={y(values[hover])} r="4.5" fill={VIZ.accent} stroke="#fff" strokeWidth="2" /></g>}
        {hover == null && <circle cx={x(values.length - 1)} cy={y(values.at(-1) ?? 0)} r="4.5" fill={VIZ.accent} stroke="#fff" strokeWidth="2" />}
      </svg>
      <div className="trend-tip">{hover != null ? <><b>{dd(dates[hover])}</b> · {label.toLowerCase()}: {values[hover]}</> : <><b>сегодня</b> · {label.toLowerCase()}: {values.at(-1)}</>}</div>
    </div>
  );
}

// ── Два ряда по дням столбиками (подача/уборка, прибытия/выдачи) ──
export function DailyBars({ dates, a, b, labels }: { dates: string[]; a: number[]; b: number[]; labels: [string, string] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...a, ...b);
  const col = [VIZ.accent, VIZ.ink];
  return (
    <div>
      <div className="viz-legend"><span><i style={{ background: col[0] }} />{labels[0]} · {a.reduce((s, v) => s + v, 0)}</span><span><i style={{ background: col[1] }} />{labels[1]} · {b.reduce((s, v) => s + v, 0)}</span></div>
      <div className="dbars" onMouseLeave={() => setHover(null)} role="img" aria-label={`${labels[0]} и ${labels[1]} по дням`}>
        {dates.map((d, i) => (
          <div key={d} className="dbar" onMouseEnter={() => setHover(i)} title={`${dd(d)}: ${labels[0].toLowerCase()} ${a[i]}, ${labels[1].toLowerCase()} ${b[i]}`}>
            <div className="dbar-pair">
              <span style={{ height: `${(a[i] / max) * 100}%`, background: col[0] }} />
              <span style={{ height: `${(b[i] / max) * 100}%`, background: col[1] }} />
            </div>
            <span className="dbar-x">{i % Math.ceil(dates.length / 7) === 0 || i === dates.length - 1 ? dd(d) : ''}</span>
          </div>
        ))}
      </div>
      <div className="trend-tip">{hover != null ? <><b>{dd(dates[hover])}</b> · {labels[0].toLowerCase()}: {a[hover]} · {labels[1].toLowerCase()}: {b[hover]}</> : 'Наведите на день'}</div>
    </div>
  );
}

// ── Список значений с полосами (стадии партий) ──
export function BarList({ items }: { items: { label: string; value: number; tone?: 'critical'; href?: string }[] }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <div className="barlist">
      {items.map((it) => {
        const row = (
          <>
            <span className="bl-label">{it.tone === 'critical' && <AlertTriangle size={12} color={VIZ.critical} />} {it.label}</span>
            <span className="bl-track"><span style={{ width: `${(it.value / max) * 100}%`, background: it.tone === 'critical' ? VIZ.critical : VIZ.accent }} /></span>
            <span className="bl-value">{it.value}</span>
          </>
        );
        return it.href ? <Link key={it.label} to={it.href} className="bl-row">{row}</Link> : <div key={it.label} className="bl-row">{row}</div>;
      })}
    </div>
  );
}

// ── Сетка мест на неделю ──
const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
export function WeekGrid({ week, resources }: { week: string[]; resources: any[] }) {
  if (!resources.length) return <div className="small fog">Нет мест и броней на неделю</div>;
  return (
    <div>
      <div className="viz-legend"><span><i style={{ background: VIZ.accent }} />Подтверждена / используется</span><span><i style={{ background: VIZ.accentSoft }} />Резерв</span><span><i className="free" />Свободно</span></div>
      <div className="wgrid" style={{ gridTemplateColumns: `64px repeat(${week.length}, minmax(0, 1fr))` }}>
        <span />
        {week.map((d) => <span key={d} className="wg-h">{WD[new Date(`${d}T00:00:00Z`).getUTCDay()]}<br />{dd(d)}</span>)}
        {resources.map((r) => [
          <span key={r.id} className="wg-r" title={r.name}>{r.code}</span>,
          ...r.days.map((c: any, i: number) => {
            const tip = c ? `${r.code}, ${dd(week[i])}: ${c.status === 'HOLD' ? 'резерв' : c.status === 'IN_USE' ? 'используется' : 'подтверждена'}${c.client ? ` — ${c.client}` : ''}${c.share < 1 ? ` · занято ${Math.round(c.share * 100)}%` : ''}` : `${r.code}, ${dd(week[i])}: свободно`;
            return (
              <span key={`${r.id}-${i}`} className="wg-c" title={tip} aria-label={tip}>
                {c && <span style={{ height: `${Math.max(20, c.share * 100)}%`, background: c.status === 'HOLD' ? VIZ.accentSoft : VIZ.accent }} />}
              </span>
            );
          }),
        ])}
      </div>
    </div>
  );
}
