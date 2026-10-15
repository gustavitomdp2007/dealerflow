import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { withTenant, type Tx } from '@dealerflow/db';
import {
  leadCreateSchema,
  normalizeArPhone,
  parse,
  QUEUES,
  type LeadSource,
} from '@dealerflow/core';

/**
 * Captura publica de leads.
 *
 * Es la endpoint mas expuesta del producto: cualquiera en internet puede
 * pegarle. Por eso:
 *
 *  - No requiere sesion ni CSRF (no hay cookie que usar): el anti-bot es un
 *    campo trampa + rate limit por IP. Es la combinacion que mas frena y la
 *    que no rompe al usuario legitimo con un CAPTCHA que no puede resolver.
 *  - NUNCA responde si el lead se guardo o no con detalle de negocio: un
 *    atacante no debe poder enumerar si un telefono ya consulto antes.
 *  - El vehiculo se valida contra el tenant: mandar el id de un vehiculo de
 *    otra concesionaria no lo associa.
 *  - El dedupe por telefono es del servidor, no del cliente.
 */

const formSchema = z.object({
  contactName: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(6).max(40),
  email: z.string().trim().toLowerCase().max(254).optional(),
  message: z.string().trim().max(2000).optional(),
  consent: z.union([z.literal('true'), z.literal('on'), z.literal(true)]),
  website: z.string().max(200).optional(),
});

interface LeadResult {
  id: string;
  created: boolean;
}

export async function publicLeadRoutes(app: FastifyInstance): Promise<void> {
  // Rate limit dedicado y agresivo: un dealer no recibe 100 consultas del
  // mismo auto en un minuto, eso es un bot.
  app.rateLimit({ prefix: 'lead', max: 8, windowMs: 300_000, keyBySession: false });

  app.post('/api/public/leads', async (request, reply) => {
    const tenant = request.tenant;
    if (!tenant) {
      return reply.status(404).send({
        error: { code: 'tenant_not_resolved', message: 'Sitio no encontrado' },
      });
    }

    const raw = await readBody(request);
    const body = parse(formSchema, raw);

    // Campo trampa: lleno = bot. Se responde 204 igual, para que el bot no
    // aprenda a distinguirlo de un fallo.
    if (body.website && body.website.trim() !== '') {
      return reply.status(204).send();
    }

    if (body.consent !== true && body.consent !== 'true' && body.consent !== 'on') {
      return reply.status(422).send({
        error: { code: 'validation_error', message: 'Necesitamos tu aceptacion para contactarte' },
      });
    }

    const query = parse(
      z.object({ vehicleId: z.string().uuid().optional() }).catch({}),
      (request.query ?? {}) as Record<string, unknown>,
    );

    const phone = normalizeArPhone(body.phone);

    const result = await withTenant({ tenantId: tenant.id }, (tx) =>
      captureLead(tx, tenant.id, {
        contactName: body.contactName,
        phone,
        email: body.email && body.email.includes('@') ? body.email : undefined,
        message: body.message,
        vehicleId: query.vehicleId,
        source: resolveSource(request),
      }),
    );

    // El job de notificacion va al worker: el visitante no espera a que se
    // mande un email ni a que se avise al vendedor por WhatsApp.
    await enqueueLeadNotify(tenant.id, result.id, result.created);

    return reply.status(201).send({ ok: true, id: result.id });
  });

  /**
   * Variante JSON para integraciones y para el futuro widget de WhatsApp.
   * Misma logica, distinto parseo.
   */
  app.post('/api/public/leads/json', async (request, reply) => {
    const tenant = request.tenant;
    if (!tenant) {
      return reply.status(404).send({
        error: { code: 'tenant_not_resolved', message: 'Sitio no encontrado' },
      });
    }

    const body = parse(leadCreateSchema, request.body);

    const result = await withTenant({ tenantId: tenant.id }, (tx) =>
      captureLead(tx, tenant.id, {
        contactName: body.contactName,
        phone: body.phone,
        email: body.email || undefined,
        message: body.message,
        vehicleId: body.vehicleId,
        source: body.source,
        utm: body.utm,
      }),
    );

    await enqueueLeadNotify(tenant.id, result.id, result.created);
    return reply.status(201).send({ ok: true, id: result.id });
  });
}

interface CaptureInput {
  contactName: string;
  phone: string;
  email?: string | undefined;
  message?: string | undefined;
  vehicleId?: string | undefined;
  source: LeadSource;
  utm?: Record<string, string> | undefined;
}

/**
 * Alta de lead con dedupe.
 *
 * El problema real de los CRM de concesionaria: el mismo telefono consulta 5
 * autos distintos y queda como 5 leads. Con `lead_identifiers` se reutiliza el
 * lead existente y se registra la consulta como actividad: el vendedor ve el
 * historial completo de ese telefono.
 */
async function captureLead(tx: Tx, tenantId: string, input: CaptureInput): Promise<LeadResult> {
  // El vehiculo tiene que ser del tenant. La RLS ya lo garantiza, pero el
  // chequeo explicito evita mandar un id de otra concesionaria y terminar
  // con un lead sin vehiculo.
  let vehicleId = input.vehicleId ?? null;
  if (vehicleId) {
    const exists = await tx.query('SELECT 1 FROM vehicles WHERE id = $1 AND deleted_at IS NULL', [
      vehicleId,
    ]);
    if (!exists.rows[0]) vehicleId = null;
  }

  // Etapa inicial: la primera del pipeline (posicion 0).
  const stage = await tx.query<{ id: string }>(
    'SELECT id FROM lead_stages WHERE tenant_id = $1 ORDER BY position LIMIT 1',
    [tenantId],
  );

  const existing = await tx.query<{ lead_id: string }>(
    `SELECT lead_id FROM lead_identifiers
      WHERE tenant_id = $1 AND kind = 'phone_digitos' AND value = $2`,
    [tenantId, input.phone],
  );

  const leadId = existing.rows[0]?.lead_id;

  if (leadId) {
    // Lead conocido: se actualizan sus datos y se registra la nueva consulta.
    await tx.query(
      `UPDATE leads
          SET contact_name = COALESCE(NULLIF($2, ''), contact_name),
              email = COALESCE(NULLIF($3, ''), email),
              vehicle_id = COALESCE($4, vehicle_id),
              updated_at = now()
        WHERE id = $1`,
      [leadId, input.contactName, input.email ?? null, vehicleId],
    );

    await tx.query(
      `INSERT INTO lead_activities (tenant_id, lead_id, type, body, metadata)
       VALUES ($1,$2,'note',$3,$4)`,
      [
        tenantId,
        leadId,
        input.message ?? 'Nueva consulta',
        JSON.stringify({ source: input.source, vehicleId, dedupe: true }),
      ],
    );

    return { id: leadId, created: false };
  }

  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO leads (tenant_id, vehicle_id, stage_id, contact_name, phone, email,
                        message, source, source_ref, utm, consent_at, score)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now(), $11)
     RETURNING id`,
    [
      tenantId,
      vehicleId,
      stage.rows[0]?.id ?? null,
      input.contactName,
      input.phone,
      input.email ?? null,
      input.message ?? null,
      input.source,
      vehicleId,
      JSON.stringify(input.utm ?? {}),
      computeScore(input),
    ],
  );

  const id = inserted.rows[0]?.id;
  if (!id) throw new Error('No se pudo crear el lead');

  await tx.query(
    `INSERT INTO lead_identifiers (tenant_id, lead_id, kind, value)
     VALUES ($1,$2,'phone_digitos',$3)
     ON CONFLICT DO NOTHING`,
    [tenantId, id, input.phone],
  );

  if (input.email && input.email.includes('@')) {
    await tx.query(
      `INSERT INTO lead_identifiers (tenant_id, lead_id, kind, value)
       VALUES ($1,$2,'email', lower($3))
       ON CONFLICT DO NOTHING`,
      [tenantId, id, input.email],
    );
  }

  await tx.query(
    `INSERT INTO lead_activities (tenant_id, lead_id, type, body, metadata)
     VALUES ($1,$2,'note',$3,$4)`,
    [
      tenantId,
      id,
      input.message ?? 'Consulta desde la web',
      JSON.stringify({ source: input.source, vehicleId }),
    ],
  );

  return { id, created: true };
}

/** Score inicial barato. Fase 6 lo reemplaza por algo con datos reales. */
function computeScore(input: CaptureInput): number {
  let score = 20;
  if (input.email) score += 15;
  if (input.message && input.message.length > 40) score += 10;
  if (input.vehicleId) score += 25;
  if (input.source === 'whatsapp') score += 20;
  if (input.source === 'instagram') score += 15;
  return Math.min(score, 100);
}

function resolveSource(request: FastifyRequest): LeadSource {
  const ref = request.headers.referer ?? '';
  if (request.url.includes('utm_source=whatsapp')) return 'whatsapp';
  if (ref.includes('instagram.com')) return 'instagram';
  if (ref.includes('mercadolibre.com')) return 'mercadolibre';
  return 'web';
}

/** FormData (application/x-www-form-urlencoded) -> objeto plano. */
async function readBody(request: FastifyRequest): Promise<Record<string, unknown>> {
  const contentType = request.headers['content-type'] ?? '';
  if (contentType.includes('application/json')) {
    return (request.body ?? {}) as Record<string, unknown>;
  }
  const raw = request.body;
  if (typeof raw === 'string') {
    return Object.fromEntries(new URLSearchParams(raw));
  }
  if (raw && typeof raw === 'object') {
    // @fastify/formbody agrega el parser por defecto; si no esta, el body ya
    // viene parseado.
    return raw as Record<string, unknown>;
  }
  return {};
}

async function enqueueLeadNotify(tenantId: string, leadId: string, created: boolean): Promise<void> {
  try {
    const { enqueueLeadCapture } = await import('../../queues.js');
    await enqueueLeadCapture(tenantId, leadId, created);
  } catch {
    // Si la cola no esta disponible, el lead sigue guardado. Perder una
    // notificacion es molesto; perder el lead seria imperdonable.
  }
}

export type { LeadResult };