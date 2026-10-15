import { z } from 'zod';
import { normalizeArPhone } from '../validate.js';

/**
 * Esquemas de borde del catalogo.
 *
 * Regla del proyecto: NADA entra a la base sin pasar por uno de estos. Se
 * definen aca (y no en los routes) para que el worker, el importador de ML y
 * los scripts compartan exactamente la misma validacion.
 */

export const FUEL_OPTIONS = ['nafta', 'gasoil', 'hibrido', 'electrico', 'gnc', 'etanol'] as const;
export const TRANSMISSION_OPTIONS = ['automatica', 'manual', 'cvt', 'secuencial'] as const;
export const BODY_OPTIONS = [
  'sedan',
  'suv',
  'pickup',
  'hatchback',
  'coupe',
  'convertible',
  'utilitario',
  'minivan',
  'furgon',
] as const;
export const COLOR_OPTIONS = [
  'blanco',
  'negro',
  'gris',
  'plateado',
  'rojo',
  'azul',
  'verde',
  'bebe',
  'dorado',
  'naranja',
] as const;

export const vehicleStatusValues = [
  'draft',
  'published',
  'reserved',
  'sold',
  'inactive',
] as const;

/** Lo que el dealer completa a mano. Lo que viene de ML se mapea aparte. */
export const vehicleCreateSchema = z.object({
  title: z.string().trim().min(5).max(160),
  brand: z.string().trim().min(1).max(60),
  model: z.string().trim().min(1).max(60),
  version: z.string().trim().max(80).optional(),
  year: z.coerce.number().int().min(1900).max(new Date().getFullYear() + 2),
  price: z.coerce.number().nonnegative().max(999_999_999),
  currency: z.string().trim().length(3).default('ARS'),
  km: z.coerce.number().int().nonnegative().max(2_000_000).default(0),
  fuel: z.enum(FUEL_OPTIONS).optional(),
  transmission: z.enum(TRANSMISSION_OPTIONS).optional(),
  bodyType: z.enum(BODY_OPTIONS).optional(),
  doors: z.coerce.number().int().min(2).max(7).optional(),
  color: z.enum(COLOR_OPTIONS).optional(),
  location: z.string().trim().max(80).optional(),
  description: z.string().trim().max(8000).optional(),
  highlights: z.array(z.string().trim().min(2).max(120)).max(12).default([]),
  attributes: z.record(z.string(), z.unknown()).default({}),
  isFeatured: z.boolean().default(false),
  stockCode: z.string().trim().max(40).optional(),
  vin: z.string().trim().toUpperCase().max(20).optional(),
  status: z.enum(vehicleStatusValues).default('draft'),
});

export const vehicleUpdateSchema = vehicleCreateSchema.partial().extend({
  status: z.enum(vehicleStatusValues).optional(),
});

export type VehicleCreate = z.infer<typeof vehicleCreateSchema>;

/**
 * Filtros del catalogo publico.
 *
 * Todo vive en la query string: es compartible, indexable y sobrevive al
 * refresh y al boton "atras". La paginacion se resuelve en Fase 2 con keyset.
 */
export const catalogQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  brand: z.array(z.string().trim().max(60)).max(12).optional(),
  model: z.array(z.string().trim().max(60)).max(20).optional(),
  yearMin: z.coerce.number().int().min(1900).max(2100).optional(),
  yearMax: z.coerce.number().int().min(1900).max(2100).optional(),
  priceMin: z.coerce.number().nonnegative().optional(),
  priceMax: z.coerce.number().nonnegative().optional(),
  fuel: z.array(z.enum(FUEL_OPTIONS)).max(6).optional(),
  transmission: z.array(z.enum(TRANSMISSION_OPTIONS)).max(4).optional(),
  bodyType: z.array(z.enum(BODY_OPTIONS)).max(9).optional(),
  color: z.enum(COLOR_OPTIONS).optional(),
  featured: z.coerce.boolean().optional(),
  sort: z.enum(['price_asc', 'price_desc', 'year_desc', 'km_asc', 'newest']).default('newest'),
  page: z.coerce.number().int().min(1).max(500).default(1),
  perPage: z.coerce.number().int().min(6).max(60).default(12),
});

export type CatalogQuery = z.infer<typeof catalogQuerySchema>;

export const LEAD_SOURCES = [
  'web',
  'whatsapp',
  'instagram',
  'mercadolibre',
  'manual',
  'phone',
  'other',
] as const;

export type LeadSource = (typeof LEAD_SOURCES)[number];

/** Lead publico. Validado en el mismo borde que el resto. */
export const leadCreateSchema = z.object({
  contactName: z.string().trim().min(2).max(120),
  phone: z
    .string()
    .trim()
    .min(6)
    .max(40)
    .transform((v) => normalizeArPhone(v))
    .refine((v) => v.length >= 8, 'Telefono invalido'),
  email: z.string().trim().toLowerCase().email().max(254).optional().or(z.literal('')),
  message: z.string().trim().max(2000).optional(),
  vehicleId: z.string().uuid().optional(),
  source: z.enum(LEAD_SOURCES).default('web'),
  consent: z.literal(true, {
    errorMap: () => ({ message: 'Necesitamos tu aceptacion para poder contactarte' }),
  }),
  // Anti-bot: si viene relleno, es un bot.
  website: z.string().max(0).optional(),
  utm: z.record(z.string(), z.string().max(200)).optional(),
});

/** Publicacion en Instagram (Fase 5). */
export const igPublishSchema = z.object({
  vehicleId: z.string().uuid(),
  mediaUploadId: z.string().uuid(),
  caption: z.string().trim().min(10).max(2200).optional(),
  mediaType: z.enum(['IMAGE', 'REELS', 'CAROUSEL']).default('IMAGE'),
});

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/** ARS sin decimales, como lo escribe un dealer. */
export function formatArs(amount: number): string {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 0,
  }).format(amount);
}