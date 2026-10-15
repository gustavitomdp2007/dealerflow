-- 0001 · Plataforma: tenants, dominios, usuarios, sesiones, membresias

CREATE TABLE IF NOT EXISTS tenants (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug              citext NOT NULL UNIQUE
                      CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$'),
  name              text NOT NULL,
  legal_name        text,
  tax_id            text,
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
  theme             jsonb NOT NULL DEFAULT '{}'::jsonb,
  theme_version     integer NOT NULL DEFAULT 1,
  settings          jsonb NOT NULL DEFAULT '{}'::jsonb,
  feature_overrides jsonb NOT NULL DEFAULT '{}'::jsonb,
  onboarded_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz
);

CREATE TABLE IF NOT EXISTS domains (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  host         citext NOT NULL UNIQUE,
  is_primary   boolean NOT NULL DEFAULT false,
  status       text NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','active','failed')),
  -- SHA-256 (hex) del token de verificacion, NUNCA el token en claro: la fila
  -- de domains es legible en contexto de routing (ver migracion 0007).
  verify_token text,
  verified_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS domains_one_primary_per_tenant
  ON domains (tenant_id) WHERE is_primary;
CREATE INDEX IF NOT EXISTS domains_active_host ON domains (host) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email             citext NOT NULL UNIQUE,
  name              text NOT NULL,
  password_hash     text NOT NULL,
  avatar_url        text,
  phone             text,
  is_platform_admin boolean NOT NULL DEFAULT false,
  status            text NOT NULL DEFAULT 'active'
                      CHECK (status IN ('active','invited','disabled')),
  email_verified_at timestamptz,
  last_login_at     timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- El id es el SHA-256 del token de la cookie. El token plano nunca se guarda.
CREATE TABLE IF NOT EXISTS sessions (
  id          text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id   uuid REFERENCES tenants(id) ON DELETE CASCADE,
  ip_address  text,
  user_agent  text,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS memberships (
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
CREATE INDEX IF NOT EXISTS memberships_user ON memberships (user_id);

CREATE TABLE IF NOT EXISTS invitations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email      citext NOT NULL,
  role       text NOT NULL DEFAULT 'sales'
               CHECK (role IN ('owner','admin','sales')),
  token      text NOT NULL UNIQUE,
  invited_by uuid REFERENCES users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS invitations_pending_email
  ON invitations (tenant_id, email) WHERE accepted_at IS NULL;