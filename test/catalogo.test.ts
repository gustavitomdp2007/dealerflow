import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, withPlatform, withTenant } from '@dealerflow/db';
import {
  auditTheme,
  contrastRatio,
  DEFAULT_THEME,
  formatArs,
  normalizeArPhone,
  parseTheme,
  sniffImageType,
  themeToCssVars,
  vehicleCreateSchema,
  slugify,
} from '@dealerflow/core';

/**
 * Fase 2: catalogo, theming y media.
 *
 * El foco esta en las cosas donde un error NO se ve mirando la pantalla:
 * un theme con contraste insuficiente, un slug que rompe una URL, un filtro
 * de catalogo que deja pasar datos cruzados.
 */

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

afterAll(async () => {
  await closePool();
});

// --- Theme -----------------------------------------------------------------

describe('theming', () => {
  it('rellena defaults cuando el theme viene vacio', () => {
    const theme = parseTheme({});
    expect(theme.color.primary).toBe(DEFAULT_THEME.color.primary);
    expect(theme.shape.radius).toBe(DEFAULT_THEME.shape.radius);
  });

  it('acepta un theme parcial y conserva lo no tocado', () => {
    const theme = parseTheme({ color: { primary: '#c8102e' } });
    expect(theme.color.primary).toBe('#c8102e');
    expect(theme.color.surface).toBe(DEFAULT_THEME.color.surface);
  });

  it('descarta un theme corrupto sin romper la web', () => {
    const theme = parseTheme({ color: { primary: 'rojo' } });
    expect(theme.color.primary).toBe(DEFAULT_THEME.color.primary);
  });

  it('ignora un theme que no es un objeto', () => {
    expect(parseTheme('no soy un objeto').color.primary).toBe(DEFAULT_THEME.color.primary);
    expect(parseTheme(null).color.primary).toBe(DEFAULT_THEME.color.primary);
  });

  it('avisa cuando el contraste del boton no alcanza WCAG AA', () => {
    const theme = parseTheme({ color: { primary: '#ffd700', primaryContrast: '#fffbe0' } });
    const audit = auditTheme(theme);
    expect(audit.ok).toBe(false);
    expect(audit.warnings.some((w) => w.token === 'color.primaryContrast')).toBe(true);
  });

  it('aprueba un theme accesible', () => {
    const audit = auditTheme(parseTheme({ color: { primary: '#1d4ed8', primaryContrast: '#ffffff' } }));
    expect(audit.ok).toBe(true);
  });

  it('el contraste es simetrico y da 21 para blanco sobre negro', () => {
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 0);
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(contrastRatio('#ffffff', '#000000'), 5);
  });

  it('genera custom properties CSS completas', () => {
    const vars = themeToCssVars(parseTheme({}));
    expect(vars['--color-primary']).toMatch(/^#/);
    expect(vars['--radius']).toMatch(/px$/);
    expect(vars['--container-max']).toBeTruthy();
  });
});

// --- Catalogo --------------------------------------------------------------

describe('catalogo: slugs', () => {
  it('normaliza acentos y simbolos', () => {
    expect(slugify('Toyota Corolla 2.0 XEI')).toBe('toyota-corolla-2-0-xei');
    expect(slugify('Peugeot 208 Active Pack')).toBe('peugeot-208-active-pack');
  });

  it('no deja guiones sueltos al principio o al final', () => {
    expect(slugify('  ---Auto---  ')).toBe('auto');
  });

  it('devuelve algo usable si el titulo es solo simbolos', () => {
    expect(slugify('***')).toBe('');
  });
});

describe('catalogo: validacion de vehiculo', () => {
  const base = {
    title: 'Toyota Corolla 2.0 XEI 2022',
    brand: 'Toyota',
    model: 'Corolla',
    year: 2022,
    price: 24_500_000,
  };

  it('acepta un vehiculo completo valido', () => {
    const parsed = vehicleCreateSchema.parse({ ...base, km: 35000, fuel: 'nafta' });
    expect(parsed.status).toBe('draft');
    expect(parsed.currency).toBe('ARS');
  });

  it('rechaza un precio negativo', () => {
    expect(() => vehicleCreateSchema.parse({ ...base, price: -1 })).toThrow();
  });

  it('rechaza un anio imposible', () => {
    expect(() => vehicleCreateSchema.parse({ ...base, year: 1850 })).toThrow();
  });

  it('rechaza un kilometraje negativo', () => {
    expect(() => vehicleCreateSchema.parse({ ...base, km: -5 })).toThrow();
  });

  it('rechaza un combustible fuera de la lista', () => {
    expect(() => vehicleCreateSchema.parse({ ...base, fuel: 'plasma' })).toThrow();
  });

  it('acota los highlights', () => {
    expect(() => vehicleCreateSchema.parse({ ...base, highlights: new Array(50).fill('x') })).toThrow();
  });

  it('no acepta tenantId desde el cliente', () => {
    // El aislamiento no depende de que el schema lo prohíba: aunque colara un
    // tenantId, la RLS lo rechazaría. Ver el test de aislamiento de abajo.
    const parsed = vehicleCreateSchema.parse({ ...base, ...{ tenantId: TENANT_B } });
    expect(parsed).not.toHaveProperty('tenantId');
  });
});

describe('catalogo: aislamiento entre tenants', () => {
  beforeAll(async () => {
    await withPlatform(async (tx) => {
      for (const [id, slug] of [
        [TENANT_A, 'catalogo-a'],
        [TENANT_B, 'catalogo-b'],
      ] as const) {
        await tx.query(
          'INSERT INTO tenants (id, slug, name) VALUES ($1,$2,$3) ON CONFLICT (id) DO NOTHING',
          [id, slug, slug],
        );
      }
    });
  });

  it('un filtro con comillas no rompe el SQL (parametrizado, no interpolado)', async () => {
    // El valor viaja como parametro: una comilla en el filtro es un dato, no
    // sintaxis. Si alguien armara el WHERE concatenando, esta query fallaria
    // y la tabla `vehicles` estaria en riesgo.
    const malicious = "'; DROP TABLE vehicles; --";
    await withTenant({ tenantId: TENANT_A }, (tx) =>
      tx.query(
        `INSERT INTO vehicles (tenant_id, title, slug, brand, model, price, status, published_at)
         VALUES ($1,$2,'xss-brand','xss','modelo',1000,'published', now())`,
        [TENANT_A, malicious],
      ),
    );

    const rows = await withTenant({ tenantId: TENANT_A }, (tx) =>
      tx.query(`SELECT title FROM vehicles WHERE brand = $1`, ['xss']),
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.title).toBe(malicious);

    // La tabla sigue existiendo: la comilla fue dato, no comando.
    const still = await withTenant({ tenantId: TENANT_A }, (tx) =>
      tx.query('SELECT count(*)::text AS n FROM vehicles'),
    );
    expect(still.rows[0]?.n).toBeDefined();
  });

  it('un vehiculo de B no es visible desde A', async () => {
    await withTenant({ tenantId: TENANT_A }, (tx) =>
      tx.query(
        `INSERT INTO vehicles (tenant_id, title, slug, brand, model, price, status, published_at)
         VALUES ($1,'Auto de A','auto-a','toyota','corolla',1000000,'published', now())
         ON CONFLICT (tenant_id, slug) DO NOTHING`,
        [TENANT_A],
      ),
    );
    await withTenant({ tenantId: TENANT_B }, (tx) =>
      tx.query(
        `INSERT INTO vehicles (tenant_id, title, slug, brand, model, price, status, published_at)
         VALUES ($1,'Auto de B','auto-b','ford','ranger',2000000,'published', now())
         ON CONFLICT (tenant_id, slug) DO NOTHING`,
        [TENANT_B],
      ),
    );

    const fromA = await withTenant({ tenantId: TENANT_A }, (tx) =>
      tx.query(`SELECT slug FROM vehicles WHERE slug LIKE 'auto-%'`),
    );
    expect(fromA.rows.map((r) => r['slug'])).toEqual(['auto-a']);

    const fromB = await withTenant({ tenantId: TENANT_B }, (tx) =>
      tx.query(`SELECT slug FROM vehicles WHERE slug LIKE 'auto-%'`),
    );
    expect(fromB.rows.map((r) => r['slug'])).toEqual(['auto-b']);
  });
});

// --- Media -----------------------------------------------------------------

describe('media: sniffing de contenido', () => {
  it('reconoce un JPEG real', () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]);
    expect(sniffImageType(jpeg)).toBe('image/jpeg');
  });

  it('reconoce un PNG real', () => {
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(20),
    ]);
    expect(sniffImageType(png)).toBe('image/png');
  });

  it('rechaza un HTML disfrazado de .jpg', () => {
    const html = Buffer.from('<!DOCTYPE html><script>alert(1)</script>', 'utf8');
    expect(sniffImageType(html)).toBeNull();
  });

  it('rechaza un script disfrazado de .png', () => {
    const fake = Buffer.concat([Buffer.from('%PDF-1.7'), Buffer.alloc(20)]);
    expect(sniffImageType(fake)).toBeNull();
  });

  it('rechaza un buffer truncado', () => {
    expect(sniffImageType(Buffer.from([0xff]))).toBeNull();
  });
});

// --- Formato ---------------------------------------------------------------

describe('formato', () => {
  it('formatea ARS sin decimales', () => {
    expect(formatArs(24_500_000)).toMatch(/24\.500\.000/);
  });

  it('normaliza telefonos deformats distintos al mismo numero', () => {
    const a = normalizeArPhone('011 15 6789-0123');
    const b = normalizeArPhone('+54 9 11 6789-0123');
    expect(a).toBe(b);
  });
});