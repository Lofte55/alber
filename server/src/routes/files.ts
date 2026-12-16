import { Hono } from 'hono';
import { timingSafeEqual } from 'node:crypto';
import { type Env, requireFullUser } from '../app.ts';
import { notFound, sign } from '../lib.ts';
import { loadMemberCtx } from '../services.ts';
import { portalCanReadDoc } from './portal.ts';
import { getFile } from '../storage.ts';

export const fileRoutes = new Hono<Env>();

fileRoutes.get('/:token', async (c) => {
  const user = requireFullUser(c);
  const [b64, sig] = c.req.param('token').split('.');
  if (!b64 || !sig) throw notFound();
  const payload = Buffer.from(b64, 'base64url').toString();
  const exp = sign(payload);
  if (exp.length !== sig.length || !timingSafeEqual(Buffer.from(exp), Buffer.from(sig))) throw notFound();
  const parts = payload.split('.');
  let tenantId: string;
  if (parts[0] === 'p') {
    // Ссылка кабинета клиента: p.memberId.docId.userId.expires — видимость файла клиенту проверяется заново
    const [, memberId, docId, userId, expires] = parts;
    if (userId !== user.id || Date.now() > Number(expires)) throw notFound('Ссылка устарела. Откройте документ ещё раз.');
    const t = await portalCanReadDoc(c.get('db'), user.id, memberId, docId);
    if (!t) throw notFound();
    tenantId = t;
    parts.splice(0, 5, t, docId);
  } else {
    const [tid, , userId, expires] = parts;
    // Ссылка привязана к пользователю и сроку; доступ к предприятию проверяется заново.
    if (userId !== user.id || Date.now() > Number(expires)) throw notFound('Ссылка устарела. Откройте документ ещё раз.');
    const ctx = await loadMemberCtx(c.get('db'), user.id, tid);
    if (!ctx || !ctx.perms.has('document.read')) throw notFound();
    tenantId = tid;
  }
  const docId = parts[1];
  const d = await c.get('db').one<any>('SELECT storage_key, mime, original_name FROM documents WHERE tenant_id=$1 AND id=$2', [tenantId, docId]);
  if (!d) throw notFound();
  const body = await getFile(d.storage_key);
  if (!body) throw notFound('Файл не найден в хранилище');
  return new Response(body as any, {
    headers: {
      'Content-Type': d.mime,
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(d.original_name)}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});
