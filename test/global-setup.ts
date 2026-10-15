import EmbeddedPostgres from 'embedded-postgres';
import { rm } from 'node:fs/promises';
import { Client } from 'pg';
import { runMigrations } from '@dealerflow/db';

/**
 * Postgres embebido para la suite de tests.
 *
 * Por que no Docker: la suite tiene que correr en cualquier maquina con Node,
 * incluido un CI ajeno y una laptop sin Docker Desktop. Para verificar RLS
 * alcanza con un Postgres real portable, no con contenedores.
 *
 * En desarrollo se usa el Postgres de docker-compose (o el del VPS). Si ya hay
 * un `TEST_DATABASE_ADMIN_URL`, se usa ese y no se levanta nada.
 */
let embedded: EmbeddedPostgres | undefined;

export async function setup(): Promise<void> {
  const external = process.env['TEST_DATABASE_ADMIN_URL'];

  if (external) {
    await prepareExternal(external);
    return;
  }

  // initdb se niega a correr sobre un directorio no vacio, y una corrida
  // anterior que haya fallado puede dejarlo sucio.
  await rm('./.tmp/pg-test', { recursive: true, force: true });

  embedded = new EmbeddedPostgres({
    databaseDir: './.tmp/pg-test',
    user: 'postgres',
    password: 'postgres',
    port: 54329,
    persistent: false,
  });

  await embedded.initialise();
  await embedded.start();

  const adminUrl = 'postgres://postgres:postgres@localhost:54329/postgres';
  process.env['TEST_DATABASE_ADMIN_URL'] = adminUrl;
  process.env['DATABASE_ADMIN_URL'] = adminUrl;

  await prepareExternal(adminUrl);
}

async function prepareExternal(adminUrl: string): Promise<void> {
  const testDb = 'dealerflow_test';

  if (!/^postgres(ql)?:\/\//.test(adminUrl)) {
    throw new Error('TEST_DATABASE_ADMIN_URL invalido');
  }

  const client = new Client({ connectionString: adminUrl });
  await client.connect();

  // DROP DATABASE no puede correr dentro de una transaccion, por eso esta
  // parte usa una conexion suelta y no el pool transaccional.
  await client.query(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE datname = $1 AND pid <> pg_backend_pid()`,
    [testDb],
  );
  await client.query(`DROP DATABASE IF EXISTS ${testDb}`);
  await client.query(`CREATE DATABASE ${testDb}`);
  await client.end();

  process.env['NODE_ENV'] = 'test';
  process.env['LOG_LEVEL'] = process.env['LOG_LEVEL'] ?? 'error';

  // Secretos deterministas SOLO para test.
  process.env['SESSION_SECRET'] ??= Buffer.alloc(32, 's').toString('base64');
  process.env['TOKEN_ENCRYPTION_KEY'] ??= Buffer.alloc(32, 'k').toString('base64');

  // Durante las migraciones, DATABASE_URL todavia apunta al rol dueno: las
  // migraciones necesitan ser superusuario para crear roles y policies.
  process.env['DATABASE_URL'] = adminUrl.replace(/\/[^/]+$/, `/${testDb}`);

  await runMigrations({ adminUrl });

  // --- El runtime NO puede conectar como superusuario ---------------------
  // Un superusuario ignora la RLS aunque las policies esten bien escritas.
  // Por eso el pool de la app usa un rol normal (app_runtime), y aca se crea
  // un login equivalente para los tests.
  const { Client: Admin } = await import('pg');
  // Conecta a la base de TEST (no a `postgres`), que es donde quedaron el
  // schema y las tablas.
  const admin = new Admin({ connectionString: adminUrl.replace(/\/[^/]+$/, `/${testDb}`) });
  await admin.connect();
  await admin.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dealerflow_runtime') THEN
        CREATE ROLE dealerflow_runtime LOGIN PASSWORD 'dealerflow_runtime' NOSUPERUSER NOBYPASSRLS;
      END IF;
    END $$;
  `);
  await admin.query(`GRANT CONNECT ON DATABASE ${testDb} TO dealerflow_runtime`);
  await admin.query(`GRANT USAGE ON SCHEMA public, app TO dealerflow_runtime`);
  await admin.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO dealerflow_runtime`);
  await admin.end();

  const runtimeUrl = adminUrl.replace(
    /^postgres(ql)?:\/\/[^@]+@/,
    'postgres://dealerflow_runtime:dealerflow_runtime@',
  );
  process.env['DATABASE_URL'] = runtimeUrl.replace(/\/[^/]+$/, `/${testDb}`);
}

export async function teardown(): Promise<void> {
  if (embedded) {
    await embedded.stop();
    embedded = undefined;
  }
}