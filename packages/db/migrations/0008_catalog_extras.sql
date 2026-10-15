-- 0008 · Fase 2: media, marcas globales y color de tenant
--
-- Las tablas del catalogo ya existen (0003). Esto agrega lo que hace falta
-- para el pipeline de imagenes y para el theming por cliente.

-- Carga de media en curso. Permite que el panel muestre "procesando" y que el
-- worker sea idempotente: si el job corre dos veces, el segundo no rehace
-- nada porque el registro ya quedo en 'ready'.
CREATE TABLE IF NOT EXISTS media_uploads (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vehicle_id     uuid,
  original_name  text NOT NULL,
  mime_type      text NOT NULL,
  bytes          integer NOT NULL,
  width          integer,
  height         integer,
  storage_key    text NOT NULL,             -- clave en el bucket, no URL publica
  status         text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending','processing','ready','failed','deleted')),
  variants       jsonb NOT NULL DEFAULT '{}'::jsonb,
  blur_data_url  text,
  alt            text,
  error          text,
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS media_uploads_pending
  ON media_uploads (status, created_at) WHERE status IN ('pending','processing');
CREATE INDEX IF NOT EXISTS media_uploads_tenant ON media_uploads (tenant_id, created_at DESC);

-- Configuracion de la web publica por tenant: textos de la home, secciones
-- activas, filtros visibles y orden por defecto del catalogo.
-- Se separa de `tenants.settings` para que el panel tenga una pantalla propia
-- y no se mezclen preferencias de negocio con flags internos.
CREATE TABLE IF NOT EXISTS site_settings (
  tenant_id      uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  home_blocks    jsonb NOT NULL DEFAULT '[]'::jsonb,  -- union discriminado validado con Zod
  catalog        jsonb NOT NULL DEFAULT '{}'::jsonb,  -- filtros visibles, orden, por_pagina
  seo_defaults   jsonb NOT NULL DEFAULT '{}'::jsonb,  -- title/description de la home
  contact        jsonb NOT NULL DEFAULT '{}'::jsonb,  -- whatsapp, horarios, mapa
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- Catalogo global de marcas: lo consultan todos los tenants (read-only).
CREATE TABLE IF NOT EXISTS brand_catalog (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  slug       citext NOT NULL UNIQUE,
  logo_url   text,
  source     text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','ml_catalog')),
  external_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Contador de hits del catalogo, para el panel de metricas (Fase 6).
CREATE TABLE IF NOT EXISTS vehicle_views (
  id         bigserial PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vehicle_id uuid,
  source     text NOT NULL DEFAULT 'web',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS vehicle_views_tenant ON vehicle_views (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS vehicle_views_vehicle ON vehicle_views (vehicle_id, created_at DESC)
  WHERE vehicle_id IS NOT NULL;