import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { ErrorState, Skeleton } from '../ui';
import { fmtNum } from '../i18n';
import { BarList, DailyBars, Meter, TrackLegend, TrackSchema, TrendChart, WeekGrid } from '../viz';

/** Блоки визуальной занятости. Данные — GET /t/:id/analytics (или /platform/tenants/:id/analytics для админки). */
export function useAnalytics(url: string, key: unknown[]) {
  return useQuery({ queryKey: ['analytics', ...key], queryFn: () => api<any>(url), refetchInterval: 120_000 });
}

const STAGE_LABEL: Record<string, string> = {
  WAITING_DOCUMENTS: 'Ждут документов', WAITING_UNLOAD: 'Ждут выгрузки', WAITING_RELEASE: 'Ждут выпуска',
  WAITING_PAYMENT: 'Ждут оплаты', READY: 'Готовы к выдаче', PROBLEM: 'Проблемы',
};
const ZONE_FOOT = (z: any) => z.measure === 'VEHICLES' ? `машин в зоне · партий на хранении: ${z.consignments}`
  : z.measure === 'AREA' ? `партий: ${z.consignments} · ${fmtNum(z.weightKg / 1000, 1)} т${z.withoutArea ? ` · без площади: ${z.withoutArea}` : ''}` : `партий: ${z.consignments}`;

function Loading() { return <div className="viz-grid"><Skeleton h={220} r={20} /><Skeleton h={220} r={20} /></div>; }

export function RailOccupancy({ a, wagonHref }: { a: any; wagonHref?: (id: string) => string }) {
  const [range, setRange] = useState<'14' | '7'>('14');
  if (!a?.rail) return null;
  const r = a.rail;
  const n = range === '7' ? 7 : r.series.length;
  const s = r.series.slice(-n);
  const onSite = r.tracks.reduce((x: number, t: any) => x + t.wagons.length, 0) + r.unplaced.length;
  return (
    <div className="stack gap-16">
      <div className="card">
        <div className="card-head"><div><div className="card-title">Схема путей</div><div className="card-sub">Клетка — место под вагон, цвет — клиент. Наведите, чтобы увидеть вагон{wagonHref ? '; клик — карточка' : ''}. Участки пути задаются в «Настройки → Объекты и ресурсы».</div></div>
          <span className="metric-figure">{onSite}{r.capacity != null && <span className="fog"> / {r.capacity}</span>}</span></div>
        <div style={{ padding: '16px 24px 20px' }}><TrackLegend clients={r.clients} noClient={r.noClient} /><TrackSchema tracks={r.tracks} unplaced={r.unplaced} wagonHref={wagonHref} /></div>
      </div>
      <div className="card">
        <div className="card-head"><div><div className="card-title">Вагонов на объекте</div><div className="card-sub">По датам подачи и уборки</div></div>
          <div className="tabs">{(['7', '14'] as const).map((v) => <button key={v} className="tab" aria-selected={range === v} onClick={() => setRange(v)}>{v} дн.</button>)}</div></div>
        <div style={{ padding: '12px 24px 20px' }} className="stack gap-16">
          <TrendChart dates={s.map((x: any) => x.date)} values={s.map((x: any) => x.onSite)} capacity={r.capacity} label="Вагонов на объекте" />
          <DailyBars dates={s.map((x: any) => x.date)} a={s.map((x: any) => x.supplied)} b={s.map((x: any) => x.removed)} labels={['Подано', 'Убрано']} />
        </div>
      </div>
    </div>
  );
}

export function SvhOccupancy({ a, stageHref }: { a: any; stageHref?: (stage: string) => string }) {
  if (!a?.svh) return null;
  const v = a.svh;
  const busyGates = v.gates.filter((g: any) => g.busy).length;
  return (
    <>
      <div className="meters">
        {v.zones.map((z: any) => <Meter key={z.id} label={`${z.code} · ${z.name}`} used={z.used} capacity={z.capacity} unit={z.measure === 'VEHICLES' ? 'машиномест' : z.unit} foot={ZONE_FOOT(z)} />)}
        {v.gates.length > 0 && <Meter label="Ворота" used={busyGates} capacity={v.gates.length} unit="" foot={v.gates.map((g: any) => `${g.code}: ${g.busy ? 'занято' : 'свободно'}`).join(' · ')} />}
      </div>
      <div className="viz-grid">
        <div className="card">
          <div className="card-head"><div><div className="card-title">Партии по стадиям</div><div className="card-sub">Где сейчас грузы для СВХ{v.onwardTransit ? ` · транзитом дальше: ${v.onwardTransit}` : ''}</div></div></div>
          <div style={{ padding: '16px 24px 20px' }}>
            <BarList items={v.stages.map((s: any) => ({ label: STAGE_LABEL[s.stage] ?? s.stage, value: s.count, tone: s.stage === 'PROBLEM' ? 'critical' as const : undefined, href: stageHref?.(s.stage) }))} />
          </div>
        </div>
        <div className="card">
          <div className="card-head"><div><div className="card-title">Прибытия и выдачи</div><div className="card-sub">За {a.days} дней</div></div></div>
          <div style={{ padding: '12px 24px 20px' }}><DailyBars dates={v.series.map((x: any) => x.date)} a={v.series.map((x: any) => x.arrivals)} b={v.series.map((x: any) => x.issued)} labels={['Прибыло', 'Выдано']} /></div>
        </div>
      </div>
    </>
  );
}

export function PlacesWeek({ a }: { a: any }) {
  if (!a?.places) return null;
  return (
    <div className="card">
      <div className="card-head"><div><div className="card-title">Места на неделю</div><div className="card-sub">Брони по дням; для делимых ресурсов высота — доля занятой ёмкости</div></div></div>
      <div style={{ padding: '16px 24px 20px', overflowX: 'auto' }}><WeekGrid week={a.places.week} resources={a.places.resources} /></div>
    </div>
  );
}

export function RailOccupancyLive({ tenantId, filter, base }: { tenantId: string; filter: string; base: string }) {
  const q = useAnalytics(`/t/${tenantId}/analytics?${filter}`, [tenantId, filter]);
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  return <RailOccupancy a={q.data} wagonHref={(id) => `${base}/rail/wagons/${id}`} />;
}

const STAGE_TAB: Record<string, string> = { WAITING_DOCUMENTS: 'clearance', WAITING_UNLOAD: 'unload', WAITING_RELEASE: 'release', WAITING_PAYMENT: 'release', READY: 'release', PROBLEM: 'problems' };
export function SvhOccupancyLive({ tenantId, filter, base }: { tenantId: string; filter: string; base: string }) {
  const q = useAnalytics(`/t/${tenantId}/analytics?${filter}`, [tenantId, filter]);
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  return <SvhOccupancy a={q.data} stageHref={(s) => `${base}/svh?tab=${STAGE_TAB[s] ?? 'all'}`} />;
}

/** Сводка: компактная занятость по каждому модулю. */
export function DashboardOccupancy({ tenantId, base }: { tenantId: string; base: string }) {
  const q = useAnalytics(`/t/${tenantId}/analytics`, [tenantId, 'all']);
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const a = q.data;
  if (!a.rail && !a.svh && !a.places) return null;
  const rail = a.rail;
  const onSite = rail ? rail.tracks.reduce((x: number, t: any) => x + t.wagons.length, 0) + rail.unplaced.length : 0;
  const placesToday = a.places ? a.places.resources.filter((r: any) => r.days[0]).length : 0;
  return (
    <section className="stack gap-12" aria-label="Занятость">
      <div className="row" style={{ justifyContent: 'space-between' }}><h2 className="section-title">Занятость сейчас</h2></div>
      <div className="meters">
        {rail && <Meter label="Ж/д тупик · вагоны" used={onSite} capacity={rail.capacity} unit="мест" foot={`путей: ${rail.tracks.length}`} href={`${base}/rail`} />}
        {a.svh?.zones.map((z: any) => <Meter key={z.id} label={`СВХ · ${z.name}`} used={z.used} capacity={z.capacity} unit={z.measure === 'VEHICLES' ? 'машиномест' : z.unit} foot={ZONE_FOOT(z)} href={`${base}/svh`} />)}
        {a.places && a.places.resources.length > 0 && <Meter label="Места · занято сегодня" used={placesToday} capacity={a.places.resources.length} unit="мест" foot="по броням" href={`${base}/bookings`} />}
      </div>
      {rail && (
        <div className="card">
          <div className="card-head"><div><div className="card-title">Пути</div></div><Link to={`${base}/rail`} className="btn btn-ghost btn-sm">Открыть тупик</Link></div>
          <div style={{ padding: '16px 24px 20px' }}><TrackLegend clients={rail.clients} noClient={rail.noClient} /><TrackSchema tracks={rail.tracks} unplaced={rail.unplaced} wagonHref={(id) => `${base}/rail/wagons/${id}`} /></div>
        </div>
      )}
    </section>
  );
}

/** Админка: занятость предприятия без номеров вагонов и клиентов. */
export function PlatformTenantOccupancy({ tenantId }: { tenantId: string }) {
  const q = useAnalytics(`/platform/tenants/${tenantId}/analytics`, ['platform', tenantId]);
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const a = q.data;
  if (!a.rail && !a.svh && !a.places) return null;
  return (
    <section className="stack gap-12" aria-label="Занятость предприятия">
      <h2 className="section-title">Занятость</h2>
      <RailOccupancy a={a} />
      <SvhOccupancy a={a} />
      <PlacesWeek a={a} />
    </section>
  );
}
