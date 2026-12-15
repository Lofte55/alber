-- Этап E — отчёты, очередь проблем, фоновые задачи (ТЗ §10: DASH-01/02, REPORT-01, NOTIF-01).

-- Версии отчётов: параметры, срез, автор/система, данные. Новая генерация — новая версия, старая сохраняется.
CREATE TABLE report_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  report_key text NOT NULL,
  params jsonb NOT NULL DEFAULT '{}',
  version int NOT NULL DEFAULT 1,
  trigger text NOT NULL CHECK (trigger IN ('MANUAL','SCHEDULED')),
  cutoff_at timestamptz NOT NULL DEFAULT now(),
  data jsonb NOT NULL,
  generated_by uuid REFERENCES users(id),
  dedupe_key text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX report_runs_idx ON report_runs (tenant_id, report_key, created_at DESC);
CREATE UNIQUE INDEX report_runs_dedupe_uq ON report_runs (tenant_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

-- Очередь проблем: возникают и закрываются по исходному процессу; директор назначает ответственного и срок.
CREATE TABLE problems (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid REFERENCES sites(id),
  kind text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('CRITICAL','HIGH','MEDIUM','LOW')),
  source_key text NOT NULL,
  title text NOT NULL,
  detail text,
  link text,
  next_action text,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','IN_PROGRESS','RESOLVED','DISMISSED')),
  assignee_id uuid REFERENCES users(id),
  due_at timestamptz,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolution text,
  UNIQUE (tenant_id, source_key)
);
CREATE INDEX problems_open_idx ON problems (tenant_id, status, severity);

CREATE TABLE problem_events (
  id bigserial PRIMARY KEY,
  problem_id uuid NOT NULL REFERENCES problems(id),
  actor_id uuid REFERENCES users(id),
  action text NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Журнал фоновых задач: идемпотентность (run_key), ошибки, повтор при следующем запуске
CREATE TABLE job_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job text NOT NULL,
  tenant_id uuid REFERENCES tenants(id),
  run_key text NOT NULL UNIQUE,
  status text NOT NULL CHECK (status IN ('RUNNING','DONE','FAILED')),
  result jsonb,
  error text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
