-- Админка платформы: блокировка учёток с причиной, временный доступ поддержки, индексы журнала платформы.

ALTER TABLE users ADD COLUMN locked_reason text;
ALTER TABLE users ADD COLUMN locked_by uuid REFERENCES users(id);

-- Исключительный доступ поддержки (ТЗ §3): только просмотр, ограничен по времени, с причиной, в журнале предприятия.
CREATE TABLE support_access (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  admin_user_id uuid NOT NULL REFERENCES users(id),
  reason text NOT NULL,
  expires_at timestamptz NOT NULL,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX support_access_active_idx ON support_access (admin_user_id, tenant_id) WHERE ended_at IS NULL;

CREATE INDEX audit_created_idx ON audit_events (created_at DESC);
CREATE INDEX audit_actor_idx ON audit_events (actor_user_id, created_at DESC);
