import { getEnv } from '@dealerflow/config';
import { closePool } from '@dealerflow/db';
import type { Job } from 'pg-boss';
import PgBoss from 'pg-boss';
import { LocalStorage, S3Storage, type Storage, QUEUES, QUEUE_OPTIONS, queueOptions } from '@dealerflow/core';
import { MAINTENANCE_CRON, PURGE_RATE_LIMITS_CRON, handleMaintenance } from './jobs/maintenance.js';
import { processMediaUpload, sweepStaleUploads } from './jobs/media.js';

/**
 * Bootstrap del worker.
 *
 * Proceso separado de la API a proposito: una llamada lenta a Mercado Libre no
 * puede bloquear el event loop de las requests de los usuarios. Es el unico
 * microservicio que el proyecto necesita hoy.
 */
const env = getEnv();
const storage = createStorage();

const boss = new PgBoss({
  connectionString: env.DATABASE_URL,
  schema: 'pgboss',
  application_name: 'dealerflow-worker',
  monitorStateIntervalSeconds: 30,
});

await boss.start();
console.log(`[worker] pg-boss arrancado (schema pgboss, ${env.NODE_ENV})`);

// --- Handlers --------------------------------------------------------------

for (const name of Object.keys(QUEUE_OPTIONS)) {
  await boss.work(name, { batchSize: 5 }, async (jobs: Job<unknown>[]) => {
    for (const job of jobs) {
      const started = Date.now();
      try {
        const result = await handleJob(name, job);
        console.log(`[worker] ${name} · ${job.id} · ok ${Date.now() - started}ms`, result ?? '');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[worker] ${name} · ${job.id} · fallo: ${message}`);
        throw error; // pg-boss aplica el retry policy
      }
    }
  });
}

// --- Cron ------------------------------------------------------------------

await boss.schedule(QUEUES.maintenance, MAINTENANCE_CRON, {
  kind: 'purge_sessions',
  name: 'purge-sessions-diario',
});

await boss.schedule(QUEUES.maintenance, PURGE_RATE_LIMITS_CRON, {
  kind: 'purge_rate_limits',
  name: 'purge-rate-limits-diario',
});

await boss.schedule(QUEUES.maintenance, '41 4 * * *', {
  kind: 'sweep_media',
  name: 'sweep-media-diario',
});

console.log(`[worker] colas activas: ${Object.keys(QUEUE_OPTIONS).join(', ')}`);

/**
 * Dispatcher. Cada modulo de dominio registra su handler aca.
 */
async function handleJob(queue: string, job: Job<unknown>): Promise<unknown> {
  switch (queue) {
    case QUEUES.media:
      return processMediaUpload(
        (job.data as { uploadId: string }).uploadId,
        (job.data as { tenantId: string }).tenantId,
        storage,
      );

    case QUEUES.leads:
      // TODO(leads.capture) · Fase 3
      return { skipped: true, reason: 'lead capture pendiente' };

    case QUEUES.mlSync:
      // TODO(ml.sync) · Fase 4
      return { skipped: true, reason: 'ml sync pendiente' };

    case QUEUES.igPublish:
      // TODO(ig.publish) · Fase 5
      return { skipped: true, reason: 'ig publish pendiente' };

    case QUEUES.maintenance: {
      const kind = (job.data as { kind?: string }).kind;
      if (kind === 'sweep_media') return { swept: await sweepStaleUploads() };
      return handleMaintenance(job);
    }

    default:
      throw new Error(`Cola sin handler: ${queue}`);
  }
}

function createStorage(): Storage {
  const hasS3 =
    Boolean(env.r2.accountId) &&
    Boolean(env.r2.accessKeyId) &&
    Boolean(env.r2.secretAccessKey) &&
    Boolean(env.r2.bucket);

  if (hasS3) {
    return new S3Storage({
      endpoint: `https://${env.r2.accountId}.r2.cloudflarestorage.com`,
      region: 'auto',
      bucket: env.r2.bucket as string,
      accessKeyId: env.r2.accessKeyId as string,
      secretAccessKey: env.r2.secretAccessKey as string,
      publicBaseUrl: env.r2.publicBaseUrl ?? null,
    });
  }

  return new LocalStorage('./.tmp/media', '/media');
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

export { queueOptions };