import type { FastifyInstance } from 'fastify';
import {
  AppError,
  ValidationFailed,
  type ErrorCode,
} from '@dealerflow/core';
import { ZodError } from 'zod';

/**
 * Traduce errores a respuestas JSON consistentes.
 *
 * En produccion NUNCA se devuelve el stack ni el mensaje crudo de un error
 * inesperado: se devuelve un id de correlacion y el detalle va al log.
 */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error: unknown, request, reply) => {
    if (error instanceof ValidationFailed) {
      return reply.status(422).send({
        error: {
          code: 'validation_error',
          message: 'Datos invalidos',
          issues: error.issues.map((i) => ({
            path: i.path.join('.'),
            message: i.message,
          })),
        },
      });
    }

    if (error instanceof ZodError) {
      return reply.status(422).send({
        error: {
          code: 'validation_error',
          message: 'Datos invalidos',
          issues: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
      });
    }

    if (error instanceof AppError) {
      return reply.status(error.status).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      });
    }

    // Fastify: 400 por body/query malformado.
    const message = error instanceof Error ? error.message : 'Error desconocido';
    const status =
      typeof error === 'object' && error !== null && 'statusCode' in error
        ? Number((error as { statusCode?: number }).statusCode ?? 500)
        : 500;

    if (status >= 400 && status < 500) {
      return reply.status(status).send({
        error: { code: mapStatusToCode(status), message },
      });
    }

    const correlationId = `err_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    request.log.error({ err: error, correlationId }, 'error no controlado');

    return reply.status(500).send({
      error: {
        code: 'internal_error',
        message: 'Error interno',
        correlationId,
      },
    });
  });

  app.setNotFoundHandler((request, reply) => {
    void reply.status(404).send({
      error: { code: 'not_found', message: `Ruta no encontrada: ${request.method} ${request.url}` },
    });
  });
}

function mapStatusToCode(status: number): ErrorCode {
  switch (status) {
    case 400:
      return 'bad_request';
    case 401:
      return 'unauthorized';
    case 403:
      return 'forbidden';
    case 404:
      return 'not_found';
    case 409:
      return 'conflict';
    case 429:
      return 'rate_limited';
    default:
      return 'bad_request';
  }
}