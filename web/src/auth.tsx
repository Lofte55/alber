import { useQuery } from '@tanstack/react-query';
import { Navigate, useLocation } from 'react-router';
import type { ReactNode } from 'react';
import { api, queryClient } from './api';
import { PageSkeleton } from './ui';

export interface Workspace { id: string; name: string; status: string; isTraining?: boolean; city: string | null; roles: string[]; sites: string[]; modules: string[]; mfaRequired: boolean; lastUsedAt: string | null }
export interface Portal { id: string; tenantId: string; tenantName: string; clientName: string; perms: string[]; lastUsedAt: string | null }
export interface Me {
  user: { id: string; email: string; name: string; isPlatformAdmin: boolean; mfaEnabled: boolean } | null;
  mfaPending?: boolean;
  mfaSetupRequired?: boolean;
  workspaces?: Workspace[];
  portals?: Portal[];
}

export const useMe = () => useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/auth/me'), staleTime: 60_000 });
export const refreshMe = () => queryClient.invalidateQueries({ queryKey: ['me'] });

/** returnTo — только внутренние маршруты (повторно проверяется и на сервере). */
export function safeReturnTo(v: string | null | undefined): string | null {
  if (!v || !v.startsWith('/') || v.startsWith('//') || v.includes('\\')) return null;
  return /^\/(app|select-workspace|platform-admin|portal)(\/|$|\?)/.test(v) ? v : null;
}

/** Куда вести пользователя после входа. */
export function nextRoute(me: Me, returnTo?: string | null): string {
  if (!me.user) return '/login';
  if (me.mfaPending) return `/mfa${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ''}`;
  if (me.mfaSetupRequired) return `/mfa?setup=1${returnTo ? `&returnTo=${encodeURIComponent(returnTo)}` : ''}`;
  const safe = safeReturnTo(returnTo);
  if (safe) return safe;
  // Учебный объект не участвует в выборе по умолчанию — открывается из меню «Учебный режим»
  const ws = (me.workspaces ?? []).filter((w) => !w.isTraining);
  const portals = me.portals ?? [];
  // Сотрудник одного предприятия без кабинетов клиента — сразу в работу; клиент одного кабинета — в кабинет
  if (ws.length === 1 && !portals.length) return `/app/${ws[0].id}/dashboard`;
  if (!ws.length && portals.length === 1) return `/portal/${portals[0].id}`;
  if (ws.length + portals.length > 1) return '/select-workspace';
  return me.user.isPlatformAdmin ? '/platform-admin' : '/no-access';
}

export async function logout() {
  await api('/auth/logout', { body: {} }).catch(() => {});
  queryClient.clear();
  window.location.assign('/login');
}

/**
 * Защищённый маршрут: ничего не показывает до проверки сессии (никакого «мигания» защищённого экрана).
 * Права на данные проверяет сервер; этот компонент — только навигация.
 */
export function RequireAuth({ children, allowMfaPending }: { children: ReactNode; allowMfaPending?: boolean }) {
  const me = useMe();
  const loc = useLocation();
  if (me.isPending) return <PageSkeleton />;
  if (me.isError) return <Navigate to={`/login?returnTo=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  const d = me.data!;
  if (!d.user) return <Navigate to={`/login?returnTo=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  if (!allowMfaPending && (d.mfaPending || d.mfaSetupRequired)) return <Navigate to={nextRoute(d, loc.pathname + loc.search)} replace />;
  return <>{children}</>;
}
