-- 0004 · CRM: etapas, leads, deduplicacion, timeline, tareas

CREATE TABLE IF NOT EXISTS lead_stages (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name       text NOT NULL,
  position   integer NOT NULL,
  color      text NOT NULL DEFAULT '#64748b',
  is_won     boolean NOT NULL DEFAULT false,
  is_lost    boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, position),
  -- Necesaria para las FK compuestas desde leads.
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS lead_stages_one_won
  ON lead_stages (tenant_id) WHERE is_won;
CREATE UNIQUE INDEX IF NOT EXISTS lead_stages_one_lost
  ON lead_stages (tenant_id) WHERE is_lost;

DO $$ BEGIN
  CREATE TYPE lead_source AS ENUM
    ('web','whatsapp','instagram','mercadolibre','manual','phone','other');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS leads (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vehicle_id        uuid,
  stage_id          uuid,
  assigned_to       uuid REFERENCES users(id) ON DELETE SET NULL,
  contact_name      text NOT NULL,
  phone             text,
  email             citext,
  message           text,
  source            lead_source NOT NULL DEFAULT 'web',
  source_ref        text,
  utm               jsonb NOT NULL DEFAULT '{}'::jsonb,
  consent_at        timestamptz,
  is_won            boolean NOT NULL DEFAULT false,
  is_lost           boolean NOT NULL DEFAULT false,
  lost_reason       text,
  score             smallint NOT NULL DEFAULT 0,
  last_contacted_at timestamptz,
  next_followup_at  timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- lead + vehiculo + etapa deben pertenecer al mismo tenant.
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles (tenant_id, id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id, stage_id)   REFERENCES lead_stages (tenant_id, id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS leads_pipeline ON leads (tenant_id, stage_id, created_at DESC);
CREATE INDEX IF NOT EXISTS leads_assignee ON leads (tenant_id, assigned_to, is_won, is_lost);
CREATE INDEX IF NOT EXISTS leads_phone_trgm ON leads USING gin ((coalesce(phone,'')) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS leads_open ON leads (tenant_id, next_followup_at)
  WHERE NOT is_won AND NOT is_lost;

-- Dedupe por telefono normalizado a 10 digitos: se reutiliza el lead en vez de
-- duplicarlo. Es el problema real de los CRM de concesionarias.
CREATE TABLE IF NOT EXISTS lead_identifiers (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id   uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  kind      text NOT NULL CHECK (kind IN ('phone_digitos','email')),
  value     text NOT NULL,
  PRIMARY KEY (tenant_id, kind, value)
);

CREATE TABLE IF NOT EXISTS lead_activities (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id    uuid NOT NULL,
  user_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  type       text NOT NULL
               CHECK (type IN ('note','call','whatsapp','email','stage_change',
                               'assignment','task_done','source_change','ml_order')),
  body       text,
  metadata   jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, lead_id) REFERENCES leads (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS lead_activities_timeline
  ON lead_activities (lead_id, created_at DESC);

CREATE TABLE IF NOT EXISTS tasks (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id      uuid,
  assignee_id  uuid REFERENCES users(id) ON DELETE CASCADE,
  title        text NOT NULL,
  due_at       timestamptz,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','canceled')),
  completed_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, lead_id) REFERENCES leads (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS tasks_due ON tasks (tenant_id, status, due_at) WHERE status = 'pending';