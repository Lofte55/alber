# Выкладка и инфраструктура

## Ресурсы

| Что | Где | Идентификатор |
|---|---|---|
| Код | GitHub | `Lofte55/alber`, ветка `main` |
| Хостинг | Vercel | проект `lofte55s-projects/alber`, регион `fra1` |
| Прод-адрес | | https://alber-five.vercel.app |
| База | Neon через Vercel Marketplace | `neon-copper-nest` (Neon ID `soft-dew-78532749`) |
| Файлы | Vercel Blob, приватный | `alber-files` (`fra1`) |

**Решение владельца (15.12.2026):** для ALBER используется только `neon-copper-nest`. Отдельный проект на neon.tech `my-neon-project` (`round-scene-90919555`) пустой и к сайту не подключается.

## Как выложить

Обычный путь — push в `main`: Vercel собирает и выкладывает сам.

```bash
npm test && npm run typecheck && npm run build   # локальная проверка
git push origin main                             # автовыкладка
```

Вручную из терминала (CLI уже авторизован как `lofte55`):

```bash
vercel deploy --prod
```

Сборка на Vercel (`npm run build`):
1. `vite build` — кабинет в `web/dist/`.
2. `scripts/assemble.mjs` — `dist/` = кабинет (`index.html` → `app.html`) + лендинг из `landing/ALBER-site.zip`.
3. `build:api` — esbuild собирает `server/src/runtime.ts` в `server-dist/runtime.mjs`.

Функция `api/index.js` импортирует бандл; миграции берутся из `server/migrations/**` (`includeFiles` в `vercel.json`).

Лендинг меняется отдельно: правка в `landing/` → `npm run build:landing` → закоммитить обновлённый `landing/ALBER-site.zip`.

## Переменные окружения (Vercel → Settings → Environment Variables)

| Переменная | Кто ставит | Назначение |
|---|---|---|
| `DATABASE_URL` (+ `POSTGRES_URL` и др.) | интеграция Neon | подключение к базе; код берёт `DATABASE_URL`, затем `POSTGRES_URL` |
| `BLOB_READ_WRITE_TOKEN` | подключение Blob | приватное хранилище документов (поддерживается и `BLOB_STORE_ID`) |
| `APP_SECRET` | вручную, случайные ≥ 32 символа | подпись ссылок на файлы, шифрование секретов MFA. **Смена делает недействительными все MFA — не менять** |
| `APP_URL` | не задана | адрес в письмах; по умолчанию production-домен Vercel |
| `SEED_DEMO=1` + `SEED_DEMO_PASSWORD` | вручную | демо-данные в пустую базу; пароль ≥ 12 символов, хранится локально в `.demo-credentials.local` |
| `MFA_REQUIRED=0` | вручную (15.12.2026, решение владельца) | **двухфакторная защита выключена** на время демо: код не спрашивается ни у кого. Перед реальными данными — удалить переменную и сделать redeploy |
| `CRON_SECRET` | вручную (случайная строка) | доступ Vercel Cron к `/api/cron/morning` и `/evening`; без него задачи не запускаются |
| `DEMO_MAILBOX=1` | вручную | пока нет SMTP: письма видны на `/dev/mail` админу платформы с MFA |

Для локального запуска против прод-базы: `vercel env pull .env.local` (файл в git не попадает). Обычно не нужно — локально работает PGlite.

## Миграции

- Применяются автоматически при первом запросе нового инстанса (`getRuntime()` → `openDb`), под блокировкой; применённые записаны в `schema_migrations`.
- Новая миграция — новый файл `server/migrations/00N_описание.sql`. **Применённые файлы не редактировать** — изменение не применится повторно.
- Первая загрузка после выкладки с новой миграцией может занять до минуты (на пустой базе — миграции + демо-данные ~50 с).

## Демо-доступ на проде

Учётки (пароль — в `.demo-credentials.local`, не в чате и не в git):

| Почта | Роль | Предприятие |
|---|---|---|
| `admin@platform.test` | админ платформы (MFA) | — |
| `owner.rail@demo.test`, `owner.svh@demo.test`, `owner.combo@demo.test` | владельцы (MFA) | Тупик Северный / СВХ Восток / Терминал Павлодар |
| `director@demo.test` | руководитель | Терминал Павлодар |
| `dispatcher@demo.test` | диспетчер тупика | Тупик Северный (+ Терминал) |
| `manager@demo.test` | менеджер клиентов | Терминал Павлодар |
| `operator@demo.test` | оператор СВХ | СВХ Восток + Терминал Павлодар (проверка выбора пространства) |
| `svh.lead@demo.test` | оператор + старший смены (MFA) | СВХ Восток |
| `buh@demo.test` | бухгалтер (MFA) | СВХ Восток |
| `client@demo.test` | кабинет клиента `/portal`: руководитель клиента «Агро-Экспорт» | Терминал Павлодар |
| `client2@demo.test` | кабинет клиента: логист «Строймаш» (изоляция двух клиентов одной машины) | Терминал Павлодар |

Учётки клиентов создаёт `ensurePortalDemo` при первом запуске версии с этапом F (база уже не пустая) — тем же паролем демо.

Сбросить демо на проде: очистить базу в консоли Neon (ветка `neon-copper-nest`) — при следующем запросе миграции и демо-данные загрузятся заново. Делать только осознанно: все данные пропадут.

## Откат

Vercel → Deployments → предыдущая удачная выкладка → **Promote to Production** (или `vercel rollback`). Миграции базы при этом не откатываются — новые таблицы и колонки остаются, старый код их просто не использует.

## Диагностика

```bash
vercel logs alber-five.vercel.app        # логи функции
curl -s https://alber-five.vercel.app/api/health
```

Ответ `503 SERVER_ERROR «Сервис временно недоступен»` — инициализация упала (нет переменной, недоступна база). Причина — в логах (`ALBER API failed`). Подробнее — [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

## Боевой запуск (не Vercel)

ТЗ рекомендует хранить реальные персональные данные в РК. Тот же код запускается на VPS:

```bash
npm ci && npm run build
DATABASE_URL=postgres://… APP_SECRET=… NODE_ENV=production npm start   # API + кабинет + лендинг на одном порту: API_PORT, иначе PORT, иначе 4100
```
