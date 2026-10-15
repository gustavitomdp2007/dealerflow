import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

/**
 * Validacion de entorno. Corre en el arranque de CADA proceso (api, worker,
 * scripts). Si falta o es invalida algo, el proceso muere acá con un mensaje
 * claro, no despues con un error raro en la primera query.
 */

const boolish = z
  .string()
  .transform((v) => v === 'true' || v === '1' || v === 'yes')
  .default('false');

const serverEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  DATABASE_URL: z.string().url().startsWith('postgres'),
  DATABASE_ADMIN_URL: z.string().url().startsWith('postgres').optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

  // 32 bytes en base64. Se valida el largo real, no solo que exista.
  SESSION_SECRET: z.string().refine(isBase64OfLength(32), {
    message: 'SESSION_SECRET debe ser 32 bytes en base64 (ver scripts/generate-secrets.mjs)',
  }),
  TOKEN_ENCRYPTION_KEY: z.string().refine(isBase64OfLength(32), {
    message:
      'TOKEN_ENCRYPTION_KEY debe ser 32 bytes en base64 (ver scripts/generate-secrets.mjs)',
  }),

  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  API_URL: z.string().url().default('http://localhost:4000'),
  APP_URL: z.string().url().default('http://localhost:3000'),

  // Donde se sirven las webs publicas: {slug}.{RESERVED_DOMAIN}
  ROOT_DOMAIN: z.string().min(3).default('dealerflow.localhost:3000'),
  RESERVED_DOMAIN: z.string().min(3).default('dealerflow.localhost:3000'),

  COOKIE_DOMAIN: z.string().optional(),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(168),

  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(120),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  RATE_LIMIT_LOGIN_MAX: z.coerce.number().int().min(1).default(10),
  RATE_LIMIT_LOGIN_WINDOW_MS: z.coerce.number().int().min(1000).default(900_000),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  // Vacio = deshabilitado. Sin `optional` un string vacio dispara "Invalid url".
  SENTRY_DSN: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() !== '' ? v : undefined))
    .refine((v) => v === undefined || z.string().url().safeParse(v).success, {
      message: 'SENTRY_DSN debe ser una URL valida o estar vacio',
    }),
  DISABLE_HTTPS_CHECKS: boolish,
});

/** Subconjunto que solo necesita el proceso web (no toca integraciones). */
export type ServerEnv = z.infer<typeof serverEnvSchema>;

export type Env = ServerEnv & {
  isProduction: boolean;
  ml: {
    clientId: string | undefined;
    clientSecret: string | undefined;
    redirectUri: string | undefined;
  };
  meta: {
    appId: string | undefined;
    appSecret: string | undefined;
    redirectUri: string | undefined;
  };
  mp: { accessToken: string | undefined };
  r2: {
    accountId: string | undefined;
    accessKeyId: string | undefined;
    secretAccessKey: string | undefined;
    bucket: string | undefined;
    publicBaseUrl: string | undefined;
  };
};

let cached: Env | undefined;
let dotenvLoaded = false;

/** Carga .env una vez por proceso. Sincrono a proposito: getEnv es sync. */
function loadDotenvOnce(): void {
  if (dotenvLoaded) return;
  dotenvLoaded = true;

  // El .env vive en la RAIZ del monorepo, pero cada proceso arranca desde su
  // propia carpeta (apps/web, apps/api...). Se busca hacia arriba hasta
  // encontrarlo; en produccion no existe y las variables llegan del entorno.
  const candidates = [
    resolve(process.cwd(), '.env'),
    resolve(process.cwd(), '../.env'),
    resolve(process.cwd(), '../../.env'),
    resolve(process.cwd(), '../../../.env'),
  ];

  for (const path of candidates) {
    try {
      if (!existsSync(path)) continue;
      dotenv.config({ path, quiet: true });
      break;
    } catch {
      // dotenv es opcional.
    }
  }
}

/**
 * Lee y valida el entorno. Cachea el resultado porque se llama desde varios
 * modulos del mismo proceso.
 */
export function getEnv(): Env {
  if (cached) return cached;

  // Las variables ya presentes en el entorno (Docker, CI, PM2) tienen
  // prioridad: dotenv no las sobreescribe.
  loadDotenvOnce();

  const parsed = serverEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(
      `Configuracion de entorno invalida:\n${details}\n\n` +
        'Revisar .env (copiar de .env.example) o las variables del entorno.',
    );
  }

  const base = parsed.data;

  cached = {
    ...base,
    // En produccion el origen tiene que ser exacto: es la unica defensa
    // real contra CSRF junto con SameSite + double-submit.
    isProduction: base.NODE_ENV === 'production',
    ml: {
      clientId: process.env['MERCADOLIBRE_CLIENT_ID'],
      clientSecret: process.env['MERCADOLIBRE_CLIENT_SECRET'],
      redirectUri: process.env['MERCADOLIBRE_REDIRECT_URI'],
    },
    meta: {
      appId: process.env['META_APP_ID'],
      appSecret: process.env['META_APP_SECRET'],
      redirectUri: process.env['META_REDIRECT_URI'],
    },
    mp: {
      accessToken: process.env['MERCADOPAGO_ACCESS_TOKEN'],
    },
    r2: {
      accountId: process.env['R2_ACCOUNT_ID'],
      accessKeyId: process.env['R2_ACCESS_KEY_ID'],
      secretAccessKey: process.env['R2_SECRET_ACCESS_KEY'],
      bucket: process.env['R2_BUCKET'],
      publicBaseUrl: process.env['R2_PUBLIC_BASE_URL'],
    },
  };

  return cached;
}

/** Para tests: permite inyectar un entorno sin tocar process.env a mano. */
export function __setEnvForTests(env: Env): void {
  cached = env;
}

export function __clearEnvCache(): void {
  cached = undefined;
}

/** Verifica que las integraciones criticas esten configuradas. */
export function assertIntegrationConfigured(provider: 'ml' | 'meta' | 'mp'): void {
  const env = getEnv();
  const map = { ml: env.ml, meta: env.meta, mp: env.mp } as const;

  const missing = Object.entries(map[provider])
    .filter(([, v]) => !v)
    .map(([k]) => k);

  if (missing.length > 0) {
    throw new Error(
      `Integracion '${provider}' no configurada. Faltan: ${missing.join(', ')}.`,
    );
  }
}

function isBase64OfLength(expectedBytes: number): (value: string) => boolean {
  return (value: string) => {
    if (!value) return false;
    try {
      const buf = Buffer.from(value, 'base64');
      return buf.length === expectedBytes && buf.toString('base64').replace(/=+$/, '') === value.replace(/=+$/, '');
    } catch {
      return false;
    }
  };
}

