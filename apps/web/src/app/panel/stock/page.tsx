import type { Metadata } from 'next';
import { requireTenant, getThemeCss, getSiteProfile } from '@/lib/catalog';
import { listCatalog } from '@/lib/catalog';
import { parse } from '@/components/format';
import { SiteHeader, SiteFooter } from '@/components/SiteHeader';
import Link from 'next/link';

/**
 * Panel del dealer: listado de stock.
 *
 * Server Component que lee directo de la base con el contexto de tenant. Para
 * este volumen (un dealer, cientos de autos) no hace falta una capa de API:
 * la lectura es la misma query, sin el hop HTTP y sin duplicar el schema.
 */
export async function generateMetadata(): Promise<Metadata> {
  const tenant = await requireTenant();
  return { title: `Stock · ${tenant.name}`, robots: { index: false, follow: false } };
}

export default async function PanelStockPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.ReactElement> {
  const tenant = await requireTenant();
  const raw = await searchParams;
  const [profile, themeCss] = await Promise.all([getSiteProfile(tenant.id), getThemeCss(tenant)]);

  const status = Array.isArray(raw['status']) ? raw['status'][0] : raw['status'];
  const q = Array.isArray(raw['q']) ? raw['q'][0] : raw['q'];
  const page = Math.max(1, Number(Array.isArray(raw['page']) ? raw['page'][0] : raw['page'] ?? 1));

  const { vehicles, total } = await listCatalog(tenant.id, {
    q,
    brand: [],
    fuel: [],
    transmission: [],
    bodyType: [],
    sort: 'newest',
    page,
    perPage: 24,
  });

  const published = vehicles.filter((v) => v.published_at !== null).length;

  return (
    <>
      <div dangerouslySetInnerHTML={{ __html: themeCss }} />
      <SiteHeader tenant={tenant} profile={profile} />

      <main id="contenido" className="section">
        <div className="section-head">
          <h1>Stock</h1>
          <div style={{ display: 'flex', gap: '0.75rem' }}>
            <Link className="button primary small" href="/panel/nuevo">
              Cargar vehiculo
            </Link>
            <a className="button ghost small" href="/" target="_blank" rel="noopener">
              Ver la web ↗
            </a>
          </div>
        </div>

        <div className="panel-grid" style={{ marginBottom: '1.5rem' }}>
          <div className="stat">
            <strong>{total}</strong>
            <span>Publicados</span>
          </div>
          <div className="stat">
            <strong>{published}</strong>
            <span>Con fecha de publicacion</span>
          </div>
          <div className="stat">
            <strong>{tenant.planCode ?? 'trial'}</strong>
            <span>Plan</span>
          </div>
        </div>

        <form method="get" action="/panel/stock" style={{ marginBottom: '1rem', display: 'flex', gap: '0.5rem' }}>
          <input
            type="search"
            name="q"
            placeholder="Buscar por titulo o codigo de stock"
            defaultValue={q ?? ''}
            aria-label="Buscar vehiculo"
          />
          <button type="submit" className="button ghost">
            Buscar
          </button>
          {status ? <input type="hidden" name="status" value={status} /> : null}
        </form>

        {vehicles.length === 0 ? (
          <div className="empty">
            <h2>Sin vehiculos</h2>
            <p className="muted">
              {q ? 'Ningun vehiculo coincide con esa busqueda.' : 'Todavia no cargaste stock.'}
            </p>
            <Link className="button primary" href="/panel/nuevo">
              Cargar el primero
            </Link>
          </div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Vehiculo</th>
                <th scope="col">Precio</th>
                <th scope="col">Km</th>
                <th scope="col">Anio</th>
                <th scope="col">Estado</th>
              </tr>
            </thead>
            <tbody>
              {vehicles.map((vehicle) => (
                <tr key={vehicle.id}>
                  <td>
                    <Link href={`/panel/stock/${vehicle.id}`}>{vehicle.title}</Link>
                    {vehicle.thumb_url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={vehicle.thumb_url}
                        alt=""
                        width={64}
                        height={43}
                        style={{ borderRadius: 4, marginTop: 4 }}
                      />
                    ) : null}
                  </td>
                  <td>{vehicle.price !== null ? parse.formatArs(vehicle.price) : '—'}</td>
                  <td>{vehicle.km?.toLocaleString('es-AR') ?? '—'}</td>
                  <td>{vehicle.year ?? '—'}</td>
                  <td>
                    <span className={vehicle.published_at ? 'badge ok' : 'badge warn'}>
                      {vehicle.published_at ? 'Publicado' : 'Borrador'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {total > vehicles.length ? (
          <nav aria-label="Paginacion" style={{ marginTop: '1rem', display: 'flex', gap: '0.5rem' }}>
            {page > 1 ? (
              <Link className="button ghost small" href={`/panel/stock?page=${page - 1}`}>
                Anterior
              </Link>
            ) : null}
            {page * 24 < total ? (
              <Link className="button ghost small" href={`/panel/stock?page=${page + 1}`}>
                Siguiente
              </Link>
            ) : null}
          </nav>
        ) : null}
      </main>

      <SiteFooter tenant={tenant} profile={profile} />
    </>
  );
}