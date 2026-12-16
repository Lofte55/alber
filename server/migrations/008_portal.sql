-- Этап F — кабинет клиента /portal (ТЗ §11, PORTAL-01…07).
-- Клиент входит тем же аккаунтом (users), но не получает членство предприятия (memberships):
-- его доступ — отдельная связь «пользователь ↔ клиент предприятия» с собственными правами кабинета.

CREATE TABLE client_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  client_id uuid NOT NULL REFERENCES clients(id),
  user_id uuid NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED')),
  perms text[] NOT NULL,
  invited_by uuid REFERENCES users(id),
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_by uuid REFERENCES users(id),
  UNIQUE (client_id, user_id)
);
CREATE INDEX client_members_user_idx ON client_members (user_id) WHERE status='ACTIVE';
CREATE INDEX client_members_client_idx ON client_members (tenant_id, client_id);

CREATE TABLE client_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  client_id uuid NOT NULL REFERENCES clients(id),
  email text NOT NULL,
  name text,
  perms text[] NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  invited_by uuid REFERENCES users(id),
  invited_from text NOT NULL DEFAULT 'STAFF' CHECK (invited_from IN ('STAFF','CLIENT')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX client_invitations_client_idx ON client_invitations (tenant_id, client_id);

-- PORTAL-03. Заявки клиента: запрос, а не факт. Подтверждает и исполняет предприятие.
CREATE TABLE portal_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  client_id uuid NOT NULL REFERENCES clients(id),
  site_id uuid REFERENCES sites(id),
  number text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('BOOKING','RAIL_SUPPLY','RAIL_REMOVAL','SERVICE','EXTENSION','PAYMENT_PROOF')),
  details jsonb NOT NULL DEFAULT '{}',
  desired_from date,
  desired_to date,
  comment text,
  status text NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW','IN_REVIEW','ACCEPTED','REJECTED','CANCELLED')),
  decision_note text,
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  linked_type text,
  linked_id uuid,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, number)
);
CREATE INDEX portal_requests_tenant_idx ON portal_requests (tenant_id, status, created_at DESC);
CREATE INDEX portal_requests_client_idx ON portal_requests (tenant_id, client_id, created_at DESC);

-- PORTAL-05. Файлы клиенту — только по явной видимости, которую ставит сотрудник.
ALTER TABLE documents ADD COLUMN client_visible boolean NOT NULL DEFAULT false;
ALTER TABLE documents ADD COLUMN client_visible_by uuid REFERENCES users(id);
ALTER TABLE documents ADD COLUMN client_visible_at timestamptz;
-- Файл, загруженный клиентом (например, подтверждение оплаты), помечен отдельно
ALTER TABLE documents ADD COLUMN uploaded_by_client boolean NOT NULL DEFAULT false;
