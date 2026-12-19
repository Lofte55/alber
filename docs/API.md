# API ALBER

> Сгенерировано `npm run docs` из кода — не редактировать вручную.

Все изменяющие запросы требуют заголовок `x-svh-csrf: 1` и сессионную cookie `svh_sid`. Ошибки: `{ code, message, details }`.
Команды вида `/:id/:cmd` перечислены в колонке «Права/команды» по коду обработчика. Несколько прав через запятую или «/» — достаточно любого.
«—» в маршрутах `/api/t/:tenantId` — нужен только активный доступ к предприятию (сессия + членство); в `/api/auth` — публичный или по сессии; в `/api/platform` — админ платформы с MFA.

## Вход, MFA, пароль, приглашения, заявка на подключение

Файл: `server/src/routes/auth.ts`

| Метод | Путь | Права/команды |
|---|---|---|
| POST | `/api/auth/login` | — |
| POST | `/api/auth/logout` | — |
| GET | `/api/auth/me` | — |
| POST | `/api/auth/workspaces/:tenantId/touch` | — |
| POST | `/api/auth/mfa/setup` | — |
| POST | `/api/auth/mfa/enable` | — |
| POST | `/api/auth/mfa/verify` | — |
| POST | `/api/auth/forgot` | — |
| POST | `/api/auth/reset` | — |
| POST | `/api/auth/change-password` | — |
| POST | `/api/auth/sessions/revoke-others` | — |
| GET | `/api/auth/invitations/:token` | — |
| POST | `/api/auth/invitations/:token/accept` | — |
| POST | `/api/auth/connect-requests` | — |
| GET | `/api/auth/client-invitations/:token` | — |
| POST | `/api/auth/client-invitations/:token/accept` | — |
| POST | `/api/auth/training` | — |
| POST | `/api/auth/training/reset` | — |

## Администратор платформы (нужна MFA)

Файл: `server/src/routes/platform.ts`

| Метод | Путь | Права/команды |
|---|---|---|
| GET | `/api/platform/overview` | — |
| GET | `/api/platform/connect-requests` | — |
| POST | `/api/platform/connect-requests/:id/approve` | — |
| POST | `/api/platform/connect-requests/:id/reject` | — |
| GET | `/api/platform/tenants` | — |
| GET | `/api/platform/tenants/:id` | — |
| GET | `/api/platform/tenants/:id/analytics` | — |
| PUT | `/api/platform/tenants/:id` | — |
| POST | `/api/platform/tenants/:id/status` | — |
| POST | `/api/platform/tenants/:id/owner-invitation` | — |
| POST | `/api/platform/tenants/:id/invitations` | — |
| POST | `/api/platform/tenants/:id/invitations/:invId/:cmd` | команды: action→invitation.resent, action→invitation.revoked |
| PUT | `/api/platform/tenants/:id/members/:mid/access` | — |
| POST | `/api/platform/tenants/:id/members/:mid/revoke` | — |
| POST | `/api/platform/tenants/:id/support-access` | — |
| POST | `/api/platform/support-access/:id/end` | — |
| GET | `/api/platform/support-access` | — |
| GET | `/api/platform/users` | — |
| GET | `/api/platform/users/:id` | — |
| POST | `/api/platform/users/:id/:cmd` | команды: action→platform.password_reset_sent, action→platform.mfa_reset, action→platform.user_locked, action→platform.user_unlocked, action→platform.sessions_revoked |
| POST | `/api/platform/jobs/:job` | — |
| GET | `/api/platform/jobs` | — |
| GET | `/api/platform/audit` | — |

## Рабочее пространство: контекст, сводка, организация, объекты, ресурсы, команда, клиенты, журнал

Файл: `server/src/routes/tenant.ts`

| Метод | Путь | Права/команды |
|---|---|---|
| GET | `/api/t/:tenantId/context` | — |
| GET | `/api/t/:tenantId/dashboard` | — |
| PUT | `/api/t/:tenantId/organization` | tenant.manage |
| POST | `/api/t/:tenantId/onboarding` | tenant.manage |
| GET | `/api/t/:tenantId/legal-entities` | — |
| POST | `/api/t/:tenantId/legal-entities` | legal.manage |
| PUT | `/api/t/:tenantId/legal-entities/:id` | legal.manage |
| GET | `/api/t/:tenantId/sites` | — |
| POST | `/api/t/:tenantId/sites` | site.manage |
| PUT | `/api/t/:tenantId/sites/:id` | site.manage |
| GET | `/api/t/:tenantId/resources` | — |
| POST | `/api/t/:tenantId/resources` | resource.manage |
| PUT | `/api/t/:tenantId/resources/:id` | resource.manage |
| GET | `/api/t/:tenantId/roles` | member.invite, member.manage, tenant.manage |
| GET | `/api/t/:tenantId/members` | member.invite, member.manage, tenant.manage |
| GET | `/api/t/:tenantId/invitations` | member.invite, member.manage, tenant.manage |
| POST | `/api/t/:tenantId/invitations` | member.invite |
| POST | `/api/t/:tenantId/invitations/:id/resend` | member.invite |
| POST | `/api/t/:tenantId/invitations/:id/revoke` | member.invite, member.manage |
| PUT | `/api/t/:tenantId/members/:id/access` | member.manage |
| POST | `/api/t/:tenantId/me/work-roles` | — |
| POST | `/api/t/:tenantId/members/:id/revoke` | member.manage |
| POST | `/api/t/:tenantId/members/:id/reset-mfa` | member.manage |
| GET | `/api/t/:tenantId/clients` | client.read |
| GET | `/api/t/:tenantId/clients/:id` | client.read |
| POST | `/api/t/:tenantId/clients` | client.manage |
| PUT | `/api/t/:tenantId/clients/:id` | client.manage |
| GET | `/api/t/:tenantId/brokers` | client.read, broker.manage |
| POST | `/api/t/:tenantId/brokers` | broker.manage |
| PUT | `/api/t/:tenantId/brokers/:id` | broker.manage |
| GET | `/api/t/:tenantId/audit` | audit.read |
| GET | `/api/t/:tenantId/notifications` | — |
| POST | `/api/t/:tenantId/notifications/read` | — |
| GET | `/api/t/:tenantId/search` | — |
| GET | `/api/t/:tenantId/analytics` | — |

## Документы и файлы

Файл: `server/src/routes/documents.ts`

| Метод | Путь | Права/команды |
|---|---|---|
| GET | `/api/t/:tenantId/documents` | document.read |
| POST | `/api/t/:tenantId/documents` | document.upload, client.manage, svh.receive |
| POST | `/api/t/:tenantId/documents/:id/link` | document.read |
| POST | `/api/t/:tenantId/documents/:id/client-visible` | document.upload, client.manage |

## Скачивание по подписанной ссылке

Файл: `server/src/routes/files.ts`

| Метод | Путь | Права/команды |
|---|---|---|
| GET | `/api/files/:token` | — |

## Этап B — ж/д тупик

Файл: `server/src/routes/rail.ts`

| Метод | Путь | Права/команды |
|---|---|---|
| GET | `/api/t/:tenantId/rail/agreements` | rail.observe, contract.manage |
| POST | `/api/t/:tenantId/rail/agreements` | rail.confirm_event, contract.manage |
| PUT | `/api/t/:tenantId/rail/agreements/:id` | rail.confirm_event, contract.manage |
| POST | `/api/t/:tenantId/rail/agreements/:id/:cmd` | rail.confirm_event, contract.manage<br>команды: send, sign, activate, handover, terminate |
| GET | `/api/t/:tenantId/rail/requests` | rail.observe |
| GET | `/api/t/:tenantId/rail/requests/:id` | rail.observe |
| POST | `/api/t/:tenantId/rail/requests` | rail.reconcile, rail.confirm_event |
| POST | `/api/t/:tenantId/rail/requests/:id/transition` | rail.reconcile, rail.confirm_event |
| GET | `/api/t/:tenantId/rail/visits` | rail.observe |
| GET | `/api/t/:tenantId/rail/visits/:id` | rail.observe |
| POST | `/api/t/:tenantId/rail/visits` | rail.reconcile, rail.confirm_event |
| POST | `/api/t/:tenantId/rail/visits/:id/:cmd` | rail.reconcile, rail.confirm_event<br>команды: supply, move, request-removal, remove, cancel, correct, resolve-incident |
| GET | `/api/t/:tenantId/rail/weighings` | rail.observe |
| POST | `/api/t/:tenantId/rail/weighings` | rail.reconcile, rail.confirm_event |
| GET | `/api/t/:tenantId/rail/snapshots` | rail.observe |
| POST | `/api/t/:tenantId/rail/snapshots` | rail.reconcile |
| GET | `/api/t/:tenantId/rail/snapshots/:id` | rail.observe |
| PUT | `/api/t/:tenantId/rail/snapshots/:id/tracks/:trackId` | rail.reconcile |
| POST | `/api/t/:tenantId/rail/snapshots/:id/apply` | rail.reconcile, rail.confirm_event |
| GET | `/api/t/:tenantId/rail/discrepancies` | rail.observe |
| POST | `/api/t/:tenantId/rail/discrepancies/:id/resolve` | rail.reconcile, rail.confirm_event |
| GET | `/api/t/:tenantId/rail/journal.csv` | rail.observe |
| GET | `/api/t/:tenantId/rail/overview` | rail.observe |

## Этап B — бронирования

Файл: `server/src/routes/bookings.ts`

| Метод | Путь | Права/команды |
|---|---|---|
| GET | `/api/t/:tenantId/bookings` | booking.read |
| GET | `/api/t/:tenantId/bookings/resources` | booking.read |
| GET | `/api/t/:tenantId/bookings/warehouses` | booking.read |
| POST | `/api/t/:tenantId/bookings` | booking.create, booking.confirm |
| POST | `/api/t/:tenantId/bookings/:id/:cmd` | команды: hold→booking.create, confirm→booking.confirm, start→booking.confirm, complete→booking.confirm, cancel→booking.create, extend→booking.confirm |

## Этап C — СВХ

Файл: `server/src/routes/svh.ts`

| Метод | Путь | Права/команды |
|---|---|---|
| POST | `/api/t/:tenantId/svh/arrivals` | svh.receive |
| GET | `/api/t/:tenantId/svh/arrivals` | svh.read |
| GET | `/api/t/:tenantId/svh/arrivals/:id` | svh.read |
| POST | `/api/t/:tenantId/svh/arrivals/:id/:cmd` | команды: enter-zone→svh.receive, set-gate→svh.receive, photos-sent→svh.receive, confirm-registration→svh.customs.record, reseal-seal→svh.handling.execute, reseal-photo-sent→svh.handling.execute, reseal-registered→svh.customs.record, docs-to-driver→svh.receive, leave→svh.receive |
| GET | `/api/t/:tenantId/svh/gates` | svh.read |
| GET | `/api/t/:tenantId/svh/consignments` | svh.read |
| GET | `/api/t/:tenantId/svh/overview` | svh.read |
| GET | `/api/t/:tenantId/svh/consignments/:id` | svh.read |
| POST | `/api/t/:tenantId/svh/consignments/:id/:cmd` | команды: notify-client→svh.receive, set-missing-docs→svh.receive/svh.customs.record, check→svh.receive/svh.customs.record, safe-package→svh.customs.record, documents-checked→svh.customs.record, keden-record→svh.customs.record, transit-close→svh.customs.record, declaration→svh.customs.record/svh.receive, customs-request→svh.customs.record, customs-decision→svh.customs.verify, operation-start→svh.handling.execute, operation-finish→svh.handling.execute, dt-check→svh.customs.record/svh.release.verify, keden-release-mark→svh.release.verify, finance-check→payment.confirm, recipient→svh.release.verify/svh.issue, issue→svh.issue, incident→svh.receive/svh.handling.execute/svh.customs.record |
| POST | `/api/t/:tenantId/svh/incidents/:id/resolve` | svh.release.verify, svh.customs.verify |
| GET | `/api/t/:tenantId/svh/members` | svh.read |

## Этап D — финансы

Файл: `server/src/routes/finance.ts`

| Метод | Путь | Права/команды |
|---|---|---|
| GET | `/api/t/:tenantId/finance/overview` | — |
| GET | `/api/t/:tenantId/finance/debts` | — |
| GET | `/api/t/:tenantId/finance/services` | — |
| PUT | `/api/t/:tenantId/finance/services/:id` | — |
| POST | `/api/t/:tenantId/finance/tariffs` | — |
| GET | `/api/t/:tenantId/finance/contracts` | — |
| POST | `/api/t/:tenantId/finance/contracts` | — |
| PUT | `/api/t/:tenantId/finance/contracts/:id` | — |
| POST | `/api/t/:tenantId/finance/contracts/:id/:cmd` | —<br>команды: send, sign, activate, terminate |
| GET | `/api/t/:tenantId/finance/events` | — |
| POST | `/api/t/:tenantId/finance/events` | — |
| POST | `/api/t/:tenantId/finance/events/:id/:cmd` | —<br>команды: confirm, not-billable, void |
| POST | `/api/t/:tenantId/finance/collect` | — |
| GET | `/api/t/:tenantId/finance/charges` | — |
| POST | `/api/t/:tenantId/finance/charges/approve` | — |
| POST | `/api/t/:tenantId/finance/charges/recalculate` | — |
| POST | `/api/t/:tenantId/finance/charges/:id/:cmd` | —<br>команды: void, adjust |
| GET | `/api/t/:tenantId/finance/penalties` | — |
| POST | `/api/t/:tenantId/finance/penalties` | — |
| POST | `/api/t/:tenantId/finance/penalties/:id/:cmd` | —<br>команды: approve, present, dispute, waive |
| GET | `/api/t/:tenantId/finance/reconciliations` | — |
| GET | `/api/t/:tenantId/finance/reconciliations/:id` | — |
| POST | `/api/t/:tenantId/finance/reconciliations/run` | — |
| POST | `/api/t/:tenantId/finance/reconciliations` | — |
| POST | `/api/t/:tenantId/finance/reconciliations/:id/:cmd` | —<br>команды: remove-charge, close |
| GET | `/api/t/:tenantId/finance/invoices` | — |
| GET | `/api/t/:tenantId/finance/invoices/:id` | — |
| POST | `/api/t/:tenantId/finance/invoices` | — |
| POST | `/api/t/:tenantId/finance/invoices/:id/:cmd` | —<br>команды: issue, cancel |
| GET | `/api/t/:tenantId/finance/payments` | — |
| POST | `/api/t/:tenantId/finance/payments` | — |
| POST | `/api/t/:tenantId/finance/payments/:id/:cmd` | —<br>команды: confirm, reverse, allocate |
| POST | `/api/t/:tenantId/finance/allocations/:id/reverse` | — |
| GET | `/api/t/:tenantId/finance/lookups` | — |

## Этап E — отчёты, очередь проблем, рабочий стол

Файл: `server/src/routes/reports.ts`

| Метод | Путь | Права/команды |
|---|---|---|
| GET | `/api/t/:tenantId/reports` | report.read, report.finance.read, audit.read |
| GET | `/api/t/:tenantId/reports/runs/:id` | — |
| GET | `/api/t/:tenantId/reports/:key` | — |
| GET | `/api/t/:tenantId/reports/:key/runs` | — |
| POST | `/api/t/:tenantId/reports/:key/runs` | — |
| GET | `/api/t/:tenantId/reports/:key/export.xlsx` | report.export |
| GET | `/api/t/:tenantId/problems` | — |
| GET | `/api/t/:tenantId/problems/:id` | — |
| GET | `/api/t/:tenantId/problems/:id/assignees` | — |
| POST | `/api/t/:tenantId/problems/:id/:cmd` | —<br>команды: assign, start, note, dismiss |
| GET | `/api/t/:tenantId/workdesk` | — |

## Этап F — доступы клиентов в кабинет и заявки клиентов (сторона предприятия)

Файл: `server/src/routes/client-portal.ts`

| Метод | Путь | Права/команды |
|---|---|---|
| GET | `/api/t/:tenantId/clients/:id/portal` | client.read |
| POST | `/api/t/:tenantId/clients/:id/portal/invite` | client.manage |
| PUT | `/api/t/:tenantId/clients/:id/portal/members/:mid` | client.manage |
| POST | `/api/t/:tenantId/clients/:id/portal/members/:mid/revoke` | client.manage |
| POST | `/api/t/:tenantId/clients/:id/portal/invitations/:iid/revoke` | client.manage |
| GET | `/api/t/:tenantId/client-requests` | — |
| GET | `/api/t/:tenantId/client-requests/:id` | — |
| POST | `/api/t/:tenantId/client-requests/:id/:cmd{review|accept|reject}` | booking.create, rail.reconcile, rail.confirm_event<br>команды: perm→portal.requests, action→booking.created, perm→portal.requests |

## Онбординг — задачи дня, первые шаги, тур, «Пройти вместе»

Файл: `server/src/routes/guide.ts`

| Метод | Путь | Права/команды |
|---|---|---|
| GET | `/api/t/:tenantId/guide` | — |
| POST | `/api/t/:tenantId/guide/:cmd{tour-done|tour-reset|hide-first-steps|show-first-steps}` | — |
| POST | `/api/t/:tenantId/guide/mark` | — |
| GET | `/api/t/:tenantId/guide/walkthrough/:key` | — |
| POST | `/api/t/:tenantId/guide/walkthrough/:key/done` | — |

## Этап F — кабинет клиента (внешний API; доступ по client_members и правам portal.*)

Файл: `server/src/routes/portal.ts`

| Метод | Путь | Права/команды |
|---|---|---|
| GET | `/api/portal/:memberId/context` | — |
| GET | `/api/portal/:memberId/home` | — |
| GET | `/api/portal/:memberId/cargo` | — |
| GET | `/api/portal/:memberId/cargo/:id` | — |
| GET | `/api/portal/:memberId/wagons` | — |
| GET | `/api/portal/:memberId/wagons/:id` | — |
| GET | `/api/portal/:memberId/bookings` | — |
| GET | `/api/portal/:memberId/requests` | — |
| POST | `/api/portal/:memberId/requests` | — |
| POST | `/api/portal/:memberId/requests/:id/cancel` | — |
| POST | `/api/portal/:memberId/requests/:id/files` | — |
| GET | `/api/portal/:memberId/documents` | — |
| POST | `/api/portal/:memberId/documents/:id/link` | — |
| GET | `/api/portal/:memberId/finance` | — |
| GET | `/api/portal/:memberId/reconciliations/:id` | — |
| POST | `/api/portal/:memberId/reconciliations/:id/:cmd{agree|dispute}` | —<br>команды: dispute, agree |
| GET | `/api/portal/:memberId/team` | — |
| POST | `/api/portal/:memberId/team/invite` | — |
| PUT | `/api/portal/:memberId/team/:id` | — |
| POST | `/api/portal/:memberId/team/:id/revoke` | — |
| POST | `/api/portal/:memberId/team/invitations/:id/revoke` | — |
| GET | `/api/portal/:memberId/notifications` | — |
| POST | `/api/portal/:memberId/notifications/read` | — |

Служебные: `GET /api/health`, `GET /api/dev/mail` (dev; на Vercel — только админ платформы при `DEMO_MAILBOX=1`).

Всего маршрутов: 203.
