/**
 * Postgres de desarrollo embebido.
 *
 * Para cuando no hay Docker (o no queres levantarlo). Arranca un Postgres
 * real, aplica las migraciones y deja la base lista para `pnpm db:seed`.
 *
 *   pnpm db:embedded           # arranca y queda escuchando
 *   pnpm db:embedded -- --seed # arranca, migra y ademas corre el seed
 *
 * Para produccion y CI lo normal es docker-compose.
 */
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const PORT = Number(process.env['EMBEDDED_PG_PORT'] ?? 54329);
const DIR = process.env['EMBEDDED_PG_DIR'] ?? resolve(ROOT, '.tmp/pg-dev');
const DB_NAME = 'dealerflow';

const pg = new EmbeddedPostgres({
  databaseDir: DIR,
  user: 'postgres',
  password: 'postgres',
  port: PORT,
  persistent: true,
});

console.log('→ arrancando Postgres embebido...');
// initdb solo puede correr sobre un directorio vacio: si el cluster ya existe
// (corridas previas) se lo saltea.
if (!existsSync(resolve(DIR, 'PG_VERSION'))) {
  await pg.initialise();
}
await pg.start();

const { Client } = await import('pg');
const admin = new Client({ connectionString: `postgres://postgres:postgres@localhost:${PORT}/postgres` });
await admin.connect();
const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [DB_NAME]);
if (exists.rowCount === 0) await admin.query(`CREATE DATABASE ${DB_NAME}`);
await admin.end();

// El runtime tiene que ser un rol NORMAL: un superusuario ignora la RLS y el
// aislamiento entre concesionarias seria decorativo.
const role = new Client({
  connectionString: `postgres://postgres:postgres@localhost:${PORT}/${DB_NAME}`,
});
await role.connect();
await role.query(`
  DO $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dealerflow') THEN
      CREATE ROLE dealerflow LOGIN PASSWORD 'dealerflow'
        NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
    END IF;
  END $$;
`);
await role.end();

process.env['NODE_ENV'] = process.env['NODE_ENV'] ?? 'development';
process.env['DATABASE_URL'] = `postgres://dealerflow:dealerflow@localhost:${PORT}/${DB_NAME}`;
process.env['DATABASE_ADMIN_URL'] = `postgres://postgres:postgres@localhost:${PORT}/postgres`;

const { runMigrations } = await import('@dealerflow/db');
await runMigrations({ adminUrl: process.env['DATABASE_ADMIN_URL'] });

// Los grants van DESPUES de migrar: las migraciones crean los roles y las
// policies, y recien ahi existe el schema `app`.
const grants = new Client({
  connectionString: `postgres://postgres:postgres@localhost:${PORT}/${DB_NAME}`,
});
await grants.connect();
await grants.query(`GRANT CONNECT ON DATABASE ${DB_NAME} TO dealerflow`);
await grants.query('GRANT app_runtime TO dealerflow');
await grants.query(
  `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO dealerflow`,
);
await grants.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO dealerflow`);
await grants.end();

if (process.argv.includes('--seed')) {
  const { seed } = await import('./seed-runner.js');
  await seed();
}

console.log(`
✓ Postgres embebido listo en localhost:${PORT}/${DB_NAME}

  DATABASE_URL=postgres://dealerflow:dealerflow@localhost:${PORT}/${DB_NAME}
  DATABASE_ADMIN_URL=postgres://postgres:postgres@localhost:${PORT}/postgres

Ctrl+C para apagar.
`);

process.on('SIGINT', () => {
  void pg.stop().then(() => process.exit(0));
});
process.on('SIGTERM', () => {
  void pg.stop().then(() => process.exit(0));
});