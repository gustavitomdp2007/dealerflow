import type { FastifyInstance } from 'fastify';
import { healthCheck } from '@dealerflow/db';

/**
 * Health checks.
 *
 * - /health      : vivo. No toca la base. Para load balancers.
 * - /health/ready : listo. Verifica la base. Para readiness probes.
 *
 * No devuelve ni URL de base, ni version, ni nada que ayude a un atacante a
 * elegir a donde apuntar.
 */
export async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.get('/health', async (_request, reply) =>
    reply.send({ status: 'ok', uptime: Math.round(process.uptime()) }),
  );

  app.get('/health/ready', async (_request, reply) => {
    const dbOk = await healthCheck();
    if (!dbOk) {
      return reply.status(503).send({ status: 'degraded', checks: { db: 'down' } });
    }
    return reply.send({ status: 'ok', checks: { db: 'up' } });
  });
}