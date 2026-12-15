# ALBER — правила работы с проектом

Отвечать владельцу по-русски.

## Сначала прочитать

1. `docs/README.md` — оглавление документации.
2. `docs/SYSTEM_MAP.md` — где что лежит и куда идти с задачей.
3. `docs/BUSINESS_PROCESSES.md` — что за чем идёт в процессах, что блокирует.
4. При ошибке — сначала `docs/TROUBLESHOOTING.md`.

## Документацию вести вместе с кодом

- Изменил маршруты, миграции или `server/src/rbac.ts` → `npm run docs` (пересобирает `docs/API.md`, `DATA_MODEL.md`, `ROLES.md`; руками их не править).
- Изменил поведение процесса → обновить `docs/BUSINESS_PROCESSES.md` в том же изменении.
- Нашёл и починил проблему → строка в `docs/TROUBLESHOOTING.md` (симптом → причина → решение).
- Новая переменная окружения → `server/src/config.ts` + `docs/DEPLOY.md`.
- Решение владельца → таблица в `docs/ROADMAP.md`.
- Выкладка → строка в `docs/CHANGELOG.md`.

## Перед коммитом

```bash
npm test && npm run typecheck && npm run build
```

## Нельзя

- Редактировать уже применённые миграции — только новый файл `server/migrations/00N_*.sql`.
- Писать секреты в код, документацию или чат. Пароль демо на проде — только в `.demo-credentials.local`.
- Менять `APP_SECRET` на Vercel (сломает MFA у всех).
- Подключать ALBER к другой базе, кроме `neon-copper-nest`.
- Менять статусы напрямую в обход команд `/:id/:cmd` и чек-листов готовности.
