-- Этап D — договоры, услуги, тарифы, журнал услуг, начисления, неустойки, сверки, счета, оплаты (ТЗ §9, FIN-01…06).
-- Деньги — целые тиыны (bigint), количество — numeric. Тарифы версионные и неизменяемые: начисление хранит ссылку на версию.

-- FIN-02. Справочник услуг предприятия
CREATE TABLE fin_services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  category text NOT NULL,
  unit text NOT NULL CHECK (unit IN ('PER_OPERATION','PER_WAGON','PER_VEHICLE','PER_TON','PER_HOUR','PER_DAY','PER_SQM_DAY','FIXED')),
  auto_source text CHECK (auto_source IN ('RAIL_SUPPLY','RAIL_REMOVAL','RAIL_DEMURRAGE','WEIGHING','SVH_ENTRY','SVH_UNLOAD','SVH_STORAGE','BOOKING')),
  is_active boolean NOT NULL DEFAULT true,
  sort_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

-- FIN-01. Договоры с клиентами (трёхсторонние соглашения тупика — rail_agreements, этап B)
CREATE TABLE fin_contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  legal_entity_id uuid NOT NULL REFERENCES legal_entities(id),
  client_id uuid NOT NULL REFERENCES clients(id),
  number text NOT NULL,
  kind text NOT NULL DEFAULT 'SERVICE_CONTRACT' CHECK (kind IN ('SERVICE_CONTRACT','OTHER')),
  site_id uuid REFERENCES sites(id),
  services_note text,
  signed_on date,
  valid_from date NOT NULL,
  valid_to date,
  settlement text NOT NULL CHECK (settlement IN ('PREPAY','POSTPAY')),
  payment_terms_days int CHECK (payment_terms_days IS NULL OR payment_terms_days BETWEEN 0 AND 365),
  reconciliation text NOT NULL DEFAULT 'ONE_OFF' CHECK (reconciliation IN ('ONE_OFF','SEMI_MONTHLY','MONTHLY')),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','AWAITING_SIGNATURES','ACTIVE','TERMINATED')),
  signed_client_on date,
  signed_provider_on date,
  original_location text,
  scan_received boolean NOT NULL DEFAULT false,
  terminated_reason text,
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  UNIQUE (legal_entity_id, number)
);

-- FIN-02. Версии тарифов: прайс юрлица/объекта или индивидуальный тариф договора. Строку не меняют — создают новую версию.
CREATE TABLE fin_tariffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  service_id uuid NOT NULL REFERENCES fin_services(id),
  legal_entity_id uuid NOT NULL REFERENCES legal_entities(id),
  site_id uuid REFERENCES sites(id),
  contract_id uuid REFERENCES fin_contracts(id),
  currency text NOT NULL DEFAULT 'KZT',
  rate_minor bigint NOT NULL CHECK (rate_minor > 0),
  vat_mode text NOT NULL CHECK (vat_mode IN ('INCLUDED','EXCLUDED','NONE')),
  vat_rate numeric(5,2) NOT NULL DEFAULT 0,
  free_units numeric(14,3) NOT NULL DEFAULT 0,
  min_amount_minor bigint,
  valid_from date NOT NULL,
  valid_to date,
  is_demo boolean NOT NULL DEFAULT false,
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fin_tariffs_lookup ON fin_tariffs (tenant_id, service_id, valid_from);

-- FIN-03. Журнал услуг: факт оказания. Идемпотентный ключ источник+услуга+период не даёт дублей.
CREATE TABLE fin_service_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid REFERENCES sites(id),
  service_id uuid NOT NULL REFERENCES fin_services(id),
  occurred_on date NOT NULL,
  quantity numeric(14,3) NOT NULL CHECK (quantity >= 0),
  source_type text NOT NULL CHECK (source_type IN ('MANUAL','RAIL_VISIT','WEIGHING','SVH_ARRIVAL','SVH_CONSIGNMENT','BOOKING')),
  source_id uuid,
  source_label text,
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','CONFIRMED','CHARGED','VOIDED')),
  basis text,
  not_billable_reason text,
  void_reason text,
  created_by uuid REFERENCES users(id),
  confirmed_by uuid REFERENCES users(id),
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

-- Плательщики факта: у общего въезда несколько клиентов, доли в сумме дают 1
CREATE TABLE fin_event_payers (
  event_id uuid NOT NULL REFERENCES fin_service_events(id),
  client_id uuid NOT NULL REFERENCES clients(id),
  share numeric(9,6) NOT NULL CHECK (share > 0 AND share <= 1),
  PRIMARY KEY (event_id, client_id)
);

CREATE TABLE fin_reconciliations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  number text NOT NULL,
  legal_entity_id uuid NOT NULL REFERENCES legal_entities(id),
  client_id uuid NOT NULL REFERENCES clients(id),
  contract_id uuid REFERENCES fin_contracts(id),
  kind text NOT NULL CHECK (kind IN ('ONE_OFF','PERIODIC','ADDITIONAL')),
  period_from date NOT NULL,
  period_to date NOT NULL,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SENT_FOR_REVIEW','AGREED','DISPUTED','HANDED_TO_ACCOUNTING','CLOSED')),
  total_minor bigint NOT NULL DEFAULT 0,
  response_note text,
  dedupe_key text NOT NULL,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, dedupe_key)
);

CREATE TABLE fin_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  legal_entity_id uuid NOT NULL REFERENCES legal_entities(id),
  client_id uuid NOT NULL REFERENCES clients(id),
  contract_id uuid REFERENCES fin_contracts(id),
  reconciliation_id uuid REFERENCES fin_reconciliations(id),
  external_number text,
  issued_on date,
  due_on date,
  currency text NOT NULL DEFAULT 'KZT',
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','ISSUED','CANCELLED')),
  total_minor bigint NOT NULL DEFAULT 0,
  cancel_reason text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX fin_invoices_number_uq ON fin_invoices (legal_entity_id, external_number) WHERE external_number IS NOT NULL AND status <> 'CANCELLED';

-- FIN-04. Начисления: неизменяемый расчёт с версией тарифа; корректировка — отдельная запись
CREATE TABLE fin_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  event_id uuid REFERENCES fin_service_events(id),
  service_id uuid NOT NULL REFERENCES fin_services(id),
  client_id uuid NOT NULL REFERENCES clients(id),
  contract_id uuid REFERENCES fin_contracts(id),
  legal_entity_id uuid REFERENCES legal_entities(id),
  site_id uuid REFERENCES sites(id),
  kind text NOT NULL DEFAULT 'SERVICE' CHECK (kind IN ('SERVICE','DEMURRAGE','EXTERNAL_FEE','PENALTY','ADJUSTMENT')),
  occurred_on date NOT NULL,
  quantity numeric(14,3) NOT NULL,
  share numeric(9,6) NOT NULL DEFAULT 1,
  tariff_id uuid REFERENCES fin_tariffs(id),
  rate_minor bigint,
  net_minor bigint,
  vat_minor bigint,
  total_minor bigint,
  calc jsonb,
  problem text,
  status text NOT NULL DEFAULT 'ESTIMATED' CHECK (status IN ('ESTIMATED','PENDING_APPROVAL','APPROVED','INVOICED','ADJUSTED','VOIDED')),
  adjusts_charge_id uuid REFERENCES fin_charges(id),
  reason text,
  reconciliation_id uuid REFERENCES fin_reconciliations(id),
  invoice_id uuid REFERENCES fin_invoices(id),
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fin_charges_client_idx ON fin_charges (tenant_id, client_id, status);
CREATE UNIQUE INDEX fin_charges_event_payer_uq ON fin_charges (event_id, client_id) WHERE event_id IS NOT NULL AND status <> 'VOIDED' AND kind <> 'ADJUSTMENT';

-- Неустойки: только с основанием; без утверждения — предупреждение, не предъявленная сумма (QA-30)
CREATE TABLE fin_penalties (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  client_id uuid NOT NULL REFERENCES clients(id),
  contract_id uuid REFERENCES fin_contracts(id),
  basis text,
  period_from date,
  period_to date,
  base_minor bigint,
  rate_note text,
  amount_minor bigint,
  status text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','PRESENTED','DISPUTED','WAIVED')),
  charge_id uuid REFERENCES fin_charges(id),
  note text,
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE fin_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  legal_entity_id uuid NOT NULL REFERENCES legal_entities(id),
  client_id uuid NOT NULL REFERENCES clients(id),
  received_on date NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL DEFAULT 'KZT',
  method text NOT NULL CHECK (method IN ('BANK','CASH')),
  reference text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','CONFIRMED','REVERSED')),
  note text,
  reversed_reason text,
  created_by uuid REFERENCES users(id),
  confirmed_by uuid REFERENCES users(id),
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX fin_payments_ref_uq ON fin_payments (legal_entity_id, lower(reference)) WHERE status <> 'REVERSED';

CREATE TABLE fin_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  payment_id uuid NOT NULL REFERENCES fin_payments(id),
  invoice_id uuid NOT NULL REFERENCES fin_invoices(id),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  reversed_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Права: тарифы и договоры ведут владелец и менеджер клиентов; запись услуг вручную — бухгалтер
INSERT INTO role_permissions (role_id, permission)
SELECT r.id, p FROM roles r, unnest(ARRAY['tariff.manage','contract.manage']) p WHERE r.key='owner'
  AND NOT EXISTS (SELECT 1 FROM role_permissions x WHERE x.role_id=r.id AND x.permission=p);
INSERT INTO role_permissions (role_id, permission)
SELECT r.id, 'contract.manage' FROM roles r WHERE r.key IN ('client_manager','accountant')
  AND NOT EXISTS (SELECT 1 FROM role_permissions x WHERE x.role_id=r.id AND x.permission='contract.manage');
