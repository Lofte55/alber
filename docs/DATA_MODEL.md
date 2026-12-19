# Модель данных ALBER

> Сгенерировано `npm run docs` из кода — не редактировать вручную.

PostgreSQL. Миграции — `server/migrations/*.sql`, применяются при старте по порядку (таблица `schema_migrations`).
Все таблицы предприятия несут `tenant_id`; связи между сущностями проверяются в коде на принадлежность одному предприятию.

## 001_init.sql

Этап A1–A2: аккаунты, рабочие пространства, роли, приглашения, справочники, аудит.

### users

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `email` text NOT NULL
- `name` text NOT NULL
- `password_hash` text
- `email_verified_at` timestamptz
- `mfa_secret` text
- `mfa_enabled_at` timestamptz
- `is_platform_admin` boolean NOT NULL DEFAULT false
- `locked_at` timestamptz
- `last_login_at` timestamptz
- `created_at` timestamptz NOT NULL DEFAULT now()
- `updated_at` timestamptz NOT NULL DEFAULT now()

### sessions

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `token_hash` text NOT NULL UNIQUE
- `user_id` uuid NOT NULL REFERENCES users(id)
- `mfa_passed` boolean NOT NULL DEFAULT false
- `created_at` timestamptz NOT NULL DEFAULT now()
- `last_seen_at` timestamptz NOT NULL DEFAULT now()
- `expires_at` timestamptz NOT NULL
- `revoked_at` timestamptz
- `user_agent` text
- `ip` text

### password_resets

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `user_id` uuid NOT NULL REFERENCES users(id)
- `token_hash` text NOT NULL UNIQUE
- `expires_at` timestamptz NOT NULL
- `used_at` timestamptz
- `created_at` timestamptz NOT NULL DEFAULT now()

### tenants

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `name` text NOT NULL
- `city` text
- `contact_phone` text
- `contact_email` text
- `timezone` text NOT NULL DEFAULT 'Asia/Almaty'
- `status` text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SUSPENDED'))
- `onboarding_step` int NOT NULL DEFAULT 1
- `onboarding_completed_at` timestamptz
- `created_at` timestamptz NOT NULL DEFAULT now()
- `updated_at` timestamptz NOT NULL DEFAULT now()
- `version` int NOT NULL DEFAULT 1

### roles

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `key` text NOT NULL
- `name` text NOT NULL
- `description` text
- `is_system` boolean NOT NULL DEFAULT true
- `created_at` timestamptz NOT NULL DEFAULT now()

### role_permissions

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `role_id` uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE
- `permission` text NOT NULL

### memberships

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `user_id` uuid NOT NULL REFERENCES users(id)
- `status` text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED'))
- `all_sites` boolean NOT NULL DEFAULT true
- `last_used_at` timestamptz
- `last_action_at` timestamptz
- `created_at` timestamptz NOT NULL DEFAULT now()
- `revoked_at` timestamptz

### membership_roles

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `membership_id` uuid NOT NULL REFERENCES memberships(id) ON DELETE CASCADE
- `role_id` uuid NOT NULL REFERENCES roles(id)

### legal_entities

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `name` text NOT NULL
- `country` text NOT NULL DEFAULT 'KZ'
- `entity_type` text NOT NULL DEFAULT 'LEGAL'
- `identifier` text
- `identifier_norm` text
- `address` text
- `bank_details` text
- `is_active` boolean NOT NULL DEFAULT true
- `created_at` timestamptz NOT NULL DEFAULT now()
- `created_by` uuid REFERENCES users(id)
- `updated_at` timestamptz NOT NULL DEFAULT now()
- `version` int NOT NULL DEFAULT 1

### sites

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `name` text NOT NULL
- `code` text NOT NULL
- `address` text
- `modules` text[] NOT NULL DEFAULT '{}'
- `is_active` boolean NOT NULL DEFAULT true
- `created_at` timestamptz NOT NULL DEFAULT now()
- `created_by` uuid REFERENCES users(id)
- `updated_at` timestamptz NOT NULL DEFAULT now()
- `version` int NOT NULL DEFAULT 1

### membership_sites

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `membership_id` uuid NOT NULL REFERENCES memberships(id) ON DELETE CASCADE
- `site_id` uuid NOT NULL REFERENCES sites(id)

### invitations

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `email` text NOT NULL
- `name` text
- `role_ids` uuid[] NOT NULL
- `all_sites` boolean NOT NULL DEFAULT true
- `site_ids` uuid[] NOT NULL DEFAULT '{}'
- `token_hash` text NOT NULL UNIQUE
- `expires_at` timestamptz NOT NULL
- `accepted_at` timestamptz
- `revoked_at` timestamptz
- `last_sent_at` timestamptz NOT NULL DEFAULT now()
- `send_count` int NOT NULL DEFAULT 1
- `invited_by` uuid REFERENCES users(id)
- `created_at` timestamptz NOT NULL DEFAULT now()

### resources

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `site_id` uuid NOT NULL REFERENCES sites(id)
- `parent_id` uuid REFERENCES resources(id)
- `type` text NOT NULL CHECK (type IN ('TRACK','GATE','CUSTOMS_ZONE','COVERED_WAREHOUSE','OPEN_YARD','PLACE','HANDLING_
- `code` text NOT NULL
- `name` text NOT NULL
- `capacity_unit` text
- `capacity_value` numeric(14,3)
- `constraints_note` text
- `note` text
- `sort_order` int NOT NULL DEFAULT 0
- `is_active` boolean NOT NULL DEFAULT true
- `created_at` timestamptz NOT NULL DEFAULT now()
- `created_by` uuid REFERENCES users(id)
- `updated_at` timestamptz NOT NULL DEFAULT now()
- `version` int NOT NULL DEFAULT 1

### clients

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `party_type` text NOT NULL DEFAULT 'LEGAL' CHECK (party_type IN ('LEGAL','INDIVIDUAL','SOLE_PROPRIETOR'))
- `country` text NOT NULL DEFAULT 'KZ'
- `legal_name` text NOT NULL
- `identifier` text
- `identifier_norm` text
- `kpp` text
- `address` text
- `contact_name` text
- `contact_phone` text
- `contact_email` text
- `responsible_user_id` uuid REFERENCES users(id)
- `note` text
- `is_active` boolean NOT NULL DEFAULT true
- `created_at` timestamptz NOT NULL DEFAULT now()
- `created_by` uuid REFERENCES users(id)
- `updated_at` timestamptz NOT NULL DEFAULT now()
- `version` int NOT NULL DEFAULT 1

### brokers

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `name` text NOT NULL
- `organization` text
- `phone` text
- `email` text
- `zone` text
- `note` text
- `created_at` timestamptz NOT NULL DEFAULT now()
- `created_by` uuid REFERENCES users(id)
- `updated_at` timestamptz NOT NULL DEFAULT now()

### client_brokers

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `client_id` uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE
- `broker_id` uuid NOT NULL REFERENCES brokers(id) ON DELETE CASCADE

### documents

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `entity_type` text NOT NULL
- `entity_id` uuid NOT NULL
- `doc_type` text NOT NULL
- `title` text NOT NULL
- `doc_number` text
- `doc_date` date
- `valid_until` date
- `original_name` text NOT NULL
- `mime` text NOT NULL
- `size_bytes` int NOT NULL
- `storage_key` text NOT NULL
- `scan_status` text NOT NULL DEFAULT 'NOT_SCANNED'
- `version` int NOT NULL DEFAULT 1
- `uploaded_by` uuid REFERENCES users(id)
- `created_at` timestamptz NOT NULL DEFAULT now()

### connect_requests

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `company_name` text NOT NULL
- `party_type` text NOT NULL
- `identifier` text
- `city` text NOT NULL
- `contact_name` text NOT NULL
- `email` text NOT NULL
- `phone` text NOT NULL
- `modules` text[] NOT NULL
- `comment` text
- `consent_at` timestamptz NOT NULL
- `status` text NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW','APPROVED','REJECTED'))
- `decided_by` uuid REFERENCES users(id)
- `decided_at` timestamptz
- `decision_note` text
- `tenant_id` uuid REFERENCES tenants(id)
- `created_at` timestamptz NOT NULL DEFAULT now()

### notifications

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `user_id` uuid NOT NULL REFERENCES users(id)
- `kind` text NOT NULL
- `title` text NOT NULL
- `body` text
- `link` text
- `dedupe_key` text
- `read_at` timestamptz
- `created_at` timestamptz NOT NULL DEFAULT now()

### audit_events

_Все tenant-зависимые таблицы несут tenant_id; связи проверяются в коде на принадлежность tenant._

- `id` bigserial PRIMARY KEY
- `tenant_id` uuid REFERENCES tenants(id)
- `actor_user_id` uuid REFERENCES users(id)
- `action` text NOT NULL
- `entity_type` text
- `entity_id` text
- `changes` jsonb
- `reason` text
- `outcome` text NOT NULL DEFAULT 'OK'
- `correlation_id` text
- `ip` text
- `created_at` timestamptz NOT NULL DEFAULT now()

### mail_outbox

_Исходящая почта (transactional outbox). В dev письма читаются со страницы /dev/mail._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `to_email` text NOT NULL
- `subject` text NOT NULL
- `body` text NOT NULL
- `link` text
- `status` text NOT NULL DEFAULT 'PENDING'
- `attempts` int NOT NULL DEFAULT 0
- `created_at` timestamptz NOT NULL DEFAULT now()
- `sent_at` timestamptz

## 002_rail_bookings.sql

Этап B: тупик (RAIL-01…06) и бронирования (BOOK-01).

### rail_agreements

_RAIL-01. Трёхсторонние соглашения_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `site_id` uuid NOT NULL REFERENCES sites(id)
- `client_id` uuid NOT NULL REFERENCES clients(id)
- `legal_entity_id` uuid REFERENCES legal_entities(id)
- `number` text NOT NULL
- `station` text NOT NULL
- `valid_from` date NOT NULL
- `valid_to` date NOT NULL
- `stay_limit_days` int
- `status` text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','AWAITING_CLIENT','AWAITING_STATION','SIGNED_PENDING_C
- `signed_provider_on` date
- `signed_client_on` date
- `signed_station_on` date
- `original_location` text
- `handed_to_dispatcher_on` date
- `terminated_reason` text
- `note` text
- `created_at` timestamptz NOT NULL DEFAULT now()
- `created_by` uuid REFERENCES users(id)
- `updated_at` timestamptz NOT NULL DEFAULT now()
- `version` int NOT NULL DEFAULT 1

### wagons

_RAIL-03. Вагон — постоянный номер; визит — каждое нахождение на объекте_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `number` text NOT NULL
- `wagon_type` text
- `created_at` timestamptz NOT NULL DEFAULT now()

### rail_requests

_RAIL-02. Заявки на подачу/уборку_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `site_id` uuid NOT NULL REFERENCES sites(id)
- `number` text NOT NULL
- `type` text NOT NULL CHECK (type IN ('SUPPLY','REMOVAL'))
- `client_id` uuid NOT NULL REFERENCES clients(id)
- `agreement_id` uuid REFERENCES rail_agreements(id)
- `station` text
- `expected_count` int
- `wagon_numbers` text[] NOT NULL DEFAULT '{}'
- `desired_on` date
- `agreed_on` date
- `source` text NOT NULL CHECK (source IN ('GUARD','STAFF','STATION','CLIENT'))
- `station_confirmation` text
- `responsible_user_id` uuid REFERENCES users(id)
- `status` text NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('DRAFT','RECEIVED','CHECKING','COORDINATED','PARTIALLY_EXEC
- `status_reason` text
- `note` text
- `created_at` timestamptz NOT NULL DEFAULT now()
- `created_by` uuid REFERENCES users(id)
- `updated_at` timestamptz NOT NULL DEFAULT now()
- `version` int NOT NULL DEFAULT 1

### wagon_visits

_RAIL-02. Заявки на подачу/уборку_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `site_id` uuid NOT NULL REFERENCES sites(id)
- `wagon_id` uuid NOT NULL REFERENCES wagons(id)
- `track_id` uuid REFERENCES resources(id)
- `client_id` uuid REFERENCES clients(id)
- `request_id` uuid REFERENCES rail_requests(id)
- `agreement_id` uuid REFERENCES rail_agreements(id)
- `status` text NOT NULL CHECK (status IN ('EXPECTED','ON_SITE','REMOVED','CANCELLED'))
- `planned_supply_on` date
- `supplied_on` date
- `supplied_time` time
- `supplied_precision` text CHECK (supplied_precision IN ('EXACT','DATE_ONLY'))
- `removal_requested` boolean NOT NULL DEFAULT false
- `removed_on` date
- `removed_time` time
- `removed_precision` text CHECK (removed_precision IN ('EXACT','DATE_ONLY'))
- `disputed` boolean NOT NULL DEFAULT false
- `incident` text
- `number_issue` text
- `note` text
- `responsible_user_id` uuid REFERENCES users(id)
- `created_at` timestamptz NOT NULL DEFAULT now()
- `created_by` uuid REFERENCES users(id)
- `updated_at` timestamptz NOT NULL DEFAULT now()
- `version` int NOT NULL DEFAULT 1

### rail_events

_Один активный визит на вагон: повторное прибытие — новый визит, история не перезаписывается._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `visit_id` uuid NOT NULL REFERENCES wagon_visits(id)
- `type` text NOT NULL CHECK (type IN ('SUPPLIED','TRACK_CHANGED','REMOVAL_REQUESTED','REMOVED','CORRECTED','CANCELLED'
- `occurred_on` date NOT NULL
- `occurred_time` time
- `precision` text NOT NULL CHECK (precision IN ('EXACT','DATE_ONLY'))
- `source` text NOT NULL CHECK (source IN ('MANUAL','STATION','INFERRED_FROM_SNAPSHOT','REQUEST'))
- `from_track_id` uuid REFERENCES resources(id)
- `to_track_id` uuid REFERENCES resources(id)
- `snapshot_id` uuid
- `note` text
- `created_at` timestamptz NOT NULL DEFAULT now()
- `created_by` uuid REFERENCES users(id)

### track_snapshots

_RAIL-04. Перепись по путям_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `site_id` uuid NOT NULL REFERENCES sites(id)
- `snapshot_on` date NOT NULL
- `shift` text NOT NULL DEFAULT 'DAY'
- `status` text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPLIED'))
- `applied_at` timestamptz
- `applied_by` uuid REFERENCES users(id)
- `summary` jsonb
- `created_at` timestamptz NOT NULL DEFAULT now()
- `created_by` uuid REFERENCES users(id)
- `updated_at` timestamptz NOT NULL DEFAULT now()
- `version` int NOT NULL DEFAULT 1

### track_observations

_RAIL-04. Перепись по путям_

- `snapshot_id` uuid NOT NULL REFERENCES track_snapshots(id) ON DELETE CASCADE
- `track_id` uuid NOT NULL REFERENCES resources(id)
- `numbers` text[] NOT NULL DEFAULT '{}'

### rail_discrepancies

_Несогласованные расхождения после переписи (видны на экране тупика до решения)_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `site_id` uuid NOT NULL REFERENCES sites(id)
- `snapshot_id` uuid REFERENCES track_snapshots(id)
- `kind` text NOT NULL
- `wagon_number` text
- `track_id` uuid REFERENCES resources(id)
- `description` text NOT NULL
- `status` text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','RESOLVED'))
- `resolution` text
- `resolved_by` uuid REFERENCES users(id)
- `resolved_at` timestamptz
- `created_at` timestamptz NOT NULL DEFAULT now()

### rail_weighings

_RAIL-05. Взвешивания_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `visit_id` uuid NOT NULL REFERENCES wagon_visits(id)
- `weighed_on` date NOT NULL
- `kind` text NOT NULL CHECK (kind IN ('ARRIVAL','DEPARTURE','CONTROL','REWEIGH'))
- `unit` text NOT NULL DEFAULT 't' CHECK (unit IN ('t','kg'))
- `gross` numeric(12,3)
- `tare` numeric(12,3)
- `net` numeric(12,3)
- `allowed` numeric(12,3)
- `winter_mode` boolean NOT NULL DEFAULT false
- `act_number` text
- `performer` text
- `source` text NOT NULL DEFAULT 'MANUAL'
- `note` text
- `created_at` timestamptz NOT NULL DEFAULT now()
- `created_by` uuid REFERENCES users(id)

### bookings

_BOOK-01. Бронирования_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `site_id` uuid NOT NULL REFERENCES sites(id)
- `resource_id` uuid NOT NULL REFERENCES resources(id)
- `client_id` uuid NOT NULL REFERENCES clients(id)
- `start_at` timestamptz NOT NULL
- `end_at` timestamptz NOT NULL
- `quantity` numeric(14,3)
- `status` text NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED','HOLD','CONFIRMED','IN_USE','COMPLETED','CANCE
- `hold_until` timestamptz
- `service` text
- `expected_transport` text
- `contact` text
- `responsible_user_id` uuid REFERENCES users(id)
- `source` text NOT NULL DEFAULT 'STAFF'
- `status_reason` text
- `note` text
- `actual_start_at` timestamptz
- `actual_end_at` timestamptz
- `created_at` timestamptz NOT NULL DEFAULT now()
- `created_by` uuid REFERENCES users(id)
- `updated_at` timestamptz NOT NULL DEFAULT now()
- `version` int NOT NULL DEFAULT 1

Изменения существующих таблиц:

- `sites`: station text

## 003_svh.sql

Этап C: СВХ (SVH-01…08). Транспортное прибытие, товарная партия, таможенные подтверждения и хранение —

### svh_arrivals

_SVH-01. Прибытие транспорта / посылки_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `site_id` uuid NOT NULL REFERENCES sites(id)
- `number` text NOT NULL
- `kind` text NOT NULL CHECK (kind IN ('TRUCK','WAGON','PARCEL'))
- `truck_number` text
- `trailer_number` text
- `driver_name` text
- `driver_phone` text
- `wagon_visit_id` uuid REFERENCES wagon_visits(id)
- `arrived_at` timestamptz NOT NULL
- `placement` text NOT NULL DEFAULT 'ON_SITE_OUTSIDE_CUSTOMS_ZONE' CHECK (placement IN ('OUTSIDE_SITE','ON_SITE_OUTSIDE_CUST
- `zone_resource_id` uuid REFERENCES resources(id)
- `gate_resource_id` uuid REFERENCES resources(id)
- `zone_entered_at` timestamptz,          -- старт 2-часового таймера (подтверждённое размещение в зоне СВХ)
- `zone_confirmed_by` uuid REFERENCES users(id)
- `registration_confirmed_at` timestamptz, -- целевое событие таймера: ручное подтверждение регистрации ответственным
- `registration_confirmed_by` uuid REFERENCES users(id)
- `seal_number` text
- `seal_absent_reason` text
- `parcel_matches_document` boolean
- `photos_sent_at` timestamptz
- `photos_sent_channel` text
- `photos_sent_to` text
- `reseal_required` boolean NOT NULL DEFAULT false
- `new_seal_number` text
- `reseal_photo_sent_at` timestamptz
- `reseal_registered_at` timestamptz
- `docs_to_driver_at` timestamptz
- `left_at` timestamptz
- `note` text
- `created_at` timestamptz NOT NULL DEFAULT now()
- `created_by` uuid REFERENCES users(id)
- `updated_at` timestamptz NOT NULL DEFAULT now()
- `version` int NOT NULL DEFAULT 1

### svh_consignments

_SVH-02. Грузовая партия_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `site_id` uuid NOT NULL REFERENCES sites(id)
- `arrival_id` uuid NOT NULL REFERENCES svh_arrivals(id)
- `number` text NOT NULL
- `kind` text NOT NULL CHECK (kind IN ('FOR_SVH','ONWARD_TRANSIT'))
- `client_id` uuid NOT NULL REFERENCES clients(id)
- `payer_client_id` uuid REFERENCES clients(id)
- `broker_id` uuid REFERENCES brokers(id)
- `legal_entity_id` uuid REFERENCES legal_entities(id)
- `goods` text NOT NULL
- `hs_codes` text[] NOT NULL DEFAULT '{}'
- `declared_weight_kg` numeric(14,3)
- `packages` int
- `items_count` int
- `packaging` text
- `actual_weight_kg` numeric(14,3)
- `actual_packages` int
- `storage_resource_id` uuid REFERENCES resources(id)
- `stored_weight_kg` numeric(14,3) NOT NULL DEFAULT 0
- `stored_packages` int NOT NULL DEFAULT 0
- `stored_at` timestamptz
- `client_notified_at` timestamptz
- `client_notified_channel` text
- `client_notified_result` text
- `clearance_status` text NOT NULL DEFAULT 'DRAFT' CHECK (clearance_status IN ('DRAFT','WAITING_DOCUMENTS','DOCUMENTS_CHECKED','KED
- `missing_documents` text[] NOT NULL DEFAULT '{}'
- `safe_package` text NOT NULL DEFAULT 'NOT_APPLICABLE' CHECK (safe_package IN ('NOT_APPLICABLE','SEALED','TRANSFERRED_TO_AUTHO
- `short_decl_number` text
- `short_decl_date` date
- `keden_recorded_at` timestamptz
- `keden_recorded_by` uuid REFERENCES users(id)
- `keden_source` text
- `transit_status` text NOT NULL DEFAULT 'UNKNOWN' CHECK (transit_status IN ('UNKNOWN','OPEN','CLOSED_CONFIRMED'))
- `transit_closed_at` timestamptz
- `transit_closed_by` uuid REFERENCES users(id)
- `transit_source` text
- `placement` text NOT NULL DEFAULT 'IN_TRANSPORT' CHECK (placement IN ('EXPECTED','IN_TRANSPORT','STORED','PARTIALLY_ISSUED
- `dt_check` text NOT NULL DEFAULT 'NOT_CHECKED' CHECK (dt_check IN ('NOT_CHECKED','MATCHED','MISMATCH'))
- `keden_release_mark_at` timestamptz
- `keden_release_mark_by` uuid REFERENCES users(id)
- `finance_status` text NOT NULL DEFAULT 'NOT_CHECKED' CHECK (finance_status IN ('NOT_CHECKED','PAID_CONFIRMED','POSTPAY_CONTRACT
- `finance_basis` text
- `finance_checked_at` timestamptz
- `finance_checked_by` uuid REFERENCES users(id)
- `recipient_check` text NOT NULL DEFAULT 'NOT_CHECKED' CHECK (recipient_check IN ('NOT_CHECKED','NOT_REQUIRED','CONFIRMED'))
- `recipient_name` text
- `recipient_basis` text
- `note` text
- `created_at` timestamptz NOT NULL DEFAULT now()
- `created_by` uuid REFERENCES users(id)
- `updated_at` timestamptz NOT NULL DEFAULT now()
- `version` int NOT NULL DEFAULT 1

### svh_declarations

_Декларации и документы партии: одна декларация может покрывать несколько партий (без размножения)_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `kind` text NOT NULL CHECK (kind IN ('TRANSIT','CMR','TIR','INVENTORY','INVOICE','PACKING_LIST','DT'))
- `number` text NOT NULL
- `doc_date` date
- `weight_kg` numeric(14,3)
- `packages` int
- `note` text
- `created_at` timestamptz NOT NULL DEFAULT now()
- `created_by` uuid REFERENCES users(id)

### svh_declaration_links

_Декларации и документы партии: одна декларация может покрывать несколько партий (без размножения)_

- `declaration_id` uuid NOT NULL REFERENCES svh_declarations(id) ON DELETE CASCADE
- `consignment_id` uuid NOT NULL REFERENCES svh_consignments(id) ON DELETE CASCADE

### svh_checks

_Чек-лист оформления: отметки с автором и временем (сканы до печати, сверка, копии, печати, оригиналы, передача)_

- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `consignment_id` uuid NOT NULL REFERENCES svh_consignments(id) ON DELETE CASCADE
- `item` text NOT NULL
- `done_at` timestamptz NOT NULL DEFAULT now()
- `done_by` uuid REFERENCES users(id)
- `note` text

### svh_customs_confirmations

_SVH-03/05. Подтверждения инспектора: выгрузка и выпуск — разные записи, не взаимозаменяемы_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `consignment_id` uuid NOT NULL REFERENCES svh_consignments(id)
- `type` text NOT NULL CHECK (type IN ('UNLOAD','RELEASE'))
- `status` text NOT NULL CHECK (status IN ('PENDING','CONFIRMED','DENIED','REVOKED'))
- `inspector` text
- `evidence` text
- `requested_at` timestamptz NOT NULL DEFAULT now()
- `decided_at` timestamptz
- `recorded_by` uuid REFERENCES users(id)
- `note` text
- `created_at` timestamptz NOT NULL DEFAULT now()

### svh_operations

_Грузовые операции_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `consignment_id` uuid NOT NULL REFERENCES svh_consignments(id)
- `kind` text NOT NULL CHECK (kind IN ('UNLOAD','MOVE','LOAD','INSPECTION'))
- `status` text NOT NULL DEFAULT 'STARTED' CHECK (status IN ('STARTED','FINISHED'))
- `from_resource_id` uuid REFERENCES resources(id)
- `to_resource_id` uuid REFERENCES resources(id)
- `equipment` text[] NOT NULL DEFAULT '{}'
- `svh_representative_id` uuid NOT NULL REFERENCES users(id)
- `client_rep_presence` text NOT NULL DEFAULT 'UNKNOWN' CHECK (client_rep_presence IN ('PRESENT','ABSENT','UNKNOWN'))
- `weight_kg` numeric(14,3)
- `packages` int
- `condition` text CHECK (condition IN ('OK','DAMAGED'))
- `condition_note` text
- `started_at` timestamptz NOT NULL DEFAULT now()
- `finished_at` timestamptz
- `note` text
- `created_by` uuid REFERENCES users(id)

### svh_movements

_Движения остатка: отрицательный остаток невозможен (CHECK на партии)_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `consignment_id` uuid NOT NULL REFERENCES svh_consignments(id)
- `operation_id` uuid REFERENCES svh_operations(id)
- `kind` text NOT NULL CHECK (kind IN ('IN','MOVE','OUT'))
- `from_resource_id` uuid REFERENCES resources(id)
- `to_resource_id` uuid REFERENCES resources(id)
- `weight_kg` numeric(14,3) NOT NULL
- `packages` int NOT NULL
- `moved_at` timestamptz NOT NULL DEFAULT now()
- `created_by` uuid REFERENCES users(id)

### svh_issues

_SVH-06. Факт выдачи: одна выдача на партию (частичная выдача выключена в пилоте)_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `consignment_id` uuid NOT NULL REFERENCES svh_consignments(id)
- `issued_at` timestamptz NOT NULL DEFAULT now()
- `recipient_name` text NOT NULL
- `recipient_basis` text
- `weight_kg` numeric(14,3) NOT NULL
- `packages` int NOT NULL
- `svh_representative_id` uuid NOT NULL REFERENCES users(id)
- `vehicle` text
- `cmr_printed` boolean NOT NULL DEFAULT false
- `onward_address_clarified` text
- `act_status` text NOT NULL DEFAULT 'PENDING' CHECK (act_status IN ('PENDING','UPLOADED'))
- `issued_by` uuid REFERENCES users(id)
- `note` text

### svh_incidents

_Инциденты: повреждения, расхождения, нарушения процедуры_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `site_id` uuid NOT NULL REFERENCES sites(id)
- `consignment_id` uuid REFERENCES svh_consignments(id)
- `arrival_id` uuid REFERENCES svh_arrivals(id)
- `kind` text NOT NULL CHECK (kind IN ('DAMAGE','QUANTITY_MISMATCH','WEIGHT_MISMATCH','DT_MISMATCH','PROCEDURE','OTHER'
- `blocking` boolean NOT NULL DEFAULT true
- `status` text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','IN_REVIEW','RESOLVED'))
- `description` text NOT NULL
- `resolution` text
- `created_at` timestamptz NOT NULL DEFAULT now()
- `created_by` uuid REFERENCES users(id)
- `resolved_at` timestamptz
- `resolved_by` uuid REFERENCES users(id)

Изменения существующих таблиц:

- `svh_consignments`: svh_stock_nonneg CHECK (stored_weight_kg >= 0 AND stored_packages >= 0)

## 004_platform_admin.sql

Админка платформы: блокировка учёток с причиной, временный доступ поддержки, индексы журнала платформы.

### support_access

_Исключительный доступ поддержки (ТЗ §3): только просмотр, ограничен по времени, с причиной, в журнале предприятия._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `admin_user_id` uuid NOT NULL REFERENCES users(id)
- `reason` text NOT NULL
- `expires_at` timestamptz NOT NULL
- `ended_at` timestamptz
- `created_at` timestamptz NOT NULL DEFAULT now()

Изменения существующих таблиц:

- `users`: locked_reason text
- `users`: locked_by uuid REFERENCES users(id)

## 005_storage_area.sql

Занятая площадь партии на хранении (решение владельца 15.12.2026): оператор указывает м² при выгрузке,

Изменения существующих таблиц:

- `svh_consignments`: stored_area_m2 numeric(12,2)
- `svh_movements`: area_m2 numeric(12,2)
- `svh_operations`: area_m2 numeric(12,2)

## 006_finance.sql

Этап D — договоры, услуги, тарифы, журнал услуг, начисления, неустойки, сверки, счета, оплаты (ТЗ §9, FIN-01…06).

### fin_services

_FIN-02. Справочник услуг предприятия_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `code` text NOT NULL
- `name` text NOT NULL
- `category` text NOT NULL
- `unit` text NOT NULL CHECK (unit IN ('PER_OPERATION','PER_WAGON','PER_VEHICLE','PER_TON','PER_HOUR','PER_DAY','PER_SQ
- `auto_source` text CHECK (auto_source IN ('RAIL_SUPPLY','RAIL_REMOVAL','RAIL_DEMURRAGE','WEIGHING','SVH_ENTRY','SVH_UNLOAD',
- `is_active` boolean NOT NULL DEFAULT true
- `sort_order` int NOT NULL DEFAULT 0
- `created_at` timestamptz NOT NULL DEFAULT now()

### fin_contracts

_FIN-01. Договоры с клиентами (трёхсторонние соглашения тупика — rail_agreements, этап B)_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `legal_entity_id` uuid NOT NULL REFERENCES legal_entities(id)
- `client_id` uuid NOT NULL REFERENCES clients(id)
- `number` text NOT NULL
- `kind` text NOT NULL DEFAULT 'SERVICE_CONTRACT' CHECK (kind IN ('SERVICE_CONTRACT','OTHER'))
- `site_id` uuid REFERENCES sites(id)
- `services_note` text
- `signed_on` date
- `valid_from` date NOT NULL
- `valid_to` date
- `settlement` text NOT NULL CHECK (settlement IN ('PREPAY','POSTPAY'))
- `payment_terms_days` int CHECK (payment_terms_days IS NULL OR payment_terms_days BETWEEN 0 AND 365)
- `reconciliation` text NOT NULL DEFAULT 'ONE_OFF' CHECK (reconciliation IN ('ONE_OFF','SEMI_MONTHLY','MONTHLY'))
- `status` text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','AWAITING_SIGNATURES','ACTIVE','TERMINATED'))
- `signed_client_on` date
- `signed_provider_on` date
- `original_location` text
- `scan_received` boolean NOT NULL DEFAULT false
- `terminated_reason` text
- `note` text
- `created_by` uuid REFERENCES users(id)
- `created_at` timestamptz NOT NULL DEFAULT now()
- `updated_at` timestamptz NOT NULL DEFAULT now()
- `version` int NOT NULL DEFAULT 1

### fin_tariffs

_FIN-02. Версии тарифов: прайс юрлица/объекта или индивидуальный тариф договора. Строку не меняют — создают новую версию._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `service_id` uuid NOT NULL REFERENCES fin_services(id)
- `legal_entity_id` uuid NOT NULL REFERENCES legal_entities(id)
- `site_id` uuid REFERENCES sites(id)
- `contract_id` uuid REFERENCES fin_contracts(id)
- `currency` text NOT NULL DEFAULT 'KZT'
- `rate_minor` bigint NOT NULL CHECK (rate_minor > 0)
- `vat_mode` text NOT NULL CHECK (vat_mode IN ('INCLUDED','EXCLUDED','NONE'))
- `vat_rate` numeric(5,2) NOT NULL DEFAULT 0
- `free_units` numeric(14,3) NOT NULL DEFAULT 0
- `min_amount_minor` bigint
- `valid_from` date NOT NULL
- `valid_to` date
- `is_demo` boolean NOT NULL DEFAULT false
- `note` text
- `created_by` uuid REFERENCES users(id)
- `created_at` timestamptz NOT NULL DEFAULT now()

### fin_service_events

_FIN-03. Журнал услуг: факт оказания. Идемпотентный ключ источник+услуга+период не даёт дублей._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `site_id` uuid REFERENCES sites(id)
- `service_id` uuid NOT NULL REFERENCES fin_services(id)
- `occurred_on` date NOT NULL
- `quantity` numeric(14,3) NOT NULL CHECK (quantity >= 0)
- `source_type` text NOT NULL CHECK (source_type IN ('MANUAL','RAIL_VISIT','WEIGHING','SVH_ARRIVAL','SVH_CONSIGNMENT','BOOKING
- `source_id` uuid
- `source_label` text
- `idempotency_key` text NOT NULL
- `status` text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','CONFIRMED','CHARGED','VOIDED'))
- `basis` text
- `not_billable_reason` text
- `void_reason` text
- `created_by` uuid REFERENCES users(id)
- `confirmed_by` uuid REFERENCES users(id)
- `confirmed_at` timestamptz
- `created_at` timestamptz NOT NULL DEFAULT now()

### fin_event_payers

_Плательщики факта: у общего въезда несколько клиентов, доли в сумме дают 1_

- `event_id` uuid NOT NULL REFERENCES fin_service_events(id)
- `client_id` uuid NOT NULL REFERENCES clients(id)
- `share` numeric(9,6) NOT NULL CHECK (share > 0 AND share <= 1)

### fin_reconciliations

_Плательщики факта: у общего въезда несколько клиентов, доли в сумме дают 1_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `number` text NOT NULL
- `legal_entity_id` uuid NOT NULL REFERENCES legal_entities(id)
- `client_id` uuid NOT NULL REFERENCES clients(id)
- `contract_id` uuid REFERENCES fin_contracts(id)
- `kind` text NOT NULL CHECK (kind IN ('ONE_OFF','PERIODIC','ADDITIONAL'))
- `period_from` date NOT NULL
- `period_to` date NOT NULL
- `status` text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SENT_FOR_REVIEW','AGREED','DISPUTED','HANDED_TO_ACCOU
- `total_minor` bigint NOT NULL DEFAULT 0
- `response_note` text
- `dedupe_key` text NOT NULL
- `created_by` uuid REFERENCES users(id)
- `created_at` timestamptz NOT NULL DEFAULT now()
- `updated_at` timestamptz NOT NULL DEFAULT now()

### fin_invoices

_Плательщики факта: у общего въезда несколько клиентов, доли в сумме дают 1_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `legal_entity_id` uuid NOT NULL REFERENCES legal_entities(id)
- `client_id` uuid NOT NULL REFERENCES clients(id)
- `contract_id` uuid REFERENCES fin_contracts(id)
- `reconciliation_id` uuid REFERENCES fin_reconciliations(id)
- `external_number` text
- `issued_on` date
- `due_on` date
- `currency` text NOT NULL DEFAULT 'KZT'
- `status` text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','ISSUED','CANCELLED'))
- `total_minor` bigint NOT NULL DEFAULT 0
- `cancel_reason` text
- `created_by` uuid REFERENCES users(id)
- `created_at` timestamptz NOT NULL DEFAULT now()
- `updated_at` timestamptz NOT NULL DEFAULT now()

### fin_charges

_FIN-04. Начисления: неизменяемый расчёт с версией тарифа; корректировка — отдельная запись_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `event_id` uuid REFERENCES fin_service_events(id)
- `service_id` uuid NOT NULL REFERENCES fin_services(id)
- `client_id` uuid NOT NULL REFERENCES clients(id)
- `contract_id` uuid REFERENCES fin_contracts(id)
- `legal_entity_id` uuid REFERENCES legal_entities(id)
- `site_id` uuid REFERENCES sites(id)
- `kind` text NOT NULL DEFAULT 'SERVICE' CHECK (kind IN ('SERVICE','DEMURRAGE','EXTERNAL_FEE','PENALTY','ADJUSTMENT'))
- `occurred_on` date NOT NULL
- `quantity` numeric(14,3) NOT NULL
- `share` numeric(9,6) NOT NULL DEFAULT 1
- `tariff_id` uuid REFERENCES fin_tariffs(id)
- `rate_minor` bigint
- `net_minor` bigint
- `vat_minor` bigint
- `total_minor` bigint
- `calc` jsonb
- `problem` text
- `status` text NOT NULL DEFAULT 'ESTIMATED' CHECK (status IN ('ESTIMATED','PENDING_APPROVAL','APPROVED','INVOICED','ADJU
- `adjusts_charge_id` uuid REFERENCES fin_charges(id)
- `reason` text
- `reconciliation_id` uuid REFERENCES fin_reconciliations(id)
- `invoice_id` uuid REFERENCES fin_invoices(id)
- `approved_by` uuid REFERENCES users(id)
- `approved_at` timestamptz
- `created_by` uuid REFERENCES users(id)
- `created_at` timestamptz NOT NULL DEFAULT now()

### fin_penalties

_Неустойки: только с основанием; без утверждения — предупреждение, не предъявленная сумма (QA-30)_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `client_id` uuid NOT NULL REFERENCES clients(id)
- `contract_id` uuid REFERENCES fin_contracts(id)
- `basis` text
- `period_from` date
- `period_to` date
- `base_minor` bigint
- `rate_note` text
- `amount_minor` bigint
- `status` text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','PRESENTED','DISPUTED','WAIVED'))
- `charge_id` uuid REFERENCES fin_charges(id)
- `note` text
- `decided_by` uuid REFERENCES users(id)
- `decided_at` timestamptz
- `created_by` uuid REFERENCES users(id)
- `created_at` timestamptz NOT NULL DEFAULT now()

### fin_payments

_Неустойки: только с основанием; без утверждения — предупреждение, не предъявленная сумма (QA-30)_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `legal_entity_id` uuid NOT NULL REFERENCES legal_entities(id)
- `client_id` uuid NOT NULL REFERENCES clients(id)
- `received_on` date NOT NULL
- `amount_minor` bigint NOT NULL CHECK (amount_minor > 0)
- `currency` text NOT NULL DEFAULT 'KZT'
- `method` text NOT NULL CHECK (method IN ('BANK','CASH'))
- `reference` text NOT NULL
- `status` text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','CONFIRMED','REVERSED'))
- `note` text
- `reversed_reason` text
- `created_by` uuid REFERENCES users(id)
- `confirmed_by` uuid REFERENCES users(id)
- `confirmed_at` timestamptz
- `created_at` timestamptz NOT NULL DEFAULT now()

### fin_allocations

_Неустойки: только с основанием; без утверждения — предупреждение, не предъявленная сумма (QA-30)_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `payment_id` uuid NOT NULL REFERENCES fin_payments(id)
- `invoice_id` uuid NOT NULL REFERENCES fin_invoices(id)
- `amount_minor` bigint NOT NULL CHECK (amount_minor > 0)
- `reversed_at` timestamptz
- `created_by` uuid REFERENCES users(id)
- `created_at` timestamptz NOT NULL DEFAULT now()

## 007_reports.sql

Этап E — отчёты, очередь проблем, фоновые задачи (ТЗ §10: DASH-01/02, REPORT-01, NOTIF-01).

### report_runs

_Версии отчётов: параметры, срез, автор/система, данные. Новая генерация — новая версия, старая сохраняется._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `report_key` text NOT NULL
- `params` jsonb NOT NULL DEFAULT '{}'
- `version` int NOT NULL DEFAULT 1
- `trigger` text NOT NULL CHECK (trigger IN ('MANUAL','SCHEDULED'))
- `cutoff_at` timestamptz NOT NULL DEFAULT now()
- `data` jsonb NOT NULL
- `generated_by` uuid REFERENCES users(id)
- `dedupe_key` text
- `created_at` timestamptz NOT NULL DEFAULT now()

### problems

_Очередь проблем: возникают и закрываются по исходному процессу; директор назначает ответственного и срок._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `site_id` uuid REFERENCES sites(id)
- `kind` text NOT NULL
- `severity` text NOT NULL CHECK (severity IN ('CRITICAL','HIGH','MEDIUM','LOW'))
- `source_key` text NOT NULL
- `title` text NOT NULL
- `detail` text
- `link` text
- `next_action` text
- `status` text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','IN_PROGRESS','RESOLVED','DISMISSED'))
- `assignee_id` uuid REFERENCES users(id)
- `due_at` timestamptz
- `first_seen_at` timestamptz NOT NULL DEFAULT now()
- `last_seen_at` timestamptz NOT NULL DEFAULT now()
- `resolved_at` timestamptz
- `resolution` text

### problem_events

_Очередь проблем: возникают и закрываются по исходному процессу; директор назначает ответственного и срок._

- `id` bigserial PRIMARY KEY
- `problem_id` uuid NOT NULL REFERENCES problems(id)
- `actor_id` uuid REFERENCES users(id)
- `action` text NOT NULL
- `note` text
- `created_at` timestamptz NOT NULL DEFAULT now()

### job_runs

_Журнал фоновых задач: идемпотентность (run_key), ошибки, повтор при следующем запуске_

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `job` text NOT NULL
- `tenant_id` uuid REFERENCES tenants(id)
- `run_key` text NOT NULL UNIQUE
- `status` text NOT NULL CHECK (status IN ('RUNNING','DONE','FAILED'))
- `result` jsonb
- `error` text
- `started_at` timestamptz NOT NULL DEFAULT now()
- `finished_at` timestamptz

## 008_portal.sql

Этап F — кабинет клиента /portal (ТЗ §11, PORTAL-01…07).

### client_members

_его доступ — отдельная связь «пользователь ↔ клиент предприятия» с собственными правами кабинета._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `client_id` uuid NOT NULL REFERENCES clients(id)
- `user_id` uuid NOT NULL REFERENCES users(id)
- `status` text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED'))
- `perms` text[] NOT NULL
- `invited_by` uuid REFERENCES users(id)
- `last_used_at` timestamptz
- `created_at` timestamptz NOT NULL DEFAULT now()
- `revoked_at` timestamptz
- `revoked_by` uuid REFERENCES users(id)

### client_invitations

_его доступ — отдельная связь «пользователь ↔ клиент предприятия» с собственными правами кабинета._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `client_id` uuid NOT NULL REFERENCES clients(id)
- `email` text NOT NULL
- `name` text
- `perms` text[] NOT NULL
- `token_hash` text NOT NULL UNIQUE
- `expires_at` timestamptz NOT NULL
- `accepted_at` timestamptz
- `revoked_at` timestamptz
- `invited_by` uuid REFERENCES users(id)
- `invited_from` text NOT NULL DEFAULT 'STAFF' CHECK (invited_from IN ('STAFF','CLIENT'))
- `created_at` timestamptz NOT NULL DEFAULT now()

### portal_requests

_PORTAL-03. Заявки клиента: запрос, а не факт. Подтверждает и исполняет предприятие._

- `id` uuid PRIMARY KEY DEFAULT gen_random_uuid()
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `client_id` uuid NOT NULL REFERENCES clients(id)
- `site_id` uuid REFERENCES sites(id)
- `number` text NOT NULL
- `kind` text NOT NULL CHECK (kind IN ('BOOKING','RAIL_SUPPLY','RAIL_REMOVAL','SERVICE','EXTENSION','PAYMENT_PROOF'))
- `details` jsonb NOT NULL DEFAULT '{}'
- `desired_from` date
- `desired_to` date
- `comment` text
- `status` text NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW','IN_REVIEW','ACCEPTED','REJECTED','CANCELLED'))
- `decision_note` text
- `decided_by` uuid REFERENCES users(id)
- `decided_at` timestamptz
- `linked_type` text
- `linked_id` uuid
- `created_by` uuid NOT NULL REFERENCES users(id)
- `created_at` timestamptz NOT NULL DEFAULT now()
- `updated_at` timestamptz NOT NULL DEFAULT now()
- `version` int NOT NULL DEFAULT 1

Изменения существующих таблиц:

- `documents`: client_visible boolean NOT NULL DEFAULT false
- `documents`: client_visible_by uuid REFERENCES users(id)
- `documents`: client_visible_at timestamptz
- `documents`: uploaded_by_client boolean NOT NULL DEFAULT false

## 009_guide.sql

Онбординг и подсказки: пройденный тур, скрытые «Первые шаги», ручные отметки задач дня, учебное предприятие.

### user_guide

_Онбординг и подсказки: пройденный тур, скрытые «Первые шаги», ручные отметки задач дня, учебное предприятие._

- `user_id` uuid NOT NULL REFERENCES users(id)
- `scope` text NOT NULL,                 -- 'tenant:<id>' или 'portal'
- `tour_done_at` timestamptz
- `first_steps_hidden_at` timestamptz
- `walkthroughs_done` text[] NOT NULL DEFAULT '{}'
- `updated_at` timestamptz NOT NULL DEFAULT now()

### guide_marks

_Задачи дня без автоматической проверки (например, «просмотрел утренний отчёт») отмечаются вручную_

- `user_id` uuid NOT NULL REFERENCES users(id)
- `tenant_id` uuid NOT NULL REFERENCES tenants(id)
- `key` text NOT NULL
- `on_date` date NOT NULL
- `created_at` timestamptz NOT NULL DEFAULT now()

Изменения существующих таблиц:

- `tenants`: is_training boolean NOT NULL DEFAULT false
- `tenants`: training_owner_id uuid REFERENCES users(id)

## 010_owner_feedback.sql

Правки по замечаниям владельца 19.12.2026.

Изменения существующих таблиц:

- `clients`: is_regular boolean NOT NULL DEFAULT false
- `resources`: layout text
- `resources`: branch_of_id uuid REFERENCES resources(id)

## 011_demo_refresh.sql

Демо-предприятия «живут» в сегодняшнем дне: даты сдвигаются вперёд на число дней с прошлого обновления.

Изменения существующих таблиц:

- `tenants`: demo_anchor date
- `tenants`: demo_version int NOT NULL DEFAULT 0

