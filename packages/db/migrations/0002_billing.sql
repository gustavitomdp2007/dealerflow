-- 0002 · Facturacion: planes, suscripciones, pagos

CREATE TABLE IF NOT EXISTS plans (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          citext NOT NULL UNIQUE,
  name          text NOT NULL,
  description   text,
  price_monthly numeric(12,2) NOT NULL DEFAULT 0,
  currency      text NOT NULL DEFAULT 'ARS',
  limits        jsonb NOT NULL DEFAULT '{}'::jsonb,
  features      jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_public     boolean NOT NULL DEFAULT true,
  sort_order    integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tenants_plan_fk'
  ) THEN
    ALTER TABLE tenants
      ADD CONSTRAINT tenants_plan_fk FOREIGN KEY (plan_id) REFERENCES plans(id)
      ON DELETE SET NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS subscriptions (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  plan_id                 uuid NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
  provider                text NOT NULL DEFAULT 'manual'
                            CHECK (provider IN ('manual','mercadopago')),
  status                  text NOT NULL DEFAULT 'trialing'
                            CHECK (status IN ('trialing','active','past_due','canceled')),
  provider_plan_id        text,
  provider_preapproval_id text,
  current_period_start    timestamptz,
  current_period_end      timestamptz,
  cancel_at_period_end    boolean NOT NULL DEFAULT false,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS subscriptions_one_live_per_tenant
  ON subscriptions (tenant_id) WHERE status IN ('trialing','active','past_due');

CREATE TABLE IF NOT EXISTS payments (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  subscription_id    uuid REFERENCES subscriptions(id) ON DELETE SET NULL,
  provider           text NOT NULL DEFAULT 'mercadopago',
  provider_payment_id text UNIQUE,
  amount             numeric(12,2) NOT NULL,
  currency           text NOT NULL DEFAULT 'ARS',
  status             text NOT NULL
                       CHECK (status IN ('pending','approved','rejected','refunded','in_process')),
  paid_at            timestamptz,
  raw                jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_tenant ON payments (tenant_id, created_at DESC);