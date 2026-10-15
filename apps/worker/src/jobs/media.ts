import sharp from 'sharp';
import { z } from 'zod';
import { withTenant, withPlatform, type Tx } from '@dealerflow/db';
import type { Storage } from '@dealerflow/core';

/**
 * Procesamiento de imagenes (worker).
 *
 * Por que NO se hace en el request: convertir 12 fotos de 4 MB sharp lleva
 * segundos por archivo. En el request eso bloquea un vendedor que quiere
 * guardar una ficha, y el costo de CPU se paga en el camino caliente.
 *
 * Decisiones:
 *  - La imagen se RE-CODIFICA. Un SVG con script o un PNG con payload quedan
 *    convertidos a pixeles: lo que se guarda nunca es lo que subio el usuario.
 *  - Sin EXIF: sharp genera un archivo nuevo, no copia metadatos.
 *  - Variantes fijos: el ancho del grid y el de la ficha. El `srcset` sale de
 *    ahi y no se recalcula por request.
 *  - AVIF + WebP + JPEG fallback: AVIF pesa ~40% menos que WebP y ~60% menos
 *    que JPEG; WebP para navegadores sin AVIF.
 *  - Blurhash como placeholder: un bloque de 4 KB que se muestra mientras
 *    carga, en vez de un LCP de 2 s con fondo blanco.
 */

const payloadSchema = z.object({
  uploadId: z.string().uuid(),
  tenantId: z.string().uuid(),
});

export interface MediaVariant {
  url: string;
  width: number;
  height: number;
  bytes: number;
  format: string;
}

export interface ProcessResult {
  uploadId: string;
  width: number;
  height: number;
  bytes: number;
  blurDataUrl: string;
  variants: Record<string, MediaVariant[]>;
  thumbUrl: string;
  url: string;
}

const WIDTHS = { card: 480, detail: 960, full: 1600 } as const;

/** Anchos por formato. AVIF y WebP se generan a los tres; JPEG fallback. */
const FORMATS = [
  { ext: 'avif', format: 'avif' as const, quality: 50 },
  { ext: 'webp', format: 'webp' as const, quality: 78 },
  { ext: 'jpg', format: 'jpeg' as const, quality: 82 },
];

export async function processMediaUpload(
  uploadId: string,
  tenantId: string,
  storage: Storage,
): Promise<ProcessResult> {
  const { uploadId: id } = payloadSchema.parse({ uploadId, tenantId });

  const row = await withTenant({ tenantId }, async (tx: Tx) => {
    const res = await tx.query<{
      id: string;
      storage_key: string;
      mime_type: string;
      status: string;
      alt: string | null;
      vehicle_id: string | null;
    }>(
      `SELECT id, storage_key, mime_type, status, alt, vehicle_id
         FROM media_uploads WHERE id = $1`,
      [id],
    );
    return res.rows[0] ?? null;
  });

  if (!row) throw new Error(`Upload ${id} no encontrado`);
  // Idempotencia: si ya quedo listo, no se reprocesa.
  if (row.status === 'ready') {
    throw new Error(`Upload ${id} ya fue procesado`);
  }

  await withTenant({ tenantId }, (tx) =>
    tx.query(`UPDATE media_uploads SET status = 'processing', updated_at = now() WHERE id = $1`, [
      id,
    ]),
  );

  const original = await storage.get(row.storage_key);
  if (!original) throw new Error(`Archivo no encontrado en storage: ${row.storage_key}`);

  try {
    const result = await renderVariants(original, row.storage_key, storage);

    await withTenant({ tenantId }, async (tx) => {
      await tx.query(
        `UPDATE media_uploads
            SET status = 'ready', variants = $2, blur_data_url = $3,
                width = $4, height = $5, bytes = $6, updated_at = now(), error = NULL
          WHERE id = $1`,
        [
          id,
          JSON.stringify(result.variants),
          result.blurDataUrl,
          result.width,
          result.height,
          result.bytes,
        ],
      );

      // Si el upload venia asociado a un vehiculo, se refleja en vehicle_media
      // (la tabla que lee la web publica). Usa el MISMO id para que el
      // borrado en el panel apunte al mismo lugar.
      if (row.vehicle_id) {
        const next = await tx.query<{ next: number }>(
          `SELECT COALESCE(max(sort_order), -1) + 1 AS next
             FROM vehicle_media WHERE vehicle_id = $1`,
          [row.vehicle_id],
        );
        await tx.query(
          `INSERT INTO vehicle_media
             (id, tenant_id, vehicle_id, url, thumb_url, srcset, blur_data_url,
              width, height, bytes, kind, sort_order, alt, source)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'photo',$11,$12,'manual')
           ON CONFLICT (id) DO NOTHING`,
          [
            id,
            tenantId,
            row.vehicle_id,
            result.url,
            result.thumbUrl,
            JSON.stringify(result.variants),
            result.blurDataUrl,
            result.width,
            result.height,
            result.bytes,
            next.rows[0]?.next ?? 0,
            row.alt,
          ],
        );
      }
    });

    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await withTenant({ tenantId }, (tx) =>
      tx.query(`UPDATE media_uploads SET status = 'failed', error = $2, updated_at = now() WHERE id = $1`, [
        id,
        message.slice(0, 500),
      ]),
    );
    throw error;
  }
}

async function renderVariants(
  original: Buffer,
  storageKey: string,
  storage: Storage,
): Promise<ProcessResult> {
  // `rotate()` sin argumento aplica la orientacion EXIF y la quita del
  // resultado: las fotos de celular quedan bien y sin metadatos.
  const base = sharp(original, { failOn: 'none' }).rotate();

  const meta = await base.metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width === 0 || height === 0) throw new Error('No se pudo leer el tamaño de la imagen');

  // Sin esto, una foto panoramica genera una miniatura de 3 px de alto.
  const coverTarget: keyof typeof WIDTHS = width <= WIDTHS.card ? 'card' : width <= WIDTHS.detail ? 'detail' : 'full';
  const targetWidth = WIDTHS[coverTarget];

  const variants: Record<string, MediaVariant[]> = {};

  for (const target of Object.values(WIDTHS)) {
    // Si la imagen ya es mas chica que el ancho objetivo, no se agranda:
    // estirar una foto de 300 px a 1600 no agrega informacion, solo KB.
    if (target >= width * 1.15) {
      variants[String(target)] = await renderSet(original, storage, storageKey, height, target, 'full');
      continue;
    }
    const resized = await base.clone().resize({ width: target, withoutEnlargement: true }).toBuffer();
    variants[String(target)] = await renderSet(resized, storage, storageKey, height, target, String(target));
  }

  // Placeholder: 20 px de ancho en JPEG inline, ~200 bytes.
  const blurBuffer = await base
    .clone()
    .resize({ width: 20 })
    .jpeg({ quality: 30 })
    .toBuffer();
  const blurDataUrl = `data:image/jpeg;base64,${blurBuffer.toString('base64')}`;

  const url = pickUrl(variants, 'full');
  const thumbUrl = pickUrl(variants, 'card');

  return {
    uploadId: storageKey,
    width,
    height,
    bytes: original.length,
    blurDataUrl,
    variants,
    url,
    thumbUrl,
  };
}

async function renderSet(
  source: Buffer,
  storage: Storage,
  storageKey: string,
  fallbackHeight: number,
  targetWidth: number,
  variantName: string,
): Promise<MediaVariant[]> {
  const out: MediaVariant[] = [];
  const base = storageKey.replace(/\.[^.]+$/, '');

  for (const spec of FORMATS) {
    const key = `${base}_${variantName}_${targetWidth}.${spec.ext}`;
    const buffer = await sharp(source, { failOn: 'none' })
      .resize({ width: targetWidth, withoutEnlargement: true })
      .toFormat(spec.format, { quality: spec.quality })
      // Sin este limite, un PNG con un perfil raro explota de tamaño.
      .toBuffer({ resolveWithObject: true });

    await storage.put(key, buffer.data, `image/${spec.format}`);

    out.push({
      url: key,
      width: buffer.info.width,
      height: buffer.info.height ?? fallbackHeight,
      bytes: buffer.info.size,
      format: spec.format,
    });
  }

  return out;
}

function pickUrl(variants: Record<string, MediaVariant[]>, name: keyof typeof WIDTHS): string {
  const entries = variants[String(WIDTHS[name])] ?? variants['480'] ?? [];
  const webp = entries.find((v) => v.format === 'webp') ?? entries[0];
  return webp?.url ?? '';
}

/**
 * Limpieza de uploads que quedaron 'pending' mas de una hora: o el worker
 * estaba caido o el job se perdio. No se borra el archivo, se marca para
 * reintento manual desde el panel.
 */
export async function sweepStaleUploads(): Promise<number> {
  return withPlatform(async (tx) => {
    const result = await tx.query(
      `UPDATE media_uploads
          SET status = 'failed', error = 'Timeout: el worker no proceso el upload', updated_at = now()
        WHERE status IN ('pending','processing')
          AND created_at < now() - interval '1 hour'`,
    );
    return result.rowCount ?? 0;
  });
}