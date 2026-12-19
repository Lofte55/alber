// Генерирует справочники из кода, чтобы они не расходились с реальностью:
//   docs/API.md        — все маршруты API (метод, путь, права) из server/src/routes/*.ts
//   docs/DATA_MODEL.md — все таблицы и колонки из server/migrations/*.sql
// Запуск: npm run docs
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const r = (p) => readFileSync(path.join(root, p), 'utf8');
mkdirSync(path.join(root, 'docs'), { recursive: true });
const stamp = 'Сгенерировано `npm run docs` из кода — не редактировать вручную.';

// ── API ──
const FILES = [
  ['auth.ts', '/api/auth', 'Вход, MFA, пароль, приглашения, заявка на подключение'],
  ['platform.ts', '/api/platform', 'Администратор платформы (нужна MFA)'],
  ['tenant.ts', '/api/t/:tenantId', 'Рабочее пространство: контекст, сводка, организация, объекты, ресурсы, команда, клиенты, журнал'],
  ['documents.ts', '/api/t/:tenantId/documents', 'Документы и файлы'],
  ['files.ts', '/api/files', 'Скачивание по подписанной ссылке'],
  ['rail.ts', '/api/t/:tenantId/rail', 'Этап B — ж/д тупик'],
  ['bookings.ts', '/api/t/:tenantId/bookings', 'Этап B — бронирования'],
  ['svh.ts', '/api/t/:tenantId/svh', 'Этап C — СВХ'],
  ['finance.ts', '/api/t/:tenantId/finance', 'Этап D — финансы'],
  ['reports.ts', '/api/t/:tenantId', 'Этап E — отчёты, очередь проблем, рабочий стол'],
  ['client-portal.ts', '/api/t/:tenantId', 'Этап F — доступы клиентов в кабинет и заявки клиентов (сторона предприятия)'],
  ['guide.ts', '/api/t/:tenantId', 'Онбординг — задачи дня, первые шаги, тур, «Пройти вместе»'],
  ['portal.ts', '/api/portal', 'Этап F — кабинет клиента (внешний API; доступ по client_members и правам portal.*)'],
];
let api = `# API ALBER\n\n> ${stamp}\n\nВсе изменяющие запросы требуют заголовок \`x-svh-csrf: 1\` и сессионную cookie \`svh_sid\`. Ошибки: \`{ code, message, details }\`.\nКоманды вида \`/:id/:cmd\` перечислены в колонке «Права/команды» по коду обработчика. Несколько прав через запятую или «/» — достаточно любого.\n«—» в маршрутах \`/api/t/:tenantId\` — нужен только активный доступ к предприятию (сессия + членство); в \`/api/auth\` — публичный или по сессии; в \`/api/platform\` — админ платформы с MFA.\n\n`;
let total = 0;
for (const [file, prefix, title] of FILES) {
  const src = r(`server/src/routes/${file}`);
  const routeRe = /\w+Routes\.(get|post|put|delete)\('([^']*)'/g;
  const rows = [];
  let m;
  const starts = [];
  while ((m = routeRe.exec(src))) starts.push({ method: m[1].toUpperCase(), p: m[2], at: m.index });
  starts.forEach((s, i) => {
    const body = src.slice(s.at, starts[i + 1]?.at ?? src.length);
    // Права: прямые requirePerm(...) + вспомогательные const canX = (ctx) => requirePerm(ctx, ...)
    const helpers = Object.fromEntries([...src.matchAll(/const (\w+) = \([^)]*\) => requirePerm\([^,]+,\s*([^)]*)\)/g)].map((h) => [h[1], h[2]]));
    const permArgs = [...body.matchAll(/requirePerm\([^,]+,\s*([^)]*)\)/g)].map((x) => x[1])
      .concat(Object.keys(helpers).filter((h) => body.includes(`${h}(`)).map((h) => helpers[h]));
    const perms = [...new Set(permArgs.flatMap((a) => [...a.matchAll(/'([a-z._]+)'/g)].map((y) => y[1])))];
    const cmds = s.p.includes(':cmd')
      ? [...new Set([...body.matchAll(/(?:cmd === '|case ')([a-z-]+)'/g)].map((x) => x[1]))]
      : [];
    // Права команд: таблица PERM { cmd: ['perm', …] } в обработчике или TRANSITIONS { cmd: { …, perm } } в файле
    let permMap = [];
    if (s.p.includes(':cmd')) {
      permMap = [...body.matchAll(/(?:'([a-z-]+)'|\b([a-z]+)):\s*(?:\[((?:'[a-z]+\.[a-z._]+',?\s*)+)\]|'([a-z]+\.[a-z._]+)')/g)]
        .map((x) => `${x[1] ?? x[2]}→${(x[3] ?? x[4]).match(/[a-z._]+/g).join('/')}`);
      if (!permMap.length) permMap = [...src.matchAll(/(\w+): \{ from: \[[^\]]*\], to: '(\w*)', perm: '([a-z._]+)'/g)].map((x) => `${x[1]}→${x[3]}`);
    }
    const cell = permMap.length ? `${perms.length ? perms.join(', ') + '<br>' : ''}команды: ${permMap.join(', ')}` : `${perms.join(', ') || '—'}${cmds.length ? `<br>команды: ${cmds.join(', ')}` : ''}`;
    rows.push(`| ${s.method} | \`${(prefix + s.p).replace(/\/$/, '') || prefix}\` | ${cell} |`);
  });
  total += rows.length;
  api += `## ${title}\n\nФайл: \`server/src/routes/${file}\`\n\n| Метод | Путь | Права/команды |\n|---|---|---|\n${rows.join('\n')}\n\n`;
}
api += `Служебные: \`GET /api/health\`, \`GET /api/dev/mail\` (dev; на Vercel — только админ платформы при \`DEMO_MAILBOX=1\`).\n\nВсего маршрутов: ${total + 2}.\n`;
writeFileSync(path.join(root, 'docs/API.md'), api);

// ── Модель данных ──
let dm = `# Модель данных ALBER\n\n> ${stamp}\n\nPostgreSQL. Миграции — \`server/migrations/*.sql\`, применяются при старте по порядку (таблица \`schema_migrations\`).\nВсе таблицы предприятия несут \`tenant_id\`; связи между сущностями проверяются в коде на принадлежность одному предприятию.\n\n`;
for (const f of readdirSync(path.join(root, 'server/migrations')).filter((x) => x.endsWith('.sql')).sort()) {
  const sql = r(`server/migrations/${f}`);
  const head = (sql.match(/^--\s*(.+)$/m) ?? [, ''])[1];
  dm += `## ${f}\n\n${head}\n\n`;
  for (const t of sql.matchAll(/CREATE TABLE (\w+) \(([\s\S]*?)\n\);/g)) {
    const cols = t[2].split('\n').map((l) => l.trim()).filter((l) => /^[a-z_]+ /.test(l) && !/^(PRIMARY|UNIQUE|CHECK)/i.test(l))
      .map((l) => { const [name, ...rest] = l.replace(/,$/, '').split(' '); return `\`${name}\` ${rest.join(' ').replace(/\|/g, '\\|').slice(0, 110)}`; });
    const comment = sql.slice(0, t.index).split('\n').filter((l) => l.startsWith('--')).slice(-1)[0]?.replace(/^--\s*/, '') ?? '';
    dm += `### ${t[1]}\n\n${comment && !comment.startsWith('Этап') ? `_${comment}_\n\n` : ''}${cols.map((c) => `- ${c}`).join('\n')}\n\n`;
  }
  const alters = [...sql.matchAll(/ALTER TABLE (\w+) ADD (?:COLUMN|CONSTRAINT) ([^;]+);/g)].map((a) => `- \`${a[1]}\`: ${a[2].replace(/\s+/g, ' ')}`);
  if (alters.length) dm += `Изменения существующих таблиц:\n\n${alters.join('\n')}\n\n`;
}
writeFileSync(path.join(root, 'docs/DATA_MODEL.md'), dm);
// ── Роли и права ──
const { PERMISSIONS, ROLE_TEMPLATES, MFA_PERMISSIONS } = await import('../server/src/rbac.ts');
const short = { owner: 'Влад', manager: 'Рук', svh_operator: 'ОпСВХ', svh_supervisor: 'Стрш', rail_dispatcher: 'Дисп', guard: 'Охр', svh_executor: 'Исп', client_manager: 'Мен', accountant: 'Бух' };
let ro = `# Роли и права ALBER\n\n> ${stamp} Источник: \`server/src/rbac.ts\`.\n\n`;
ro += 'Роль — набор прав. Должности в логику не зашиты: каждое предприятие получает роли из шаблонов и может назначать человеку несколько ролей. ';
ro += 'Доступ = права ролей ∩ разрешённые объекты (все или выбранные). Проверка — на сервере в каждом запросе (`requirePerm`, `requireSite`).\n\n';
ro += '## Шаблоны ролей\n\n| Ключ | Роль | Для чего | MFA |\n|---|---|---|---|\n';
for (const r of ROLE_TEMPLATES) ro += `| \`${r.key}\` | ${r.name} | ${r.description} | ${r.permissions.some((p) => MFA_PERMISSIONS.includes(p)) ? 'обязательна' : '—'} |\n`;
ro += `\n## Матрица прав\n\n🔐 — полномочие высокого риска: его носитель обязан включить MFA.\n\n| Право | Описание | ${ROLE_TEMPLATES.map((r) => short[r.key] ?? r.key).join(' | ')} |\n|---|---|${ROLE_TEMPLATES.map(() => ':-:').join('|')}|\n`;
for (const [k, d] of Object.entries(PERMISSIONS)) ro += `| \`${k}\`${MFA_PERMISSIONS.includes(k) ? ' 🔐' : ''} | ${d} | ${ROLE_TEMPLATES.map((r) => (r.permissions.includes(k) ? '●' : '')).join(' | ')} |\n`;
ro += `\nСокращения: ${ROLE_TEMPLATES.map((r) => `${short[r.key] ?? r.key} — ${r.name}`).join('; ')}.\n`;
ro += '\nПравила выдачи прав: нельзя выдать права, которых нет у себя; свои права менять нельзя, кроме владельца — он сам добавляет себе рабочие роли («Мои роли» или кнопка «Добавить себе права» на главной), не снимая роль владельца; нельзя снять последнего владельца; MFA владельца сбрасывает только владелец.\n';
writeFileSync(path.join(root, 'docs/ROLES.md'), ro);
console.log(`docs/API.md (${total + 2} маршрутов), docs/DATA_MODEL.md, docs/ROLES.md — готово`);
