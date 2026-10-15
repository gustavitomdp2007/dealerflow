import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import { getEnv } from '@dealerflow/config';
import { registerErrorHandler } from './plugins/error-handler.js';
import { registerAuth } from './plugins/auth.js';
import { registerRateLimit } from './plugins/rate-limit.js';
import { registerTenantResolution } from './plugins/tenant.js';
import { authRoutes } from './modules/auth/routes.js';
import { healthRoutes } from './modules/health/routes.js';
import { mediaRoutes } from './modules/media/routes.js';
import { publicRoutes } from './modules/public/routes.js';
import { tenantRoutes } from './modules/tenants/routes.js';
import { vehicleRoutes } from './modules/vehicles/routes.js';
import './types.js';

export async function buildApp(): Promise<FastifyInstance> {
  const env = getEnv();

  const app = Fastify({
    logger: {
      level: env.LOG_LEVEL,
      // Nunca loguear cookies ni cuerpos con credenciales.
      redact: {
        paths: [
          'req.headers.cookie',
          'req.headers.authorization',
          'req.headers["x-csrf-token"]',
          'res.headers["set-cookie"]',
          'body.password',
          'body.passwordHash',
        ],
        censor: '[redactado]',
      },
    },
    trustProxy: env.isProduction,
    bodyLimit: 1_048_576, // 1 MB: en esta API no se suben binarios
    disableRequestLogging: false,
  });

  await app.register(helmet, {
    contentSecurityPolicy: env.isProduction
      ? {
          directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", "'nonce-__CSP_NONCE__'"],
            styleSrc: ["'self'", "'unsafe-inline'"],
            imgSrc: ["'self'", 'data:', 'https:'],
            connectSrc: ["'self'"],
            frameAncestors: ["'none'"],
          },
        }
      : false,
    crossOriginEmbedderPolicy: false,
  });

  await app.register(cors, {
    origin: env.isProduction ? [env.APP_URL] : true,
    credentials: true, // necesario para la cookie de sesion
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  });

  await app.register(cookie, {
    parseOptions: {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
    },
  });

  // Multipart para la subida de fotos. El limite de tamaño va por ruta: el
  // bodyLimit global de 1 MB es para la API de datos.
  await app.register(multipart, {
    limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 10 },
  });

  // --- Orden de los hooks importa ------------------------------------------
  // 1. rate limit global (protege antes de tocar la base)
  // 2. tenant (host -> concesionaria)
  // 3. auth (cookie -> sesion) + CSRF
  registerRateLimit(app);
  app.rateLimit({ prefix: 'global', max: env.RATE_LIMIT_MAX, windowMs: env.RATE_LIMIT_WINDOW_MS });
  registerTenantResolution(app);
  registerAuth(app);

  registerErrorHandler(app);

  // --- Rutas ---------------------------------------------------------------
  await app.register(healthRoutes);
  await app.register(authRoutes);
  await app.register(tenantRoutes);
  await app.register(vehicleRoutes);
  await app.register(mediaRoutes);
  await app.register(publicRoutes);

  return app;
}