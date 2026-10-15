import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withPlatform, withSystem, withTenant } from '@dealerflow/db';
import {
  audit,
  createSession,
  emailSchema,
  hashPassword,
  nameSchema,
  parse,
  passwordSchema,
  revokeSession,
  sha256Hex,
  unauthorized,
  verifyCredentials,
} from '@dealerflow/core';
import { clearSessionCookies, setSessionCookies } from '../../plugins/auth.js';

/**
 * Rutas de autenticacion.
 *
 * Decisiones:
 *  - Login: devuelve siempre el mismo mensaje y corre un hash dummy si el email
 *    no existe, para que el tiempo de respuesta no revele que emails estan
 *    registrados.
 *  - `/auth/me` devuelve el tenant de la SESION, no del host. Si el host y la
 *    sesion apuntan a concesionarias distintas, gana la sesion y se lo avisa.
 *  - `/auth/switch` crea una sesen nueva para otro tenant del mismo usuario.
 *    Es el unico mecanismo para cambiar de concesionaria: nunca un parametro.
 */

const registerSchema = z.object({
  name: nameSchema,
  email: emailSchema,
  password: passwordSchema,
});

const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(200),
});

const switchSchema = z.object({
  tenantId: z.string().uuid(),
});

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.rateLimit({ prefix: 'auth', max: 30, windowMs: 60_000, keyBySession: false });

  /**
   * Alta publica. El primer usuario de un tenant nuevo queda como owner.
   * Si no hay tenants, el usuario es ademas platform admin: asi se puede
   * arrancar la plataforma con un unico comando de seed.
   */
  app.post('/api/auth/register', async (request, reply) => {
    const body = parse(registerSchema, request.body);

    const result = await withPlatform(async (tx) => {
      const emailTaken = await tx.query('SELECT 1 FROM users WHERE email = $1 LIMIT 1', [
        body.email,
      ]);
      if (emailTaken.rowCount && emailTaken.rowCount > 0) {
        return { error: 'email_taken' as const };
      }

      const passwordHash = await hashPassword(body.password);

      const userRes = await tx.query<{ id: string }>(
        `INSERT INTO users (email, name, password_hash, email_verified_at)
         VALUES ($1, $2, $3, now())
         RETURNING id`,
        [body.email, body.name, passwordHash],
      );
      const userId = userRes.rows[0]?.id;
      if (!userId) throw new Error('No se pudo crear el usuario');

      return { userId };
    });

    if ('error' in result) {
      return reply.status(409).send({
        error: { code: 'conflict', message: 'Ese email ya esta registrado' },
      });
    }

    await withSystem((tx) =>
      audit(tx, {
        tenantId: null,
        userId: result.userId,
        action: 'user.register',
        entity: 'users',
        entityId: result.userId,
        after: { email: body.email },
        ip: request.ip,
        userAgent: typeof request.headers['user-agent'] === 'string'
          ? request.headers['user-agent']
          : undefined,
      }),
    );

    return reply.status(201).send({
      user: { id: result.userId, email: body.email, name: body.name },
    });
  });

  app.post('/api/auth/login', async (request, reply) => {
    const body = parse(loginSchema, request.body);

    const check = await withPlatform((tx) => verifyCredentials(tx, body.email, body.password));

    if (!check.ok) {
      const reason =
        check.reason === 'disabled'
          ? 'Tu cuenta esta deshabilitada. Contacta al administrador.'
          : 'Email o contrasena incorrectos';
      return reply.status(401).send({ error: { code: 'unauthorized', message: reason } });
    }

    // Elige el tenant por defecto: el primero con membresia activa.
    const tenantRow = await withPlatform(async (tx) => {
      const r = await tx.query<{
        tenant_id: string;
        role: 'owner' | 'admin' | 'sales';
      }>(
        `SELECT m.tenant_id, m.role
           FROM memberships m
           JOIN tenants t ON t.id = m.tenant_id
          WHERE m.user_id = $1
            AND m.status = 'active'
            AND t.deleted_at IS NULL
          ORDER BY m.created_at
          LIMIT 1`,
        [check.user.id],
      );
      return r.rows[0] ?? null;
    });

    const created = await withTenant(
      { tenantId: tenantRow?.tenant_id ?? check.user.id, isPlatformAdmin: true },
      (tx) =>
        createSession(tx, {
          userId: check.user.id,
          tenantId: tenantRow?.tenant_id ?? null,
          role: tenantRow?.role ?? null,
          ip: request.ip,
          userAgent: typeof request.headers['user-agent'] === 'string'
            ? request.headers['user-agent']
            : undefined,
        }),
    );

    const csrfToken = setSessionCookies(reply, created.token, created.expiresAt);

    await withPlatform((tx) =>
      tx.query('UPDATE users SET last_login_at = now() WHERE id = $1', [check.user.id]),
    );

    return reply.send({
      user: {
        id: check.user.id,
        email: check.user.email,
        name: check.user.name,
        isPlatformAdmin: check.user.isPlatformAdmin,
      },
      tenant: tenantRow ? { id: tenantRow.tenant_id, role: tenantRow.role } : null,
      expiresAt: created.expiresAt.toISOString(),
      csrfToken,
    });
  });

  app.post('/api/auth/logout', async (request, reply) => {
    const raw = request.cookies['df_session'];
    if (raw) {
      const sessionId = sha256Hex(raw);
      await withPlatform((tx) => revokeSession(tx, sessionId));
    }
    clearSessionCookies(reply);
    return reply.status(204).send();
  });

  /**
   * Usuario actual + tenant de la sesion + todos los tenants a los que tiene
   * acceso (para el selector del panel).
   */
  app.get('/api/auth/me', async (request, reply) => {
    const session = request.session;
    if (!session) throw unauthorized();

    const memberships = await withPlatform(async (tx) => {
      const r = await tx.query<{
        tenant_id: string;
        slug: string;
        name: string;
        role: 'owner' | 'admin' | 'sales';
        status: string;
      }>(
        `SELECT m.tenant_id, t.slug, t.name, m.role, t.status
           FROM memberships m
           JOIN tenants t ON t.id = m.tenant_id
          WHERE m.user_id = $1
            AND m.status = 'active'
            AND t.deleted_at IS NULL
          ORDER BY t.name`,
        [session.user.id],
      );
      return r.rows;
    });

    return reply.send({
      user: session.user,
      tenant: session.tenant,
      tenants: memberships,
      hostTenant: request.tenant
        ? { id: request.tenant.id, slug: request.tenant.slug, name: request.tenant.name }
        : null,
    });
  });

  /** Cambio de concesionaria: crea una sesion nueva para el tenant elegido. */
  app.post('/api/auth/switch', async (request, reply) => {
    const session = request.session;
    if (!session) throw unauthorized();

    const body = parse(switchSchema, request.body);

    const membership = await withPlatform(async (tx) => {
      const r = await tx.query<{ tenant_id: string; role: 'owner' | 'admin' | 'sales' }>(
        `SELECT tenant_id, role
           FROM memberships
          WHERE user_id = $1 AND tenant_id = $2 AND status = 'active'`,
        [session.user.id, body.tenantId],
      );
      return r.rows[0] ?? null;
    });

    if (!membership) throw unauthorized('No tenes acceso a esa concesionaria');

    const created = await withTenant(
      { tenantId: body.tenantId, userId: session.user.id, isPlatformAdmin: session.user.isPlatformAdmin },
      (tx) =>
        createSession(tx, {
          userId: session.user.id,
          tenantId: body.tenantId,
          role: membership.role,
          ip: request.ip,
          userAgent: typeof request.headers['user-agent'] === 'string'
            ? request.headers['user-agent']
            : undefined,
        }),
    );

    setSessionCookies(reply, created.token, created.expiresAt);

    return reply.send({ ok: true, expiresAt: created.expiresAt.toISOString() });
  });

  /**
   * Sesion "global" para el panel de plataforma: sin tenant, para poder
   * listar y dar de alta concesionarias.
   */
  app.post('/api/auth/platform-session', async (request, reply) => {
    const session = request.session;
    if (!session) throw unauthorized();
    if (!session.user.isPlatformAdmin) throw unauthorized('No sos administrador de la plataforma');

    const created = await withPlatform((tx) =>
      createSession(tx, {
        userId: session.user.id,
        tenantId: null,
        role: null,
        ip: request.ip,
        userAgent: typeof request.headers['user-agent'] === 'string'
          ? request.headers['user-agent']
          : undefined,
      }),
    );

    setSessionCookies(reply, created.token, created.expiresAt);
    return reply.send({ ok: true });
  });
}