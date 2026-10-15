import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getEnv } from '@dealerflow/config';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';

const here = dirname(fileURLToPath(import.meta.url));

let pool: Pool | undefined;
let roleChecked = false;

/**
 * Pool de runtime. Se conecta con un rol SIN BYPASSRLS y SIN privilegios de
 * superusuario: si el codigo olvida filtrar por tenant, la RLS lo frena.
 */
export function getPool(): Pool {
  if (!pool) {
    const env = getEnv();
    pool = new Pool({
      connectionString: env.DATABASE_URL,
      max: env.DATABASE_POOL_MAX,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      application_name: 'dealerflow-runtime',
    });
    // Un error en una conexion ociosa no debe tumbar el proceso.
    pool.on('error', (err) => {
      console.error('[db] error en conexion ociosa:', err.message);
    });
  }
  return pool;
}

/**
 * Verifica UNA vez que la conexion de runtime no puede saltarse la RLS.
 *
 * Un superusuario o un rol con BYPASSRLS ignora las policies aunque esten
 * escritas correctamente: todo el aislamiento se vuelve decorativo. Es el
 * fallo mas grave posible del multi-tenancy y el mas silencioso, asi que se
 * hace explícito en el arranque en vez de confiar en la configuración.
 */
async function assertRuntimeRoleIsSafe(): Promise<void> {
  const result = await pool!.query<{
    rolsuper: boolean;
    rolbypassrls: boolean;
    current_user: string;
  }>(
    'SELECT rolsuper, rolbypassrls, current_user FROM pg_roles WHERE rolname = current_user',
  );
  const row = result.rows[0];

  if (!row) throw new Error('[db] No se pudo determinar el rol de conexion');
  if (row.rolsuper || row.rolbypassrls) {
    throw new Error(
      `[db] FATAL: la conexion de runtime corre como '${row.current_user}', que es ` +
        `superusuario${row.rolbypassrls ? ' y/o BYPASSRLS' : ''}. Eso ignora TODAS las ` +
        'policies de RLS y anula el aislamiento entre concesionarias.\n' +
        '  - En dev: creá un rol normal y usalo en DATABASE_URL (ver migracion 0007).\n' +
        '  - La migracion necesita el rol dueno: va en DATABASE_ADMIN_URL.',
    );
  }
  roleChecked = true;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = undefined;
  }
}

export type Tx = Omit<PoolClient, 'release'>;

export interface TenantContext {
  tenantId: string;
  userId?: string | undefined;
  isPlatformAdmin?: boolean;
  /**
   * Hash de la sesion que se esta autenticando. Necesario porque la policy de
   * `sessions` solo deja leer la fila cuyo id coincide con el token presentado.
   * Sin propagarlo, resolver la sesion dentro del contexto del tenant fallaria
   * en el segundo paso.
   */
  sessionId?: string | undefined;
}

/**
 * Ejecuta `fn` dentro de una transaccion con el contexto de tenant seteado.
 *
 * Esto es la CAPA 1 de las 3 del aislamiento. No sustituye a la RLS: la
 * setea para que la RLS (capa 2) pueda aplicar sus policies.
 *
 * Importante: el contexto va con `SET LOCAL`, que dura lo que dura la
 * transaccion. Por eso TODA lectura/escritura tenant-scoped tiene que pasar
 * por acá. Si alguien usa `getPool().query()` directo sobre una tabla
 * tenant-scoped fuera de una transaccion, `current_setting` devuelve NULL y las
 * policies niegan: falla cerrado, no filtra.
 */
export async function withTenant<T>(
  ctx: TenantContext,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  if (!isUuid(ctx.tenantId)) {
    throw new Error('withTenant: tenantId invalido');
  }

  const client = await getPool().connect();
  try {
    if (!roleChecked) await assertRuntimeRoleIsSafe();

    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.tenantId]);
    if (ctx.sessionId) {
      await client.query("SELECT set_config('app.session_id', $1, true)", [ctx.sessionId]);
    }
    if (ctx.userId) {
      await client.query("SELECT set_config('app.user_id', $1, true)", [ctx.userId]);
    }
    await client.query("SELECT set_config('app.platform_admin', $1, true)", [
      ctx.isPlatformAdmin ? 'on' : 'off',
    ]);

    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Para operaciones de plataforma (migraciones, seed, super-admin, jobs
 * internos). Usa el mismo contexto pero con platform_admin = on.
 *
 * NO usar desde handlers de la API publica: ahi el tenant SIEMPRE sale del
 * host o de la sesion.
 */
export async function withPlatform<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    if (!roleChecked) await assertRuntimeRoleIsSafe();

    await client.query('BEGIN');
    await client.query("SELECT set_config('app.platform_admin', 'on', true)");
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Autenticacion: leer la fila de `sessions` antes de saber el tenant.
 *
 * La policy de `sessions` solo permite SELECT cuando `app.session_id` coincide
 * con el id de la fila. Es decir: se puede autenticar con el token que se
 * tiene, pero no enumerar sesiones ajenas.
 */
export async function withSessionLookup<T>(
  sessionId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const client = await getPool().connect();
  try {
    if (!roleChecked) await assertRuntimeRoleIsSafe();

    await client.query('BEGIN');
    await client.query("SELECT set_config('app.session_id', $1, true)", [sessionId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Contexto de ENRUTAMIENTO: sin tenant, sin sesion. Solo puede leer la tabla
 * de dominios (que es lo que resuelve el host -> tenant) y las tablas sin RLS.
 *
 * Es el unico lugar donde se admite leer `domains` sin saber el tenant: sin
 * esto, el enrutamiento por subdominio no tendria arranque.
 */
export async function withSystem<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    if (!roleChecked) await assertRuntimeRoleIsSafe();

    await client.query('BEGIN');
    await client.query("SELECT set_config('app.routing', 'on', true)");
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Tipos concretos para tablas con RLS deshabilitado. */
export async function incrementRateCounter(
  bucket: string,
  windowStart: Date,
): Promise<number> {
  return withSystem(async (tx) => {
    const res = await tx.query<{ count: number }>(
      `INSERT INTO rate_limit_counters (bucket, window_start, count)
       VALUES ($1, $2, 1)
       ON CONFLICT (bucket, window_start)
       DO UPDATE SET count = rate_limit_counters.count + 1
       RETURNING count`,
      [bucket, windowStart],
    );
    const row = res.rows[0];
    return row ? row.count : 1;
  });
}

export async function healthCheck(): Promise<boolean> {
  try {
    const res = await getPool().query<{ ok: number }>('SELECT 1 AS ok');
    const row = res.rows[0];
    return row?.ok === 1;
  } catch {
    return false;
  }
}

// --- Migraciones ------------------------------------------------------------

/**
 * Runner propio de migraciones en vez de drizzle-kit. Motivo: el SQL es la
 * fuente de verdad (ver README), y asi no dependemos del formato de migraciones
 * de ninguna herramienta ni del estado del schema declarado en TS.
 */
export async function runMigrations(options?: { adminUrl?: string }): Promise<void> {
  const env = getEnv();
  const adminUrl = options?.adminUrl ?? env.DATABASE_ADMIN_URL;
  if (!adminUrl) {
    throw new Error(
      'DATABASE_ADMIN_URL requerido para migrar (las migraciones crean roles y políticas).',
    );
  }

  // IMPORTANTE: se conecta al ROL dueño, pero sobre la BASE de la app.
  // Si se conectara a la base `postgres` del admin, el schema se crearia ahi
  // y la aplicacion no encontraria las tablas.
  const targetDb = databaseNameFromUrl(env.DATABASE_URL);
  const url = withDatabase(adminUrl, targetDb);

  const migrationsDir = join(here, '..', 'migrations');
  const manifest = JSON.parse(readFileSync(join(migrationsDir, 'manifest.json'), 'utf8')) as string[];

  const { Pool: AdminPool } = await import('pg');
  const admin = new AdminPool({ connectionString: url, max: 1 });
  const client = await admin.connect();

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS _migrations (
        name        text PRIMARY KEY,
        applied_at  timestamptz NOT NULL DEFAULT now()
      )
    `);

    const applied = await client.query<{ name: string }>('SELECT name FROM _migrations');
    const done = new Set(applied.rows.map((r) => r.name));

    for (const name of manifest) {
      if (done.has(name)) continue;
      const sql = readFileSync(join(migrationsDir, `${name}.sql`), 'utf8');
      process.stdout.write(`  → ${name}\n`);
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO _migrations (name) VALUES ($1)', [name]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Migracion ${name} fallo:\n${message}`);
      }
    }
  } finally {
    client.release();
    await admin.end();
  }
}

function databaseNameFromUrl(url: string): string {
  const path = url.split('?')[0]?.split('/').pop();
  if (!path) throw new Error(`No se pudo deducir la base de DATABASE_URL`);
  return decodeURIComponent(path);
}

function withDatabase(url: string, database: string): string {
  const [head, query] = url.split('?');
  const withoutDb = (head ?? '').replace(/\/[^/]*$/, '');
  return `${withoutDb}/${database}${query ? `?${query}` : ''}`;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export type { QueryResultRow };