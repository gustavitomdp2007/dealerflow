import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import {
  getFacets,
  getFeatured,
  getSiteProfile,
  getThemeCss,
  listCatalog,
  parseSearchParams,
  requireTenant,
  type CatalogParams,
  type PublicVehicleRow,
} from '@/lib/catalog';
import { CatalogFilters } from '@/components/CatalogFilters';
import { VehicleCard } from '@/components/VehicleCard';
import { SiteHeader } from '@/components/SiteHeader';
import { SiteFooter } from '@/components/SiteFooter';
import { WhatsAppButton } from '@/components/WhatsAppButton';

/**
 * Home publica del tenant.
 *
 * SSR en cada request: el SEO de una concesionaria es su mayor fuente de
 * visitas y un bot tiene que ver lo mismo que un humano. El theme llega
 * inlineado en el `<head>` (ver `getThemeCss`), asi que no hay flash con el
 * tema anterior.
 */

export async function generateMetadata(): Promise<Metadata> {
  const tenant = await requireTenant();
  const profile = await getSiteProfile(tenant.id);
  const description =
    profile.description ??
    `Autos usados y 0 km en ${profile.city ?? tenant.name}. Consultá stock, financiacion y turnos.`;

  return {
    title: `${tenant.name}${profile.city ? ` · ${profile.city}` : ''}`,
    description,
    openGraph: {
      title: tenant.name,
      description,
      type: 'website',
      locale: 'es_AR',
    },
    robots: { index: true, follow: true },
  };
}

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.ReactElement> {
  const tenant = await requireTenant();
  const [profile, themeCss, featured, rawSearch, facets] = await Promise.all([
    getSiteProfile(tenant.id),
    getThemeCss(tenant),
    getFeatured(tenant.id, 6),
    searchParams,
    getFacets(tenant.id),
  ]);

  const params = parseSearchParams(rawSearch);
  const filtered = hasFilters(params);
  const { vehicles, total } = filtered
    ? await listCatalog(tenant.id, params)
    : { vehicles: featured, total: facets.total };

  return (
    <>
      <div dangerouslySetInnerHTML={{ __html: themeCss }} />
      <SiteHeader tenant={tenant} profile={profile} />

      <main id="contenido">
        <Hero tenant={tenant} profile={profile} total={facets.total} />

        <section aria-labelledby="catalogo" className="section">
          <div className="section-head">
            <h2 id="catalogo">{filtered ? 'Resultados' : 'Nuestro stock'}</h2>
            <p className="muted">
              {total} {total === 1 ? 'vehiculo disponible' : 'vehiculos disponibles'}
            </p>
          </div>

          <div className="catalog-layout">
            <CatalogFilters filters={facets} params={params} />
            <div>
              {vehicles.length === 0 ? (
                <EmptyState hasFilters={filtered} />
              ) : (
                <div className="grid">
                  {vehicles.map((vehicle) => (
                    <VehicleCard key={vehicle.id} vehicle={vehicle} />
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>

        {profile.highlights.length > 0 ? (
          <section aria-labelledby="diferenciales" className="section band">
            <h2 id="diferenciales">Por que elegirnos</h2>
            <ul className="chips">
              {profile.highlights.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
        ) : null}
      </main>

      <SiteFooter tenant={tenant} profile={profile} />
      <WhatsAppButton profile={profile} />
    </>
  );
}

function hasFilters(params: CatalogParams): boolean {
  return Boolean(
    params.q ||
      params.brand.length ||
      params.fuel.length ||
      params.transmission.length ||
      params.bodyType.length ||
      params.yearMin ||
      params.yearMax ||
      params.priceMin ||
      params.priceMax,
  );
}

function Hero({
  tenant,
  profile,
  total,
}: {
  tenant: { name: string; slug: string };
  profile: { description: string | null; highlights: string[]; city: string | null; whatsapp: string | null };
  total: number;
}): React.ReactElement {
  return (
    <section className="hero">
      <div className="hero-content">
        <p className="eyebrow">
          {profile.city ? `${profile.city} · ` : ''}
          {total} vehiculos en stock
        </p>
        <h1>{tenant.name}</h1>
        <p className="lead">
          {profile.description ?? 'Consultanos por el vehiculo que estabas buscando.'}
        </p>
        <div className="hero-actions">
          <a className="button primary" href="#catalogo">
            Ver stock
          </a>
          {profile.whatsapp ? (
            <a
              className="button ghost"
              href={`https://wa.me/${profile.whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent(
                `Hola! Vengo de la web de ${tenant.name} y quiero consultar por un auto.`,
              )}`}
              rel="noopener noreferrer"
              target="_blank"
            >
              Consultar por WhatsApp
            </a>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function EmptyState({ hasFilters }: { hasFilters: boolean }): React.ReactElement {
  return (
    <div className="empty">
      <h3>{hasFilters ? 'No encontramos vehiculos con esos filtros' : 'Todavia no hay stock publicado'}</h3>
      <p className="muted">
        {hasFilters
          ? 'Prueba quitando algun filtro, o escribinos y te avisamos cuando llegue algo similar.'
          : 'Vuelve pronto: cargamos el stock a medida que los vendedores lo dan de alta.'}
      </p>
    </div>
  );
}
