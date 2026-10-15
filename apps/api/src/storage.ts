import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { getEnv } from '@dealerflow/config';
import { LocalStorage, S3Storage, type Storage } from '@dealerflow/core';

/**
 * Factory de storage.
 *
 * Se elige el driver por la config: si hay credenciales de R2/S3, se usa ese;
 * si no, disco local. La app nunca pregunta cual es: recibe la interfaz.
 */

let cached: Storage | undefined;

export function createStorage(): Storage {
  if (cached) return cached;
  cached = build();
  return cached;
}

function build(): Storage {
  const env = getEnv();
  const root = resolve(env.NODE_ENV === 'production' ? '/var/lib/dealerflow/media' : './.tmp/media');

  const hasS3 =
    Boolean(env.r2.accountId) &&
    Boolean(env.r2.accessKeyId) &&
    Boolean(env.r2.secretAccessKey) &&
    Boolean(env.r2.bucket);

  if (hasS3) {
    const endpoint = `https://${env.r2.accountId}.r2.cloudflarestorage.com`;
    return new S3Storage({
      endpoint,
      region: 'auto',
      bucket: env.r2.bucket as string,
      accessKeyId: env.r2.accessKeyId as string,
      secretAccessKey: env.r2.secretAccessKey as string,
      publicBaseUrl: env.r2.publicBaseUrl ?? null,
    });
  }

  void mkdir(root, { recursive: true }).catch(() => undefined);

  // En dev se sirve el archivo desde la propia API: el mismo origen y una
  // ruta dedicada, para no exponer el disco entero.
  return new LocalStorage(root, env.NODE_ENV === 'production' ? null : '/media');
}

export function resetStorageCache(): void {
  cached = undefined;
}