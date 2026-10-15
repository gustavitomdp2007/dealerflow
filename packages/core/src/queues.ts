/**
 * Colas y politicas de reintento.
 *
 * Vive en `core` (y no en el worker) porque los dos extremos la necesitan: la
 * API encola, el worker procesa. Si la lista viviera en el worker, la API
 * tendria que depender de el para hacer una sola cosa.
 *
 * Reglas que se respetan en todos los handlers (docs/arquitectura.md §5):
 *  1. Idempotencia: `singletonKey` al enviar + `job_audit` unico por clave.
 *  2. Reintentos con backoff exponencial y jitter.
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
  /** Procesamiento de imagenes: variantes, AVIF/WebP, blurhash (Fase 2). */
  media: 'media.process',
  /** Sincronizacion con Mercado Libre (Fase 4). */
  mlSync: 'ml.sync',
  /** Publicacion en Instagram (Fase 5). */
  igPublish: 'ig.publish',
  /** Captura de leads entrantes: form, mail, webhooks (Fase 3). */
  leads: 'leads.capture',
  /** Mantenimiento: purgas, limpieza de sesiones, refresh de tokens. */
  maintenance: 'maintenance',
} as const;

export const QUEUE_OPTIONS: Record<string, QueueOptions> = {
  [QUEUES.media]: { retryLimit: 3, retryDelay: 10, expireInSeconds: 600 },
  [QUEUES.mlSync]: { retryLimit: 5, retryDelay: 30, expireInSeconds: 1800 },
  [QUEUES.igPublish]: { retryLimit: 4, retryDelay: 45, expireInSeconds: 900 },
  [QUEUES.leads]: { retryLimit: 5, retryDelay: 5, expireInSeconds: 300 },
  [QUEUES.maintenance]: { retryLimit: 2, retryDelay: 60, expireInSeconds: 3600 },
};

export function queueOptions(queue: string): QueueOptions {
  return QUEUE_OPTIONS[queue] ?? { retryLimit: 3, retryDelay: 30, expireInSeconds: 1800 };
}