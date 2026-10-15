-- 0005 · Integraciones: catalogo, tokens cifrados, listings, inbox de eventos

DO $$ BEGIN
  CREATE TYPE integration_provider AS ENUM
    ('mercadolibre','instagram','whatsapp','mercadopago');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS integrations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider         integration_provider NOT NULL,
  status           text NOT NULL DEFAULT 'disconnected'
                     CHECK (status IN ('disconnected','pending','connected','error','revoked')),
  display_name     text,
  external_user_id text,
  scopes           text[] NOT NULL DEFAULT '{}',
  metadata         jsonb NOT NULL DEFAULT '{}'::jsonb,
  connected_at     timestamptz,
  last_sync_at     timestamptz,
  last_error       text,
  last_error_at    timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, provider)
);

-- access/refresh token cifrados con AES-256-GCM. key_version permite rotar.
CREATE TABLE IF NOT EXISTS oauth_tokens (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider          integration_provider NOT NULL,
  access_token_enc  bytea NOT NULL,
  refresh_token_enc bytea,
  expires_at        timestamptz,
  token_type        text NOT NULL DEFAULT 'Bearer',
  scopes            text[] NOT NULL DEFAULT '{}',
  key_version       smallint NOT NULL DEFAULT 1,
  obtained_at       timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, provider)
);

CREATE TABLE IF NOT EXISTS ml_listings (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  integration_id      uuid NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
  ml_item_id          text NOT NULL,
  ml_product_id       text,
  ml_user_id          text NOT NULL,
  site_id             text NOT NULL,
  vehicle_id          uuid,
  title               text NOT NULL,
  price               numeric(14,2),
  currency            text NOT NULL DEFAULT 'ARS',
  status              text,
  available_quantity  integer,
  permalink           text,
  sync_hash           text,
  remote_updated_at   timestamptz,
  last_synced_at      timestamptz,
  next_sync_at        timestamptz,
  relist_count        integer NOT NULL DEFAULT 0,
  last_relisted_at    timestamptz,
  last_error          text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ml_item_id),
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles (tenant_id, id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ml_listings_sync ON ml_listings (next_sync_at)
  WHERE status IS DISTINCT FROM 'closed';
CREATE INDEX IF NOT EXISTS ml_listings_tenant_status ON ml_listings (tenant_id, status);

CREATE TABLE IF NOT EXISTS ml_sync_runs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  integration_id uuid REFERENCES integrations(id) ON DELETE SET NULL,
  kind           text NOT NULL,   -- import | stock_sync | manual_refresh
  status         text NOT NULL DEFAULT 'running'
                   CHECK (status IN ('running','success','partial','failed')),
  stats          jsonb NOT NULL DEFAULT '{}'::jsonb,
  error          text,
  started_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz
);
CREATE INDEX IF NOT EXISTS ml_sync_runs_tenant ON ml_sync_runs (tenant_id, started_at DESC);

CREATE TABLE IF NOT EXISTS ig_posts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  integration_id uuid NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
  vehicle_id     uuid,
  ig_media_id    text UNIQUE,
  ig_user_id     text,
  ig_username    text,
  media_type     text NOT NULL DEFAULT 'IMAGE' CHECK (media_type IN ('IMAGE','REELS','CAROUSEL')),
  caption        text NOT NULL,
  permalink      text,
  status         text NOT NULL DEFAULT 'queued'
                   CHECK (status IN ('queued','publishing','published','failed')),
  error          text,
  published_at   timestamptz,
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles (tenant_id, id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ig_posts_tenant ON ig_posts (tenant_id, created_at DESC);

-- Inbox generico de eventos externos. Idempotencia por (provider, event_id).
CREATE TABLE IF NOT EXISTS external_events (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid REFERENCES tenants(id) ON DELETE CASCADE,
  provider          text NOT NULL,
  external_event_id text NOT NULL,
  type              text NOT NULL,
  payload           jsonb NOT NULL,
  status            text NOT NULL DEFAULT 'received'
                      CHECK (status IN ('received','processing','processed','failed','ignored')),
  attempts          smallint NOT NULL DEFAULT 0,
  error             text,
  received_at       timestamptz NOT NULL DEFAULT now(),
  processed_at      timestamptz,
  UNIQUE (provider, external_event_id)
);
CREATE INDEX IF NOT EXISTS external_events_pending ON external_events (status, received_at)
  WHERE status IN ('received','failed');