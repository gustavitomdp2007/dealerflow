import { getEnv } from '@dealerflow/config';
import { z } from 'zod';

/**
 * Validacion de entrada. Todo lo que entra al sistema por un borde (body,
 * query, params, webhook) pasa por un schema de Zod. No hay ningun
 * `req.body as SomeType` en el codigo.
 */

export class ValidationFailed extends Error {
  readonly issues: z.ZodIssue[];
  constructor(issues: z.ZodIssue[]) {
    super('Datos invalidos');
    this.name = 'ValidationFailed';
    this.issues = issues;
  }
}

export function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new ValidationFailed(result.error.issues);
  }
  return result.data;
}

// --- Esquemas reutilizables -------------------------------------------------

export const uuidSchema = z.string().uuid();

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(5)
  .max(254)
  .email('Email invalido');

export const passwordSchema = z
  .string()
  .min(10, 'La contrasena debe tener al menos 10 caracteres')
  .max(200, 'Contrasena demasiado larga');

export const nameSchema = z.string().trim().min(1).max(120);

/**
 * Telefono: guardamos solo digitos. El formato crudo (AR, +54, espacios) se
 * normaliza a la comparacion, pero en la base va el digito para que el dedupe
 * y los indices no dependan de como lo escribio el usuario.
 */
export const phoneSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/\D/g, ''))
  .refine((digits) => digits.length >= 8 && digits.length <= 15, {
    message: 'Telefono invalido: se esperan entre 8 y 15 digitos',
  });

/** Slug de dominio: sin mayusculas, sin caracteres raros, sin reservar palabras. */
export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(63)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, 'Slug invalido: solo letras, numeros y guiones')
  .refine((v) => !v.startsWith('-') && !v.endsWith('-'), 'Slug invalido');

/**
 * Normaliza un telefono argentino al formato de 11 digitos con prefijo 9, que
 * es como se guardan los moviles y como se hace el dedupe de leads.
 *
 * Argentina movio el 15 al principio del numero en 2014:
 *   011 15-1234-5678  ->  9 11 1234 5678
 *
 * Se aceptan indistintamente: con o sin 54, con o sin el 0 inicial, con o
 * sin el 15 legacy, y con cualquier separador.
 */
export function normalizeArPhone(raw: string): string {
  let d = raw.replace(/\D/g, '');

  // Codigo de pais.
  if (d.startsWith('54') && d.length > 10) d = d.slice(2);

  // Prefijo de area (011 -> 11).
  if (d.startsWith('0')) d = d.slice(1);

  // El "15" legacy va despues del area: 11 15 12345678 -> 11 12345678.
  if (d.startsWith('11') && d.length === 12) d = d.slice(0, 2) + d.slice(4);

  // Moviles llevan el 9 adelante.
  if (d.length === 10) d = `9${d}`;

  return d;
}

/** Cookie de sesion: los atributos por defecto ya son los seguros. */
export function sessionCookieOptions(expiresAt: Date) {
  const env = getEnv();
  return {
    httpOnly: true,
    secure: env.isProduction,
    sameSite: 'lax' as const,
    path: '/',
    domain: env.COOKIE_DOMAIN || undefined,
    expires: expiresAt,
  };
}

export function csrfCookieOptions() {
  const env = getEnv();
  return {
    // Legible por JS a proposito: es un double-submit token, no un secreto
    // que proteja algo por si mismo.
    httpOnly: false,
    secure: env.isProduction,
    sameSite: 'lax' as const,
    path: '/',
    domain: env.COOKIE_DOMAIN || undefined,
  };
}