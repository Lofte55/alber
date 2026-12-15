import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.ts';

/**
 * Приватное хранилище файлов. Локально — каталог на диске; на Vercel — приватный Vercel Blob
 * (включается, когда проект подключён к Blob-хранилищу и есть BLOB_STORE_ID или BLOB_READ_WRITE_TOKEN).
 * Файлы никогда не отдаются по прямой ссылке хранилища: только через /api/files с проверкой прав.
 */
const useBlob = () => !!(process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN);

export async function putFile(key: string, data: Buffer, contentType: string): Promise<void> {
  if (useBlob()) {
    const { put } = await import('@vercel/blob');
    await put(key, data, { access: 'private', contentType, addRandomSuffix: false, allowOverwrite: false });
    return;
  }
  const full = path.join(config.filesDir, key);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, data, { mode: 0o600 });
}

export async function getFile(key: string): Promise<ReadableStream<Uint8Array> | Buffer | null> {
  if (useBlob()) {
    const { get } = await import('@vercel/blob');
    const r = await get(key, { access: 'private' });
    return r && r.statusCode === 200 ? r.stream : null;
  }
  try {
    return await readFile(path.join(config.filesDir, key));
  } catch {
    return null;
  }
}
