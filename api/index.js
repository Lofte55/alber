// Vercel Function (Node.js, Fluid Compute): весь API кабинета ALBER — одно Hono-приложение.
// vercel.json переписывает /api/:path* → /api?__p=:path*; здесь восстанавливаем исходный путь.
// Серверный код собирается в server-dist/runtime.mjs на шаге сборки (npm run build:api).
import { getRuntime } from '../server-dist/runtime.mjs';

function originalRequest(request) {
  const url = new URL(request.url);
  const p = url.searchParams.get('__p');
  if (p === null) return request;
  url.searchParams.delete('__p');
  url.pathname = '/api/' + p.replace(/^\/+/, '');
  const hasBody = !['GET', 'HEAD'].includes(request.method);
  return new Request(url, { method: request.method, headers: request.headers, body: hasBody ? request.body : undefined, duplex: 'half', signal: request.signal });
}

async function handle(request) {
  try {
    const { app } = await getRuntime();
    return await app.fetch(originalRequest(request));
  } catch (e) {
    console.error('ALBER API failed', e);
    return Response.json({ code: 'SERVER_ERROR', message: 'Сервис временно недоступен. Повторите попытку.' }, { status: 503 });
  }
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
export const HEAD = handle;
export const OPTIONS = handle;
