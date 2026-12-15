import { QueryClient } from '@tanstack/react-query';
import { t } from './i18n';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: any) {
    super(message);
  }
  /** Ошибки полей формы, если сервер их прислал. */
  get fields(): Record<string, string> {
    const out: Record<string, string> = {};
    if (Array.isArray(this.details)) for (const d of this.details) if (d?.path) out[d.path] = d.message;
    return out;
  }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; form?: FormData } = {}): Promise<T> {
  const method = opts.method ?? (opts.body !== undefined || opts.form ? 'POST' : 'GET');
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: { ...(opts.form ? {} : { 'content-type': 'application/json' }), 'x-svh-csrf': '1' },
      body: opts.form ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)),
    });
  } catch {
    // Нет сети: явно говорим, что данные не сохранены, — без ложного успеха.
    throw new ApiError(0, 'NETWORK', t('error.NETWORK'));
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const code = data?.code ?? 'SERVER_ERROR';
    throw new ApiError(res.status, code, data?.message ?? t(`error.${code}`), data?.details);
  }
  return data as T;
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (n, e) => e instanceof ApiError && (e.status === 0 || e.status >= 500) && n < 2,
      refetchOnWindowFocus: true,
      staleTime: 15_000,
    },
  },
});
