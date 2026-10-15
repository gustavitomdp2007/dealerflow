import { createHmac, timingSafeEqual } from 'node:crypto';
import { getEnv } from '@dealerflow/config';
import type { Tx } from '@dealerflow/db';
import { generateOpaqueToken, safeEqualHex, sha256Hex, verifyPassword } from './password.js';

/**
 * Sesiones.
 *
 * Diseno: token opaco de 32 bytes (base64url) que viaja en una cookie
 * HttpOnly. En la base se guarda SOLO su SHA-256. Si alguien lee la tabla
 * `sessions` no puede conectarse con nada.
 *
 * Cada sesion esta atada a un tenant (o es "global" para el panel de
 * plataforma). Cambiar de tenant = crear otra sesion: por eso un token de un
 * dealer no puede hacer de las cosas de otro.
 */

export const SESSION_COOKIE = 'df_session';
export const CSRF_COOKIE = 'df_csrf';
export const CSRF_HEADER = 'x-csrf-token';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  isPlatformAdmin: boolean;
}

export interface SessionTenant {
  id: string;
  slug: string;
  name: string;
  role: 'owner' | 'admin' | 'sales';
  themeVersion: number;
}

export interface ActiveSession {
  id: string;
  user: SessionUser;
  tenant: SessionTenant | null;
  expiresAt: Date;
}

export interface CreateSessionInput {
  userId: string;
  tenantId: string | null;
  role: SessionTenant['role'] | null;
  ip?: string | undefined;
  userAgent?: string | undefined;
}

export interface CreatedSession {
  token: string;
  sessionId: string;
  expiresAt: Date;
}

/**
 * Resuelve el usuario de una sesion. Hace JOIN con memberships para traer el
 * rol del tenant de la sesion.
 *
 * Corre DENTRO de `withTenant`: si la sesion tiene tenant, la RLS ya limita a
 * esa fila. Si no tiene tenant (panel de plataforma), se consulta sin contexto
 * de tenant y se filtra por `sessions.id` (que es un hash no adivinable).
 */
export async function resolveSession(tx: Tx, sessionId: string): Promise<ActiveSession | null> {
  const result = await tx.query<{
    session_id: string;
    expires_at: Date;
    tenant_id: string | null;
    user_id: string;
    email: string;
    name: string;
    is_platform_admin: boolean;
    tenant_slug: string | null;
    tenant_name: string | null;
    theme_version: number | null;
    role: SessionTenant['role'] | null;
  }>(
    `SELECT s.id           AS session_id,
            s.expires_at,
            s.tenant_id,
            u.id           AS user_id,
            u.email,
            u.name,
            u.is_platform_admin,
            t.slug         AS tenant_slug,
            t.name         AS tenant_name,
            t.theme_version,
            m.role
       FROM sessions s
       JOIN users u    ON u.id = s.user_id
       LEFT JOIN tenants t     ON t.id = s.tenant_id
       LEFT JOIN memberships m ON m.tenant_id = s.tenant_id AND m.user_id = s.user_id
      WHERE s.id = $1
        AND s.expires_at > now()
        AND u.status = 'active'`,
    [sessionId],
  );

  const row = result.rows[0];
  if (!row) return null;

  return {
    id: row.session_id,
    expiresAt: row.expires_at,
    user: {
      id: row.user_id,
      email: row.email,
      name: row.name,
      isPlatformAdmin: row.is_platform_admin,
    },
    tenant:
      row.tenant_id && row.tenant_slug && row.role
        ? {
            id: row.tenant_id,
            slug: row.tenant_slug,
            name: row.tenant_name ?? '',
            role: row.role,
            themeVersion: row.theme_version ?? 1,
          }
        : null,
  };
}

export async function createSession(
  tx: Tx,
  input: CreateSessionInput,
): Promise<CreatedSession> {
  const env = getEnv();
  const token = generateOpaqueToken(32);
  const sessionId = sha256Hex(token);
  const expiresAt = new Date(Date.now() + env.SESSION_TTL_HOURS * 3_600_000);

  await tx.query(
    `INSERT INTO sessions (id, user_id, tenant_id, ip_address, user_agent, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      sessionId,
      input.userId,
      input.tenantId,
      input.ip ?? null,
      input.userAgent?.slice(0, 300) ?? null,
      expiresAt,
    ],
  );

  return { token, sessionId, expiresAt };
}

export async function revokeSession(tx: Tx, sessionId: string): Promise<void> {
  await tx.query('DELETE FROM sessions WHERE id = $1', [sessionId]);
}

export async function revokeAllForUser(tx: Tx, userId: string): Promise<void> {
  await tx.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
}

/** Limpieza periodica (la corre el worker en cron). */
export async function purgeExpiredSessions(tx: Tx): Promise<number> {
  const result = await tx.query<{ count: string }>(
    'DELETE FROM sessions WHERE expires_at < now() RETURNING 1 AS count',
  );
  return result.rowCount ?? 0;
}

// --- Verificacion de credenciales ------------------------------------------

export interface CredentialUser {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  isPlatformAdmin: boolean;
  status: string;
}

export type LoginResult =
  | { ok: true; user: CredentialUser }
  | { ok: false; reason: 'invalid_credentials' | 'disabled' | 'no_tenant' };

export async function verifyCredentials(
  tx: Tx,
  email: string,
  password: string,
): Promise<LoginResult> {
  const result = await tx.query<CredentialUser>(
    `SELECT id, email, name, password_hash AS "passwordHash",
            is_platform_admin AS "isPlatformAdmin", status
       FROM users
      WHERE email = $1`,
    [email.toLowerCase().trim()],
  );

  const row = result.rows[0];

  // Se corre un hash falso igual cuando el usuario no existe, para que el
  // tiempo de respuesta no revele si un email esta registrado.
  if (!row) {
    await verifyPassword(password, DUMMY_HASH);
    return { ok: false, reason: 'invalid_credentials' };
  }

  const valid = await verifyPassword(password, row.passwordHash);
  if (!valid) return { ok: false, reason: 'invalid_credentials' };
  if (row.status !== 'active') return { ok: false, reason: 'disabled' };

  return {
    ok: true,
    user: {
      id: row.id,
      email: row.email,
      name: row.name,
      passwordHash: row.passwordHash,
      isPlatformAdmin: row.isPlatformAdmin,
      status: row.status,
    },
  };
}

/** Hash descartable: solo para igualar el tiempo de respuesta. */
const DUMMY_HASH =
  'scrypt$64$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

// --- Tokens firmados (OAuth state, invitaciones) ---------------------------

/**
 * Estado firmado con HMAC-SHA256. Lleva emisor + expiracion + payload, todo
 * dentro del token. Se usa para el round-trip de OAuth de Mercado Libre y Meta:
 * impide que un state generado por un tenant se reutilice en otro.
 */
export function signState(payload: Record<string, unknown>, ttlSeconds = 600): string {
  const env = getEnv();
  const body = {
    ...payload,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const data = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  const sig = hmac(env.SESSION_SECRET, data);
  return `${data}.${sig}`;
}

export function verifyState<T extends Record<string, unknown>>(
  token: string,
): { ok: true; payload: T } | { ok: false; reason: 'malformed' | 'expired' | 'bad_signature' } {
  const env = getEnv();
  const [data, sig] = token.split('.');
  if (!data || !sig) return { ok: false, reason: 'malformed' };

  const expected = hmac(env.SESSION_SECRET, data);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: 'bad_signature' };
  }

  let payload: { exp?: number } & Record<string, unknown>;
  try {
    payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as typeof payload;
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  if (typeof payload.exp !== 'number' || payload.exp < Math.floor(Date.now() / 1000)) {
    return { ok: false, reason: 'expired' };
  }

  return { ok: true, payload: payload as T };
}

function hmac(secret: string, data: string): string {
  return createHmac('sha256', Buffer.from(secret, 'base64')).update(data).digest('base64url');
}

export { safeEqualHex };