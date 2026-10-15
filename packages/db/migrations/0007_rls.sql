-- 0007 · Row Level Security
--
-- Estrategia de 3 capas (ver docs/arquitectura.md):
--   1. SET LOCAL app.tenant_id por request  -> capa de contexto
--   2. RLS                                        -> capa de base
--   3. tests de aislamiento                        -> capa de verificacion
--
-- app_runtime  : SIN BYPASSRLS. Lo usan web, api y worker.
-- app_platform : CON BYPASSRLS. Solo el panel super-admin, proceso aparte.

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'memberships','invitations','subscriptions','payments',
    'business_profiles','site_pages','publications','brands','vehicles',
    'vehicle_media','vehicle_price_history','lead_stages','leads',
    'lead_identifiers','lead_activities','tasks','integrations','oauth_tokens',
    'ml_listings','ml_sync_runs','ig_posts','external_events'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);

    EXECUTE format($f$
      DROP POLICY IF EXISTS %1$s_read   ON %1$I;
      DROP POLICY IF EXISTS %1$s_write  ON %1$I;
      DROP POLICY IF EXISTS %1$s_update ON %1$I;
      DROP POLICY IF EXISTS %1$s_delete ON %1$I;

      CREATE POLICY %1$s_read ON %1$I FOR SELECT
        USING (app.rls_tenant_guard(tenant_id));
      CREATE POLICY %1$s_write ON %1$I FOR INSERT
        WITH CHECK (app.rls_tenant_guard(tenant_id));
      CREATE POLICY %1$s_update ON %1$I FOR UPDATE
        USING (app.rls_tenant_guard(tenant_id))
        WITH CHECK (app.rls_tenant_guard(tenant_id));
      CREATE POLICY %1$s_delete ON %1$I FOR DELETE
        USING (app.rls_tenant_guard(tenant_id));
    $f$, t);
  END LOOP;

  -- domains: tabla de ENRUTAMIENTO, con RLS estricta. El enrutamiento por host
  -- no lee la tabla directamente: usa `app.resolve_tenant_by_host()` (mas
  -- abajo), que es SECURITY DEFINER y devuelve solo columnas publicas.
  EXECUTE 'ALTER TABLE domains ENABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE domains FORCE ROW LEVEL SECURITY';
  EXECUTE $p$
    DROP POLICY IF EXISTS domains_read ON domains;
    DROP POLICY IF EXISTS domains_write ON domains;
    CREATE POLICY domains_read ON domains FOR SELECT
      USING (app.is_platform_admin() OR app.rls_tenant_guard(tenant_id));
    CREATE POLICY domains_write ON domains FOR ALL
      USING (app.is_platform_admin() OR app.rls_tenant_guard(tenant_id))
      WITH CHECK (app.is_platform_admin() OR app.rls_tenant_guard(tenant_id));
  $p$;

-- sessions: caso especial. La autenticacion tiene que leer la fila de la
  -- sesion ANTES de saber de que tenant es, asi que no puede usar la policy
  -- generica. En vez de abrir la tabla, la policy solo permite leer la fila
  -- cuyo id (hash del token) coincide con el que el cliente acaba de
  -- presentar y el servidor seteo en `app.session_id`.
  -- Conclusion: se puede autenticar, pero no listar sesiones ajenas.
  EXECUTE 'ALTER TABLE sessions ENABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE sessions FORCE ROW LEVEL SECURITY';
  EXECUTE $p$
    DROP POLICY IF EXISTS sessions_read ON sessions;
    DROP POLICY IF EXISTS sessions_write ON sessions;
    DROP POLICY IF EXISTS sessions_delete ON sessions;
    CREATE POLICY sessions_read ON sessions FOR SELECT
      USING (id = app.current_session_id() OR app.is_platform_admin());
    CREATE POLICY sessions_write ON sessions FOR INSERT
      WITH CHECK (app.is_platform_admin());
    CREATE POLICY sessions_delete ON sessions FOR DELETE
      USING (id = app.current_session_id() OR app.is_platform_admin());
  $p$;

  -- tenants: se lee solo el propio; el alta la hace el platform admin, en
  -- contexto de plataforma (el tenant nuevo todavia no sale de ningun host).
  -- `app.is_platform_admin()` esta tambien en el SELECT para que los
  -- `ON CONFLICT DO NOTHING` del seed funcionen.
  EXECUTE 'ALTER TABLE tenants ENABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE tenants FORCE ROW LEVEL SECURITY';
  EXECUTE $p$
    DROP POLICY IF EXISTS tenants_read_own ON tenants;
    DROP POLICY IF EXISTS tenants_write_own ON tenants;
    DROP POLICY IF EXISTS tenants_insert ON tenants;
    DROP POLICY IF EXISTS tenants_delete ON tenants;

    CREATE POLICY tenants_read_own ON tenants FOR SELECT
      USING (app.is_platform_admin() OR id = app.current_tenant_id());

    CREATE POLICY tenants_write_own ON tenants FOR UPDATE
      USING (app.is_platform_admin() OR id = app.current_tenant_id())
      WITH CHECK (app.is_platform_admin() OR id = app.current_tenant_id());

    CREATE POLICY tenants_insert ON tenants FOR INSERT
      WITH CHECK (app.is_platform_admin());

    CREATE POLICY tenants_delete ON tenants FOR DELETE
      USING (app.is_platform_admin());
  $p$;

  -- users: uno mismo, o alguien que comparte tenant con el usuario actual.
  -- Escrituras: alta publica (registro, sin sesion todavia), edicion propia, y
  -- lo que haga el platform admin.
  EXECUTE 'ALTER TABLE users ENABLE ROW LEVEL SECURITY';
  EXECUTE $p$
    DROP POLICY IF EXISTS users_read_self ON users;
    DROP POLICY IF EXISTS users_insert ON users;
    DROP POLICY IF EXISTS users_update ON users;
    DROP POLICY IF EXISTS users_delete ON users;

    -- `app.is_platform_admin()` tiene que estar tambien en el SELECT: los
    -- `ON CONFLICT DO NOTHING` usan la policy de lectura para decidir si hay
    -- conflicto, y sin la rama de platform admin los INSERT idempotentes
    -- fallan aunque el usuario tenga todos los permisos.
    CREATE POLICY users_read_self ON users FOR SELECT USING (
      app.is_platform_admin()
      OR id = app.current_user_id()
      OR EXISTS (
        SELECT 1 FROM memberships m
        WHERE m.user_id = users.id AND m.tenant_id = app.current_tenant_id()
      )
    );

    -- `app.current_user_id() IS NULL` cubre el registro publico: todavia no
    -- hay sesion. Los caminos con sesion solo pueden insertarse a si mismos.
    CREATE POLICY users_insert ON users FOR INSERT
      WITH CHECK (app.is_platform_admin()
                  OR id = app.current_user_id()
                  OR app.current_user_id() IS NULL);

    CREATE POLICY users_update ON users FOR UPDATE
      USING (app.is_platform_admin() OR id = app.current_user_id())
      WITH CHECK (app.is_platform_admin() OR id = app.current_user_id());

    CREATE POLICY users_delete ON users FOR DELETE
      USING (app.is_platform_admin());
  $p$;

  -- plans: publico en lectura (la landing los consulta), escritura solo del
  -- platform admin. El SELECT incluye `is_platform_admin` porque los
  -- `ON CONFLICT DO NOTHING` del seed dependen de la rama de lectura.
  EXECUTE 'ALTER TABLE plans ENABLE ROW LEVEL SECURITY';
  EXECUTE $p$
    DROP POLICY IF EXISTS plans_public_read ON plans;
    DROP POLICY IF EXISTS plans_write ON plans;
    CREATE POLICY plans_public_read ON plans FOR SELECT
      USING (is_public OR app.is_platform_admin());
    CREATE POLICY plans_write ON plans FOR ALL
      USING (app.is_platform_admin())
      WITH CHECK (app.is_platform_admin());
  $p$;

  -- audit_log: el tenant ve lo suyo, el platform admin ve todo.
  EXECUTE 'ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY';
  EXECUTE $p$
    DROP POLICY IF EXISTS audit_log_read ON audit_log;
    DROP POLICY IF EXISTS audit_log_write ON audit_log;
    CREATE POLICY audit_log_read ON audit_log FOR SELECT
      USING (app.is_platform_admin() OR tenant_id = app.current_tenant_id());
    -- La escritura no filtra por tenant: el log se escribe desde el mismo
    -- contexto que la operacion, que ya esta scoping por tenant_id.
    CREATE POLICY audit_log_write ON audit_log FOR INSERT WITH CHECK (true);
  $p$;

  -- rate_limit_counters y job_audit: infraestructura, no datos de negocio.
  -- Sin RLS: los escribe el middleware de rate limit con un rol dedicado.
  EXECUTE 'ALTER TABLE rate_limit_counters DISABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE job_audit DISABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE registered_webhooks DISABLE ROW LEVEL SECURITY';
END $$;

-- ---------------------------------------------------------------------------
-- Enrutamiento: resolver host -> tenant ANTES de tener tenant
-- ---------------------------------------------------------------------------
-- Es el unico momento del request donde no se conoce todavia el tenant, asi
-- que la RLS (que justamente depende del tenant) no puede.apply.
--
-- En vez de abrir `tenants`/`domains` a lectura, se exponen DOS funciones
-- SECURITY DEFINER que devuelven SOLO columnas publicas. Es la superficie
-- minima: nada de CUIT, email, telefono ni settings sale por aqui.
--
-- `search_path` fijo para que nadie pueda secuestrar la resolucion de nombres
-- con un objeto malicioso en otro schema.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.resolve_tenant_by_host(p_host text)
RETURNS TABLE (
  id            uuid,
  slug          citext,
  name          text,
  theme_version integer,
  plan_code     text,
  features      jsonb,
  limits        jsonb
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, app
AS $$
  SELECT t.id, t.slug, t.name, t.theme_version, p.code, p.features, p.limits
    FROM domains d
    JOIN tenants t ON t.id = d.tenant_id
    LEFT JOIN plans p ON p.id = t.plan_id
   WHERE d.host = p_host
     AND d.status = 'active'
     AND t.deleted_at IS NULL
     AND t.status IN ('trial','active','past_due')
   LIMIT 1
$$;

-- Fallback para subdominios no registrados: si el slug existe como tenant, se
-- resuelve igual. Necesario en dev y util como red de seguridad.
CREATE OR REPLACE FUNCTION app.resolve_tenant_by_slug(p_slug text)
RETURNS TABLE (
  id            uuid,
  slug          citext,
  name          text,
  theme_version integer,
  plan_code     text,
  features      jsonb,
  limits        jsonb
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, app
AS $$
  SELECT t.id, t.slug, t.name, t.theme_version, p.code, p.features, p.limits
    FROM tenants t
    LEFT JOIN plans p ON p.id = t.plan_id
   WHERE t.slug = p_slug
     AND t.deleted_at IS NULL
     AND t.status IN ('trial','active','past_due')
   LIMIT 1
$$;

-- ---------------------------------------------------------------------------
-- Roles de base de datos
-- ---------------------------------------------------------------------------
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

-- El rol de plataforma necesita los mismos permisos que el de runtime pero
-- con BYPASSRLS: asi puede operar sobre todos los tenants sin abrir contexto
-- a mano en cada consulta.
GRANT app_runtime TO app_platform;

-- Las funciones de routing son la unica excepcion deliberada al aislamiento:
-- se otorgan solo a app_runtime, nunca a PUBLIC.
REVOKE ALL ON FUNCTION app.resolve_tenant_by_host(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.resolve_tenant_by_slug(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_tenant_by_host(text) TO app_runtime;
GRANT EXECUTE ON FUNCTION app.resolve_tenant_by_slug(text) TO app_runtime;
