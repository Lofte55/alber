# Карта системы: где что лежит

Корень проекта: `/Users/clays/Documents/cloude_v1/svh-platform` (git → `Lofte55/alber`).

## Дерево

```
svh-platform/
├─ api/index.js              Vercel-функция: единственная точка входа API на проде
├─ server/
│  ├─ migrations/            SQL-схема: 001_init (A), 002_rail_bookings (B), 003_svh (C), 004 админка, 005 площадь, 006 финансы (D), 007 отчёты (E), 008 кабинет клиента (F), 009 онбординг и учебный объект
│  ├─ src/
│  │  ├─ runtime.ts          ленивая инициализация: секрет → база → миграции → демо-данные → app
│  │  ├─ index.ts            локальный/VPS-сервер (порт API_PORT, в prod раздаёт dist/)
│  │  ├─ app.ts              Hono: заголовки безопасности, CSRF, сессия, ошибки, монтирование маршрутов
│  │  ├─ config.ts           все переменные окружения в одном месте
│  │  ├─ db.ts               Postgres (pg) или PGlite; миграции под advisory-блокировкой
│  │  ├─ lib.ts              хеш паролей, токены, TOTP, шифрование, rate limit, ошибки
│  │  ├─ rbac.ts             права, шаблоны ролей, MFA-полномочия, модули
│  │  ├─ services.ts         контекст членства, requirePerm/requireSite, аудит, уведомления, нумерация
│  │  ├─ storage.ts          файлы: приватный Vercel Blob или локальный диск
│  │  ├─ analytics.ts        визуальная занятость: пути, склады, ряды по дням, сетка мест
│  │  ├─ demo-refresh.ts     демо в сегодняшнем дне: сдвиг дат и дозаполнение «Терминал Павлодар (демо)»
│  │  ├─ rail-layout.ts      разметка пути по участкам («2 Заход; весы; 5 Зона СВХ; стрелка; 16»)
│  │  ├─ reports.ts          реестр 12 отчётов (утренний, вечерний, …), построение по правам
│  │  ├─ problems.ts         очередь проблем: распознавание из процессов, синхронизация, уведомления
│  │  ├─ jobs.ts             плановые задачи morning/evening (cron), журнал job_runs
│  │  ├─ finance.ts          финансы: каталог услуг, тарифы, расчёт в тиынах, сбор услуг, сверки, готовность выдачи СВХ
│  │  ├─ portal.ts           кабинет клиента: права portal.*, приглашения, контекст доступа, статусы словами, уведомления клиенту
│  │  ├─ seed.ts             демо-предприятия и учётки; ensurePortalDemo — демо-клиенты для уже заполненной базы
│  │  └─ routes/
│  │     ├─ auth.ts          вход, MFA, пароль, приглашения, заявка на подключение
│  │     ├─ platform.ts      админка платформы: обзор, заявки, предприятия, доступы, пользователи, безопасность, поддержка, журнал
│  │     ├─ tenant.ts        контекст, сводка, организация, объекты, ресурсы, команда, клиенты, брокеры, журнал, поиск
│  │     ├─ documents.ts     загрузка и список документов, подписанные ссылки
│  │     ├─ files.ts         выдача файла по ссылке
│  │     ├─ rail.ts          тупик: соглашения, заявки, визиты, перепись, расхождения, взвешивания, CSV
│  │     ├─ bookings.ts      брони ресурсов с проверкой ёмкости
│  │     ├─ svh.ts           СВХ: прибытия, партии, таможня, операции, выдача, инциденты
│  │     ├─ reports.ts       отчёты (версии, Excel), очередь проблем, рабочий стол
│  │     ├─ finance.ts       финансы: договоры, тарифы, журнал услуг, начисления, неустойки, сверки, счета, оплаты, долги
│  │     ├─ client-portal.ts доступы клиентов в кабинет (карточка клиента), заявки клиентов — сторона предприятия
│  │     ├─ guide.ts         онбординг: задачи дня по регламенту, первые шаги, тур, прогресс «Пройти вместе»
│  │     └─ portal.ts        внешний API кабинета клиента /api/portal/:memberId/*
│  └─ test/                  access, rail, svh, e2e, platform, analytics, finance, reports, portal (node:test, in-memory Postgres)
├─ web/
│  ├─ index.html, vite.config.ts
│  ├─ public/                шрифты Manrope, favicon.svg, alber.svg
│  └─ src/
│     ├─ main.tsx            маршруты интерфейса
│     ├─ api.ts              fetch-обёртка (CSRF-заголовок, ошибки ApiError)
│     ├─ auth.tsx            сессия, текущее предприятие, can()
│     ├─ shell.tsx           боковое меню, верхняя панель, поиск, выбор объекта
│     ├─ ui.tsx              Button, Field, Drawer, ConfirmDialog, EmptyState, Badge…
│     ├─ i18n.ts             тексты и подписи статусов
│     ├─ styles.css          дизайн-система ALBER
│     ├─ viz.tsx             графики: Meter, TrackSchema, TrendChart, DailyBars, BarList, WeekGrid
│     ├─ guide.tsx           онбординг и навигация: «+ Новое», задачи дня, первые шаги, тур, «Пройти вместе», учебный объект, нижняя панель
│     └─ pages/              экраны (см. ниже)
├─ landing/                  лендинг ALBER: build.py → ALBER-site.zip (Python)
├─ alber-brand/              бренд-материалы
├─ scripts/assemble.mjs      сборка dist/: кабинет (app.html) + распакованный лендинг
├─ scripts/gen-docs.mjs      генерация docs/API.md, DATA_MODEL.md, ROLES.md
├─ vercel.json               сборка, функция, rewrites, заголовки кэша
├─ docs/                     эта документация
├─ DESIGN.md                 дизайн-система
└─ .demo-credentials.local   пароль демо на проде (в git НЕ попадает)
```

## Экраны → файлы

| URL кабинета | Экран | Файл |
|---|---|---|
| `/` | лендинг | `landing/` → `dist/index.html` |
| `/login`, `/connect`, `/forgot-password`, `/reset-password/:t`, `/invite/:t`, `/mfa`, `/select-workspace`, `/no-access` | вход и онбординг пользователя | `pages/public.tsx` |
| `/platform-admin`, `/platform-admin/requests`, `tenants[/:id]`, `users[/:id]`, `audit` | админка платформы | `pages/platform.tsx` |
| `/dev/mail` | демо-почта | `pages/public.tsx` (DevMailPage) |
| `/app/:t/dashboard`, `notifications`, `profile`, `module/:m` | сводка, уведомления, профиль, заглушки модулей | `pages/dashboard.tsx` |
| `/app/:t/onboarding` | мастер настройки | `pages/onboarding.tsx` |
| `/app/:t/clients`, `clients/:id`, `brokers`, `audit` | справочники и журнал | `pages/directory.tsx` |
| `/app/:t/settings/organization`, `sites`, `team`, `roles` | настройки | `pages/settings.tsx` |
| `/app/:t/rail`, `rail/wagons[/:id]`, `rail/requests`, `rail/reconciliation[/:id]`, `rail/weighings`, `rail/agreements` | тупик | `pages/rail.tsx` |
| `/app/:t/bookings` | брони | `pages/bookings.tsx` |
| `/app/:t/reports?key=…&run=…` | отчёты, версии, Excel, печать | `pages/reports.tsx` |
| `/app/:t/problems` | очередь проблем | `pages/reports.tsx` (ProblemsPage) |
| `/app/:t/finance?tab=…` | финансы: обзор, начисления, журнал услуг, сверки, счета, оплаты, договоры, тарифы, неустойки | `pages/finance.tsx` |
| `/app/:t/svh`, `svh/arrivals/new`, `svh/arrivals/:id`, `svh/consignments/:id` | СВХ | `pages/svh.tsx` |
| `/app/:t/client-requests?id=…` | заявки клиентов | `pages/client-requests.tsx` |
| `/app/:t/clients/:id` → вкладка «Кабинет клиента» | доступы клиента | `pages/directory.tsx` (PortalAccessCard) |
| `/portal/invite/:token` | приглашение в кабинет клиента | `pages/portal.tsx` (PortalInvitePage) |
| `/portal/:m`, `cargo[/:id]`, `wagons`, `bookings`, `requests`, `documents`, `finance`, `team`, `notifications` | кабинет клиента | `pages/portal.tsx` |

## Путь запроса

```
Браузер ──► Vercel CDN
            ├─ /assets/*, /fonts/*, лендинг           → статические файлы из dist/
            ├─ /login, /app/* и др. экраны кабинета   → dist/app.html (SPA)
            └─ /api/<путь>  ─ rewrite ─► /api?__p=<путь>
                 api/index.js: восстанавливает исходный путь
                   → server-dist/runtime.mjs (бандл server/src/runtime.ts)
                     → getRuntime(): секрет, база (DATABASE_URL), миграции, демо-данные (один раз на инстанс)
                       → app.ts: заголовки → CSRF/Origin → сессия svh_sid → маршрут
                         → routes/*.ts: Zod-валидация → requirePerm/requireSite → db.tx(...) → audit()
                           → Neon Postgres (neon-copper-nest) / Vercel Blob (alber-files)
```

Локально: `npm run dev` — Vite `:5180` проксирует `/api` на API `:4100` (`server/src/index.ts`), база PGlite в `server/.data/`.

## Куда идти с задачей

| Задача | Где менять | Не забыть |
|---|---|---|
| Новое поле у сущности | новая миграция `server/migrations/00N_*.sql` → маршрут в `routes/*.ts` → экран в `pages/*.tsx` | старые миграции не править; `npm run docs` |
| Новое право или роль | `server/src/rbac.ts` | для существующих предприятий — миграция с `INSERT` роли (пример: конец `003_svh.sql`) |
| Новое правило блокировки СВХ | `unloadReadiness` / `issueReadiness` / `exitReadiness` в `routes/svh.ts` | экран показывает тот же чек-лист автоматически |
| Переход статуса заявки тупика | `REQ_TRANSITIONS` и `/requests/:id/transition` в `routes/rail.ts` | тест в `rail.test.ts` |
| Логика переписи | `computeDiff` и `/snapshots/:id/apply` в `routes/rail.ts` | применение идемпотентно — сохранить |
| Проверка ёмкости броней | `assertCapacity` в `routes/bookings.ts` | вызывается под `FOR UPDATE` |
| Номера документов (З-, Т-, П-) | `nextNumber` в `services.ts` | под advisory-блокировкой |
| Запись в журнал | `audit()` в `services.ts`; подписи действий — `AUDIT_LABEL` в `pages/directory.tsx` | отказы пишутся вне транзакции |
| Текст или подпись статуса | `web/src/i18n.ts` | |
| Цвет, шрифт, отступы | `web/src/styles.css` (токены `--ui-*`) | сверить с `DESIGN.md` |
| Частое действие роли («Новое», поиск, нижняя панель) | `useQuickActions` в `web/src/guide.tsx` | форма должна открываться по `?new=1` |
| Задача дня, первый шаг, сценарий «Пройти вместе», шаг тура | см. таблицу «Как добавить» в `ONBOARDING.md` | цель подсветки — атрибут `data-tour` |
| Пункт меню | `web/src/shell.tsx` (массив навигации) + маршрут в `main.tsx` | условие `show` — по правам; новый корневой путь — ещё и `rewrites` в `vercel.json` |
| Переменная окружения | `server/src/config.ts` | добавить в `DEPLOY.md` и на Vercel |
| Хранение файлов | `server/src/storage.ts` | |
| Лендинг | `landing/*.html`, `landing/build.py` → `npm run build:landing` | `python3 landing/verify.py` |
| Действие в админке платформы | `routes/platform.ts` (команды пользователя — `/users/:id/:cmd`) + `pages/platform.tsx` | причина обязательна; запись через `auditUser` / `auditTenant` |
| Что видно в режиме поддержки | `SUPPORT_PERMISSIONS` в `services.ts` | только права просмотра |
| Изменить схему путей (участки, стрелка, цвета клиентов) | разметка — `server/src/rail-layout.ts`; данные — `analytics.ts`; рисование — `TrackSchema` в `web/src/viz.tsx` | цвета клиентов — `CLIENT_COLORS`, закреплены за клиентом сервером |
| Новый график или схема занятости | данные — `server/src/analytics.ts`; рисование — `web/src/viz.tsx`; размещение — `web/src/pages/occupancy.tsx` | цвета — `VIZ` в `viz.tsx`; статусы всегда с иконкой и подписью |
| Новая услуга из фактов | `SERVICE_CATALOG` и `collectServices` в `server/src/finance.ts` | ключ идемпотентности `ИСТОЧНИК:id`; проверить тест повторного сбора |
| Правило расчёта суммы | `priceLine` в `server/src/finance.ts` | только BigInt, не float; версия формулы пишется в `calc` |
| Новый отчёт | `REPORTS` и `BUILDERS` в `server/src/reports.ts` | права в `perm`; тест «каждый отчёт строится» проверит |
| Новый вид проблемы | `detectProblems`, `KIND_PERM`, `KIND_LABEL` в `server/src/problems.ts` | ключ `ВИД:id` — по нему проблема закрывается сама |
| Время утреннего/вечернего отчёта | `crons` в `vercel.json` (UTC) | Алматы = UTC+5 |
| Демо-данные | `server/src/seed.ts` | на проде грузятся только в пустую базу при `SEED_DEMO=1` |
| Что видит клиент в кабинете | DTO в `server/src/routes/portal.ts` (`cargoDto`, `clientDocs`, …) | только поля для клиента; фильтр по `client_id` обязателен; тест QA-35 в `portal.test.ts` |
| Новый вид заявки клиента | `portal_requests.kind` (миграция) + `REQUEST_KIND_*` в `server/src/portal.ts` + принятие в `routes/client-portal.ts` | принятие создаёт запись в начальном статусе, не подтверждает |
| Право кабинета клиента | `PORTAL_PERMISSIONS` / `PORTAL_ROLE_TEMPLATES` в `server/src/portal.ts` | не путать с правами сотрудников в `rbac.ts` |
