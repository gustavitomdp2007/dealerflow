import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { headers } from 'next/headers';
import {
  getSiteProfile,
  getThemeCss,
  getVehicle,
  requireTenant,
  type PublicVehicleRow,
} from '@/lib/catalog';
import { formatArs } from '@/components/format';
import { labelOf } from '@/components/VehicleCard';
import { SiteFooter, SiteHeader, WhatsAppButton } from '@/components/SiteHeader';

/**
 * Ficha de vehiculo.
 *
 * Es la pagina que trae el trafico de Google y de los portales, asi que:
 *  - SSR completo, sin datos del cliente para el contenido principal.
 *  - JSON-LD `schema.org/Car` con la oferta: habilita rich results y es lo que
 *    hace que el auto aparezca con precio en Google.
 *  - Los `<link rel="prev/next">` y el canonical los pone el layout de la
 *    pagina de listado, no la ficha.
 */

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const tenant = await requireTenant();
  const { slug } = await params;
  const detail = await getVehicle(tenant.id, slug);
  if (!detail) return { title: 'Vehiculo no encontrado' };

  const { vehicle } = detail;
  const title = `${vehicle.title} — ${tenant.name}`;
  const description =
    `${vehicle.title}${vehicle.year ? ` ${vehicle.year}` : ''}` +
    `${vehicle.km !== null ? ` · ${vehicle.km.toLocaleString('es-AR')} km` : ''}` +
    `${vehicle.fuel ? ` · ${labelOf(vehicle.fuel)}` : ''}` +
    `${vehicle.price !== null ? ` · ${formatArs(vehicle.price)}` : ''}`;

  const image = detail.media[0]?.url;

  return {
    title,
    description,
    alternates: { canonical: `/vehiculo/${vehicle.slug}` },
    openGraph: {
      title,
      description,
      type: 'website',
      locale: 'es_AR',
      ...(image ? { images: [{ url: image }] } : {}),
    },
    // Un auto vendido o despublicado tiene que salir del indice rapido.
    robots: { index: true, follow: true },
  };
}

export default async function VehiclePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<React.ReactElement> {
  const tenant = await requireTenant();
  const { slug } = await params;

  const [detail, profile, themeCss] = await Promise.all([
    getVehicle(tenant.id, slug),
    getSiteProfile(tenant.id),
    getThemeCss(tenant),
  ]);

  if (!detail) notFound();

  const { vehicle, media, similar } = detail;
  const headerList = await headers();
  const host = headerList.get('host') ?? '';
  const canonicalUrl = `https://${host}/vehiculo/${vehicle.slug}`;

  return (
    <>
      <div dangerouslySetInnerHTML={{ __html: themeCss }} />
      <script
        type="application/ld+json"
        // JSON.stringify escapa el contenido; el dato viene de la base, no del
        // usuario, y Next lo renderiza como texto de script, no como HTML.
        dangerouslySetInnerHTML={{ __html: JSON.stringify(vehicleJsonLd(vehicle, canonicalUrl)) }}
      />

      <SiteHeader tenant={tenant} profile={profile} />

      <main id="contenido" className="vehicle-page">
        <nav aria-label="Miga de pan" className="breadcrumb">
          <a href="/">Inicio</a>
          <span aria-hidden="true">/</span>
          <a href={`/?brand=${encodeURIComponent(vehicle.brand)}`}>{vehicle.brand}</a>
          <span aria-hidden="true">/</span>
          <span aria-current="page">{vehicle.title}</span>
        </nav>

        <div className="vehicle-layout">
          <div>
            <Gallery media={media} title={vehicle.title} />

            <section aria-labelledby="descripcion">
              <h2 id="descripcion">Descripcion</h2>
              {vehicle.description ? (
                <p className="description">{vehicle.description}</p>
              ) : (
                <p className="muted">El vendedor no cargo una descripcion para este auto.</p>
              )}
            </section>

            {vehicle.highlights.length > 0 ? (
              <section aria-labelledby="highlights">
                <h2 id="highlights">Puntos fuertes</h2>
                <ul className="chips">
                  {vehicle.highlights.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </section>
            ) : null}

            {Object.keys(vehicle.attributes).length > 0 ? (
              <section aria-labelledby="ficha-tecnica">
                <h2 id="ficha-tecnica">Ficha tecnica</h2>
                <dl className="spec-table">
                  {Object.entries(vehicle.attributes).map(([key, value]) => (
                    <div key={key}>
                      <dt>{humanizeKey(key)}</dt>
                      <dd>{String(value)}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ) : null}
          </div>

          <aside className="vehicle-aside">
            <div className="price-box">
              <h1>{vehicle.title}</h1>
              <p className="price big">
                {vehicle.price !== null ? formatArs(vehicle.price) : 'Consultar'}
              </p>

              <dl className="spec-table compact">
                <div>
                  <dt>Anio</dt>
                  <dd>{vehicle.year ?? '-'}</dd>
                </div>
                <div>
                  <dt>Kilometros</dt>
                  <dd>{vehicle.km !== null ? vehicle.km.toLocaleString('es-AR') : '-'}</dd>
                </div>
                <div>
                  <dt>Combustible</dt>
                  <dd>{vehicle.fuel ? labelOf(vehicle.fuel) : '-'}</dd>
                </div>
                <div>
                  <dt>Transmision</dt>
                  <dd>{vehicle.transmission ? labelOf(vehicle.transmission) : '-'}</dd>
                </div>
                <div>
                  <dt>Carroceria</dt>
                  <dd>{vehicle.body_type ? labelOf(vehicle.body_type) : '-'}</dd>
                </div>
                <div>
                  <dt>Ubicacion</dt>
                  <dd>{vehicle.location ?? '-'}</dd>
                </div>
              </dl>

              <LeadForm
                vehicleId={vehicle.id}
                vehicleTitle={vehicle.title}
                vehicleSlug={vehicle.slug}
                price={vehicle.price}
                whatsapp={profile.whatsapp}
              />
            </div>

            <p className="muted small">
              Consultanos por disponibilidad y formas de pago. No publishes precio de lista
              sin confirmar con el vendedor.
            </p>
          </aside>
        </div>

        {similar.length > 0 ? (
          <section aria-labelledby="similares">
            <h2 id="similares">Otros {vehicle.brand}</h2>
            <div className="grid">
              {similar.map((item) => (
                <article className="card" key={item.slug}>
                  <a className="card-media" href={`/vehiculo/${item.slug}`} tabIndex={-1} aria-hidden="true">
                    {item.thumb_url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={item.thumb_url} alt="" loading="lazy" width={480} height={320} />
                    ) : (
                      <div className="card-media-empty">Sin fotos</div>
                    )}
                  </a>
                  <div className="card-body">
                    <h3>
                      <a href={`/vehiculo/${item.slug}`}>{item.title}</a>
                    </h3>
                    <p className="price">
                      {item.price !== null ? formatArs(Number(item.price)) : 'Consultar'}
                    </p>
                  </div>
                </article>
              ))}
            </div>
          </section>
        ) : null}
      </main>

      <SiteFooter tenant={tenant} profile={profile} />
      <WhatsAppButton profile={profile} vehicle={{ title: vehicle.title, price: vehicle.price, slug: vehicle.slug }} />
    </>
  );
}

function Gallery({
  media,
  title,
}: {
  media: Array<{ id: string; url: string; thumb_url: string; blur_data_url: string | null; alt: string | null }>;
  title: string;
}): React.ReactElement {
  if (media.length === 0) {
    return <div className="gallery empty">Este vehiculo todavia no tiene fotos cargadas.</div>;
  }

  const [first, ...rest] = media;
  if (!first) return <div className="gallery empty">Sin fotos.</div>;

  return (
    <div className="gallery">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={first.url}
        alt={first.alt ?? `${title} — foto principal`}
        width={1600}
        height={1067}
        fetchPriority="high"
        decoding="async"
        className="gallery-main"
        style={first.blur_data_url ? { backgroundImage: `url(${first.blur_data_url})` } : undefined}
      />
      {rest.length > 0 ? (
        <div className="gallery-thumbs">
          {rest.map((m) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={m.id}
              src={m.thumb_url}
              alt={m.alt ?? ''}
              loading="lazy"
              decoding="async"
              width={160}
              height={107}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function LeadForm({
  vehicleId,
  vehicleTitle,
  vehicleSlug,
  price,
  whatsapp,
}: {
  vehicleId: string;
  vehicleTitle: string;
  vehicleSlug: string;
  price: number | null;
  whatsapp: string | null;
}): React.ReactElement {
  return (
    <form className="lead-form" method="post" action={`/api/public/leads?vehicleId=${vehicleId}`}>
      <h2 id="consulta">Consultar por este auto</h2>

      <label>
        Nombre
        <input name="contactName" required minLength={2} maxLength={120} autoComplete="name" />
      </label>
      <label>
        Telefono o WhatsApp
        <input name="phone" required inputMode="tel" autoComplete="tel" placeholder="11 1234-5678" />
      </label>
      <label>
        Email (opcional)
        <input name="email" type="email" autoComplete="email" />
      </label>
      <label>
        Mensaje (opcional)
        <textarea
          name="message"
          rows={3}
          maxLength={2000}
          defaultValue={`Hola, quiero consultar por el ${vehicleTitle}.`}
        />
      </label>

      {/* Anti-bot por campo trampa: invisible para humanos, tentador para bots. */}
      <div className="hp" aria-hidden="true">
        <label>
          No completar
          <input name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>

      <label className="consent">
        <input type="checkbox" name="consent" value="true" required />
        <span>
          Acepto ser contactado por {vehicleTitle ? 'esta concesionaria' : 'la concesionaria'}{' '}
          regarding este vehiculo.
        </span>
      </label>

      <button type="submit" className="button primary full">
        Enviar consulta
      </button>

      {whatsapp ? (
        <a
          className="button ghost full"
          href={`https://wa.me/${whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent(
            `Hola! Me interesa el ${vehicleTitle} (${price !== null ? formatArs(price) : 'consultar precio'}) - ${vehicleSlug}`,
          )}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          Consultar por WhatsApp
        </a>
      ) : null}

      <p className="muted small">
        Tus datos se usan solo para responder esta consulta.
      </p>
    </form>
  );
}

/**
 * schema.org/Car.
 *
 * Es lo que hace que el auto aparezca con precio en los resultados de Google y
 * habilite rich results. Si los datos no coinciden con lo que muestra la
 * pagina, Google penaliza el structured data, asi que sale de la misma fuente.
 */
function vehicleJsonLd(vehicle: PublicVehicleRow, url: string): Record<string, unknown> {
  const name = [vehicle.year, vehicle.brand, vehicle.model, vehicle.version]
    .filter(Boolean)
    .join(' ');

  return {
    '@context': 'https://schema.org',
    '@type': 'Car',
    name,
    description: vehicle.description ?? undefined,
    url,
    ...(vehicle.price !== null
      ? {
          offers: {
            '@type': 'Offer',
            price: vehicle.price,
            priceCurrency: vehicle.currency,
            availability: 'https://schema.org/InStock',
            url,
            seller: { '@type': 'AutoDealer', name: 'Concesionaria' },
          },
        }
      : {}),
    ...(vehicle.km !== null
      ? {
          mileageFromOdometer: {
            '@type': 'QuantitativeValue',
            value: vehicle.km,
            unitCode: 'KMT',
          },
        }
      : {}),
    ...(vehicle.fuel ? { fuelType: vehicle.fuel } : {}),
    ...(vehicle.transmission ? { vehicleTransmission: vehicle.transmission } : {}),
    ...(vehicle.body_type ? { bodyType: vehicle.body_type } : {}),
    ...(vehicle.color ? { color: vehicle.color } : {}),
    ...(vehicle.year ? { vehicleModelDate: String(vehicle.year) } : {}),
    ...(vehicle.vin ? { vehicleIdentificationNumber: vehicle.vin } : {}),
  };
}

function humanizeKey(key: string): string {
  const map: Record<string, string> = {
    registration: 'Patente',
    condition: 'Condicion',
    doors_count: 'Puertas',
    cubic_cm: 'Cilindrada (cc)',
    gross_weight: 'Peso bruto',
    seats: 'Places',
  };
  if (map[key]) return map[key];
  return key.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}