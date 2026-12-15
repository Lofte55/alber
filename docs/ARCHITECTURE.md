# Архитектура ALBER

## Слои

| Слой | Технология | Где |
|---|---|---|
| Лендинг | статический HTML (собирается Python-скриптом) | `landing/` → `dist/` |
| Кабинет | React 19, Vite 8, React Router 7, TanStack Query, свой CSS, иконки lucide | `web/` → `dist/app.html` + `dist/assets/` |
| API | Node 22, Hono, Zod 4 (русские сообщения ошибок) | `server/src/` → бандл `server-dist/runtime.mjs` |
| База | PostgreSQL: Neon на проде, PGlite локально и в тестах (тот же SQL) | `server/migrations/` |
| Файлы | приватный Vercel Blob на проде, диск локально | `server/src/storage.ts` |
| Хостинг | Vercel, регион `fra1`, одна функция `api/index.js` | `vercel.json` |

API общий для веб-кабинета и будущего мобильного приложения: вся логика и все проверки — на сервере, интерфейс только показывает.

## Ключевые решения и почему

| Решение | Почему |
|---|---|
| Одна функция Vercel + rewrite `/api/:path*` → `/api?__p=…` | catch-all `[...path]` на Vercel без фреймворка ловил только один сегмент пути |
| Ленивая инициализация `getRuntime()` | миграции и демо-данные выполняются при первом запросе инстанса; при ошибке состояние сбрасывается и следующий запрос пробует снова |
| Миграции под `pg_advisory_xact_lock(724001)` | несколько инстансов могут стартовать одновременно |
| PGlite локально | dev и тесты без Docker; тот же SQL, что и Postgres |
| Даты (`date`) читаются строкой | чтобы «только дата» не сдвигалась часовым поясом |
| Роли = наборы прав, проверка `requirePerm(ctx, …anyOf)` | должности в коде не зашиты; предприятие собирает роли само |
| Чек-листы готовности — одна функция для экрана и команды | интерфейс и сервер не могут разойтись в том, что блокирует |
| Статусы меняются только командами `/:id/:cmd` | каждый переход проверяется и журналируется |
| Нумерация под advisory-блокировкой (`nextNumber`) | параллельные запросы не получают одинаковый номер |
| Отказы в правах пишутся в журнал вне транзакции | иначе откат транзакции стирал бы запись об отказе |
| Версия записи (`version`) в справочниках | конфликт параллельных правок виден, а не теряется |
| Интеграций с Кеден и инспектором нет | ТЗ: внешние системы, оператор вносит факты с источником |

## Безопасность

- Пароли — `scrypt`; минимум 10 символов. Сессия — httpOnly cookie `svh_sid`, в базе хранится только sha256 токена.
- MFA (TOTP, приложение-аутентификатор) обязательна для владельца, админа платформы и носителей 🔐-прав (`MFA_PERMISSIONS` в `rbac.ts`). Секрет MFA зашифрован AES-GCM ключом из `APP_SECRET`. Выключатель `MFA_REQUIRED=0` (`config.mfaRequired`) отключает требование для демо — сейчас на проде **выключено**.
- CSRF: заголовок `x-svh-csrf: 1` на изменяющих запросах; в production дополнительно `Origin` должен совпадать с хостом.
- Изоляция предприятий: каждый запрос к `/api/t/:tenantId` проверяет активное членство; чужое и несуществующее дают одинаковый ответ (без утечки факта существования).
- Объекты: сотрудник видит только разрешённые объекты (`requireSite`, фильтр `site_id = ANY(...)`).
- Файлы: тип определяется по сигнатуре содержимого, а не по расширению; выдача только по подписанной ссылке на 5 минут, привязанной к пользователю.
- Rate limit на вход, MFA, сброс пароля, заявки на подключение. Хранится в памяти инстанса — на нескольких инстансах лимит мягче (см. ROADMAP).
- Админ платформы: отдельный контур `/api/platform` (флаг `is_platform_admin` + MFA). Данные предприятий — только через `support_access` (только чтение, срок ≤ 8 ч, причина, уведомление владельцу, журнал).
- Заголовки: `no-store` для кабинета и API, неизменяемый кэш для `/assets`.
- CSV-выгрузки экранируют значения, начинающиеся с `= + - @` (защита от формул).

## Данные

Подробно — [DATA_MODEL.md](DATA_MODEL.md). Группы таблиц:

- Платформа и доступ: `users` (флаг админа платформы), `sessions`, `password_resets`, `tenants`, `roles`, `role_permissions`, `memberships`, `membership_roles`, `membership_sites`, `invitations`, `connect_requests`.
- Справочники: `legal_entities`, `sites`, `resources`, `clients`, `brokers`, `client_brokers`, `documents`.
- Админка платформы: `support_access` (временный доступ поддержки), `users.locked_reason` / `locked_by`.
- Сквозное: `audit_events`, `notifications`, `mail_outbox`, `schema_migrations` (служебная, создаётся в `db.ts`).
- Тупик и брони: `rail_agreements`, `rail_requests`, `wagons`, `wagon_visits`, `rail_events`, `track_snapshots` + `track_observations` (перепись), `rail_discrepancies`, `rail_weighings`, `bookings`.
- СВХ: `svh_arrivals`, `svh_consignments`, `svh_declarations` + `svh_declaration_links`, `svh_checks` (чек-лист документов), `svh_customs_confirmations`, `svh_operations`, `svh_movements`, `svh_issues`, `svh_incidents`.

## Окружения

| | Локально (`npm run dev`) | Прод (Vercel) |
|---|---|---|
| Адрес | http://localhost:5180 | https://alber-five.vercel.app |
| База | PGlite в `server/.data/pglite` | Neon `neon-copper-nest` |
| Файлы | `server/.data/files` | Blob `alber-files` (приватный) |
| Письма | `/dev/mail` | `/dev/mail` (только админ платформы, пока `DEMO_MAILBOX=1`) |
| Демо-данные | всегда при пустой базе | при `SEED_DEMO=1` и заданном `SEED_DEMO_PASSWORD` |
