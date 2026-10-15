import { getRateBudget, backoffDelayMs, sleep, type RateBudget } from './rate-limit.js';

/**
 * Cliente HTTP para APIs de terceros.
 *
 * Concentra en un solo lugar las garantias que exigimos a las integraciones:
 *
 *  1. Nunca se llama desde un request HTTP: solo desde el worker.
 *  2. Rate limit por tenant con backoff exponencial y jitter.
 *  3. Idempotencia: los headers `Idempotency-Key` se pasan cuando la API los
 *     soporta, y las operaciones de escritura nunca se reintentan a ciegas
 *     (un PUT duplicado puede cobrar dos veces).
 *  4. Lee la quota que devuelve la API y ajusta el bucket.
 *  5. Timeouts always: una llamada colgada no puede trabar el worker entero.
 */

export class IntegrationError extends Error {
  constructor(
    message: string,
    readonly provider: string,
    readonly status: number,
    readonly retryable: boolean,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = 'IntegrationError';
  }
}

export interface ExternalRequest {
  url: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  body?: unknown;
  tenantId: string;
  provider: string;
  /** Permite ajustar la cuota segun lo que la API reporte. */
  budget?: RateBudget;
  timeoutMs?: number;
  /** Operaciones de escritura: se reintentan solo con 429/5xx. */
  idempotent?: boolean;
}

const DEFAULT_TIMEOUT = 20_000;
const MAX_ATTEMPTS = 5;

/**
 * `Idempotency-Key` solo para operaciones de escritura: volver a intentarlas
 * no debe duplicar el efecto. En lecturas no aplica y solo agrega ruido.
 */
function idempotencyHeaders(write: boolean, key?: string): Record<string, string> {
  if (!write) return {};
  return { 'Idempotency-Key': key ?? crypto.randomUUID() };
}

export async function externalFetch<T = unknown>(req: ExternalRequest): Promise<T> {
  const budget = req.budget ?? getRateBudget(req.tenantId, req.provider);
  const isWrite = req.method !== 'GET';
  const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT;

  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    if (!(await budget.take())) {
      // Sin cuota: no es un error de la API, es nuestro. Se lanza para que el
      // worker reintente con su propia politica.
      throw new IntegrationError(
        `Sin cuota para ${req.provider} (intento ${attempt})`,
        req.provider,
        429,
        true,
      );
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const headers: Record<string, string> = {
        accept: 'application/json',
        ...idempotencyHeaders(isWrite),
        ...req.headers,
      };
      if (req.body !== undefined && !headers['content-type']) {
        headers['content-type'] = 'application/json';
      }

      const response = await fetch(req.url, {
        method: req.method,
        headers,
        body: req.body === undefined ? undefined : JSON.stringify(req.body),
        signal: controller.signal,
      });

      // Ajuste dinamico segun la cuota que reporta el proveedor.
      budget.observe(remainingFrom(response.headers), resetAtFrom(response.headers));

      if (response.status === 429 || response.status >= 500) {
        const retryAfter = retryAfterMs(response.headers);
        await sleep(retryAfter ?? backoffDelayMs(attempt));
        throw new IntegrationError(
          `${req.provider} ${req.method} ${response.status}`,
          req.provider,
          response.status,
          true,
        );
      }

      if (!response.ok) {
        const body = await safeJson(response);
        // 4xx (salvo 429) es un error nuestro o del cliente: reintentar no
        // arregla nada y puede dejar efectos a medias.
        throw new IntegrationError(
          `${req.provider} ${req.method} ${response.status}: ${describe(body)}`,
          req.provider,
          response.status,
          false,
          body,
        );
      }

      if (response.status === 204) return undefined as T;
      return (await safeJson(response)) as T;
    } catch (error) {
      clearTimeout(timer);

      if (error instanceof IntegrationError) {
        lastError = error;
        if (!error.retryable) throw error;
        // Una escritura no idempotente no se reintenta: no sabemos en que
        // estado quedo la operacion remota.
        if (isWrite && error.status !== 429 && req.idempotent === false) throw error;
      } else {
        lastError =
          error instanceof Error && error.name === 'AbortError'
            ? new IntegrationError(`Timeout en ${req.provider}`, req.provider, 504, true)
            : error instanceof Error
              ? error
              : new Error(String(error));
        await sleep(backoffDelayMs(attempt));
      }
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError ?? new IntegrationError(`Fallo ${req.provider}`, req.provider, 500, false);
}

function remainingFrom(headers: Headers): number | null {
  // Mercado Libre y Meta exponen la cuota en cabeceras distintas.
  const candidates = [
    headers.get('x-ratelimit-remaining'),
    headers.get('x-business-use-case-usage'),
    headers.get('x-app-usage'),
  ];
  for (const value of candidates) {
    if (!value) continue;
    const parsed = Number.parseFloat(value.split(',')[0] ?? '');
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function resetAtFrom(headers: Headers): Date | null {
  const reset = headers.get('x-ratelimit-reset') ?? headers.get('retry-after');
  if (!reset) return null;
  const seconds = Number.parseInt(reset, 10);
  if (Number.isFinite(seconds)) return new Date(Date.now() + seconds * 1000);
  const asDate = new Date(reset);
  return Number.isNaN(asDate.getTime()) ? null : asDate;
}

function retryAfterMs(headers: Headers): number | null {
  const value = headers.get('retry-after');
  if (!value) return null;
  const seconds = Number.parseInt(value, 10);
  return Number.isFinite(seconds) ? Math.min(seconds * 1000, 120_000) : null;
}

async function safeJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text.slice(0, 500);
  }
}

function describe(body: unknown): string {
  if (typeof body === 'string') return body.slice(0, 200);
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    const message = record['message'] ?? record['error'];
    if (typeof message === 'string') return message;
  }
  return 'sin detalle';
}