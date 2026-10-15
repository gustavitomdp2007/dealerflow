import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

/**
 * Hash de contrasena: argon2id.
 *
 * Se eligio argon2id porque es memory-hard: cada intento de guess cuesta
 * memoria ademas de CPU, que es lo que encarece un ataque con GPU. Los
 * parametros (~19 MiB, 2 iteraciones) dan ~50ms por hash en hardware de
 * servidor modesto: suficiente para hacer caro el fuerza bruta sin que el
 * login se sienta lento.
 *
 * Si `@node-rs/argon2` no llegara a compilar en algun entorno, se degrada a
 * scrypt (ver `scryptHash`), que es aceptable aunque mas barato de atacar.
 */
const ARGON2 = {
  memoryCost: 19_456, // 19 MiB
  timeCost: 2,
  parallelism: 1,
} as const;

export async function hashPassword(password: string): Promise<string> {
  if (password.length < 10) {
    throw new Error('La contrasena debe tener al menos 10 caracteres.');
  }
  const salt = randomBytes(16);
  const normalized = password.normalize('NFKC');

  try {
    const { hash } = await import('@node-rs/argon2');
    return await hash(normalized, {
      algorithm: 2, // Argon2id
      memoryCost: ARGON2.memoryCost,
      timeCost: ARGON2.timeCost,
      parallelism: ARGON2.parallelism,
      salt,
    });
  } catch {
    return scryptHash(normalized, salt);
  }
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const normalized = password.normalize('NFKC');
  try {
    if (stored.startsWith('$argon2')) {
      const { verify } = await import('@node-rs/argon2');
      return await verify(stored, normalized);
    }
    if (stored.startsWith('scrypt$')) return verifyScrypt(normalized, stored);
    return false;
  } catch {
    return false;
  }
}

const SCRYPT_KEYLEN = 64;

/** Fallback si argon2id no esta disponible en la plataforma. */
function scryptHash(password: string, salt: Buffer): string {
  const derived = scryptSync(password, salt, SCRYPT_KEYLEN);
  return `scrypt$${SCRYPT_KEYLEN}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

function verifyScrypt(password: string, stored: string): boolean {
  const [, keylenRaw, saltB64, hashB64] = stored.split('$');
  const keylen = Number(keylenRaw);
  const salt = Buffer.from(saltB64 ?? '', 'base64url');
  const expected = Buffer.from(hashB64 ?? '', 'base64url');
  if (!Number.isFinite(keylen) || salt.length === 0 || expected.length !== keylen) return false;
  return timingSafeEqual(scryptSync(password, salt, keylen), expected);
}

/** Hash SHA-256 en hex. Base de la validacion de cookies de sesion. */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Compara dos hex de igual largo en tiempo constante. */
export function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  if (ba.length !== bb.length || ba.length === 0) return false;
  return timingSafeEqual(ba, bb);
}

/** Token opaco de 32 bytes en base64url. Se usa para sesiones e invitaciones. */
export function generateOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}