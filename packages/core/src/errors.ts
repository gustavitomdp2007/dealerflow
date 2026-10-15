/**
 * Errores de dominio. Cada uno trae un codigo estable y un status HTTP, para
 * que el error handler de la API pueda mapear sin `instanceof` sobre strings.
 */

export type ErrorCode =
  | 'bad_request'
  | 'validation_error'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'rate_limited'
  | 'tenant_not_resolved'
  | 'feature_not_available'
  | 'plan_limit_exceeded'
  | 'internal_error';

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  validation_error: 422,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  tenant_not_resolved: 404,
  feature_not_available: 403,
  plan_limit_exceeded: 402,
  internal_error: 500,
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: unknown;

  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = STATUS[code];
    this.details = details;
  }
}

export const badRequest = (m: string, d?: unknown) => new AppError('bad_request', m, d);
export const unauthorized = (m = 'No autenticado') => new AppError('unauthorized', m);
export const forbidden = (m = 'Sin permisos') => new AppError('forbidden', m);
export const notFound = (m = 'No encontrado') => new AppError('not_found', m);
export const conflict = (m: string) => new AppError('conflict', m);
export const validationError = (m: string, d?: unknown) =>
  new AppError('validation_error', m, d);
export const rateLimited = (m = 'Demasiadas solicitudes') =>
  new AppError('rate_limited', m);
export const featureNotAvailable = (feature: string) =>
  new AppError('feature_not_available', `La funcion '${feature}' no esta disponible en tu plan`);
export const planLimitExceeded = (limit: string, value: number, max: number) =>
  new AppError(
    'plan_limit_exceeded',
    `Limite del plan alcanzado: ${limit} (${value}/${max})`,
    { limit, value, max },
  );