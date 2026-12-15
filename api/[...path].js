// Vercel Function (Node.js, Fluid Compute): весь API кабинета ALBER — одно Hono-приложение.
// Файл-«поймай-всё» [...path] получает все запросы /api/* с исходным путём.
// Серверный код собирается в server-dist/runtime.mjs на шаге сборки (npm run build:api).
import { getRuntime } from '../server-dist/runtime.mjs';

async function handle(request) {
  try {
    const { app } = await getRuntime();
    return await app.fetch(request);
  } catch (e) {
    console.error('ALBER API init failed', e);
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
