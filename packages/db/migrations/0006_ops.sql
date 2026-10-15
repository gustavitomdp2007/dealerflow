-- 0006 · Operacion: auditoria, rate limit, webhooks, observabilidad de jobs

CREATE TABLE IF NOT EXISTS audit_log (
  id         bigserial PRIMARY KEY,
  tenant_id  uuid REFERENCES tenants(id) ON DELETE SET NULL,
  user_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  action     text NOT NULL,
  entity     text NOT NULL,
  entity_id  text,
  before     jsonb,
  after      jsonb,
  ip         inet,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_tenant ON audit_log (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS rate_limit_counters (
  bucket       text NOT NULL,
  window_start timestamptz NOT NULL,
  count        integer NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, window_start)
);
CREATE INDEX IF NOT EXISTS rate_limit_gc ON rate_limit_counters (window_start);

CREATE TABLE IF NOT EXISTS registered_webhooks (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider         text NOT NULL,
  tenant_id        uuid REFERENCES tenants(id) ON DELETE CASCADE,
  callback_url     text NOT NULL,
  external_id      text,
  topics           text[] NOT NULL DEFAULT '{}',
  status           text NOT NULL DEFAULT 'active',
  last_verified_at timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS job_audit (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid REFERENCES tenants(id) ON DELETE SET NULL,
  queue           text NOT NULL,
  job_name        text NOT NULL,
  job_id          text,
  idempotency_key text,
  status          text NOT NULL CHECK (status IN ('running','success','failed','skipped')),
  attempts        smallint NOT NULL DEFAULT 1,
  error           text,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  result          jsonb,
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz
);
-- Idempotencia: repetir el mismo job con la misma clave no duplica efectos.
CREATE UNIQUE INDEX IF NOT EXISTS job_audit_idempotency
  ON job_audit (job_name, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS job_audit_tenant ON job_audit (tenant_id, started_at DESC);