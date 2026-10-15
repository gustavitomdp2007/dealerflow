import type { ActiveSession, Permission, ResolvedTenant } from '@dealerflow/core';
import type { Tx } from '@dealerflow/db';

/**
 * Ampliacion de tipos de Fastify.
 *
 * `request.tenant` viene SIEMPRE del host.
 * `request.session` viene SIEMPRE de la cookie firmada.
 * Ninguno de los dos se puede setear desde un body, un query param o un header
 * del cliente: los plugins los sobrescriben siempre.
 */
declare module 'fastify' {
  interface FastifyRequest {
    tenant: ResolvedTenant | null;
    session: ActiveSession | null;
  }

  interface FastifyInstance {
    /** Contexto de tenant seteado (SET LOCAL). El tenant sale del host o de la sesion. */
    withTenant<T>(
      request: FastifyRequest,
      fn: (tx: Tx, session: ActiveSession | null) => Promise<T>,
    ): Promise<T>;

    /** Igual, pero exige sesion activa. */
    requireSession<T>(
      request: FastifyRequest,
      fn: (tx: Tx, session: ActiveSession) => Promise<T>,
    ): Promise<T>;

    /** Igual, pero exige el permiso. */
    requirePermission<T>(
      request: FastifyRequest,
      permission: Permission,
      fn: (tx: Tx, session: ActiveSession) => Promise<T>,
    ): Promise<T>;
  }
}