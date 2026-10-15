-- 0000 · Extensions y helpers de contexto de request
-- Idempotente: se puede correr mas de una vez sin romper.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE SCHEMA IF NOT EXISTS app;

-- `SET LOCAL app.tenant_id = '<uuid>'` dentro de la transaccion del request.
-- current_setting(..., true) devuelve NULL si no se seteo -> las policies
-- niegan acceso. Falla cerrado.
CREATE OR REPLACE FUNCTION app.current_tenant_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app.current_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.user_id', true), '')::uuid
$$;

-- Id (hash) de la sesion que se esta autenticando. Permite que la tabla
-- `sessions` tenga una policy precisa: solo se lee la fila del token que el
-- cliente acaba de presentar. Nada mas.
CREATE OR REPLACE FUNCTION app.current_session_id() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.session_id', true), '')
$$;

CREATE OR REPLACE FUNCTION app.is_platform_admin() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('app.platform_admin', true), 'off') = 'on'
$$;

-- Guard de RLS reutilizable por todas las policies tenant-scoped.
-- El tenant_id se recibe como parametro (y no se referencia suelto) porque el
-- cuerpo de una funcion SQL se parsea en tiempo de creacion, cuando todavia no
-- existe el contexto de la tabla que la invoca.
CREATE OR REPLACE FUNCTION app.rls_tenant_guard(p_tenant_id uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT app.is_platform_admin() OR p_tenant_id = app.current_tenant_id()
$$;

-- Contexto de enrutamiento: lo pone `withSystem()`, que es el unico lugar
-- donde todavia NO se sabe de que tenant se trata. Se usa para resolver
-- host -> tenant a traves de `app.resolve_tenant_by_host()`, que expone solo
-- columnas publicas (ver migracion 0007).
CREATE OR REPLACE FUNCTION app.is_routing() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('app.routing', true), 'off') = 'on'
$$;