-- 0009 · RLS y grants de las tablas de la Fase 2
--
-- Las tablas se crean en 0008, DESPUES de 0007 (que aplica RLS a las del
-- catalogo). Por eso su RLS va en su propia migracion en vez de meterse en el
-- bloque de 0007, que correria antes de que las tablas existan.

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['media_uploads','site_settings','vehicle_views'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);

    EXECUTE format($f$
      DROP POLICY IF EXISTS %1$s_read   ON %1$I;
      DROP POLICY IF EXISTS %1$s_write  ON %1$I;
      DROP POLICY IF EXISTS %1$s_update ON %1$I;
      DROP POLICY IF EXISTS %1$s_delete ON %1$I;

      CREATE POLICY %1$s_read   ON %1$I FOR SELECT
        USING (app.rls_tenant_guard(tenant_id));
      CREATE POLICY %1$s_write  ON %1$I FOR INSERT
        WITH CHECK (app.rls_tenant_guard(tenant_id));
      CREATE POLICY %1$s_update ON %1$I FOR UPDATE
        USING (app.rls_tenant_guard(tenant_id))
        WITH CHECK (app.rls_tenant_guard(tenant_id));
      CREATE POLICY %1$s_delete ON %1$I FOR DELETE
        USING (app.rls_tenant_guard(tenant_id));
    $f$, t);
  END LOOP;
END $$;

-- Los grants por tabla de 0007 no alcanzan para las tablas nuevas: el
-- GRANT ... ON ALL TABLES solo cubre lo que existe en ese momento.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  media_uploads, site_settings, vehicle_views
  TO app_runtime;

-- brand_catalog: catalogo global compartido. No tiene tenant_id, asi que no
-- entra en la lista tenant-scoped. Es de solo lectura para todos y lo escribe
-- el platform admin: un dealer no crea marcas globales, las usa.
ALTER TABLE brand_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE brand_catalog FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS brand_catalog_read ON brand_catalog;
DROP POLICY IF EXISTS brand_catalog_write ON brand_catalog;
CREATE POLICY brand_catalog_read ON brand_catalog FOR SELECT USING (true);
CREATE POLICY brand_catalog_write ON brand_catalog FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

GRANT SELECT ON brand_catalog TO app_runtime;