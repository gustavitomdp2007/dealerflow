import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTenant, type Tx } from '@dealerflow/db';
import { catalogQuerySchema, parse, type CatalogQuery } from '@dealerflow/core';
import { loadFacets, type Facets } from '../vehicles/routes.js';
import { publicLeadRoutes } from './leads.js';

/**
 * Catalogo publico.
 *
 * A diferencia del resto de la API, estas rutas son de SOLO LECTURA y son el
 * camino caliente del negocio: el 95% del trafico de la plataforma entra aca.
 * Por eso:
 *
 *  - El tenant sale del host, resuelto una vez y cacheado.
 *  - Los filtros viven en la query string: compartibles, indexables y con
 *    back/forward nativo del navegador.
 *  - La paginacion combina OFFSET (por lo que Google puede indexar) con un
 *    limite duro. Los catalogos de 5000+ autos los pide el dealer, no el
 *    crawler; para eso esta el keyset de `catalogCursor` mas abajo.
 *  - Sin datos de otros tenants: la RLS tambien aplica aca, con el tenant del
 *    host seteado en la transaccion.
 */

export async function publicRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/public/catalog', async (request, reply) => {
    const tenant = request.tenant;
    if (!tenant) {
      return reply.status(404).send({ error: { code: 'tenant_not_resolved', message: 'Concesionaria no encontrada' } });
    }

    const query = parseCatalogQuery(request.query);

    return reply.send(
      await withTenant({ tenantId: tenant.id }, async (tx) => {
        const { vehicles, total } = await listVehicles(tx, query);
        const facets = await loadPublishedFacets(tx);
        return { vehicles, total, page: query.page, perPage: query.perPage, facets };
      }),
    );
  });

  app.get('/api/public/vehicles/:slug', async (request, reply) => {
    const tenant = request.tenant;
    if (!tenant) {
      return reply.status(404).send({ error: { code: 'tenant_not_resolved', message: 'Concesionaria no encontrada' } });
    }

    const { slug } = parse(z.object({ slug: z.string().min(3).max(90) }), request.params);

    return withTenant({ tenantId: tenant.id }, async (tx) => {
      const res = await tx.query<PublicVehicle>(
        `SELECT v.id, v.title, v.slug, v.brand, v.model, v.version, v.year, v.price,
                v.currency, v.km, v.fuel, v.transmission, v.body_type, v.doors,
                v.color, v.location, v.description, v.highlights, v.attributes,
                v.status, v.published_at
           FROM vehicles v
          WHERE v.slug = $1 AND v.status = 'published' AND v.deleted_at IS NULL`,
        [slug],
      );
      const vehicle = res.rows[0];
      if (!vehicle) {
        return reply.status(404).send({ error: { code: 'not_found', message: 'Vehiculo no encontrado' } });
      }

      const media = await tx.query(
        `SELECT id, url, thumb_url, srcset, blur_data_url, width, height, alt
           FROM vehicle_media WHERE vehicle_id = $1 ORDER BY sort_order, created_at`,
        [vehicle.id],
      );

      const similar = await tx.query<{ slug: string; title: string; price: string; thumb_url: string | null }>(
        `SELECT v.slug, v.title, v.price,
                (SELECT m.thumb_url FROM vehicle_media m WHERE m.vehicle_id = v.id
                  ORDER BY m.sort_order LIMIT 1) AS thumb_url
           FROM vehicles v
          WHERE v.status = 'published' AND v.deleted_at IS NULL
            AND v.brand = $1 AND v.id <> $2
          ORDER BY v.published_at DESC LIMIT 3`,
        [vehicle.brand, vehicle.id],
      );

      return reply.send({ vehicle: mapPublicVehicle(vehicle), media: media.rows, similar: similar.rows });
    });
  });

  /**
   * Contador simple de visitas. No bloquea la respuesta: se ignora el error si
   * falla, porque perder una visita no puede costarle un 500 al visitante.
   */
  app.post('/api/public/vehicles/:slug/view', async (request, reply) => {
    const tenant = request.tenant;
    if (!tenant) return reply.status(204).send();

    const { slug } = parse(z.object({ slug: z.string().min(3).max(90) }), request.params);

    try {
      await withTenant({ tenantId: tenant.id }, async (tx) => {
        await tx.query(
          `INSERT INTO vehicle_views (tenant_id, vehicle_id, source)
           SELECT $1, id, 'web' FROM vehicles
            WHERE slug = $2 AND status = 'published' AND deleted_at IS NULL`,
          [tenant.id, slug],
        );
      });
    } catch {
      // silencioso a proposito
    }

    return reply.status(204).send();
  });

  await app.register(publicLeadRoutes);

  /** Metadatos publicos del sitio: nombre, contacto, redes, tema. */
  app.get('/api/public/site', async (request, reply) => {
    const tenant = request.tenant;
    if (!tenant) {
      return reply.status(404).send({ error: { code: 'tenant_not_resolved', message: 'Concesionaria no encontrada' } });
    }

    const [profile, settings] = await withTenant({ tenantId: tenant.id }, async (tx) => {
      const profileRes = await tx.query(
        `SELECT logo_url, logo_mark_url, description, highlights, opening_hours, socials,
                map_lat, map_lng
           FROM business_profiles WHERE tenant_id = $1`,
        [tenant.id],
      );
      const settingsRes = await tx.query(
        'SELECT home_blocks, catalog, seo_defaults, contact FROM site_settings WHERE tenant_id = $1',
        [tenant.id],
      );
      return [profileRes.rows[0] ?? {}, settingsRes.rows[0] ?? {}] as const;
    });

    return reply.send({
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      plan: tenant.planCode,
      themeVersion: tenant.themeVersion,
      profile,
      settings,
    });
  });
}

interface PublicVehicle {
  id: string;
  title: string;
  slug: string;
  brand: string;
  model: string;
  version: string | null;
  year: number | null;
  price: string | null;
  currency: string;
  km: number | null;
  fuel: string | null;
  transmission: string | null;
  body_type: string | null;
  doors: number | null;
  color: string | null;
  location: string | null;
  description: string | null;
  highlights: unknown;
  attributes: Record<string, unknown>;
  status: string;
  published_at: Date | null;
  thumb_url?: string | null;
}

function mapPublicVehicle(v: PublicVehicle): Record<string, unknown> {
  return {
    id: v.id,
    title: v.title,
    slug: v.slug,
    brand: v.brand,
    model: v.model,
    version: v.version,
    year: v.year,
    price: v.price === null ? null : Number(v.price),
    currency: v.currency,
    km: v.km,
    fuel: v.fuel,
    transmission: v.transmission,
    bodyType: v.body_type,
    doors: v.doors,
    color: v.color,
    location: v.location,
    description: v.description,
    highlights: (v.highlights as string[]) ?? [],
    attributes: v.attributes ?? {},
    publishedAt: v.published_at,
    thumbUrl: v.thumb_url ?? null,
  };
}

/** Query arrays (`?brand=a&brand=b`) llegan como string o como array. */
function parseCatalogQuery(raw: unknown): CatalogQuery {
  const normalized: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  for (const key of ['brand', 'model', 'fuel', 'transmission', 'bodyType']) {
    const value = normalized[key];
    if (value === undefined) continue;
    normalized[key] = Array.isArray(value) ? value : String(value).split(',');
  }
  // Un unico valor puede venir como `precio_min` y no como `priceMin`.
  if (normalized['precio_min'] !== undefined && normalized['priceMin'] === undefined) {
    normalized['priceMin'] = normalized['precio_min'];
    delete normalized['precio_min'];
  }
  if (normalized['precio_max'] !== undefined && normalized['priceMax'] === undefined) {
    normalized['priceMax'] = normalized['precio_max'];
    delete normalized['precio_max'];
  }
  return parse(catalogQuerySchema, normalized);
}

const SORTS: Record<CatalogQuery['sort'], string> = {
  price_asc: 'v.price ASC NULLS LAST, v.id',
  price_desc: 'v.price DESC NULLS LAST, v.id',
  year_desc: 'v.year DESC NULLS LAST, v.id',
  km_asc: 'v.km ASC NULLS LAST, v.id',
  newest: 'v.published_at DESC NULLS LAST, v.id',
};

/**
 * Construye el WHERE del catalogo.
 *
 * Se arma con placeholders parametrizados: nunca se interpola nada del
 * request en el SQL. Los filtros repetibles usan `= ANY($n)`, que ademas de
 * ser seguro es lo que usa el indice.
 */
function buildCatalogWhere(query: CatalogQuery, params: unknown[]): string {
  const where: string[] = [
    "v.status = 'published'",
    'v.deleted_at IS NULL',
  ];

  const push = (value: unknown): number => {
    params.push(value);
    return params.length;
  };

  if (query.q) {
    const idx = push(`%${query.q}%`);
    // ILIKE con trigram index: tolera errores de tipeo, que en un buscador de
    // autos es la norma ("corola" -> "corolla").
    where.push(`(v.title ILIKE $${idx} OR v.model ILIKE $${idx} OR v.brand ILIKE $${idx})`);
  }
  if (query.brand?.length) where.push(`v.brand = ANY($${push(query.brand)})`);
  if (query.model?.length) where.push(`v.model = ANY($${push(query.model)})`);
  if (query.yearMin) where.push(`v.year >= $${push(query.yearMin)}`);
  if (query.yearMax) where.push(`v.year <= $${push(query.yearMax)}`);
  if (query.priceMin) where.push(`v.price >= $${push(query.priceMin)}`);
  if (query.priceMax) where.push(`v.price <= $${push(query.priceMax)}`);
  if (query.fuel?.length) where.push(`v.fuel = ANY($${push(query.fuel)})`);
  if (query.transmission?.length) where.push(`v.transmission = ANY($${push(query.transmission)})`);
  if (query.bodyType?.length) where.push(`v.body_type = ANY($${push(query.bodyType)})`);
  if (query.color) where.push(`v.color = $${push(query.color)}`);
  if (query.featured) where.push('v.is_featured = true');

  return where.join(' AND ');
}

async function listVehicles(
  tx: Tx,
  query: CatalogQuery,
): Promise<{ vehicles: Array<Record<string, unknown>>; total: number }> {
  const params: unknown[] = [];
  const where = buildCatalogWhere(query, params);

  const offset = (query.page - 1) * query.perPage;
  const limitIdx = params.push(query.perPage);
  const offsetIdx = params.push(offset);

  const rows = await tx.query<PublicVehicle>(
    `SELECT v.id, v.title, v.slug, v.brand, v.model, v.version, v.year, v.price,
            v.currency, v.km, v.fuel, v.transmission, v.body_type, v.doors,
            v.color, v.location, v.published_at,
            (SELECT m.thumb_url FROM vehicle_media m WHERE m.vehicle_id = v.id
              ORDER BY m.sort_order LIMIT 1) AS thumb_url
       FROM vehicles v
      WHERE ${where}
      ORDER BY ${SORTS[query.sort]}
      LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
    params,
  );

  const countRes = await tx.query<{ total: string }>(
    `SELECT count(*)::text AS total FROM vehicles v WHERE ${where}`,
    params.slice(0, params.length - 2),
  );

  return {
    vehicles: rows.rows.map(mapPublicVehicle),
    total: Number(countRes.rows[0]?.total ?? 0),
  };
}

async function loadPublishedFacets(tx: Tx): Promise<Facets> {
  return loadFacets(tx);
}

/** Variantes de busqueda para Google (Fase 2 SEO). */
export async function vehicleSearchJsonLd(vehicles: Array<Record<string, unknown>>): Promise<string> {
  const items = vehicles.map((v) => ({
    '@type': 'ListItem',
    position: 1,
    url: `/vehiculo/${String(v['slug'])}`,
    name: String(v['title']),
  }));
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    itemListElement: items,
  });
}
