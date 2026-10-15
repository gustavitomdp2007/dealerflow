-- ============================================================================
-- DealerFlow · Esquema canónico (PostgreSQL 16+)
-- Fuente de verdad del modelo de datos. Drizzle (Fase 1) se genera desde acá.
--
-- Reglas:
--  1. Todo tenant-scoped tiene `tenant_id uuid NOT NULL` con FK a tenants.
--  2. RLS activa en TODAS las tablas tenant-scoped. La API se conecta con un
--     rol SIN BYPASSRLS y hace `SET LOCAL app.tenant_id = ...` por request.
--  3. El super-admin usa un rol con BYPASSRLS (nunca desde la web pública).
--  4. Idempotencia de eventos externos vía unique (provider, external_event_id).
--  5. Nada de ON DELETE CASCADE sobre tablas con valor histórico
--     (leads, payments) -> se usa ON DELETE RESTRICT / soft delete.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid(), digest()
CREATE EXTENSION IF NOT EXISTS citext;     -- emails y hosts case-insensitive
CREATE EXTENSION IF NOT EXISTS pg_trgm;    -- busqueda full-text tolerante
CREATE EXTENSION IF NOT EXISTS btree_gin;

CREATE SCHEMA IF NOT EXISTS app;

-- ---------------------------------------------------------------------------
-- Helpers de contexto de request
-- ---------------------------------------------------------------------------

-- `SET LOCAL app.tenant_id = '<uuid>'` dentro de la transaccion del request.
-- current_setting(..., true) devuelve NULL si no se seteo -> las policies
-- niegan acceso (fail closed).
CREATE OR REPLACE FUNCTION app.current_tenant_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

-- `SET LOCAL app.platform_admin = 'on'` (solo desde el panel super-admin).
CREATE OR REPLACE FUNCTION app.is_platform_admin() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('app.platform_admin', true), 'off') = 'on'
$$;

-- ---------------------------------------------------------------------------
-- PLATAFORMA: tenants, dominios, usuarios, membresías, planes, suscripciones
-- ---------------------------------------------------------------------------

CREATE TABLE tenants (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug              citext NOT NULL UNIQUE
                      CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$'),
  name              text NOT NULL,
  legal_name        text,
  tax_id            text,                       -- CUIT/CUIL (AR)
  phone             text,
  whatsapp          text,
  email             citext,
  address           text,
  city              text,
  province          text,
  geo_lat           numeric(9,6),
  geo_lng           numeric(9,6),
  timezone          text NOT NULL DEFAULT 'America/Argentina/Buenos_Aires',
  currency          text NOT NULL DEFAULT 'ARS',
  status            text NOT NULL DEFAULT 'trial'
                      CHECK (status IN ('trial','active','past_due','suspended','churned')),
  plan_id           uuid,
  -- Identidad visual: design tokens (CSS variables) + flags de features.
  theme             jsonb NOT NULL DEFAULT '{}'::jsonb,
  theme_version     integer NOT NULL DEFAULT 1,
  settings          jsonb NOT NULL DEFAULT '{}'::jsonb,
  feature_overrides jsonb NOT NULL DEFAULT '{}'::jsonb,
  onboarded_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz
);

COMMENT ON COLUMN tenants.theme IS
  'Design tokens: {color:{...}, font:{...}, shape:{...}, motion:{...}, media:{...}} -> CSS custom properties';

CREATE TABLE domains (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  host        citext NOT NULL UNIQUE,          -- 'autosdemo.com.ar' | 'autosdemo.dealerflow.app'
  is_primary  boolean NOT NULL DEFAULT false,
  status      text NOT NULL DEFAULT 'pending'  -- pending | active | failed
                CHECK (status IN ('pending','active','failed')),
  verify_token text,
  verified_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX domains_one_primary_per_tenant
  ON domains (tenant_id) WHERE is_primary;

-- partial index para la resolucion de host (hot path, se cachea en memoria)
CREATE INDEX domains_active_host ON domains (host) WHERE status = 'active';

-- --- Auth (Better Auth: email + password) -----------------------------------

CREATE TABLE users (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email           citext NOT NULL UNIQUE,
  name            text NOT NULL,
  password_hash   text NOT NULL,
  avatar_url      text,
  phone           text,
  is_platform_admin boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active','invited','disabled')),
  email_verified_at timestamptz,
  last_login_at   timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id          text PRIMARY KEY,                 -- id opaco (hash) generado por Better Auth
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id   uuid REFERENCES tenants(id) ON DELETE CASCADE,
  ip_address  text,
  user_agent  text,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expiry ON sessions (expires_at);

CREATE TABLE memberships (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       text NOT NULL DEFAULT 'sales'
               CHECK (role IN ('owner','admin','sales')),
  status     text NOT NULL DEFAULT 'active'
               CHECK (status IN ('active','invited','disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id)
);
CREATE INDEX memberships_user ON memberships (user_id);

CREATE TABLE invitations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email       citext NOT NULL,
  role        text NOT NULL DEFAULT 'sales'
                CHECK (role IN ('owner','admin','sales')),
  token       text NOT NULL UNIQUE,
  invited_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  expires_at  timestamptz NOT NULL,
  accepted_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX invitations_pending_email
  ON invitations (tenant_id, email) WHERE accepted_at IS NULL;

-- --- Planes y suscripciones -------------------------------------------------

CREATE TABLE plans (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          citext NOT NULL UNIQUE,         -- 'trial' | 'starter' | 'pro' | 'agency'
  name          text NOT NULL,
  description   text,
  price_monthly numeric(12,2) NOT NULL DEFAULT 0,
  currency      text NOT NULL DEFAULT 'ARS',
  -- limits: {vehicles: 60, users: 3, custom_domains: 0, ml_listings: 0,
  --          ig_posts_month: 0, leads_month: 500}
  limits        jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- features: {ml_sync:false, ig_publish:false, relist:true, crm:true, ...}
  features      jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_public     boolean NOT NULL DEFAULT true,
  sort_order    integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE tenants
  ADD CONSTRAINT tenants_plan_fk FOREIGN KEY (plan_id) REFERENCES plans(id)
  ON DELETE SET NULL;

CREATE TABLE subscriptions (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  plan_id                uuid NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
  provider               text NOT NULL DEFAULT 'manual'
                           CHECK (provider IN ('manual','mercadopago')),
  status                 text NOT NULL DEFAULT 'trialing'
                           CHECK (status IN ('trialing','active','past_due','canceled')),
  provider_plan_id       text,                    -- mp preapproval_plan id
  provider_preapproval_id text,                   -- mp preapproval id (suscriptor)
  current_period_start   timestamptz,
  current_period_end     timestamptz,
  cancel_at_period_end   boolean NOT NULL DEFAULT false,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX subscriptions_one_live_per_tenant
  ON subscriptions (tenant_id) WHERE status IN ('trialing','active','past_due');

CREATE TABLE payments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  subscription_id uuid REFERENCES subscriptions(id) ON DELETE SET NULL,
  provider        text NOT NULL DEFAULT 'mercadopago',
  provider_payment_id text UNIQUE,
  amount          numeric(12,2) NOT NULL,
  currency        text NOT NULL DEFAULT 'ARS',
  status          text NOT NULL
                    CHECK (status IN ('pending','approved','rejected','refunded','in_process')),
  paid_at         timestamptz,
  raw             jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payments_tenant ON payments (tenant_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- CONTENIDO: perfil del negocio, páginas, publicaciones, catálogo
-- ---------------------------------------------------------------------------

CREATE TABLE business_profiles (
  tenant_id   uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  logo_url    text,
  logo_mark_url text,
  favicon_url text,
  hero_image_url text,
  description text,
  highlights  jsonb NOT NULL DEFAULT '[]'::jsonb,   -- ["Financiación","Garantía 12 meses"]
  opening_hours jsonb NOT NULL DEFAULT '{}'::jsonb,
  socials     jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{network:'instagram',url,handle,embed_url}]
  map_lat     numeric(9,6),
  map_lng     numeric(9,6),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Páginas editables (home / nosotros / contacto / financiamiento...).
-- `blocks` es un array discriminado validado con Zod en el borde.
CREATE TABLE site_pages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  slug        text NOT NULL,                    -- 'home' | 'nosotros' | 'contacto' | ...
  title       text,
  blocks      jsonb NOT NULL DEFAULT '[]'::jsonb,
  seo         jsonb NOT NULL DEFAULT '{}'::jsonb, -- {title,description,ogImage,noindex,canonical}
  status      text NOT NULL DEFAULT 'published'
                CHECK (status IN ('draft','published')),
  published_at timestamptz,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, slug)
);

CREATE TABLE publications (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  slug         text NOT NULL,
  title        text NOT NULL,
  excerpt      text,
  body         text,                             -- markdown
  cover_url    text,
  category     text,
  tags         text[] NOT NULL DEFAULT '{}',
  status       text NOT NULL DEFAULT 'draft'
                 CHECK (status IN ('draft','published')),
  is_pinned    boolean NOT NULL DEFAULT false,
  author_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  seo          jsonb NOT NULL DEFAULT '{}'::jsonb,
  published_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, slug)
);
CREATE INDEX publications_feed
  ON publications (tenant_id, status, published_at DESC);

-- Marcas: catálogo globalcacheado + override por tenant.
CREATE TABLE brands (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid REFERENCES tenants(id) ON DELETE CASCADE,  -- NULL = catálogo global
  name       text NOT NULL,
  slug       citext NOT NULL,
  logo_url   text,
  source     text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','ml_catalog')),
  external_id text,                              -- ml catalog brand id
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (NULLIF(tenant_id, ''), slug)
);
CREATE UNIQUE INDEX brands_global_slug ON brands (slug) WHERE tenant_id IS NULL;

CREATE TYPE vehicle_status AS ENUM
  ('draft','published','reserved','sold','inactive');

CREATE TYPE vehicle_source AS ENUM
  ('manual','ml_import','ml_import_own');

CREATE TABLE vehicles (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,

  -- Origen / identidad
  source        vehicle_source NOT NULL DEFAULT 'manual',
  external_ref  text,                             -- ml_item_id | slug externo
  vin           text,
  stock_code    text,                             -- código interno del dealer

  -- Campos de filtro (columnas reales -> WHERE + B-tree, no JSON)
  title         text NOT NULL,
  slug          text NOT NULL,
  brand         text NOT NULL,
  model         text NOT NULL,
  version       text,
  year          smallint CHECK (year BETWEEN 1900 AND 2100),
  price         numeric(14,2) CHECK (price >= 0),
  currency      text NOT NULL DEFAULT 'ARS',
  km            integer CHECK (km >= 0),
  fuel          text,                             -- nafta | gasoil | hibrido | electrico | gnc
  transmission  text,                             -- automatico | manual | cvt
  body_type     text,                             -- sedan | suv | pickup | hatchback | coupe | utilitario
  doors         smallint,
  color         text,
  location      text,                             -- CABA | Zona Norte | ...

  -- Contenido / flexible
  description   text,
  highlights    jsonb NOT NULL DEFAULT '[]'::jsonb,
  attributes    jsonb NOT NULL DEFAULT '{}'::jsonb, -- cwd, cubic_cm, cond_1a, Registration...
  specs         jsonb NOT NULL DEFAULT '{}'::jsonb,

  -- Estado y publicación
  status        vehicle_status NOT NULL DEFAULT 'draft',
  is_featured   boolean NOT NULL DEFAULT false,
  published_at  timestamptz,
  expires_at    timestamptz,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,

  UNIQUE (tenant_id, slug)
);
CREATE INDEX vehicles_listing     ON vehicles (tenant_id, status, published_at DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX vehicles_price        ON vehicles (tenant_id, price)
  WHERE deleted_at IS NULL AND status = 'published';
CREATE INDEX vehicles_brand        ON vehicles (tenant_id, brand, model)
  WHERE deleted_at IS NULL;
CREATE INDEX vehicles_facets       ON vehicles (tenant_id, year DESC, fuel, transmission)
  WHERE deleted_at IS NULL AND status = 'published';
CREATE INDEX vehicles_attrs_gin    ON vehicles USING gin (attributes jsonb_path_ops);
CREATE INDEX vehicles_search_trgm  ON vehicles USING gin ((title || ' ' || model) gin_trgm_ops);
CREATE UNIQUE INDEX vehicles_external
  ON vehicles (tenant_id, source, external_ref)
  WHERE external_ref IS NOT NULL;

CREATE TABLE vehicle_media (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vehicle_id  uuid NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  url         text NOT NULL,          -- variant grande (1600w avif/webp)
  thumb_url   text NOT NULL,          -- variant 400w
  srcset      jsonb NOT NULL DEFAULT '{}'::jsonb,
  blur_data_url text,                  -- placeholder base64 ~200B
  width       integer,
  height      integer,
  bytes       integer,
  kind        text NOT NULL DEFAULT 'photo' CHECK (kind IN ('photo','video')),
  sort_order  integer NOT NULL DEFAULT 0,
  alt         text,
  source      text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','ml','ig')),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX vehicle_media_vehicle ON vehicle_media (vehicle_id, sort_order);

CREATE TABLE vehicle_price_history (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vehicle_id uuid NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  old_price  numeric(14,2),
  new_price  numeric(14,2),
  currency   text NOT NULL DEFAULT 'ARS',
  source     text NOT NULL DEFAULT 'manual',
  raw        jsonb NOT NULL DEFAULT '{}'::jsonb,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX vph_vehicle ON vehicle_price_history (vehicle_id, changed_at DESC);

-- ---------------------------------------------------------------------------
-- CRM: leads, pipeline, actividades, tareas
-- ---------------------------------------------------------------------------

CREATE TABLE lead_stages (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name       text NOT NULL,
  position   integer NOT NULL,
  color      text NOT NULL DEFAULT '#64748b',
  is_won     boolean NOT NULL DEFAULT false,
  is_lost    boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, position)
);
CREATE UNIQUE INDEX lead_stages_one_terminal_won
  ON lead_stages (tenant_id) WHERE is_won;
CREATE UNIQUE INDEX lead_stages_one_terminal_lost
  ON lead_stages (tenant_id) WHERE is_lost;

CREATE TYPE lead_source AS ENUM
  ('web','whatsapp','instagram','mercadolibre','manual','phone','other');

CREATE TABLE leads (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vehicle_id    uuid REFERENCES vehicles(id) ON DELETE SET NULL,
  stage_id      uuid REFERENCES lead_stages(id) ON DELETE SET NULL,
  assigned_to   uuid REFERENCES users(id) ON DELETE SET NULL,

  contact_name  text NOT NULL,
  phone         text,
  email         citext,
  message       text,

  source        lead_source NOT NULL DEFAULT 'web',
  source_ref    text,                            -- ml item_id, ig media id, wa thread id
  utm           jsonb NOT NULL DEFAULT '{}'::jsonb,
  consent_at    timestamptz,                     -- Ley 25.326: timestamp de aceptacion

  is_won        boolean NOT NULL DEFAULT false,
  is_lost       boolean NOT NULL DEFAULT false,
  lost_reason   text,
  score         smallint NOT NULL DEFAULT 0,

  last_contacted_at timestamptz,
  next_followup_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX leads_pipeline ON leads (tenant_id, stage_id, created_at DESC);
CREATE INDEX leads_assignee ON leads (tenant_id, assigned_to, is_won, is_lost);
CREATE INDEX leads_phone_trgm ON leads USING gin ((coalesce(phone,'')) gin_trgm_ops);
CREATE INDEX leads_open ON leads (tenant_id, next_followup_at)
  WHERE NOT is_won AND NOT is_lost;

-- Dedupe: mismo tenant + mismo telefono normalizado a 10 digitos, sin historial
-- resuelto -> se reutiliza el lead en vez de duplicarlo.
CREATE TABLE lead_identifiers (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id   uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  kind      text NOT NULL CHECK (kind IN ('phone_digitos','email')),
  value     text NOT NULL,
  PRIMARY KEY (tenant_id, kind, value)
);

CREATE TABLE lead_activities (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id    uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  user_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  type       text NOT NULL
               CHECK (type IN ('note','call','whatsapp','email','stage_change',
                               'assignment','task_done','source_change','ml_order')),
  body       text,
  metadata   jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lead_activities_timeline ON lead_activities (lead_id, created_at DESC);

CREATE TABLE tasks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id     uuid REFERENCES leads(id) ON DELETE CASCADE,
  assignee_id uuid REFERENCES users(id) ON DELETE CASCADE,
  title       text NOT NULL,
  due_at      timestamptz,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','canceled')),
  completed_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tasks_due ON tasks (tenant_id, status, due_at)
  WHERE status = 'pending';

-- ---------------------------------------------------------------------------
-- INTEGRACIONES: catálogo, tokens cifrados, listings, inbox de eventos
-- ---------------------------------------------------------------------------

CREATE TYPE integration_provider AS ENUM
  ('mercadolibre','instagram','whatsapp','mercadopago');

CREATE TABLE integrations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider       integration_provider NOT NULL,
  status         text NOT NULL DEFAULT 'disconnected'
                   CHECK (status IN ('disconnected','pending','connected','error','revoked')),
  display_name   text,
  external_user_id text,               -- ml user_id | ig ig-user-id | ig username
  scopes         text[] NOT NULL DEFAULT '{}',
  metadata       jsonb NOT NULL DEFAULT '{}'::jsonb,
  connected_at   timestamptz,
  last_sync_at   timestamptz,
  last_error     text,
  last_error_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, provider)
);

-- Tokens cifrados con AES-256-GCM. `key_version` permite rotar la master key.
CREATE TABLE oauth_tokens (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider        integration_provider NOT NULL,
  access_token_enc bytea NOT NULL,
  refresh_token_enc bytea,
  expires_at      timestamptz,
  token_type      text NOT NULL DEFAULT 'Bearer',
  scopes          text[] NOT NULL DEFAULT '{}',
  key_version     smallint NOT NULL DEFAULT 1,
  obtained_at     timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, provider)
);

-- Publicaciones de Mercado Libre replicadas en el sitio del tenant.
CREATE TABLE ml_listings (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  integration_id    uuid NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
  ml_item_id        text NOT NULL,          -- 'MLM-1234567890'
  ml_product_id     text,                   -- catalog product id (ML*123)
  ml_user_id        text NOT NULL,
  site_id           text NOT NULL,          -- 'MLM' | 'MLA' | 'MLC'
  vehicle_id        uuid REFERENCES vehicles(id) ON DELETE SET NULL,
  title             text NOT NULL,
  price             numeric(14,2),
  currency          text NOT NULL DEFAULT 'ARS',
  status            text,                   -- active | paused | closed | under_review
  available_quantity integer,
  permalink         text,
  sync_hash         text,                   -- hash del payload remoto -> detecta cambios
  remote_updated_at timestamptz,
  last_synced_at    timestamptz,
  next_sync_at      timestamptz,            -- backoff / ritmo configurado
  relist_count      integer NOT NULL DEFAULT 0,
  last_relisted_at  timestamptz,
  last_error        text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ml_item_id),
  UNIQUE (tenant_id, ml_item_id)
);
CREATE INDEX ml_listings_sync ON ml_listings (next_sync_at)
  WHERE status IS DISTINCT FROM 'closed';
CREATE INDEX ml_listings_tenant_status ON ml_listings (tenant_id, status);

CREATE TABLE ml_sync_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  integration_id uuid REFERENCES integrations(id) ON DELETE SET NULL,
  kind         text NOT NULL,           -- import | stock_sync | relist | webhook
  status       text NOT NULL DEFAULT 'running'
                 CHECK (status IN ('running','success','partial','failed')),
  stats        jsonb NOT NULL DEFAULT '{}'::jsonb,
  error        text,
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz
);
CREATE INDEX ml_sync_runs_tenant ON ml_sync_runs (tenant_id, started_at DESC);

CREATE TABLE ig_posts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  integration_id uuid NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
  vehicle_id     uuid REFERENCES vehicles(id) ON DELETE SET NULL,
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
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ig_posts_tenant ON ig_posts (tenant_id, created_at DESC);

-- Inbox generico de eventos externos (webhooks ML/Meta/MLP).
-- Idempotencia por (provider, external_event_id).
CREATE TABLE external_events (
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
CREATE INDEX external_events_pending ON external_events (status, received_at)
  WHERE status IN ('received','failed');

-- ---------------------------------------------------------------------------
-- OPERACIÓN: auditoría, rate limit, webhooks registrados, jobs observados
-- ---------------------------------------------------------------------------

CREATE TABLE audit_log (
  id         bigserial PRIMARY KEY,
  tenant_id  uuid REFERENCES tenants(id) ON DELETE SET NULL,
  user_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  action     text NOT NULL,             -- vehicle.update, lead.assign, ml.disconnect...
  entity     text NOT NULL,
  entity_id  text,
  before     jsonb,
  after      jsonb,
  ip         inet,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_tenant ON audit_log (tenant_id, created_at DESC);

CREATE TABLE rate_limit_counters (
  bucket      text NOT NULL,            -- 'form:lead:1.2.3.4' | 'api:tenant-uuid'
  window_start timestamptz NOT NULL,
  count       integer NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, window_start)
);
CREATE INDEX rate_limit_gc ON rate_limit_counters (window_start);

CREATE TABLE registered_webhooks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider    text NOT NULL,
  tenant_id   uuid REFERENCES tenants(id) ON DELETE CASCADE,  -- NULL = global (MP)
  callback_url text NOT NULL,
  external_id text,
  topics      text[] NOT NULL DEFAULT '{}',
  status      text NOT NULL DEFAULT 'active',
  last_verified_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE job_audit (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid REFERENCES tenants(id) ON DELETE SET NULL,
  queue       text NOT NULL,
  job_name    text NOT NULL,
  job_id      text,
  idempotency_key text,
  status      text NOT NULL CHECK (status IN ('running','success','failed','skipped')),
  attempts    smallint NOT NULL DEFAULT 1,
  error       text,
  payload     jsonb NOT NULL DEFAULT '{}'::jsonb,
  result      jsonb,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE UNIQUE INDEX job_audit_idempotency
  ON job_audit (job_name, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX job_audit_tenant ON job_audit (tenant_id, started_at DESC);

-- pg-boss usa su propio schema `pgboss`; se administra desde el worker.

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
-- Estrategia: `app.current_tenant_id()` resuelve el tenant; el panel super-admin
-- usa un rol con BYPASSRLS. `tenant_id IS NULL` (catálogo global de brands) es
-- legible por todos y escribible solo por el platform admin.

CREATE OR REPLACE FUNCTION app.rls_tenant_guard()
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT app.is_platform_admin() OR tenant_id = app.current_tenant_id()
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'domains','sessions','memberships','invitations','subscriptions','payments',
    'business_profiles','site_pages','publications','brands','vehicles',
    'vehicle_media','vehicle_price_history','lead_stages','leads',
    'lead_identifiers','lead_activities','tasks','integrations','oauth_tokens',
    'ml_listings','ml_sync_runs','ig_posts','external_events'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);

    EXECUTE format($f$
      CREATE POLICY %1$s_read ON %1$I FOR SELECT USING (app.rls_tenant_guard());
      CREATE POLICY %1$s_write ON %1$I FOR INSERT WITH CHECK (app.rls_tenant_guard());
      CREATE POLICY %1$s_update ON %1$I FOR UPDATE USING (app.rls_tenant_guard())
                                        WITH CHECK (app.rls_tenant_guard());
      CREATE POLICY %1$s_delete ON %1$I FOR DELETE USING (app.rls_tenant_guard());
    $f$, t);
  END LOOP;

  -- Global (no tenant-scoped) / solo lectura pública.
  FOREACH t IN ARRAY ARRAY['plans'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %1$I_public_read ON %1$I FOR SELECT USING (true)', t);
  END LOOP;

  -- tenants: se lee por id propio; el alta la hace el platform admin (BYPASSRLS).
  EXECUTE 'ALTER TABLE tenants ENABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE tenants FORCE ROW LEVEL SECURITY';
  EXECUTE $p$
    CREATE POLICY tenants_read_own ON tenants FOR SELECT
      USING (app.is_platform_admin() OR id = app.current_tenant_id());
    CREATE POLICY tenants_write_own ON tenants FOR UPDATE
      USING (app.is_platform_admin() OR id = app.current_tenant_id())
      WITH CHECK (app.is_platform_admin() OR id = app.current_tenant_id());
  $p$;

  -- users: un usuario se ve a si mismo o si comparte tenant.
  EXECUTE 'ALTER TABLE users ENABLE ROW LEVEL SECURITY';
  EXECUTE $p$
    CREATE POLICY users_read_self ON users FOR SELECT USING (
      id = app.current_user_id() OR EXISTS (
        SELECT 1 FROM memberships m
        WHERE m.user_id = users.id AND m.tenant_id = app.current_tenant_id()
      )
    );
  $p$;

  -- Integraciones y tokens: lectura para el tenant, escritura solo admin del tenant.
  EXECUTE $p$
    DROP POLICY oauth_tokens_write ON oauth_tokens;
    CREATE POLICY oauth_tokens_admin_write ON oauth_tokens FOR ALL
      USING (app.is_platform_admin())
      WITH CHECK (app.is_platform_admin());
  $p$;

  EXECUTE 'ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY';
  EXECUTE $p$
    CREATE POLICY audit_log_read ON audit_log FOR SELECT
      USING (app.is_platform_admin() OR tenant_id = app.current_tenant_id());
  $p$;
END $$;

-- helper adicional para el policy de users
CREATE OR REPLACE FUNCTION app.current_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.user_id', true), '')::uuid
$$;

-- ---------------------------------------------------------------------------
-- Roles de base de datos
-- ---------------------------------------------------------------------------
-- app_runtime : SIN bypass. Es el que usa la web y la API.
-- app_worker  : SIN bypass, mismo set de policies (necesita SET LOCAL por job).
-- app_platform: BYPASSRLS. Solo lo usa el panel super-admin (con escritorio
--               contiguo y autenticado), nunca desde internet.
-- app_migrate : dueño, solo para migraciones.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    CREATE ROLE app_runtime NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_platform') THEN
    CREATE ROLE app_platform NOLOGIN BYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public, app TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;