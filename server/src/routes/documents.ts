import { Hono } from 'hono';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import type { Env } from '../app.ts';
import { bad, notFound, sha256, sign } from '../lib.ts';
import { audit, requirePerm } from '../services.ts';
import { config } from '../config.ts';
import { putFile } from '../storage.ts';

/** Документы: приватное хранилище, проверка сигнатуры файла, короткоживущие подписанные ссылки. */
export const documentRoutes = new Hono<Env>();

const ENTITY_TYPES = ['client', 'broker', 'legal_entity', 'site', 'svh_arrival', 'svh_consignment'] as const;
const DOC_TYPES = ['POWER_OF_ATTORNEY', 'CONTRACT', 'REGISTRATION', 'PHOTO_FRONT', 'PHOTO_REAR', 'PHOTO_SEAL', 'SCAN_BEFORE_PRINT', 'SCAN_AFTER_PRINT', 'DT', 'ISSUE_ACT', 'INSPECTION_ACT', 'OTHER'] as const;

/** Тип определяется по содержимому, а не по имени файла. */
function sniff(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', ext: 'pdf' };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
    const head = buf.subarray(0, Math.min(buf.length, 4096)).toString('latin1');
    if (head.includes('word/')) return { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: 'docx' };
    if (head.includes('xl/')) return { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx' };
    if (head.includes('[Content_Types].xml')) return { mime: 'application/vnd.openxmlformats-officedocument', ext: 'zip-office' };
  }
  return null;
}

async function entityExists(c: any, type: string, id: string) {
  const table = { client: 'clients', broker: 'brokers', legal_entity: 'legal_entities', site: 'sites', svh_arrival: 'svh_arrivals', svh_consignment: 'svh_consignments' }[type]!;
  return !!(await c.get('db').one(`SELECT 1 FROM ${table} WHERE tenant_id=$1 AND id=$2`, [c.get('ctx').tenant.id, id]));
}

documentRoutes.get('/', async (c) => {
  requirePerm(c.get('ctx'), 'document.read');
  const q = z.object({ entityType: z.enum(ENTITY_TYPES), entityId: z.string().uuid() }).parse(c.req.query());
  const items = await c.get('db').query(
    `SELECT d.id, d.doc_type, d.title, d.doc_number, d.doc_date, d.valid_until, d.original_name, d.mime, d.size_bytes, d.scan_status, d.created_at, u.name AS uploaded_by_name
       FROM documents d LEFT JOIN users u ON u.id=d.uploaded_by WHERE d.tenant_id=$1 AND d.entity_type=$2 AND d.entity_id=$3 ORDER BY d.created_at DESC`,
    [c.get('ctx').tenant.id, q.entityType, q.entityId],
  );
  return c.json({ items });
});

documentRoutes.post('/', async (c) => {
  const ctx = c.get('ctx');
  requirePerm(ctx, 'document.upload', 'client.manage', 'svh.receive');
  const len = Number(c.req.header('content-length') ?? 0);
  if (len > config.maxUploadBytes + 64 * 1024) throw bad('FILE_TOO_LARGE', `Файл больше ${config.maxUploadBytes / 1024 / 1024} МБ`);
  const form = await c.req.formData();
  const meta = z.object({
    entityType: z.enum(ENTITY_TYPES), entityId: z.string().uuid(), docType: z.enum(DOC_TYPES),
    title: z.string().trim().min(2).max(200), docNumber: z.string().trim().max(60).optional(), docDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')),
    validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')),
  }).parse(Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === 'string')));
  const file = form.get('file');
  if (!(file instanceof File)) throw bad('FILE_REQUIRED', 'Выберите файл');
  if (file.size > config.maxUploadBytes) throw bad('FILE_TOO_LARGE', `Файл больше ${config.maxUploadBytes / 1024 / 1024} МБ`);
  if (!(await entityExists(c, meta.entityType, meta.entityId))) throw notFound();
  const buf = Buffer.from(await file.arrayBuffer());
  const kind = sniff(buf);
  if (!kind) throw bad('FILE_TYPE', 'Допустимы PDF, JPEG, PNG, DOCX, XLSX');
  const key = `${ctx.tenant.id}/${randomUUID()}`;
  await putFile(key, buf, kind.mime);
  const row = await c.get('db').one<any>(
    `INSERT INTO documents (tenant_id, entity_type, entity_id, doc_type, title, doc_number, doc_date, valid_until, original_name, mime, size_bytes, sha256, storage_key, uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [ctx.tenant.id, meta.entityType, meta.entityId, meta.docType, meta.title, meta.docNumber || null, meta.docDate || null, meta.validUntil || null,
      file.name.slice(0, 200), kind.mime, buf.length, sha256(buf), key, ctx.userId],
  );
  await audit(c.get('db'), { tenantId: ctx.tenant.id, actor: ctx.userId, action: 'document.uploaded', entityType: meta.entityType, entityId: meta.entityId, changes: { documentId: row.id, title: meta.title, docType: meta.docType } });
  return c.json({ id: row.id }, 201);
});

/** Короткоживущая подписанная ссылка (5 минут). Права перепроверяются и при скачивании. */
documentRoutes.post('/:id/link', async (c) => {
  const ctx = c.get('ctx');
  requirePerm(ctx, 'document.read');
  const id = z.string().uuid().parse(c.req.param('id'));
  const d = await c.get('db').one('SELECT id FROM documents WHERE tenant_id=$1 AND id=$2', [ctx.tenant.id, id]);
  if (!d) throw notFound();
  const exp = Date.now() + 5 * 60_000;
  const payload = `${ctx.tenant.id}.${id}.${ctx.userId}.${exp}`;
  await audit(c.get('db'), { tenantId: ctx.tenant.id, actor: ctx.userId, action: 'document.link_issued', entityType: 'document', entityId: id });
  return c.json({ url: `/api/files/${Buffer.from(payload).toString('base64url')}.${sign(payload)}` });
});
