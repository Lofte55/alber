// Собирает единый статический каталог dist/:
//   /            — лендинг ALBER (из landing/ALBER-site.zip, который собирает landing/build.py)
//   /app.html    — SPA кабинета (vite build), отдаётся на маршрутах /login, /app/* и т. п. (см. vercel.json)
//   /assets/*    — ассеты кабинета; /fonts, /favicon.svg, /alber.svg — общие с лендингом
import { cp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist');
const web = path.join(root, 'web/dist');
const zip = path.join(root, 'landing/ALBER-site.zip');

if (!existsSync(path.join(web, 'index.html'))) throw new Error('Сначала vite build (web/dist)');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp(web, out, { recursive: true });
await rename(path.join(out, 'index.html'), path.join(out, 'app.html'));

if (existsSync(zip)) {
  // unzip есть на macOS и в образе сборки Vercel; лендинговый index.html занимает «/»
  try {
    execFileSync('unzip', ['-o', '-q', zip, '-d', out]);
  } catch {
    // В образе сборки может не быть unzip — распаковываем стандартной библиотекой Python
    execFileSync('python3', ['-m', 'zipfile', '-e', zip, out]);
  }
} else {
  await writeFile(path.join(out, 'index.html'), '<!doctype html><meta http-equiv="refresh" content="0; url=/login">');
}
console.log('dist/ собран: лендинг + кабинет');
