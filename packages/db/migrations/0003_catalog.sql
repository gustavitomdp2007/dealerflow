-- 0003 · Contenido y catalogo

CREATE TABLE IF NOT EXISTS business_profiles (
  tenant_id      uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  logo_url       text,
  logo_mark_url  text,
  favicon_url    text,
  hero_image_url text,
  description    text,
  highlights     jsonb NOT NULL DEFAULT '[]'::jsonb,
  opening_hours  jsonb NOT NULL DEFAULT '{}'::jsonb,
  socials        jsonb NOT NULL DEFAULT '[]'::jsonb,
  map_lat        numeric(9,6),
  map_lng        numeric(9,6),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS site_pages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  slug         text NOT NULL,
  title        text,
  blocks       jsonb NOT NULL DEFAULT '[]'::jsonb,
  seo          jsonb NOT NULL DEFAULT '{}'::jsonb,
  status       text NOT NULL DEFAULT 'published'
                 CHECK (status IN ('draft','published')),
  published_at timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, slug)
);

CREATE TABLE IF NOT EXISTS publications (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  slug         text NOT NULL,
  title        text NOT NULL,
  excerpt      text,
  body         text,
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
CREATE INDEX IF NOT EXISTS publications_feed
  ON publications (tenant_id, status, published_at DESC);

CREATE TABLE IF NOT EXISTS brands (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid REFERENCES tenants(id) ON DELETE CASCADE,   -- NULL = catalogo global
  name        text NOT NULL,
  slug        citext NOT NULL,
  logo_url    text,
  source      text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','ml_catalog')),
  external_id text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS brands_global_slug ON brands (slug) WHERE tenant_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS brands_tenant_slug
  ON brands (tenant_id, slug) WHERE tenant_id IS NOT NULL;

DO $$ BEGIN
  CREATE TYPE vehicle_status AS ENUM
    ('draft','published','reserved','sold','inactive');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE vehicle_source AS ENUM
    ('manual','ml_import','ml_import_own');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Campos de filtro = columnas reales (indice B-tree). El resto en attributes jsonb.
CREATE TABLE IF NOT EXISTS vehicles (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source       vehicle_source NOT NULL DEFAULT 'manual',
  external_ref text,
  vin          text,
  stock_code   text,
  title        text NOT NULL,
  slug         text NOT NULL,
  brand        text NOT NULL,
  model        text NOT NULL,
  version      text,
  year         smallint CHECK (year BETWEEN 1900 AND 2100),
  price        numeric(14,2) CHECK (price >= 0),
  currency     text NOT NULL DEFAULT 'ARS',
  km           integer CHECK (km >= 0),
  fuel         text,
  transmission text,
  body_type    text,
  doors        smallint,
  color        text,
  location     text,
  description  text,
  highlights   jsonb NOT NULL DEFAULT '[]'::jsonb,
  attributes   jsonb NOT NULL DEFAULT '{}'::jsonb,
  specs        jsonb NOT NULL DEFAULT '{}'::jsonb,
  status       vehicle_status NOT NULL DEFAULT 'draft',
  is_featured  boolean NOT NULL DEFAULT false,
  published_at timestamptz,
  expires_at   timestamptz,
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  UNIQUE (tenant_id, slug),
  -- Necesaria para que las FK compuestas de vehicle_media / price_history
  -- puedan referenciar (tenant_id, id) y garantizar mismo tenant.
  UNIQUE (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS vehicles_listing ON vehicles (tenant_id, status, published_at DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS vehicles_price ON vehicles (tenant_id, price)
  WHERE deleted_at IS NULL AND status = 'published';
CREATE INDEX IF NOT EXISTS vehicles_brand ON vehicles (tenant_id, brand, model)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS vehicles_facets ON vehicles (tenant_id, year DESC, fuel, transmission)
  WHERE deleted_at IS NULL AND status = 'published';
CREATE INDEX IF NOT EXISTS vehicles_attrs_gin ON vehicles USING gin (attributes jsonb_path_ops);
CREATE INDEX IF NOT EXISTS vehicles_search_trgm
  ON vehicles USING gin ((title || ' ' || model) gin_trgm_ops);
CREATE UNIQUE INDEX IF NOT EXISTS vehicles_external
  ON vehicles (tenant_id, source, external_ref) WHERE external_ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS vehicle_media (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vehicle_id   uuid NOT NULL,
  url          text NOT NULL,
  thumb_url    text NOT NULL,
  srcset       jsonb NOT NULL DEFAULT '{}'::jsonb,
  blur_data_url text,
  width        integer,
  height       integer,
  bytes        integer,
  kind         text NOT NULL DEFAULT 'photo' CHECK (kind IN ('photo','video')),
  sort_order   integer NOT NULL DEFAULT 0,
  alt          text,
  source       text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','ml','ig')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  -- Red de seguridad del aislamiento: media y vehiculo deben ser del mismo tenant.
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS vehicle_media_vehicle ON vehicle_media (vehicle_id, sort_order);

CREATE TABLE IF NOT EXISTS vehicle_price_history (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vehicle_id uuid NOT NULL,
  old_price  numeric(14,2),
  new_price  numeric(14,2),
  currency   text NOT NULL DEFAULT 'ARS',
  source     text NOT NULL DEFAULT 'manual',
  raw        jsonb NOT NULL DEFAULT '{}'::jsonb,
  changed_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS vph_vehicle ON vehicle_price_history (vehicle_id, changed_at DESC);