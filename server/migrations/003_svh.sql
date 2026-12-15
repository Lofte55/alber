-- Этап C: СВХ (SVH-01…08). Транспортное прибытие, товарная партия, таможенные подтверждения и хранение —
-- разные сущности. Каждое измерение статуса партии независимо и меняется только командами.

-- SVH-01. Прибытие транспорта / посылки
CREATE TABLE svh_arrivals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid NOT NULL REFERENCES sites(id),
  number text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('TRUCK','WAGON','PARCEL')),
  truck_number text,
  trailer_number text,
  driver_name text,
  driver_phone text,
  wagon_visit_id uuid REFERENCES wagon_visits(id),
  arrived_at timestamptz NOT NULL,
  placement text NOT NULL DEFAULT 'ON_SITE_OUTSIDE_CUSTOMS_ZONE' CHECK (placement IN ('OUTSIDE_SITE','ON_SITE_OUTSIDE_CUSTOMS_ZONE','IN_CUSTOMS_ZONE','LEFT_SITE')),
  zone_resource_id uuid REFERENCES resources(id),
  gate_resource_id uuid REFERENCES resources(id),
  zone_entered_at timestamptz,          -- старт 2-часового таймера (подтверждённое размещение в зоне СВХ)
  zone_confirmed_by uuid REFERENCES users(id),
  registration_confirmed_at timestamptz, -- целевое событие таймера: ручное подтверждение регистрации ответственным
  registration_confirmed_by uuid REFERENCES users(id),
  seal_number text,
  seal_absent_reason text,
  parcel_matches_document boolean,
  photos_sent_at timestamptz,
  photos_sent_channel text,
  photos_sent_to text,
  reseal_required boolean NOT NULL DEFAULT false,
  new_seal_number text,
  reseal_photo_sent_at timestamptz,
  reseal_registered_at timestamptz,
  docs_to_driver_at timestamptz,
  left_at timestamptz,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, number)
);
CREATE INDEX svh_arrivals_site ON svh_arrivals (tenant_id, site_id, placement);

-- SVH-02. Грузовая партия
CREATE TABLE svh_consignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid NOT NULL REFERENCES sites(id),
  arrival_id uuid NOT NULL REFERENCES svh_arrivals(id),
  number text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('FOR_SVH','ONWARD_TRANSIT')),
  client_id uuid NOT NULL REFERENCES clients(id),
  payer_client_id uuid REFERENCES clients(id),
  broker_id uuid REFERENCES brokers(id),
  legal_entity_id uuid REFERENCES legal_entities(id),
  goods text NOT NULL,
  hs_codes text[] NOT NULL DEFAULT '{}',
  declared_weight_kg numeric(14,3),
  packages int,
  items_count int,
  packaging text,
  -- фактические значения хранятся отдельно от заявленных
  actual_weight_kg numeric(14,3),
  actual_packages int,
  storage_resource_id uuid REFERENCES resources(id),
  stored_weight_kg numeric(14,3) NOT NULL DEFAULT 0,
  stored_packages int NOT NULL DEFAULT 0,
  stored_at timestamptz,
  -- уведомление клиента
  client_notified_at timestamptz,
  client_notified_channel text,
  client_notified_result text,
  -- независимые измерения статуса (SVH-07)
  clearance_status text NOT NULL DEFAULT 'DRAFT' CHECK (clearance_status IN ('DRAFT','WAITING_DOCUMENTS','DOCUMENTS_CHECKED','KEDEN_RECORDED')),
  missing_documents text[] NOT NULL DEFAULT '{}',
  safe_package text NOT NULL DEFAULT 'NOT_APPLICABLE' CHECK (safe_package IN ('NOT_APPLICABLE','SEALED','TRANSFERRED_TO_AUTHORIZED_PERSON','OPENED_BY_INSPECTOR_CONFIRMED','RETURNED_DOCUMENTS')),
  short_decl_number text,
  short_decl_date date,
  keden_recorded_at timestamptz,
  keden_recorded_by uuid REFERENCES users(id),
  keden_source text,
  transit_status text NOT NULL DEFAULT 'UNKNOWN' CHECK (transit_status IN ('UNKNOWN','OPEN','CLOSED_CONFIRMED')),
  transit_closed_at timestamptz,
  transit_closed_by uuid REFERENCES users(id),
  transit_source text,
  placement text NOT NULL DEFAULT 'IN_TRANSPORT' CHECK (placement IN ('EXPECTED','IN_TRANSPORT','STORED','PARTIALLY_ISSUED','ISSUED','ONWARD_TRANSIT')),
  dt_check text NOT NULL DEFAULT 'NOT_CHECKED' CHECK (dt_check IN ('NOT_CHECKED','MATCHED','MISMATCH')),
  keden_release_mark_at timestamptz,
  keden_release_mark_by uuid REFERENCES users(id),
  -- Финансовая готовность: временная ручная проверка уполномоченным лицом до этапа D
  finance_status text NOT NULL DEFAULT 'NOT_CHECKED' CHECK (finance_status IN ('NOT_CHECKED','PAID_CONFIRMED','POSTPAY_CONTRACT','BLOCKED')),
  finance_basis text,
  finance_checked_at timestamptz,
  finance_checked_by uuid REFERENCES users(id),
  recipient_check text NOT NULL DEFAULT 'NOT_CHECKED' CHECK (recipient_check IN ('NOT_CHECKED','NOT_REQUIRED','CONFIRMED')),
  recipient_name text,
  recipient_basis text,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, number)
);
CREATE INDEX svh_consignments_site ON svh_consignments (tenant_id, site_id, placement);
CREATE INDEX svh_consignments_short ON svh_consignments (tenant_id, short_decl_number);

-- Декларации и документы партии: одна декларация может покрывать несколько партий (без размножения)
CREATE TABLE svh_declarations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('TRANSIT','CMR','TIR','INVENTORY','INVOICE','PACKING_LIST','DT')),
  number text NOT NULL,
  doc_date date,
  weight_kg numeric(14,3),
  packages int,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users(id)
);
CREATE INDEX svh_declarations_number ON svh_declarations (tenant_id, kind, number);
CREATE TABLE svh_declaration_links (
  declaration_id uuid NOT NULL REFERENCES svh_declarations(id) ON DELETE CASCADE,
  consignment_id uuid NOT NULL REFERENCES svh_consignments(id) ON DELETE CASCADE,
  PRIMARY KEY (declaration_id, consignment_id)
);

-- Чек-лист оформления: отметки с автором и временем (сканы до печати, сверка, копии, печати, оригиналы, передача)
CREATE TABLE svh_checks (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  consignment_id uuid NOT NULL REFERENCES svh_consignments(id) ON DELETE CASCADE,
  item text NOT NULL,
  done_at timestamptz NOT NULL DEFAULT now(),
  done_by uuid REFERENCES users(id),
  note text,
  PRIMARY KEY (consignment_id, item)
);

-- SVH-03/05. Подтверждения инспектора: выгрузка и выпуск — разные записи, не взаимозаменяемы
CREATE TABLE svh_customs_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  consignment_id uuid NOT NULL REFERENCES svh_consignments(id),
  type text NOT NULL CHECK (type IN ('UNLOAD','RELEASE')),
  status text NOT NULL CHECK (status IN ('PENDING','CONFIRMED','DENIED','REVOKED')),
  inspector text,
  evidence text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  recorded_by uuid REFERENCES users(id),
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX svh_cc_consignment ON svh_customs_confirmations (consignment_id, type, created_at DESC);

-- Грузовые операции
CREATE TABLE svh_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  consignment_id uuid NOT NULL REFERENCES svh_consignments(id),
  kind text NOT NULL CHECK (kind IN ('UNLOAD','MOVE','LOAD','INSPECTION')),
  status text NOT NULL DEFAULT 'STARTED' CHECK (status IN ('STARTED','FINISHED')),
  from_resource_id uuid REFERENCES resources(id),
  to_resource_id uuid REFERENCES resources(id),
  equipment text[] NOT NULL DEFAULT '{}',
  svh_representative_id uuid NOT NULL REFERENCES users(id),
  client_rep_presence text NOT NULL DEFAULT 'UNKNOWN' CHECK (client_rep_presence IN ('PRESENT','ABSENT','UNKNOWN')),
  weight_kg numeric(14,3),
  packages int,
  condition text CHECK (condition IN ('OK','DAMAGED')),
  condition_note text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  note text,
  created_by uuid REFERENCES users(id)
);

-- Движения остатка: отрицательный остаток невозможен (CHECK на партии)
ALTER TABLE svh_consignments ADD CONSTRAINT svh_stock_nonneg CHECK (stored_weight_kg >= 0 AND stored_packages >= 0);
CREATE TABLE svh_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  consignment_id uuid NOT NULL REFERENCES svh_consignments(id),
  operation_id uuid REFERENCES svh_operations(id),
  kind text NOT NULL CHECK (kind IN ('IN','MOVE','OUT')),
  from_resource_id uuid REFERENCES resources(id),
  to_resource_id uuid REFERENCES resources(id),
  weight_kg numeric(14,3) NOT NULL,
  packages int NOT NULL,
  moved_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users(id)
);

-- SVH-06. Факт выдачи: одна выдача на партию (частичная выдача выключена в пилоте)
CREATE TABLE svh_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  consignment_id uuid NOT NULL REFERENCES svh_consignments(id),
  issued_at timestamptz NOT NULL DEFAULT now(),
  recipient_name text NOT NULL,
  recipient_basis text,
  weight_kg numeric(14,3) NOT NULL,
  packages int NOT NULL,
  svh_representative_id uuid NOT NULL REFERENCES users(id),
  vehicle text,
  cmr_printed boolean NOT NULL DEFAULT false,
  onward_address_clarified text,
  act_status text NOT NULL DEFAULT 'PENDING' CHECK (act_status IN ('PENDING','UPLOADED')),
  checks jsonb NOT NULL,
  issued_by uuid REFERENCES users(id),
  note text
);
CREATE UNIQUE INDEX svh_issues_one_per_consignment ON svh_issues (consignment_id);

-- Инциденты: повреждения, расхождения, нарушения процедуры
CREATE TABLE svh_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid NOT NULL REFERENCES sites(id),
  consignment_id uuid REFERENCES svh_consignments(id),
  arrival_id uuid REFERENCES svh_arrivals(id),
  kind text NOT NULL CHECK (kind IN ('DAMAGE','QUANTITY_MISMATCH','WEIGHT_MISMATCH','DT_MISMATCH','PROCEDURE','OTHER')),
  blocking boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','IN_REVIEW','RESOLVED')),
  description text NOT NULL,
  resolution text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users(id),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES users(id)
);

-- Роль «Старший смены СВХ» для существующих предприятий (новые получают её из шаблонов)
INSERT INTO roles (tenant_id, key, name, description)
SELECT id, 'svh_supervisor', 'Старший смены СВХ', 'Записывает подтверждения инспектора, проверяет выпуск, подтверждает выдачу.' FROM tenants
ON CONFLICT (tenant_id, key) DO NOTHING;
INSERT INTO role_permissions (role_id, permission)
SELECT r.id, p FROM roles r, unnest(ARRAY['svh.read','svh.customs.verify','svh.release.verify','svh.issue','client.read','document.read','report.read']) p
WHERE r.key='svh_supervisor' ON CONFLICT DO NOTHING;
