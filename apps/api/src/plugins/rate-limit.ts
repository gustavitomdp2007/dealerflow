import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { incrementRateCounter } from '@dealerflow/db';
import { rateLimited } from '@dealerflow/core';

/**
 * Rate limiting sobre la tabla `rate_limit_counters` (Postgres, sin Redis).
 *
 * Ventaja: cero dependencias, una transaccion mas, y cuotas por tenant gratis.
 * A cambio, cada request paga un INSERT. Cuando eso duela (ver
 * docs/arquitectura.md §4), se cambia esta implementacion por Upstash Redis
 * detras de la misma interfaz: el resto del codigo no cambia.
 *
 * Ventana fija: el borde entre dos ventanas permite el doble de burst, lo cual
 * es aceptable y dos ordenes de magnitud mas simple que la deslizante.
 */

export interface RateLimitOptions {
  max: number;
  windowMs: number;
  /** Agrupa por usuario autenticado ademas de por IP cuando hay sesion. */
  keyBySession?: boolean;
}

declare module 'fastify' {
  interface FastifyInstance {
    rateLimit(options: RateLimitOptions & { prefix: string }): void;
  }
}

function clientIp(request: FastifyRequest): string {
  const forwarded = request.headers['x-forwarded-for'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const first = raw?.split(',')[0]?.trim();
  if (first) return first;
  return request.ip ?? 'unknown';
}

export function registerRateLimit(app: FastifyInstance): void {
  app.decorate('rateLimit', function rateLimit(
    options: RateLimitOptions & { prefix: string },
  ): void {
    const { prefix, max, windowMs, keyBySession = true } = options;

    app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
      const identity =
        keyBySession && request.session
          ? `u:${request.session.user.id}`
          : `ip:${clientIp(request)}`;
      const scope = request.tenant ? `t:${request.tenant.id}` : 't:platform';
      const bucket = `${prefix}:${scope}:${identity}`;

      const windowStart = new Date(Math.floor(Date.now() / windowMs) * windowMs);
      const count = await incrementRateCounter(bucket, windowStart);
      const remaining = Math.max(0, max - count);

      void reply
        .header('X-RateLimit-Limit', String(max))
        .header('X-RateLimit-Remaining', String(remaining))
        .header(
          'X-RateLimit-Reset',
          String(Math.ceil((windowStart.getTime() + windowMs) / 1000)),
        );

      if (count > max) {
        void reply.header('Retry-After', String(Math.ceil(windowMs / 1000)));
        throw rateLimited(`Demasiadas solicitudes. Reintenta en ${Math.ceil(windowMs / 1000)}s.`);
      }
    });
  });
}