import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTenant, type Tx } from '@dealerflow/db';
import {
  audit,
  conflict,
  notFound,
  parse,
  slugify,
  vehicleCreateSchema,
  vehicleUpdateSchema,
} from '@dealerflow/core';

/**
 * CRUD de vehiculos (panel del dealer).
 *
 * El tenant SIEMPRE sale del contexto de la sesion, nunca del body: aca no hay
 * un `tenantId` en ningun schema de entrada, y no se podria agregar sin romper
 * la RLS.
 *
 * `withTenant` envuelve cada handler en una transaccion con el tenant seteado.
 */

const idParam = z.object({ id: z.string().uuid() });

interface VehicleRow {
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
  attributes: unknown;
  status: string;
  is_featured: boolean;
  stock_code: string | null;
  vin: string | null;
  external_ref: string | null;
  published_at: Date | null;
  created_at: Date;
  updated_at: Date;
  media_count?: string;
}

function toJson(row: VehicleRow): Record<string, unknown> {
  return {
    id: row.id,
    title: row.title,
    slug: row.slug,
    brand: row.brand,
    model: row.model,
    version: row.version,
    year: row.year,
    price: row.price === null ? null : Number(row.price),
    currency: row.currency,
    km: row.km,
    fuel: row.fuel,
    transmission: row.transmission,
    bodyType: row.body_type,
    doors: row.doors,
    color: row.color,
    location: row.location,
    description: row.description,
    highlights: row.highlights ?? [],
    attributes: row.attributes ?? {},
    status: row.status,
    isFeatured: row.is_featured,
    stockCode: row.stock_code,
    vin: row.vin,
    externalRef: row.external_ref,
    publishedAt: row.published_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    mediaCount: row.media_count === undefined ? undefined : Number(row.media_count),
  };
}

export async function vehicleRoutes(app: FastifyInstance): Promise<void> {
  // --- Listado del panel (con estados que la web publica no ve) -----------
  app.get('/api/vehicles', async (request, reply) => {
    const query = parse(
      z.object({
        status: z.enum(['draft', 'published', 'reserved', 'sold', 'inactive', 'all']).default('all'),
        q: z.string().trim().max(120).optional(),
        featured: z.coerce.boolean().optional(),
        page: z.coerce.number().int().min(1).default(1),
        perPage: z.coerce.number().int().min(6).max(100).default(24),
      }),
      request.query,
    );

    return app.requirePermission(request, 'vehicle.read', async (tx, session) => {
      const offset = (query.page - 1) * query.perPage;
      const params: unknown[] = [];
      const where: string[] = ['v.deleted_at IS NULL'];

      if (query.status !== 'all') {
        params.push(query.status);
        where.push(`v.status = $${params.length}`);
      }
      if (query.q) {
        params.push(`%${query.q}%`);
        where.push(`(v.title ILIKE $${params.length} OR v.stock_code ILIKE $${params.length})`);
      }
      if (query.featured !== undefined) {
        params.push(query.featured);
        where.push(`v.is_featured = $${params.length}`);
      }

      const sql = `
        SELECT v.*, (
          SELECT count(*) FROM vehicle_media m WHERE m.vehicle_id = v.id
        ) AS media_count
        FROM vehicles v
        WHERE ${where.join(' AND ')}
        ORDER BY v.updated_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}
      `;
      params.push(query.perPage, offset);

      const rows = await tx.query<VehicleRow>(sql, params);
      const countRes = await tx.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM vehicles v WHERE ${where.join(' AND ')}`,
        params.slice(0, params.length - 2),
      );

      void session;
      return reply.send({
        vehicles: rows.rows.map(toJson),
        total: Number(countRes.rows[0]?.total ?? 0),
        page: query.page,
        perPage: query.perPage,
      });
    });
  });

  // --- Ficha para editar ---------------------------------------------------
  app.get('/api/vehicles/:id', async (request, reply) => {
    const { id } = parse(idParam, request.params);

    return app.requirePermission(request, 'vehicle.read', async (tx) => {
      const res = await tx.query<VehicleRow>(
        `SELECT v.*, (SELECT count(*) FROM vehicle_media m WHERE m.vehicle_id = v.id) AS media_count
           FROM vehicles v WHERE v.id = $1 AND v.deleted_at IS NULL`,
        [id],
      );
      const row = res.rows[0];
      if (!row) throw notFound('Vehiculo no encontrado');

      const media = await tx.query(
        `SELECT id, url, thumb_url, blur_data_url, kind, sort_order, alt, bytes
           FROM vehicle_media WHERE vehicle_id = $1 ORDER BY sort_order, created_at`,
        [id],
      );
      const priceHistory = await tx.query(
        `SELECT old_price, new_price, source, changed_at
           FROM vehicle_price_history WHERE vehicle_id = $1 ORDER BY changed_at DESC LIMIT 20`,
        [id],
      );

      return reply.send({
        vehicle: toJson(row),
        media: media.rows,
        priceHistory: priceHistory.rows,
      });
    });
  });

  // --- Alta ----------------------------------------------------------------
  app.post('/api/vehicles', async (request, reply) => {
    const body = parse(vehicleCreateSchema, request.body);

    return app.requirePermission(request, 'vehicle.create', async (tx, session) => {
      const tenantId = session.tenant?.id;
      if (!tenantId) throw notFound('No hay concesionaria en la sesion');

      const id = await insertVehicle(tx, tenantId, body, session.user.id);

      await audit(tx, {
        tenantId,
        userId: session.user.id,
        action: 'vehicle.create',
        entity: 'vehicles',
        entityId: id,
        after: { title: body.title, price: body.price },
        ip: request.ip,
      });

      return reply.status(201).send({ id, slug: await uniqueSlug(tx, tenantId, body.title) });
    });
  });

  // --- Edicion -------------------------------------------------------------
  app.patch('/api/vehicles/:id', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    const body = parse(vehicleUpdateSchema, request.body);

    return app.requirePermission(request, 'vehicle.update', async (tx, session) => {
      const tenantId = session.tenant?.id;
      if (!tenantId) throw notFound('No hay concesionaria en la sesion');

      const before = await tx.query<{ price: string | null; status: string }>(
        'SELECT price, status FROM vehicles WHERE id = $1 AND deleted_at IS NULL',
        [id],
      );
      if (!before.rows[0]) throw notFound('Vehiculo no encontrado');

      const updated = await updateVehicle(tx, id, body);

      // Historial de precios: sin esto el dealer no puede mostrar cuando bajo
      // el precio, que es informacion clave en el rubro.
      if (body.price !== undefined) {
        const oldPrice = before.rows[0]?.price;
        if (oldPrice !== null && Number(oldPrice) !== body.price) {
          await tx.query(
            `INSERT INTO vehicle_price_history (tenant_id, vehicle_id, old_price, new_price, currency, source)
             VALUES ($1,$2,$3,$4,$5,'manual')`,
            [tenantId, id, oldPrice, body.price, body.currency ?? 'ARS'],
          );
        }
      }

      await audit(tx, {
        tenantId,
        userId: session.user.id,
        action: 'vehicle.update',
        entity: 'vehicles',
        entityId: id,
        before: before.rows[0],
        after: body,
        ip: request.ip,
      });

      return reply.send({ ok: true, vehicle: updated });
    });
  });

  // --- Publicar / despublicar ---------------------------------------------
  app.post('/api/vehicles/:id/publish', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    const body = parse(z.object({ published: z.boolean() }), request.body ?? {});

    return app.requirePermission(request, 'vehicle.publish', async (tx, session) => {
      const tenantId = session.tenant?.id;
      if (!tenantId) throw notFound('No hay concesionaria en la sesion');

      const res = await tx.query<{ updated: number }>(
        `UPDATE vehicles
            SET status = $2,
                published_at = CASE WHEN $2 = 'published' THEN now() ELSE published_at END
          WHERE id = $1 AND deleted_at IS NULL`,
        [id, body.published ? 'published' : 'draft'],
      );
      if (res.rowCount === 0) throw notFound('Vehiculo no encontrado');

      await audit(tx, {
        tenantId,
        userId: session.user.id,
        action: body.published ? 'vehicle.publish' : 'vehicle.unpublish',
        entity: 'vehicles',
        entityId: id,
        ip: request.ip,
      });

      return reply.send({ ok: true });
    });
  });

  // --- Marcar vendido ------------------------------------------------------
  app.post('/api/vehicles/:id/sold', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    const body = parse(z.object({ sold: z.boolean().default(true) }), request.body ?? {});

    return app.requirePermission(request, 'vehicle.update', async (tx, session) => {
      const tenantId = session.tenant?.id;
      if (!tenantId) throw notFound('No hay concesionaria en la sesion');

      const res = await tx.query(
        `UPDATE vehicles SET status = $2 WHERE id = $1 AND deleted_at IS NULL`,
        [id, body.sold ? 'sold' : 'published'],
      );
      if (res.rowCount === 0) throw notFound('Vehiculo no encontrado');

      await audit(tx, {
        tenantId,
        userId: session.user.id,
        action: 'vehicle.status',
        entity: 'vehicles',
        entityId: id,
        after: { status: body.sold ? 'sold' : 'published' },
        ip: request.ip,
      });

      return reply.send({ ok: true });
    });
  });

  // --- Borrado (logico) ----------------------------------------------------
  app.delete('/api/vehicles/:id', async (request, reply) => {
    const { id } = parse(idParam, request.params);

    return app.requirePermission(request, 'vehicle.delete', async (tx, session) => {
      const tenantId = session.tenant?.id;
      if (!tenantId) throw notFound('No hay concesionaria en la sesion');

      // Soft delete: los leads y el historial de precios apuntan al vehiculo, y
      // un dealership necesita ese historico para defenderse de un reclamo.
      const res = await tx.query(
        `UPDATE vehicles SET deleted_at = now(), status = 'inactive'
          WHERE id = $1 AND deleted_at IS NULL`,
        [id],
      );
      if (res.rowCount === 0) throw notFound('Vehiculo no encontrado o ya borrado');

      await audit(tx, {
        tenantId,
        userId: session.user.id,
        action: 'vehicle.delete',
        entity: 'vehicles',
        entityId: id,
        ip: request.ip,
      });

      return reply.status(204).send();
    });
  });

  // --- Facetas para los filtros del catalogo -------------------------------
  app.get('/api/vehicles/facets', async (request, reply) => {
    return app.requirePermission(request, 'vehicle.read', async (tx) => {
      const facets = await loadFacets(tx);
      return reply.send(facets);
    });
  });
}

async function insertVehicle(
  tx: Tx,
  tenantId: string,
  body: ReturnType<typeof vehicleCreateSchema.parse>,
  userId: string,
): Promise<string> {
  const slug = await uniqueSlug(tx, tenantId, body.title);
  const res = await tx.query<{ id: string }>(
    `INSERT INTO vehicles
       (tenant_id, title, slug, brand, model, version, year, price, currency, km,
        fuel, transmission, body_type, doors, color, location, description,
        highlights, attributes, status, is_featured, stock_code, vin,
        published_at, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,
             CASE WHEN $20 = 'published' THEN now() ELSE NULL END, $24)
     RETURNING id`,
    [
      tenantId,
      body.title,
      slug,
      body.brand,
      body.model,
      body.version ?? null,
      body.year,
      body.price,
      body.currency,
      body.km,
      body.fuel ?? null,
      body.transmission ?? null,
      body.bodyType ?? null,
      body.doors ?? null,
      body.color ?? null,
      body.location ?? null,
      body.description ?? null,
      JSON.stringify(body.highlights),
      JSON.stringify(body.attributes),
      body.status,
      body.isFeatured,
      body.stockCode ?? null,
      body.vin ?? null,
      userId,
    ],
  );
  const id = res.rows[0]?.id;
  if (!id) throw conflict('No se pudo crear el vehiculo');
  return id;
}

async function updateVehicle(
  tx: Tx,
  id: string,
  body: ReturnType<typeof vehicleUpdateSchema.parse>,
): Promise<Record<string, unknown> | null> {
  const map: Record<string, string> = {
    title: 'title',
    brand: 'brand',
    model: 'model',
    version: 'version',
    year: 'year',
    price: 'price',
    currency: 'currency',
    km: 'km',
    fuel: 'fuel',
    transmission: 'transmission',
    bodyType: 'body_type',
    doors: 'doors',
    color: 'color',
    location: 'location',
    description: 'description',
    isFeatured: 'is_featured',
    stockCode: 'stock_code',
    vin: 'vin',
    status: 'status',
  };

  const sets: string[] = [];
  const params: unknown[] = [];

  for (const [key, column] of Object.entries(map)) {
    const value = (body as Record<string, unknown>)[key];
    if (value !== undefined) {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    }
  }
  if (body.highlights !== undefined) {
    params.push(JSON.stringify(body.highlights));
    sets.push(`highlights = $${params.length}`);
  }
  if (body.attributes !== undefined) {
    params.push(JSON.stringify(body.attributes));
    sets.push(`attributes = $${params.length}`);
  }
  if (body.status === 'published') sets.push('published_at = COALESCE(published_at, now())');

  if (sets.length === 0) return null;

  params.push(new Date().toISOString()); // updated_at
  const updatedAtIdx = params.length;
  params.push(id);
  const idIdx = params.length;

  await tx.query(
    `UPDATE vehicles
        SET ${sets.join(', ')}, updated_at = $${updatedAtIdx}
      WHERE id = $${idIdx} AND deleted_at IS NULL`,
    params,
  );

  return { ok: true };
}

async function uniqueSlug(tx: Tx, tenantId: string, title: string): Promise<string> {
  const base = slugify(title) || 'vehiculo';
  let candidate = base;
  for (let i = 2; i < 60; i += 1) {
    const res = await tx.query('SELECT 1 FROM vehicles WHERE tenant_id = $1 AND slug = $2', [
      tenantId,
      candidate,
    ]);
    if (!res.rows[0]) return candidate;
    candidate = `${base}-${i}`;
  }
  return `${base}-${Date.now().toString(36)}`;
}

export interface Facets {
  brands: Array<{ value: string; count: number }>;
  fuels: Array<{ value: string; count: number }>;
  transmissions: Array<{ value: string; count: number }>;
  bodyTypes: Array<{ value: string; count: number }>;
  years: Array<{ value: number; count: number }>;
  price: { min: number; max: number };
  total: number;
}

async function loadFacets(tx: Tx): Promise<Facets> {
  const [brands, fuels, transmissions, bodyTypes, years, price, total] = await Promise.all([
    tx.query<{ value: string; count: string }>(
      `SELECT brand AS value, count(*)::text AS count FROM vehicles
        WHERE status = 'published' AND deleted_at IS NULL
        GROUP BY brand ORDER BY count DESC LIMIT 60`,
    ),
    tx.query(
      `SELECT fuel AS value, count(*)::text AS count FROM vehicles
        WHERE status = 'published' AND deleted_at IS NULL AND fuel IS NOT NULL
        GROUP BY fuel ORDER BY count DESC`,
    ),
    tx.query(
      `SELECT transmission AS value, count(*)::text AS count FROM vehicles
        WHERE status = 'published' AND deleted_at IS NULL AND transmission IS NOT NULL
        GROUP BY transmission ORDER BY count DESC`,
    ),
    tx.query(
      `SELECT body_type AS value, count(*)::text AS count FROM vehicles
        WHERE status = 'published' AND deleted_at IS NULL AND body_type IS NOT NULL
        GROUP BY body_type ORDER BY count DESC`,
    ),
    tx.query(
      `SELECT year AS value, count(*)::text AS count FROM vehicles
        WHERE status = 'published' AND deleted_at IS NULL AND year IS NOT NULL
        GROUP BY year ORDER BY year DESC LIMIT 25`,
    ),
    tx.query<{ min: string | null; max: string | null }>(
      `SELECT min(price)::text AS min, max(price)::text AS max FROM vehicles
        WHERE status = 'published' AND deleted_at IS NULL`,
    ),
    tx.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM vehicles
        WHERE status = 'published' AND deleted_at IS NULL`,
    ),
  ]);

  return {
    brands: brands.rows.map((r) => ({ value: r.value, count: Number(r.count) })),
    fuels: (fuels.rows as Array<{ value: string; count: string }>).map((r) => ({
      value: r.value,
      count: Number(r.count),
    })),
    transmissions: (transmissions.rows as Array<{ value: string; count: string }>).map((r) => ({
      value: r.value,
      count: Number(r.count),
    })),
    bodyTypes: (bodyTypes.rows as Array<{ value: string; count: string }>).map((r) => ({
      value: r.value,
      count: Number(r.count),
    })),
    years: (years.rows as Array<{ value: number; count: string }>).map((r) => ({
      value: r.value,
      count: Number(r.count),
    })),
    price: {
      min: Number(price.rows[0]?.min ?? 0),
      max: Number(price.rows[0]?.max ?? 0),
    },
    total: Number(total.rows[0]?.total ?? 0),
  };
}

export { loadFacets };