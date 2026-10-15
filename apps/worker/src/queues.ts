import PgBoss from 'pg-boss';
import { getEnv } from '@dealerflow/config';
import { closePool } from '@dealerflow/db';

/**
 * Colas de jobs.
 *
 * pg-boss corre DENTRO de Postgres: no hay Redis, ni otra base, ni otra
 * factura. Cada cola tiene su retry policy y su expiracion, para que un job
 * que falla no quede retenido para siempre.
 *
 * Reglas que se respetan en todos los handlers (ver docs/arquitectura.md §5):
 *  1. Idempotencia: `singletonKey` en el envio + `job_audit` unico por clave.
 *  2. Reintentos con backoff exponencial, y dead letter al ultimo intento.
 *  3. Nunca llamar a una API externa desde un request HTTP.
 */
export interface QueueOptions {
  /** Intentos totales, incluyendo el primero. */
  retryLimit: number;
  /** Espera inicial entre reintentos; pg-boss aplica el backoff exponencial. */
  retryDelay: number;
  /** Un job que nadie reclama en X ms pasa a "expired" y se puede purgar. */
  expireInSeconds: number;
}

export const QUEUES = {
  /** Sincronizacion con Mercado Libre (Fase 4). */
  mlSync: 'ml.sync',
  /** Publicacion en Instagram (Fase 5). */
  igPublish: 'ig.publish',
  /** Procesamiento de imagenes: thumbnails, AVIF/WebP, blurhash (Fase 2). */
  media: 'media.process',
  /** Captura de leads entrantes: form, mail, webhooks (Fase 3). */
  leads: 'leads.capture',
  /** Mantenimiento: purgas, limpieza de sesiones, refresh de tokens. */
  maintenance: 'maintenance',
} as const;

export const QUEUE_OPTIONS: Record<string, QueueOptions> = {
  [QUEUES.mlSync]: { retryLimit: 5, retryDelay: 30, expireInSeconds: 60 * 30 },
  [QUEUES.igPublish]: { retryLimit: 4, retryDelay: 45, expireInSeconds: 60 * 15 },
  [QUEUES.media]: { retryLimit: 3, retryDelay: 10, expireInSeconds: 60 * 10 },
  [QUEUES.leads]: { retryLimit: 5, retryDelay: 5, expireInSeconds: 60 * 5 },
  [QUEUES.maintenance]: { retryLimit: 2, retryDelay: 60, expireInSeconds: 60 * 60 },
};

export function createBoss(): PgBoss {
  const env = getEnv();
  return new PgBoss({
    connectionString: env.DATABASE_URL,
    schema: 'pgboss',
    application_name: 'dealerflow-worker',
    monitorStateIntervalSeconds: 30,
  });
}

/**
 * Encola un job de forma segura desde cualquier parte del sistema. Los
 * reintentos y la dead letter los maneja pg-boss; acalo solo se normaliza.
 *
 * `singletonKey` evita que dos envios del mismo trabajo queden en vuelo a la
 * vez (por ejemplo, dos usuarios tocando "sincronizar" a la vez).
 */
export async function enqueue<T extends Record<string, unknown>>(
  boss: PgBoss,
  queue: string,
  payload: T,
  options: { singletonKey?: string; retryLimit?: number; startAfter?: Date } = {},
): Promise<string | null> {
  return boss.send(queue, payload, {
    retryLimit: options.retryLimit ?? QUEUE_OPTIONS[queue]?.retryLimit ?? 3,
    retryDelay: QUEUE_OPTIONS[queue]?.retryDelay ?? 30,
    expireInSeconds: QUEUE_OPTIONS[queue]?.expireInSeconds ?? 1800,
    ...(options.singletonKey ? { singletonKey: options.singletonKey } : {}),
    ...(options.startAfter ? { startAfter: options.startAfter } : {}),
  });
}

export { closePool };