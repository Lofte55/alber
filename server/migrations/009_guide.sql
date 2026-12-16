-- Онбординг и подсказки: пройденный тур, скрытые «Первые шаги», ручные отметки задач дня, учебное предприятие.

CREATE TABLE user_guide (
  user_id uuid NOT NULL REFERENCES users(id),
  scope text NOT NULL,                 -- 'tenant:<id>' или 'portal'
  tour_done_at timestamptz,
  first_steps_hidden_at timestamptz,
  walkthroughs_done text[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, scope)
);

-- Задачи дня без автоматической проверки (например, «просмотрел утренний отчёт») отмечаются вручную
CREATE TABLE guide_marks (
  user_id uuid NOT NULL REFERENCES users(id),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  key text NOT NULL,
  on_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, tenant_id, key, on_date)
);

-- Учебное предприятие: копия демо-объекта для тренировки, данные не настоящие
ALTER TABLE tenants ADD COLUMN is_training boolean NOT NULL DEFAULT false;
ALTER TABLE tenants ADD COLUMN training_owner_id uuid REFERENCES users(id);
CREATE UNIQUE INDEX tenants_training_owner_uq ON tenants (training_owner_id) WHERE is_training;
