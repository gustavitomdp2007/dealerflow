/**
 * Smoke test manual contra una API corriendo.
 *
 *   pnpm dev:api          # en otra terminal
 *   pnpm exec tsx scripts/smoke.ts
 *
 * Verifica el camino critico de la Fase 1: login, cookie de sesion, cambio de
 * tenant, RLS entre concesionarias y logout.
 */
const API = process.env['API_URL'] ?? 'http://localhost:4000';

import { request as httpRequest } from 'node:http';

/**
 * Se usa node:http en vez de fetch porque `Host` es un "forbidden header" en
 * fetch: no se puede sobreescribir. Y justamente probar el aislamiento por
 * host es el punto de este smoke test.
 */
function rawRequest(
  method: string,
  path: string,
  body: string | undefined,
  host: string | undefined,
  extraHeaders: Record<string, string> = {},
): Promise<{ status: number; body: string; setCookie: string[] }> {
  const url = new URL(API);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: url.hostname,
        port: url.port,
        path,
        method,
        headers: {
          ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}),
          ...(host ? { host } : {}),
          ...extraHeaders,
        },
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body: data,
            setCookie: res.headers['set-cookie'] ?? [],
          }),
        );
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

const jar = new Map<string, string>();

function storeCookies(setCookie: string[]): void {
  for (const line of setCookie) {
    const [pair] = line.split(';');
    if (!pair) continue;
    const idx = pair.indexOf('=');
    if (idx < 0) continue;
    const name = pair.slice(0, idx).trim();
    const value = pair.slice(idx + 1).trim();
    if (value === '' || /expires=thu, 01 jan 1970/i.test(line)) jar.delete(name);
    else jar.set(name, value);
  }
}

function cookieHeader(): string {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function api(
  path: string,
  init: RequestInit & { host?: string } = {},
): Promise<{ status: number; body: unknown }> {
  const method = init.method ?? 'GET';
  const body = typeof init.body === 'string' ? init.body : undefined;

  const headers: Record<string, string> = {
    ...(body ? { 'content-type': 'application/json' } : {}),
  };
  const cookies = cookieHeader();
  if (cookies) headers['cookie'] = cookies;
  const csrf = jar.get('df_csrf');
  if (csrf && method !== 'GET') headers['x-csrf-token'] = csrf;
  if (init.host) headers['host'] = init.host;

  const res = await rawRequest(method, path, body, init.host, headers);
  storeCookies(res.setCookie);

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(res.body);
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed };
}

const results: Array<{ name: string; ok: boolean; detail: string }> = [];

function check(name: string, ok: boolean, detail = ''): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? '  ok  ' : ' FALLA'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function main(): Promise<void> {
  console.log(`\nSmoke test contra ${API}\n`);

  // 1. Health
  const health = await api('/health');
  check('GET /health', health.status === 200);

  // 2. Login con credenciales malas
  const bad = await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@dealerflow.app', password: 'clave-incorrecta-123' }),
  });
  check(
    'login con password incorrecta devuelve 401',
    bad.status === 401,
    `status=${bad.status}`,
  );

  // 3. Login real
  const login = await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      email: 'admin@dealerflow.app',
      password: process.env['SEED_PLATFORM_PASSWORD'] ?? 'plataforma-dev-2026',
    }),
  });
  const loginBody = login.body as { user?: { email: string }; tenant?: unknown } | null;
  check(
    'login del platform admin',
    login.status === 200 && loginBody?.user?.email === 'admin@dealerflow.app',
    `status=${login.status}`,
  );
  check('cookie de sesion emitida', jar.has('df_session'));
  check('cookie CSRF emitida', jar.has('df_csrf'));

  // 4. Me
  const me = await api('/api/auth/me');
  const meBody = me.body as { user?: { isPlatformAdmin: boolean }; tenants?: unknown[] } | null;
  check('GET /api/auth/me', me.status === 200 && meBody?.user?.isPlatformAdmin === true);

  // 5. Aislamiento por host: el subdominio resuelve el tenant
  const autosdemo = await api('/api/tenants/current', {
    host: 'autosdemo.dealerflow.localhost:3000',
  });
  check(
    'host autosdemo resuelve el tenant',
    autosdemo.status === 200,
    `status=${autosdemo.status}`,
  );

  const motorsur = await api('/api/tenants/current', {
    host: 'motorsur.dealerflow.localhost:3000',
  });
  check('host motorsur resuelve el tenant', motorsur.status === 200);

  // 6. Login de dealer
  jar.clear();
  const dealer = await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      email: 'admin@autosdemo.com.ar',
      password: process.env['SEED_PASSWORD'] ?? 'dealerflow-dev-2026',
    }),
  });
  const dealerBody = dealer.body as { tenant?: { role: string; id: string } } | null;
  check(
    'login de dealer',
    dealer.status === 200 && dealerBody?.tenant?.role === 'owner',
    `rol=${dealerBody?.tenant?.role}`,
  );

  // 7. La sesion manda sobre el host
  const cross = await api('/api/tenants/current', {
    host: 'motorsur.dealerflow.localhost:3000',
  });
  const crossBody = cross.body as { tenant?: { slug?: string } } | null;
  check(
    'la sesion gana sobre el host (no se puede saltar de tenant por URL)',
    crossBody?.tenant?.slug === 'autosdemo',
    `status=${cross.status} visto=${crossBody?.tenant?.slug ?? JSON.stringify(crossBody)}`,
  );

  // 8. Permisos: un dealer no crea concesionarias
  const forbidden = await api('/api/tenants', {
    method: 'POST',
    body: JSON.stringify({ name: 'Intrusa', slug: 'intrusa' }),
  });
  check('dealer no puede crear concesionarias', forbidden.status === 403, `status=${forbidden.status}`);

  // 9. CSRF: POST sin el header debe ser rechazado
  const savedCsrf = jar.get('df_csrf');
  jar.delete('df_csrf');
  const noCsrf = await api('/api/tenants', {
    method: 'POST',
    body: JSON.stringify({ name: 'Intrusa', slug: 'intrusa2' }),
  });
  check('POST sin token CSRF rechazado', noCsrf.status >= 400, `status=${noCsrf.status}`);
  if (savedCsrf) jar.set('df_csrf', savedCsrf);

  // 10. Validacion de entrada
  const invalid = await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'no-es-un-email', password: 'x' }),
  });
  check('validacion Zod rechaza input invalido', invalid.status === 422, `status=${invalid.status}`);

  // 11. Logout
  const out = await api('/api/auth/logout', { method: 'POST' });
  check('logout', out.status === 204);
  check('cookie de sesion borrada', !jar.has('df_session'));

  const after = await api('/api/auth/me');
  check('sesion invalida despues del logout', after.status === 401);

  // --- Resumen ---
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks OK`);
  if (failed.length > 0) {
    console.log('\nFallaron:');
    for (const f of failed) console.log(`  - ${f.name} ${f.detail}`);
    process.exit(1);
  }
}

main().catch((error: unknown) => {
  console.error('\nSmoke test fallo:', error instanceof Error ? error.message : error);
  process.exit(1);
});

