import { withSystem } from '@dealerflow/db';

/**
 * Rate limiting para integraciones externas.
 *
 * Token bucket guardado en Postgres. Es el mismo criterio que el rate limit de
 * la API: cero dependencias mientras el volumen sea bajo.
 *
 * Por que NO usamos el rate limit nativo de Mercado Libre como control: los
 * limites de la API cambian sin aviso y sin notificacion. Un bucket propio,
 * conservador, con la lectura dinamica de las cabeceras de cuota, evita que un
 * cambio upstream nos deje sin API a mitad de un import.
 */

export interface BucketOptions {
  /** Capacidad: cuantos pedidos se permiten de golpe. */
  capacity: number;
  /** Cuantos tokens se reponen por segundo. */
  refillPerSecond: number;
}

export interface RateBudget {
  /** Traer un token. Devuelve false si no hay cuota. */
  take(): Promise<boolean>;
  /** Actualizar la capacidad segun lo que la API remoto reporte. */
  observe(remaining: number | null, resetAt: Date | null): void;
  /** Headers para responder al usuario con la cuota real. */
  snapshot(): { limit: number; remaining: number };
}

export const DEFAULT_BUCKETS: Record<string, BucketOptions> = {
  mercadolibre: { capacity: 10, refillPerSecond: 2 },
  instagram: { capacity: 20, refillPerSecond: 1 },
  mercadopago: { capacity: 15, refillPerSecond: 2 },
};

/**
 * Un bucket por (tenant, provider). El estado vive en memoria del worker, no
 * en la base: si el worker reinicia, el bucket se llena solo, y con el
 * singletonKey de pg-boss ya hay garantia de que no se dupliquen jobs
 * concurrentes del mismo tenant.
 */
const buckets = new Map<string, BucketState>();

interface BucketState {
  tokens: number;
  updatedAt: number;
  capacity: number;
  refillPerSecond: number;
  observedRemaining: number | null;
  observedUntil: number | null;
}

function key(tenantId: string, provider: string): string {
  return `${tenantId}:${provider}`;
}

export function getRateBudget(
  tenantId: string,
  provider: keyof typeof DEFAULT_BUCKETS | string,
  options?: BucketOptions,
): RateBudget {
  const cfg = options ?? DEFAULT_BUCKETS[provider] ?? { capacity: 10, refillPerSecond: 1 };
  const k = key(tenantId, provider);

  let state = buckets.get(k);
  if (!state) {
    state = {
      tokens: cfg.capacity,
      updatedAt: Date.now(),
      capacity: cfg.capacity,
      refillPerSecond: cfg.refillPerSecond,
      observedRemaining: null,
      observedUntil: null,
    };
    buckets.set(k, state);
  }

  return {
    async take(): Promise<boolean> {
      refill(state);
      if (state.observedRemaining !== null && state.observedUntil !== null) {
        if (Date.now() < state.observedUntil) {
          if (state.observedRemaining <= 0) return false;
          state.observedRemaining -= 1;
        } else {
          state.observedRemaining = null;
        }
      }

      if (state.tokens < 1) return false;
      state.tokens -= 1;
      return true;
    },

    observe(remaining: number | null, resetAt: Date | null): void {
      if (remaining === null) return;
      state.observedRemaining = Math.max(0, Math.min(remaining, state.capacity * 2));
      state.observedUntil = resetAt?.getTime() ?? Date.now() + 60_000;
    },

    snapshot() {
      refill(state);
      return { limit: state.capacity, remaining: Math.floor(state.tokens) };
    },
  };
}

function refill(state: BucketState): void {
  const now = Date.now();
  const elapsed = (now - state.updatedAt) / 1000;
  if (elapsed <= 0) return;
  state.tokens = Math.min(state.capacity, state.tokens + elapsed * state.refillPerSecond);
  state.updatedAt = now;
}

/**
 * Backoff exponencial con jitter.
 *
 * El jitter es lo que evita el stampede: sin el, diez jobs que reciben un 429
 * al mismo tiempo reintentan al mismo tiempo y vuelven a caer juntos.
 */
export function backoffDelayMs(attempt: number, base = 1000, cap = 60_000): number {
  const exponential = Math.min(cap, base * 2 ** Math.max(0, attempt - 1));
  const jitter = exponential * 0.25 * Math.random();
  return Math.round(exponential + jitter);
}

export async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Registro de llamadas, para auditar uso de API por tenant. */
export async function recordIntegrationCall(
  tenantId: string,
  provider: string,
  outcome: 'ok' | 'error' | 'rate_limited',
  meta: Record<string, unknown> = {},
): Promise<void> {
  await withSystem(async (tx) => {
    await tx.query(
      `INSERT INTO job_audit (tenant_id, queue, job_name, status, result)
       VALUES ($1, $2, $3, 'success', $4)`,
      [
        tenantId,
        `integration:${provider}`,
        `call:${outcome}`,
        JSON.stringify(meta),
      ],
    );
  });
}