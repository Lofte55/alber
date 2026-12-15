-- Этап B: тупик (RAIL-01…06) и бронирования (BOOK-01).
-- Даты фактов хранятся как дата + необязательное время + точность: «время неизвестно» не превращается в 00:00.

ALTER TABLE sites ADD COLUMN station text;

-- RAIL-01. Трёхсторонние соглашения
CREATE TABLE rail_agreements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid NOT NULL REFERENCES sites(id),
  client_id uuid NOT NULL REFERENCES clients(id),
  legal_entity_id uuid REFERENCES legal_entities(id),
  number text NOT NULL,
  station text NOT NULL,
  valid_from date NOT NULL,
  valid_to date NOT NULL,
  stay_limit_days int,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','AWAITING_CLIENT','AWAITING_STATION','SIGNED_PENDING_CHECK','ACTIVE','TERMINATED')),
  signed_provider_on date,
  signed_client_on date,
  signed_station_on date,
  original_location text,
  handed_to_dispatcher_on date,
  terminated_reason text,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  CHECK (valid_to >= valid_from)
);
CREATE INDEX rail_agreements_lookup ON rail_agreements (tenant_id, client_id, site_id);

-- RAIL-03. Вагон — постоянный номер; визит — каждое нахождение на объекте
CREATE TABLE wagons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  number text NOT NULL,
  wagon_type text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number)
);

-- RAIL-02. Заявки на подачу/уборку
CREATE TABLE rail_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid NOT NULL REFERENCES sites(id),
  number text NOT NULL,
  type text NOT NULL CHECK (type IN ('SUPPLY','REMOVAL')),
  client_id uuid NOT NULL REFERENCES clients(id),
  agreement_id uuid REFERENCES rail_agreements(id),
  station text,
  expected_count int,
  wagon_numbers text[] NOT NULL DEFAULT '{}',
  desired_on date,
  agreed_on date,
  source text NOT NULL CHECK (source IN ('GUARD','STAFF','STATION','CLIENT')),
  station_confirmation text,
  responsible_user_id uuid REFERENCES users(id),
  status text NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('DRAFT','RECEIVED','CHECKING','COORDINATED','PARTIALLY_EXECUTED','EXECUTED','CANCELLED','REJECTED')),
  status_reason text,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, number)
);

CREATE TABLE wagon_visits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid NOT NULL REFERENCES sites(id),
  wagon_id uuid NOT NULL REFERENCES wagons(id),
  track_id uuid REFERENCES resources(id),
  client_id uuid REFERENCES clients(id),
  request_id uuid REFERENCES rail_requests(id),
  agreement_id uuid REFERENCES rail_agreements(id),
  status text NOT NULL CHECK (status IN ('EXPECTED','ON_SITE','REMOVED','CANCELLED')),
  planned_supply_on date,
  supplied_on date,
  supplied_time time,
  supplied_precision text CHECK (supplied_precision IN ('EXACT','DATE_ONLY')),
  removal_requested boolean NOT NULL DEFAULT false,
  removed_on date,
  removed_time time,
  removed_precision text CHECK (removed_precision IN ('EXACT','DATE_ONLY')),
  disputed boolean NOT NULL DEFAULT false,
  incident text,
  number_issue text,
  note text,
  responsible_user_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1
);
-- Один активный визит на вагон: повторное прибытие — новый визит, история не перезаписывается.
CREATE UNIQUE INDEX wagon_visits_active_uq ON wagon_visits (tenant_id, wagon_id) WHERE status IN ('EXPECTED','ON_SITE');
CREATE INDEX wagon_visits_site_status ON wagon_visits (tenant_id, site_id, status);

CREATE TABLE rail_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  visit_id uuid NOT NULL REFERENCES wagon_visits(id),
  type text NOT NULL CHECK (type IN ('SUPPLIED','TRACK_CHANGED','REMOVAL_REQUESTED','REMOVED','CORRECTED','CANCELLED')),
  occurred_on date NOT NULL,
  occurred_time time,
  precision text NOT NULL CHECK (precision IN ('EXACT','DATE_ONLY')),
  source text NOT NULL CHECK (source IN ('MANUAL','STATION','INFERRED_FROM_SNAPSHOT','REQUEST')),
  from_track_id uuid REFERENCES resources(id),
  to_track_id uuid REFERENCES resources(id),
  snapshot_id uuid,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users(id)
);
CREATE INDEX rail_events_visit ON rail_events (visit_id, occurred_on);

-- RAIL-04. Перепись по путям
CREATE TABLE track_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid NOT NULL REFERENCES sites(id),
  snapshot_on date NOT NULL,
  shift text NOT NULL DEFAULT 'DAY',
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPLIED')),
  applied_at timestamptz,
  applied_by uuid REFERENCES users(id),
  summary jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  UNIQUE (site_id, snapshot_on, shift)
);
CREATE TABLE track_observations (
  snapshot_id uuid NOT NULL REFERENCES track_snapshots(id) ON DELETE CASCADE,
  track_id uuid NOT NULL REFERENCES resources(id),
  checked boolean NOT NULL DEFAULT false,
  numbers text[] NOT NULL DEFAULT '{}',
  checked_at timestamptz,
  checked_by uuid REFERENCES users(id),
  PRIMARY KEY (snapshot_id, track_id)
);
-- Несогласованные расхождения после переписи (видны на экране тупика до решения)
CREATE TABLE rail_discrepancies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid NOT NULL REFERENCES sites(id),
  snapshot_id uuid REFERENCES track_snapshots(id),
  kind text NOT NULL,
  wagon_number text,
  track_id uuid REFERENCES resources(id),
  description text NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','RESOLVED')),
  resolution text,
  resolved_by uuid REFERENCES users(id),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- RAIL-05. Взвешивания
CREATE TABLE rail_weighings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  visit_id uuid NOT NULL REFERENCES wagon_visits(id),
  weighed_on date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('ARRIVAL','DEPARTURE','CONTROL','REWEIGH')),
  unit text NOT NULL DEFAULT 't' CHECK (unit IN ('t','kg')),
  gross numeric(12,3),
  tare numeric(12,3),
  net numeric(12,3),
  allowed numeric(12,3),
  winter_mode boolean NOT NULL DEFAULT false,
  act_number text,
  performer text,
  source text NOT NULL DEFAULT 'MANUAL',
  check_status text NOT NULL DEFAULT 'OK' CHECK (check_status IN ('OK','DEVIATION')),
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users(id)
);

-- BOOK-01. Бронирования
CREATE TABLE bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid NOT NULL REFERENCES sites(id),
  resource_id uuid NOT NULL REFERENCES resources(id),
  client_id uuid NOT NULL REFERENCES clients(id),
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  quantity numeric(14,3),
  status text NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED','HOLD','CONFIRMED','IN_USE','COMPLETED','CANCELLED','EXPIRED')),
  hold_until timestamptz,
  service text,
  expected_transport text,
  contact text,
  responsible_user_id uuid REFERENCES users(id),
  source text NOT NULL DEFAULT 'STAFF',
  status_reason text,
  note text,
  actual_start_at timestamptz,
  actual_end_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  CHECK (end_at > start_at)
);
CREATE INDEX bookings_resource_time ON bookings (resource_id, start_at, end_at);
