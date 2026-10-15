import type { Job } from 'pg-boss';
import { z } from 'zod';
import { withPlatform } from '@dealerflow/db';
import { purgeExpiredSessions } from '@dealerflow/core';

/**
 * Jobs de mantenimiento.
 *
 * Son los unicos jobs que corren sin tenant: son globales de la plataforma.
 * Para todo lo demas (sync de ML, imagenes, leads) el payload SIEMPRE lleva
 * `tenantId` y el handler abre `withTenant`.
 */

const maintenancePayload = z.object({
  kind: z.enum(['purge_sessions', 'purge_rate_limits']),
});

export async function handleMaintenance(job: Job<unknown>): Promise<{
  purged: number;
}> {
  const payload = maintenancePayload.parse(job.data);

  const purged = await withPlatform(async (tx) => {
    if (payload.kind === 'purge_sessions') {
      return purgeExpiredSessions(tx);
    }
    // Las ventanas viejas ya no aplican: se borran en vez de crecer.
    const result = await tx.query(
      `DELETE FROM rate_limit_counters WHERE window_start < now() - interval '1 hour'`,
    );
    return result.rowCount ?? 0;
  });

  return { purged };
}

/** Cron diario: 03:17 (offset a proposito, para no pegarle al resto del mundo). */
export const MAINTENANCE_CRON = '17 3 * * *';
export const PURGE_RATE_LIMITS_CRON = '23 3 * * *';