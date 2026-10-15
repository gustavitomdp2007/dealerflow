import { getEnv } from '@dealerflow/config';
import { withSystem, type Tx } from '@dealerflow/db';
import { AppError } from '../errors.js';

/**
 * Resolucion de host -> tenant.
 *
 * El hot path de la web publica: cada request tiene que saber de que
 * concesionaria es ANTES de tocar la base. Va con cache LRU en memoria porque
 * es la consulta mas repetida del sistema y cambia muy pocas veces.
 *
 * La invalidacion es explicita: cuando se crea/verifica un dominio o cambia
 * un slug, el mutador llama a `invalidateTenantCache(host)`.
 */

export interface ResolvedTenant {
  id: string;
  slug: string;
  name: string;
  themeVersion: number;
  planCode: string | null;
  features: Record<string, unknown>;
  limits: Record<string, number>;
}

interface CacheEntry {
  tenant: ResolvedTenant | null;
  expiresAt: number;
}

const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 5_000;
const cache = new Map<string, CacheEntry>();

/** Dominios de la plataforma: nunca son un tenant. */
const RESERVED_HOSTS = new Set([
  'api',
  'app',
  'admin',
  'www',
  'panel',
  'dashboard',
  'mail',
  'status',
]);

/**
 * Normaliza un host para comparar.
 *
 * OJO con el puerto: en dev los tenants se sirven en
 * `autosdemo.dealerflow.localhost:3000` (con puerto) y en produccion en
 * `autosdemo.dealerflow.com.ar` (sin puerto, implicito 443). Por eso el
 * puerto SE conserva y la resolucion prueba las dos variantes.
 */
export function normalizeHost(rawHost: string): string {
  return rawHost.toLowerCase().trim().replace(/\.$/, '');
}

function withoutPort(host: string): string {
  return host.replace(/:\d+$/, '');
}

/**
 * Devuelve el slug si `host` es un subdominio del dominio reservado,
 * o null si es el dominio raíz / un host de plataforma.
 */
export function slugFromHost(host: string): string | null {
  const env = getEnv();
  const h = normalizeHost(host);

  for (const candidate of [normalizeHost(env.RESERVED_DOMAIN), withoutPort(normalizeHost(env.RESERVED_DOMAIN))]) {
    if (h === candidate || withoutPort(h) === withoutPort(candidate)) {
      // El dominio raiz o "www" no son un tenant.
      return null;
    }

    const suffix = `.${candidate}`;
    if (!h.endsWith(suffix)) continue;

    const subdomain = h.slice(0, -suffix.length);
    if (!subdomain || subdomain.includes('.')) continue;
    if (RESERVED_HOSTS.has(subdomain)) continue;

    return subdomain;
  }

  return null;
}

export async function resolveTenantByHost(host: string): Promise<ResolvedTenant | null> {
  const normalized = normalizeHost(host);
  const cacheKey = normalized;
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.tenant;

  // El host puede venir con o sin puerto segun el entorno: se prueban ambos.
  const candidates = [...new Set([normalized, withoutPort(normalized)])];

  let tenant: ResolvedTenant | null = null;
  for (const candidate of candidates) {
    tenant = await lookup(candidate);
    if (tenant) break;
  }

  cache.set(cacheKey, { tenant, expiresAt: Date.now() + CACHE_TTL_MS });

  // Evacuacion simple: si se pasa el max, se limpia la mitad mas vieja.
  if (cache.size > CACHE_MAX) {
    const entries = [...cache.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt);
    for (const [key] of entries.slice(0, Math.floor(CACHE_MAX / 2))) {
      cache.delete(key);
    }
  }

  return tenant;
}

/**
 * Resolucion host -> tenant.
 *
 * Delega en `app.resolve_tenant_by_host()`, una funcion SECURITY DEFINER que
 * expone SOLO columnas publicas (id, slug, name, theme_version, plan, features,
 * limits). Ningun dato sensible del tenant sale por este camino, y la RLS de
 * `tenants`/`domains` sigue siendo estricta.
 *
 * El resultado se cachea en memoria porque es la consulta mas repetida del
 * sistema y cambia muy pocas veces. La invalidacion es explicita: los mutadores
 * llaman a `invalidateTenantCache()`.
 */
async function lookup(host: string): Promise<ResolvedTenant | null> {
  const slug = slugFromHost(host);

  // Contexto de routing: sin tenant ni sesion. Solo alcanza para las funciones
  // de resolucion y para las tablas sin RLS.
  return withSystem(async (tx: Tx) => {
    const byHost = await tx.query<ResolvedTenantRow>(
      'SELECT * FROM app.resolve_tenant_by_host($1)',
      [host],
    );
    const row = byHost.rows[0];
    if (row) return mapRow(row);

    if (!slug) return null;

    const bySlug = await tx.query<ResolvedTenantRow>(
      'SELECT * FROM app.resolve_tenant_by_slug($1)',
      [slug],
    );
    const fallback = bySlug.rows[0];
    return fallback ? mapRow(fallback) : null;
  });
}

interface ResolvedTenantRow {
  id: string;
  slug: string;
  name: string;
  theme_version: number;
  plan_code: string | null;
  features: Record<string, unknown> | null;
  limits: Record<string, number> | null;
}

function mapRow(row: ResolvedTenantRow): ResolvedTenant {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    themeVersion: row.theme_version,
    planCode: row.plan_code,
    features: row.features ?? {},
    limits: row.limits ?? {},
  };
}

/** La llaman los mutadores de domains / tenants. */
export function invalidateTenantCache(host?: string): void {
  if (host) {
    cache.delete(normalizeHost(host));
    return;
  }
  cache.clear();
}

export function assertTenant(tenant: ResolvedTenant | null): ResolvedTenant {
  if (!tenant) {
    throw new AppError('tenant_not_resolved', 'No se pudo resolver la concesionaria del dominio');
  }
  return tenant;
}