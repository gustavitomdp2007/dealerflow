import type { FastifyInstance, FastifyRequest } from 'fastify';
import { assertTenant, resolveTenantByHost } from '@dealerflow/core';

/**
 * Resuelve el tenant desde el host y lo deja en `request.tenant`.
 *
 * Corre en `onRequest` antes de la autenticacion porque de nada sirve validar
 * una sesion sin saber de que concesionaria se trata.
 *
 * El valor SIEMPRE se sobrescribe, incluso si el cliente manda un header
 * `x-tenant-slug`: es un dato de servidor, no una entrada.
 */
export function registerTenantResolution(app: FastifyInstance): void {
  app.addHook('onRequest', async (request: FastifyRequest) => {
    request.tenant = null;

    const host = request.headers.host;
    if (!host) return;

    request.tenant = await resolveTenantByHost(host);
    void assertTenant; // el assert va en los handlers que necesitan tenant
  });
}