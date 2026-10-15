import { getEnv } from '@dealerflow/config';
import { closePool } from '@dealerflow/db';
import type { Job } from 'pg-boss';
import { QUEUES, QUEUE_OPTIONS, createBoss } from './queues.js';
import { MAINTENANCE_CRON, PURGE_RATE_LIMITS_CRON, handleMaintenance } from './jobs/maintenance.js';

/**
 * Bootstrap del worker.
 *
 * Proceso separado de la API a proposito: una llamada lenta a Mercado Libre no
 * puede bloquear el event loop de las requests de los usuarios. Es el unico
 * microservicio que el proyecto necesita hoy.
 */
const env = getEnv();
const boss = createBoss();

await boss.start();
console.log(`[worker] pg-boss arrancado (schema pgboss, ${env.NODE_ENV})`);

// --- Handlers --------------------------------------------------------------

for (const [name, options] of Object.entries(QUEUE_OPTIONS)) {
  await boss.work(name, { batchSize: 10 }, async (jobs: Job<unknown>[]) => {
    for (const job of jobs) {
      const started = Date.now();
      try {
        const result = await handleJob(name, job);
        console.log(`[worker] ${name} Â· ${job.id} Â· ok ${Date.now() - started}ms`);
        void result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[worker] ${name} Â· ${job.id} Â· fallo: ${message}`);
        throw error; // pg-boss aplica el retry policy
      }
    }
  });
  void options;
}

await boss.schedule(QUEUES.maintenance, MAINTENANCE_CRON, {
  kind: 'purge_sessions',
  name: 'purge-sessions-diario',
});

await boss.schedule(QUEUES.maintenance, PURGE_RATE_LIMITS_CRON, {
  kind: 'purge_rate_limits',
  name: 'purge-rate-limits-diario',
});

console.log(`[worker] colas activas: ${Object.keys(QUEUE_OPTIONS).join(', ')}`);

/**
 * Dispatcher. Cada modulo de dominio (vehiculos, ML, IG, leads) va registrando
 * su handler aca a medida que se implementen las fases.
 */
async function handleJob(queue: string, job: Job<unknown>): Promise<unknown> {
  switch (queue) {
    case QUEUES.maintenance:
      return handleMaintenance(job);

    // Fase 2
    case QUEUES.media:
      // TODO(media.process): sharp -> thumbs + avif/webp + blurhash
      return { skipped: true, reason: 'media processor pendiente (Fase 2)' };

    // Fase 3
    case QUEUES.leads:
      // TODO(leads.capture): dedupe + creacion + notificacion
      return { skipped: true, reason: 'lead capture pendiente (Fase 3)' };

    // Fase 4
    case QUEUES.mlSync:
      // TODO(ml.sync): import + diff + upsert, con rate limit por tenant
      return { skipped: true, reason: 'ml sync pendiente (Fase 4)' };

    // Fase 5
    case QUEUES.igPublish:
      // TODO(ig.publish): container + media_publish
      return { skipped: true, reason: 'ig publish pendiente (Fase 5)' };

    default:
      throw new Error(`Cola sin handler: ${queue}`);
  }
}

// --- Cierre ordenado -------------------------------------------------------

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[worker] ${signal} recibido, cerrando...`);

  const force = setTimeout(() => {
    console.error('[worker] cierre forzado tras 15s');
    process.exit(1);
  }, 15_000);
  force.unref();

  try {
    await boss.stop({ graceful: true, timeout: 10_000 });
    await closePool();
    console.log('[worker] cierre limpio');
    process.exit(0);
  } catch (error) {
    console.error('[worker] error en el cierre', error);
    process.exit(1);
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));