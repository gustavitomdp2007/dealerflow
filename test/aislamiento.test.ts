import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, getPool, withPlatform, withTenant } from '@dealerflow/db';

/**
 * TESTS DE AISLAMIENTO · capa 3 de las 3.
 *
 * Las capas 1 y 2 son `SET LOCAL app.tenant_id` y las policies de RLS. Este
 * archivo verifica que funcionan de verdad, con Postgres real, sin mocks.
 *
 * El caso clave: `SELECT * FROM vehicles` SIN filtro de tenant tiene que
 * devolver 0 filas. Si alguna vez alguien afloja una policy, aca explota.
 */

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const USER_A = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';

async function seedTwoTenants(): Promise<void> {
  await withPlatform(async (tx) => {
    await tx.query(
      `INSERT INTO users (id, email, name, password_hash)
       VALUES ($1, 'a@test.local', 'Usuario A', 'x')
       ON CONFLICT (id) DO NOTHING`,
      [USER_A],
    );

    for (const [id, slug] of [
      [TENANT_A, 'tenant-a'],
      [TENANT_B, 'tenant-b'],
    ] as const) {
      await tx.query(
        `INSERT INTO tenants (id, slug, name) VALUES ($1,$2,$3)
         ON CONFLICT (id) DO NOTHING`,
        [id, slug, `Concesionaria ${slug}`],
      );
    }

    // Un auto y un lead por tenant.
    for (const [tenantId, title] of [
      [TENANT_A, 'Toyota Corolla de A'],
      [TENANT_B, 'VW Gol de B'],
    ] as const) {
      await tx.query(
        `INSERT INTO vehicles (tenant_id, title, slug, brand, model, price, status, published_at)
         VALUES ($1,$2,$3,'marca','modelo',1000000,'published', now())`,
        [tenantId, title, title.toLowerCase().replace(/\s+/g, '-')],
      );
      await tx.query(
        `INSERT INTO leads (tenant_id, contact_name, phone, message)
         VALUES ($1,$2,'5491100000000','hola')`,
        [tenantId, `Lead de ${tenantId === TENANT_A ? 'A' : 'B'}`],
      );
    }
  });
}

beforeAll(seedTwoTenants);
afterAll(async () => {
  await closePool();
});

describe('aislamiento por RLS', () => {
  it('la conexion de runtime no es superusuario ni BYPASSRLS', async () => {
    // Si esta asercion falla, TODAS las policies de RLS son decorativas.
    // El pool ya lo aborta en runtime; acamo queda el registro explicito.
    const res = await getPool().query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
      current_user: string;
    }>('SELECT rolsuper, rolbypassrls, current_user FROM pg_roles WHERE rolname = current_user');

    expect(res.rows[0]?.rolsuper).toBe(false);
    expect(res.rows[0]?.rolbypassrls).toBe(false);
  });

  it('sin contexto de tenant, una lectura sin filtro devuelve 0 filas', async () => {
    const { withSystem } = await import('@dealerflow/db');

    const vehicles = await withSystem((tx) => tx.query('SELECT id FROM vehicles'));
    const leads = await withSystem((tx) => tx.query('SELECT id FROM leads'));

    // Esta es la asercion mas importante del proyecto. Sin ella, cualquier
    // forgot de un WHERE es una fuga de datos entre concesionarias.
    expect(vehicles.rowCount).toBe(0);
    expect(leads.rowCount).toBe(0);
  });

  it('con contexto de tenant A solo ve los datos de A', async () => {
    // Se filtra por el prefijo del propio test: la base es compartida con los
    // demas archivos de la suite y cada uno mete sus propias filas.
    const rows = await withTenant({ tenantId: TENANT_A }, (tx) =>
      tx.query(`SELECT title FROM vehicles WHERE slug LIKE 'toyota-%' OR slug LIKE 'auto-%'`),
    );
    expect(rows.rows.length).toBeGreaterThan(0);
    expect(rows.rows.every((r) => r.title.includes('de A'))).toBe(true);
  });

  it('con contexto de tenant B solo ve los datos de B', async () => {
    const rows = await withTenant({ tenantId: TENANT_B }, (tx) =>
      tx.query(`SELECT title FROM vehicles WHERE slug LIKE 'vw-%' OR slug LIKE 'auto-%'`),
    );
    expect(rows.rows.length).toBeGreaterThan(0);
    expect(rows.rows.every((r) => r.title.includes('de B'))).toBe(true);
  });

  it('un UPDATE de tenant A no toca los datos de tenant B', async () => {
    const updated = await withTenant({ tenantId: TENANT_A }, (tx) =>
      tx.query(
        `UPDATE vehicles SET title = 'Titulo cambiado' WHERE slug = 'toyota-corolla-de-a'`,
      ),
    );
    expect(updated.rowCount).toBe(1);

    const fromB = await withTenant({ tenantId: TENANT_B }, (tx) =>
      tx.query(`SELECT title FROM vehicles WHERE slug = 'vw-gol-de-b'`),
    );
    expect(fromB.rows[0]?.title).toBe('VW Gol de B');
  });

  it('un DELETE de tenant A no borra datos de tenant B', async () => {
    const deletedA = await withTenant({ tenantId: TENANT_A }, (tx) =>
      tx.query(`DELETE FROM vehicles WHERE slug = 'toyota-corolla-de-a'`),
    );
    expect(deletedA.rowCount).toBe(1);

    const stillB = await withTenant({ tenantId: TENANT_B }, (tx) =>
      tx.query(`SELECT id FROM vehicles WHERE slug = 'vw-gol-de-b'`),
    );
    expect(stillB.rowCount).toBe(1);

    // Se deja el de B para los tests siguientes.
    await withTenant({ tenantId: TENANT_A }, (tx) =>
      tx.query(
        `INSERT INTO vehicles (tenant_id, title, slug, brand, model, price, status, published_at)
         VALUES ($1,'Toyota Corolla de A','toyota-corolla-de-a','toyota','corolla',1000000,'published', now())`,
        [TENANT_A],
      ),
    );
  });

  it('INSERTar con tenant_id distinto al del contexto se rechaza', async () => {
    await expect(
      withTenant({ tenantId: TENANT_A }, (tx) =>
        tx.query(
          `INSERT INTO vehicles (tenant_id, title, slug, brand, model)
           VALUES ($1,'Intruso','intruso','x','y')`,
          [TENANT_B],
        ),
      ),
    ).rejects.toThrow();

    const count = await withTenant({ tenantId: TENANT_B }, (tx) =>
      tx.query(`SELECT id FROM vehicles WHERE slug = 'intruso'`),
    );
    expect(count.rowCount).toBe(0);
  });

  it('la FK compuesta impide asociar media de un vehiculo de otro tenant', async () => {
    // Se toma el id del auto de B y se intenta colgar media desde contexto A.
    const foreign = await withTenant({ tenantId: TENANT_B }, (tx) =>
      tx.query(`SELECT id FROM vehicles WHERE slug = 'vw-gol-de-b'`),
    );
    const foreignId = foreign.rows[0]?.id as string;

    await expect(
      withTenant({ tenantId: TENANT_A }, (tx) =>
        tx.query(
          `INSERT INTO vehicle_media (tenant_id, vehicle_id, url, thumb_url)
           VALUES ($1,$2,'https://x/1.webp','https://x/1t.webp')`,
          [TENANT_A, foreignId],
        ),
      ),
    ).rejects.toThrow();
  });

  it('sessions solo deja leer la fila del token presentado', async () => {
    const { withSessionLookup } = await import('@dealerflow/db');

    await withSessionLookup('hash-que-no-es-real', async (tx) => {
      const own = await tx.query('SELECT id FROM sessions WHERE id = $1', [
        'hash-que-no-es-real',
      ]);
      const others = await tx.query('SELECT id FROM sessions');
      expect(own.rowCount).toBe(0);
      // Ni siquiera listar todas las sesiones funciona.
      expect(others.rowCount).toBe(0);
    });
  });
});

describe('transacciones', () => {
  it('withTenant revierte todo si el callback lanza', async () => {
    await expect(
      withTenant({ tenantId: TENANT_A }, async (tx) => {
        await tx.query(
          `INSERT INTO vehicles (tenant_id, title, slug, brand, model)
           VALUES ($1,'Se va a borrar','rollback-test','x','y')`,
          [TENANT_A],
        );
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    const check = await withTenant({ tenantId: TENANT_A }, (tx) =>
      tx.query(`SELECT id FROM vehicles WHERE slug = 'rollback-test'`),
    );
    expect(check.rowCount).toBe(0);
  });

  it('el contexto de tenant no se filtra a la siguiente transaccion', async () => {
    await withTenant({ tenantId: TENANT_A }, (tx) => tx.query('SELECT 1'));

    // Lo que importa es que la FUNCION devuelva NULL, no que el GUC este
    // unset: `SET LOCAL` deja el valor vacio, y NULLIF lo limpia.
    const pool = getPool();
    const res = await pool.query<{ tenant_id: string | null }>(
      'SELECT app.current_tenant_id() AS tenant_id',
    );
    expect(res.rows[0]?.tenant_id ?? null).toBeNull();
  });
});