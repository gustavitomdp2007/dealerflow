import { cache } from 'react';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import type { ResolvedTenant } from '@dealerflow/core';
import { parseTheme, themeToCssVars, renderThemeStyle } from '@dealerflow/core';
import { withTenant } from '@dealerflow/db';

/**
 * Capa de datos de la web publica.
 *
 * Todo lo que lee la web pasa por acá, y siempre con el tenant resuelto desde
 * el host. No hay un solo `SELECT` en los componentes: si estuviera, la RLS
 * no tendria contexto y devolveria cero filas, que es exactamente el
 * comportamiento que queremos que cualquier error produzca.
 *
 * `cache()` deduplica dentro de un render. Para cache entre requests se usa
 * `unstable_cache` con tag por tenant, de modo que publicar un auto purga solo
 * lo de esa concesionaria.
 */

export interface SiteProfile {
  logoUrl: string | null;
  description: string | null;
  highlights: string[];
  openingHours: Record<string, unknown>;
  socials: Array<{ network: string; url: string; handle?: string }>;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  province: string | null;
}

export interface PublicVehicleRow {
  id: string;
  title: string;
  slug: string;
  brand: string;
  model: string;
  version: string | null;
  year: number | null;
  price: number | null;
  currency: string;
  km: number | null;
  fuel: string | null;
  transmission: string | null;
  body_type: string | null;
  doors: number | null;
  color: string | null;
  location: string | null;
  description: string | null;
  highlights: string[];
  attributes: Record<string, unknown>;
  published_at: Date | null;
  thumb_url: string | null;
  vin: string | null;
}

/** Resuelve el tenant desde el header Host. Cacheado por request. */
export const getTenant = cache(async (): Promise<ResolvedTenant | null> => {
  const { resolveTenantByHost } = await import('@dealerflow/core');
  const headerList = await headers();
  const host = headerList.get('host') ?? '';
  if (!host) return null;
  return resolveTenantByHost(host);
});

export async function requireTenant(): Promise<ResolvedTenant> {
  const tenant = await getTenant();
  if (!tenant) notFound();
  return tenant;
}

export async function getThemeCss(tenant: ResolvedTenant): Promise<string> {
  // El theme vive en la fila del tenant, que se resolvio en `getTenant`.
  const raw = await withTenant({ tenantId: tenant.id }, async (tx) => {
    const res = await tx.query<{ theme: unknown }>('SELECT theme FROM tenants WHERE id = $1', [
      tenant.id,
    ]);
    return res.rows[0]?.theme ?? {};
  });

  const theme = parseTheme(raw);
  return renderThemeStyle(themeToCssVars(theme));
}

/**
 * Negocio + perfil del sitio. Cacheado por request con `cache()`: la home y
 * el footer lo piden varias veces en el mismo render.
 */
export const getSiteProfile = cache(async (tenantId: string): Promise<SiteProfile> => {
  return withTenant({ tenantId }, async (tx) => {
    const res = await tx.query<{
      logo_url: string | null;
      description: string | null;
      highlights: unknown;
      opening_hours: Record<string, unknown>;
      socials: Array<{ network: string; url: string; handle?: string }>;
      phone: string | null;
      whatsapp: string | null;
      email: string | null;
      address: string | null;
      city: string | null;
      province: string | null;
    }>(
      `SELECT p.logo_url, p.description, p.highlights, p.opening_hours, p.socials,
              t.phone, t.whatsapp, t.email, t.address, t.city, t.province
         FROM tenants t
         LEFT JOIN business_profiles p ON p.tenant_id = t.id
        WHERE t.id = $1`,
      [tenantId],
    );

    const row = res.rows[0];
    return {
      logoUrl: row?.logo_url ?? null,
      description: row?.description ?? null,
      highlights: (row?.highlights as string[]) ?? [],
      openingHours: row?.opening_hours ?? {},
      socials: row?.socials ?? [],
      phone: row?.phone ?? null,
      whatsapp: row?.whatsapp ?? null,
      email: row?.email ?? null,
      address: row?.address ?? null,
      city: row?.city ?? null,
      province: row?.province ?? null,
    };
  });
});

export interface CatalogFilters {
  brands: Array<{ value: string; count: number }>;
  fuels: Array<{ value: string; count: number }>;
  transmissions: Array<{ value: string; count: number }>;
  bodyTypes: Array<{ value: string; count: number }>;
  years: Array<{ value: number; count: number }>;
  price: { min: number; max: number };
  total: number;
}

export const EMPTY_FILTERS: CatalogFilters = {
  brands: [],
  fuels: [],
  transmissions: [],
  bodyTypes: [],
  years: [],
  price: { min: 0, max: 0 },
  total: 0,
};

export interface CatalogParams {
  q?: string;
  brand: string[];
  fuel: string[];
  transmission: string[];
  bodyType: string[];
  yearMin?: number;
  yearMax?: number;
  priceMin?: number;
  priceMax?: number;
  sort: 'price_asc' | 'price_desc' | 'year_desc' | 'km_asc' | 'newest';
  page: number;
  perPage: number;
}

/** Lee los filtros desde `searchParams` de Next (ya viene parseado). */
export function parseSearchParams(
  raw: Record<string, string | string[] | undefined>,
): CatalogParams {
  const list = (v: string | string[] | undefined): string[] => {
    if (!v) return [];
    return (Array.isArray(v) ? v : [v]).flatMap((s) => s.split(',')).filter(Boolean).slice(0, 12);
  };
  const num = (v: string | string[] | undefined): number | undefined => {
    const s = Array.isArray(v) ? v[0] : v;
    if (!s) return undefined;
    const n = Number.parseInt(s, 10);
    return Number.isFinite(n) ? n : undefined;
  };

  const sortRaw = Array.isArray(raw['sort']) ? raw['sort'][0] : raw['sort'];
  const validSorts = ['price_asc', 'price_desc', 'year_desc', 'km_asc', 'newest'] as const;

  return {
    q: (Array.isArray(raw['q']) ? raw['q'][0] : raw['q'])?.slice(0, 120),
    brand: list(raw['brand']),
    fuel: list(raw['fuel']),
    transmission: list(raw['transmission']),
    bodyType: list(raw['bodyType']),
    yearMin: num(raw['yearMin']),
    yearMax: num(raw['yearMax']),
    priceMin: num(raw['priceMin']),
    priceMax: num(raw['priceMax']),
    sort: validSorts.includes(sortRaw as (typeof validSorts)[number])
      ? (sortRaw as (typeof validSorts)[number])
      : 'newest',
    page: Math.max(1, num(raw['page']) ?? 1),
    perPage: Math.min(60, Math.max(6, num(raw['perPage']) ?? 12)),
  };
}

const SORTS: Record<CatalogParams['sort'], string> = {
  price_asc: 'v.price ASC NULLS LAST, v.id',
  price_desc: 'v.price DESC NULLS LAST, v.id',
  year_desc: 'v.year DESC NULLS LAST, v.id',
  km_asc: 'v.km ASC NULLS LAST, v.id',
  newest: 'v.published_at DESC NULLS LAST, v.id',
};

export async function listCatalog(
  tenantId: string,
  params: CatalogParams,
): Promise<{ vehicles: PublicVehicleRow[]; total: number }> {
  return withTenant({ tenantId }, async (tx) => {
    const args: unknown[] = [];
    const where: string[] = ["v.status = 'published'", 'v.deleted_at IS NULL'];
    const push = (value: unknown): number => {
      args.push(value);
      return args.length;
    };

    if (params.q) {
      const idx = push(`%${params.q}%`);
      where.push(`(v.title ILIKE $${idx} OR v.model ILIKE $${idx} OR v.brand ILIKE $${idx})`);
    }
    if (params.brand.length) where.push(`v.brand = ANY($${push(params.brand)})`);
    if (params.fuel.length) where.push(`v.fuel = ANY($${push(params.fuel)})`);
    if (params.transmission.length) where.push(`v.transmission = ANY($${push(params.transmission)})`);
    if (params.bodyType.length) where.push(`v.body_type = ANY($${push(params.bodyType)})`);
    if (params.yearMin) where.push(`v.year >= $${push(params.yearMin)}`);
    if (params.yearMax) where.push(`v.year <= $${push(params.yearMax)}`);
    if (params.priceMin) where.push(`v.price >= $${push(params.priceMin)}`);
    if (params.priceMax) where.push(`v.price <= $${push(params.priceMax)}`);

    const whereSql = where.join(' AND ');
    const offset = (params.page - 1) * params.perPage;
    const limitIdx = push(params.perPage);
    const offsetIdx = push(offset);

    const rows = await tx.query<Omit<PublicVehicleRow, 'highlights' | 'attributes'>>(
      `SELECT v.id, v.title, v.slug, v.brand, v.model, v.version, v.year, v.price,
              v.currency, v.km, v.fuel, v.transmission, v.body_type, v.doors,
              v.color, v.location, v.published_at,
              (SELECT m.thumb_url FROM vehicle_media m WHERE m.vehicle_id = v.id
                ORDER BY m.sort_order LIMIT 1) AS thumb_url
         FROM vehicles v
        WHERE ${whereSql}
        ORDER BY ${SORTS[params.sort]}
        LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      args,
    );

    const countRes = await tx.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM vehicles v WHERE ${whereSql}`,
      args.slice(0, args.length - 2),
    );

    return {
      vehicles: rows.rows.map((r) => ({
        ...r,
        price: r.price === null ? null : Number(r.price),
        highlights: [],
        attributes: {},
      })),
      total: Number(countRes.rows[0]?.total ?? 0),
    };
  });
}

export const getFacets = cache(async (tenantId: string): Promise<CatalogFilters> => {
  return withTenant({ tenantId }, async (tx) => {
    const [brands, fuels, transmissions, bodyTypes, years, price, total] = await Promise.all([
      tx.query<{ value: string; count: string }>(
        `SELECT brand AS value, count(*)::text AS count FROM vehicles
          WHERE status='published' AND deleted_at IS NULL GROUP BY brand ORDER BY 2 DESC LIMIT 60`,
      ),
      tx.query<{ value: string; count: string }>(
        `SELECT fuel AS value, count(*)::text AS count FROM vehicles
          WHERE status='published' AND deleted_at IS NULL AND fuel IS NOT NULL GROUP BY fuel`,
      ),
      tx.query<{ value: string; count: string }>(
        `SELECT transmission AS value, count(*)::text AS count FROM vehicles
          WHERE status='published' AND deleted_at IS NULL AND transmission IS NOT NULL GROUP BY transmission`,
      ),
      tx.query<{ value: string; count: string }>(
        `SELECT body_type AS value, count(*)::text AS count FROM vehicles
          WHERE status='published' AND deleted_at IS NULL AND body_type IS NOT NULL GROUP BY body_type`,
      ),
      tx.query<{ value: number; count: string }>(
        `SELECT year AS value, count(*)::text AS count FROM vehicles
          WHERE status='published' AND deleted_at IS NULL AND year IS NOT NULL
          GROUP BY year ORDER BY year DESC LIMIT 25`,
      ),
      tx.query<{ min: string | null; max: string | null }>(
        `SELECT min(price)::text AS min, max(price)::text AS max FROM vehicles
          WHERE status='published' AND deleted_at IS NULL`,
      ),
      tx.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM vehicles
          WHERE status='published' AND deleted_at IS NULL`,
      ),
    ]);

    const map = <T extends string | number>(rows: Array<{ value: T; count: string }>) =>
      rows.map((r) => ({ value: r.value, count: Number(r.count) }));

    return {
      brands: map(brands.rows),
      fuels: map(fuels.rows),
      transmissions: map(transmissions.rows),
      bodyTypes: map(bodyTypes.rows),
      years: map(years.rows),
      price: { min: Number(price.rows[0]?.min ?? 0), max: Number(price.rows[0]?.max ?? 0) },
      total: Number(total.rows[0]?.total ?? 0),
    };
  });
});

export interface VehicleDetail {
  vehicle: PublicVehicleRow;
  media: Array<{
    id: string;
    url: string;
    thumb_url: string;
    blur_data_url: string | null;
    width: number | null;
    height: number | null;
    alt: string | null;
  }>;
  similar: Array<{ slug: string; title: string; price: string | null; thumb_url: string | null }>;
}

export async function getVehicle(tenantId: string, slug: string): Promise<VehicleDetail | null> {
  return withTenant({ tenantId }, async (tx) => {
    const res = await tx.query<PublicVehicleRow>(
      `SELECT v.id, v.title, v.slug, v.brand, v.model, v.version, v.year, v.price,
              v.currency, v.km, v.fuel, v.transmission, v.body_type, v.doors,
              v.color, v.location, v.description, v.highlights, v.attributes, v.vin,
              v.published_at,
              (SELECT m.thumb_url FROM vehicle_media m WHERE m.vehicle_id = v.id
                ORDER BY m.sort_order LIMIT 1) AS thumb_url
         FROM vehicles v
        WHERE v.slug = $1 AND v.status = 'published' AND v.deleted_at IS NULL`,
      [slug],
    );
    const vehicle = res.rows[0];
    if (!vehicle) return null;

    const media = await tx.query<VehicleDetail['media'][number]>(
      `SELECT id, url, thumb_url, blur_data_url, width, height, alt
         FROM vehicle_media WHERE vehicle_id = $1 ORDER BY sort_order, created_at`,
      [vehicle.id],
    );

    const similar = await tx.query<VehicleDetail['similar'][number]>(
      `SELECT v.slug, v.title, v.price,
              (SELECT m.thumb_url FROM vehicle_media m WHERE m.vehicle_id = v.id
                ORDER BY m.sort_order LIMIT 1) AS thumb_url
         FROM vehicles v
        WHERE v.status='published' AND v.deleted_at IS NULL
          AND v.brand = $1 AND v.id <> $2
        ORDER BY v.published_at DESC LIMIT 3`,
      [vehicle.brand, vehicle.id],
    );

    return {
      vehicle: {
        ...vehicle,
        price: vehicle.price === null ? null : Number(vehicle.price),
        highlights: (vehicle.highlights as string[]) ?? [],
        attributes: (vehicle.attributes as Record<string, unknown>) ?? {},
      },
      media: media.rows,
      similar: similar.rows,
    };
  });
}

export async function getFeatured(tenantId: string, limit = 6): Promise<PublicVehicleRow[]> {
  const { vehicles } = await listCatalog(tenantId, {
    brand: [],
    fuel: [],
    transmission: [],
    bodyType: [],
    sort: 'newest',
    page: 1,
    perPage: limit,
  });
  return vehicles;
}

export async function getSitemapVehicles(
  tenantId: string,
  limit = 5000,
): Promise<Array<{ slug: string; updated_at: Date }>> {
  return withTenant({ tenantId }, (tx) =>
    tx
      .query<{ slug: string; updated_at: Date }>(
        `SELECT slug, updated_at FROM vehicles
          WHERE status = 'published' AND deleted_at IS NULL
          ORDER BY updated_at DESC LIMIT $1`,
        [limit],
      )
      .then((r) => r.rows),
  );
}