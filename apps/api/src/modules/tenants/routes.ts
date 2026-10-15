import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getEnv } from '@dealerflow/config';
import { withPlatform, withTenant } from '@dealerflow/db';
import {
  audit,
  badRequest,
  emailSchema,
  invalidateTenantCache,
  nameSchema,
  notFound,
  parse,
  sha256Hex,
  slugSchema,
  verifyState,
} from '@dealerflow/core';

function reservedDomain(): string {
  return getEnv().RESERVED_DOMAIN;
}

/**
 * Rutas del tenant.
 *
 * `POST /api/tenants` es la de alta de concesionaria y por diseno corre con la
 * sesion global de plataforma (sin tenant). Ahi el tenant_id lo elige el
 * super-admin explicitamente: es la unica operacion del sistema donde el
 * tenant viene de la request, y solo puede hacerla un platform admin.
 */
export async function tenantRoutes(app: FastifyInstance): Promise<void> {
  const createSchema = z.object({
    name: nameSchema,
    slug: slugSchema,
    legalName: nameSchema.optional(),
    taxId: z.string().trim().regex(/^\d{11}$/, 'CUIT debe tener 11 digitos').optional(),
    phone: z.string().trim().max(40).optional(),
    whatsapp: z.string().trim().max(40).optional(),
    email: emailSchema.optional(),
    address: z.string().trim().max(300).optional(),
    city: z.string().trim().max(120).optional(),
    province: z.string().trim().max(120).optional(),
    ownerEmail: emailSchema.optional(),
    ownerName: nameSchema.optional(),
  });

  const updateSchema = z.object({
    name: nameSchema.optional(),
    legalName: nameSchema.optional(),
    phone: z.string().trim().max(40).optional(),
    whatsapp: z.string().trim().max(40).optional(),
    email: emailSchema.optional(),
    address: z.string().trim().max(300).optional(),
    city: z.string().trim().max(120).optional(),
    province: z.string().trim().max(120).optional(),
    theme: z.record(z.string(), z.unknown()).optional(),
    settings: z.record(z.string(), z.unknown()).optional(),
  });

  const slugReserved = z
    .string()
    .refine(
      (v) => !['api', 'app', 'admin', 'www', 'panel', 'dashboard', 'status'].includes(v),
      'Ese slug esta reservado',
    );

  /** Alta de concesionaria. Solo platform admin. */
  app.post('/api/tenants', async (request, reply) => {
    const session = request.session;
    if (!session?.user.isPlatformAdmin) {
      return reply.status(403).send({
        error: {
          code: 'forbidden',
          message: 'Solo un administrador de plataforma puede crear concesionarias',
        },
      });
    }

    const raw = parse(createSchema.extend({ slug: slugReserved }), request.body);

    // Contexto de PLATAFORMA a proposito: el tenant que se esta creando todavia
    // no sale de ningun host, asi que no se puede resolver desde el request.
    // El control de permiso ya se hizo arriba contra la sesion.
    return withPlatform(async (tx) => {
      const exists = await tx.query('SELECT 1 FROM tenants WHERE slug = $1 LIMIT 1', [raw.slug]);
      if (exists.rowCount && exists.rowCount > 0) {
        return reply.status(409).send({
          error: { code: 'conflict', message: `El slug '${raw.slug}' ya esta en uso` },
        });
      }

      const res = await tx.query<{ id: string }>(
        `INSERT INTO tenants (slug, name, legal_name, tax_id, phone, whatsapp, email,
                              address, city, province, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'trial')
         RETURNING id`,
        [
          raw.slug,
          raw.name,
          raw.legalName ?? null,
          raw.taxId ?? null,
          raw.phone ?? null,
          raw.whatsapp ?? null,
          raw.email ?? null,
          raw.address ?? null,
          raw.city ?? null,
          raw.province ?? null,
        ],
      );
      const tenantId = res.rows[0]?.id;
      if (!tenantId) throw notFound('No se pudo crear la concesionaria');

      // El subdominio derivado queda activo de entrada; el dominio propio se
      // agrega en Fase 3 con verificacion por DNS.
      await tx.query(
        `INSERT INTO domains (tenant_id, host, is_primary, status)
         VALUES ($1, $2, true, 'active')
         ON CONFLICT (host) DO NOTHING`,
        [tenantId, `${raw.slug}.${reservedDomain()}`],
      );

      // Etapas de pipeline por defecto: sin esto el kanban arranca vacio.
      const stages = [
        ['Nuevo', '#3b82f6', false, false],
        ['Contactado', '#f59e0b', false, false],
        ['Visita agendada', '#8b5cf6', false, false],
        ['Cotizado', '#06b6d4', false, false],
        ['Vendido', '#22c55e', true, false],
        ['Perdido', '#94a3b8', false, true],
      ] as const;

      for (const [index, stage] of stages.entries()) {
        await tx.query(
          `INSERT INTO lead_stages (tenant_id, name, position, color, is_won, is_lost)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [tenantId, stage[0], index, stage[1], stage[2], stage[3]],
        );
      }

      await audit(tx, {
        tenantId,
        userId: session.user.id,
        action: 'tenant.create',
        entity: 'tenants',
        entityId: tenantId,
        after: { slug: raw.slug, name: raw.name },
        ip: request.ip,
        userAgent:
          typeof request.headers['user-agent'] === 'string'
            ? request.headers['user-agent']
            : undefined,
      });

      invalidateTenantCache();

      return reply.status(201).send({ id: tenantId, slug: raw.slug, name: raw.name });
    });
  });

  /** Listado de concesionarias del usuario actual (o todas, para platform admin). */
  app.get('/api/tenants', async (request, reply) => {
    const session = request.session;
    if (!session) return reply.status(401).send({ error: { code: 'unauthorized', message: 'No autenticado' } });

    const rows = await withPlatform(async (tx) => {
      if (session.user.isPlatformAdmin) {
        const r = await tx.query(
          `SELECT t.id, t.slug, t.name, t.status, p.code AS plan
             FROM tenants t LEFT JOIN plans p ON p.id = t.plan_id
            WHERE t.deleted_at IS NULL
            ORDER BY t.created_at DESC`,
        );
        return r.rows;
      }
      const r = await tx.query(
        `SELECT t.id, t.slug, t.name, t.status, p.code AS plan, m.role
           FROM memberships m
           JOIN tenants t ON t.id = m.tenant_id
           LEFT JOIN plans p ON p.id = t.plan_id
          WHERE m.user_id = $1 AND m.status = 'active' AND t.deleted_at IS NULL
          ORDER BY t.name`,
        [session.user.id],
      );
      return r.rows;
    });

    return reply.send({ tenants: rows });
  });

  /** Detalle del tenant de la sesion. */
  app.get('/api/tenants/current', async (request, reply) => {
    return app.requireSession(request, async (tx, session) => {
      const tenantId = session.tenant?.id ?? request.tenant?.id;
      if (!tenantId) throw notFound('No hay concesionaria en la sesion');

      const r = await tx.query(
        `SELECT t.id, t.slug, t.name, t.legal_name, t.tax_id, t.phone, t.whatsapp,
                t.email, t.address, t.city, t.province, t.status, t.theme,
                t.theme_version, t.currency, t.timezone,
                p.code AS plan_code, p.features, p.limits
           FROM tenants t LEFT JOIN plans p ON p.id = t.plan_id
          WHERE t.id = $1`,
        [tenantId],
      );
      const row = r.rows[0];
      if (!row) throw notFound('Concesionaria no encontrada');
      return reply.send({ tenant: row });
    });
  });

  /** Actualizacion de datos del negocio. */
  app.patch('/api/tenants/current', async (request, reply) => {
    const body = parse(updateSchema, request.body);
    return app.requirePermission(request, 'tenant.update', async (tx, session) => {
      const tenantId = session.tenant?.id ?? request.tenant?.id;
      if (!tenantId) throw notFound('No hay concesionaria en la sesion');

      const map: Record<string, string> = {
        name: 'name',
        legalName: 'legal_name',
        phone: 'phone',
        whatsapp: 'whatsapp',
        email: 'email',
        address: 'address',
        city: 'city',
        province: 'province',
      };

      const sets: string[] = [];
      const values: unknown[] = [];
      for (const [key, column] of Object.entries(map)) {
        const value = (body as Record<string, unknown>)[key];
        if (value !== undefined) {
          values.push(value);
          sets.push(`${column} = $${values.length}`);
        }
      }
      if (body.theme) {
        values.push(JSON.stringify(body.theme));
        sets.push(`theme = $${values.length}`, 'theme_version = theme_version + 1');
      }
      if (body.settings) {
        values.push(JSON.stringify(body.settings));
        sets.push(`settings = $${values.length}`);
      }
      if (sets.length === 0) throw notFound('Nada para actualizar');

      values.push(tenantId);
      await tx.query(`UPDATE tenants SET ${sets.join(', ')} WHERE id = $${values.length}`, values);

      const before = await tx.query('SELECT name, theme_version FROM tenants WHERE id = $1', [
        tenantId,
      ]);

      await audit(tx, {
        tenantId,
        userId: session.user.id,
        action: 'tenant.update',
        entity: 'tenants',
        entityId: tenantId,
        before: before.rows[0] ?? null,
        after: { ...body },
        ip: request.ip,
        userAgent: typeof request.headers['user-agent'] === 'string'
          ? request.headers['user-agent']
          : undefined,
      });

      if (body.theme) invalidateTenantCache();

      return reply.send({ ok: true });
    });
  });

  /**
   * Claim de tenant por token firmado. Es el unico caso donde el tenant puede
   * venir de la request, y solo con un token HMAC que el servidor genero.
   */
  app.post('/api/tenants/claim', async (request, reply) => {
    const body = parse(z.object({ token: z.string().min(10) }), request.body);
    const verified = verifyState<{ tenantId: string; host?: string }>(body.token);
    if (!verified.ok) {
      return reply.status(401).send({
        error: { code: 'unauthorized', message: 'Token de vinculacion invalido o vencido' },
      });
    }

    // Se guarda el HASH del token: la fila de `domains` es legible en contexto
    // de routing (hace falta para resolver el host), asi que no puede
    // contener el secreto que prueba la posesion del dominio.
    const host = verified.payload.host ?? '';
    if (!host) {
      throw badRequest('El token de vinculacion no indica ningun host');
    }

    await withTenant({ tenantId: verified.payload.tenantId }, async (tx) => {
      await tx.query(
        `INSERT INTO domains (tenant_id, host, is_primary, status, verify_token)
         VALUES ($1, $2, false, 'pending', $3)
         ON CONFLICT (host) DO NOTHING`,
        [verified.payload.tenantId, host, sha256Hex(body.token)],
      );
    });

    return reply.send({
      ok: true,
      instructions: { tipo: 'TXT', host: '_dealerflow', value: sha256Hex(body.token).slice(0, 64) },
    });
  });
}