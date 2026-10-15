import PgBoss from 'pg-boss';
import { getEnv } from '@dealerflow/config';
import { QUEUES, queueOptions } from '@dealerflow/core';

/**
 * Encola el procesamiento de un lead.
 *
 * Notificar al vendedor (email + WhatsApp) es trabajo de fondo: la respuesta
 * al visitante no puede esperar a que se resuelva. Si el encolado falla, el
 * lead queda guardado igual y el panel lo muestra: perder una notificacion es
 * molesto, perder el lead es imperdonable.
 */
export async function enqueueLeadCapture(
  tenantId: string,
  leadId: string,
  created: boolean,
): Promise<string | null> {
  const env = getEnv();
  const boss = new PgBoss({
    connectionString: env.DATABASE_URL,
    schema: 'pgboss',
    application_name: 'dealerflow-enqueue',
  });

  try {
    await boss.start();
    const options = queueOptions(QUEUES.leads);
    return await boss.send(
      QUEUES.leads,
      { tenantId, leadId, created },
      {
        // Idempotencia: el mismo lead no se notifica dos veces.
        singletonKey: `lead:${leadId}`,
        retryLimit: options.retryLimit,
        retryDelay: options.retryDelay,
        expireInSeconds: options.expireInSeconds,
      },
    );
  } finally {
    await boss.stop({ graceful: false }).catch(() => undefined);
  }
}