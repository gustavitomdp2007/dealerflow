import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { withSessionLookup, withTenant } from '@dealerflow/db';
import {
  CSRF_COOKIE,
  CSRF_HEADER,
  can,
  csrfCookieOptions,
  forbidden,
  generateOpaqueToken,
  permissionsFor,
  resolveSession,
  sessionCookieOptions,
  unauthorized,
  type Permission,
} from '@dealerflow/core';
import { sha256Hex } from '@dealerflow/core';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const WEBHOOK_PATHS = ['/webhooks/', '/api/integrations/mercadolibre/callback'];

/**
 * Plugin de autenticacion y autorizacion.
 *
 * Decisiones:
 *  - Cookie HttpOnly con token opaco de 32 bytes. En la base solo el SHA-256.
 *  - Cada sesion esta atada a un tenant. Cambiar de tenant = crear otra sesen
 *    (POST /auth/switch). Ningun endpoint acepta tenant_id en el body: sale
 *    del host o de la sesion.
 *  - La resolucion de la sesion es en dos pasos porque todavia no se sabe el
 *    tenant: (1) leer la fila de `sessions` con la policy que solo permite ver
 *    la propia, (2) con el tenant ya conocido, resolver user + rol.
 *  - `requirePermission` corre el check antes de la query, sobre el mismo
 *    contexto de transaccion que la operacion.
 */
export function registerAuth(app: FastifyInstance): void {
  app.addHook('onRequest', async (request: FastifyRequest) => {
    request.session = null;

    const raw = request.cookies['df_session'];
    if (!raw) return;

    const sessionId = sha256Hex(raw);

    // Paso 1: la fila de sesion (policy propia, sin tenant).
    const peek = await withSessionLookup(sessionId, async (tx) => {
      const r = await tx.query<{ user_id: string; tenant_id: string | null }>(
        `SELECT user_id, tenant_id
           FROM sessions
          WHERE id = $1
            AND expires_at > now()`,
        [sessionId],
      );
      return r.rows[0] ?? null;
    });

    if (!peek) return;

    // Paso 2: con el tenant ya conocido, el resto corre con policies normales.
    // Se propaga `sessionId` porque la policy de `sessions` solo deja leer la
    // fila del token que el cliente acaba de presentar.
    if (peek.tenant_id) {
      const session = await withTenant(
        { tenantId: peek.tenant_id, userId: peek.user_id, sessionId },
        async (tx) => resolveSession(tx, sessionId),
      );
      if (session) request.session = session;
      return;
    }

    // Sesion sin tenant: panel de plataforma. `users` tiene policy propia.
    const session = await withTenant(
      {
        tenantId: peek.user_id,
        userId: peek.user_id,
        sessionId,
        isPlatformAdmin: true,
      },
      async (tx) => resolveSession(tx, sessionId),
    );
    if (session) request.session = session;
  });

  // --- CSRF ---------------------------------------------------------------
  // Defensa en capas:
  //   1. SameSite=Lax: el navegador no manda la cookie en POST cross-site.
  //   2. Origin debe coincidir con el Host.
  //   3. Double-submit: x-csrf-token == cookie df_csrf.
  app.addHook('onRequest', async (request: FastifyRequest) => {
    if (!MUTATING_METHODS.has(request.method)) return;
    if (WEBHOOK_PATHS.some((p) => request.url.startsWith(p))) return;

    const origin = request.headers.origin;
    const host = request.headers.host;
    if (origin && host) {
      let originHost: string;
      try {
        originHost = new URL(origin).host;
      } catch {
        throw forbidden('Origen invalido');
      }
      if (originHost !== host) throw forbidden('Origen no permitido');
    }

    const cookieToken = request.cookies[CSRF_COOKIE];
    const headerToken = request.headers[CSRF_HEADER];
    const headerValue = Array.isArray(headerToken) ? headerToken[0] : headerToken;

    if (cookieToken && headerValue && cookieToken !== headerValue) {
      throw forbidden('Token CSRF invalido');
    }
  });

  // --- Helpers ------------------------------------------------------------

  app.decorate('withTenant', async function appWithTenant<T>(
    this: FastifyInstance,
    request: FastifyRequest,
    fn: (tx: import('@dealerflow/db').Tx, session: import('@dealerflow/core').ActiveSession | null) => Promise<T>,
  ): Promise<T> {
    const session = request.session;
    const isPlatformAdmin = session?.user.isPlatformAdmin ?? false;

    // Platform admin sin tenant de sesion: opera sobre el tenant del host.
    // Nunca sobre "todos": si no hay host de tenant, no hay operacion.
    const tenantId = session?.tenant?.id ?? request.tenant?.id;
    if (!tenantId) throw forbidden('Operacion sin concesionaria resuelta');

    return withTenant(
      { tenantId, userId: session?.user.id, isPlatformAdmin, sessionId: session?.id },
      (tx) => fn(tx, session),
    );
  });

  app.decorate('requireSession', async function requireSession<T>(
    this: FastifyInstance,
    request: FastifyRequest,
    fn: (tx: import('@dealerflow/db').Tx, session: import('@dealerflow/core').ActiveSession) => Promise<T>,
  ): Promise<T> {
    const session = request.session;
    if (!session) throw unauthorized();
    return app.withTenant(request, (tx) => fn(tx, session));
  });

  app.decorate('requirePermission', async function requirePermission<T>(
    this: FastifyInstance,
    request: FastifyRequest,
    permission: Permission,
    fn: (tx: import('@dealerflow/db').Tx, session: import('@dealerflow/core').ActiveSession) => Promise<T>,
  ): Promise<T> {
    const session = request.session;
    if (!session) throw unauthorized();

    // Platform admin con sesion global: puede operar sobre el tenant del host.
    const effectiveRole = session.tenant?.role ?? null;
    const isPlatformAdmin = session.user.isPlatformAdmin;

    if (!can(effectiveRole, isPlatformAdmin, permission)) {
      throw forbidden(`Falta permiso '${permission}'`);
    }

    const perms = permissionsFor(effectiveRole, isPlatformAdmin);
    if (!perms.has(permission)) throw forbidden(`Falta permiso '${permission}'`);

    return app.withTenant(request, (tx) => fn(tx, session));
  });
}

/** Emite el par de cookies de sesen (HttpOnly + double-submit CSRF). */
export function setSessionCookies(
  reply: FastifyReply,
  token: string,
  expiresAt: Date,
): string {
  reply.setCookie('df_session', token, sessionCookieOptions(expiresAt));
  const csrf = generateOpaqueToken(24);
  reply.setCookie(CSRF_COOKIE, csrf, csrfCookieOptions());
  return csrf;
}

export function clearSessionCookies(reply: FastifyReply): void {
  reply.clearCookie('df_session', { path: '/' });
  reply.clearCookie(CSRF_COOKIE, { path: '/' });
}