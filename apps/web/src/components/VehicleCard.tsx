import type { PublicVehicleRow } from '@/lib/catalog';
import { formatArs } from './format';

/**
 * Card del catalogo.
 *
 * Server Component sin estado: la interaccion (favoritos, comparador) llega en
 * Fase 3. Lo importante ahora es que la imagen tenga `width`/`height` (evita
 * CLS), un `alt` que describa el auto y no "foto", y que el precio sea el dato
 * mas visible.
 */
export function VehicleCard({ vehicle }: { vehicle: PublicVehicleRow }): React.ReactElement {
  const href = `/vehiculo/${vehicle.slug}`;

  return (
    <article className="card">
      <a className="card-media" href={href} tabIndex={-1} aria-hidden="true">
        {vehicle.thumb_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={vehicle.thumb_url}
            alt=""
            loading="lazy"
            decoding="async"
            width={480}
            height={320}
          />
        ) : (
          <div className="card-media-empty" role="img" aria-label="Sin fotos">
            Sin fotos
          </div>
        )}
        {vehicle.year ? <span className="card-year">{vehicle.year}</span> : null}
      </a>

      <div className="card-body">
        <h3>
          <a href={href}>{vehicle.title}</a>
        </h3>

        <ul className="specs" aria-label="Especificaciones">
          {vehicle.km !== null ? <li>{vehicle.km.toLocaleString('es-AR')} km</li> : null}
          {vehicle.fuel ? <li>{labelOf(vehicle.fuel)}</li> : null}
          {vehicle.transmission ? <li>{labelOf(vehicle.transmission)}</li> : null}
          {vehicle.body_type ? <li>{labelOf(vehicle.body_type)}</li> : null}
        </ul>

        <p className="price">{vehicle.price !== null ? formatArs(vehicle.price) : 'Consultar'}</p>
      </div>
    </article>
  );
}

const LABELS: Record<string, string> = {
  nafta: 'Nafta',
  gasoil: 'Gasoil',
  hibrido: 'Híbrido',
  electrico: 'Eléctrico',
  gnc: 'GNC',
  etanol: 'Etanol',
  automatica: 'Automática',
  manual: 'Manual',
  cvt: 'CVT',
  secuencial: 'Secuencial',
  sedan: 'Sedán',
  suv: 'SUV',
  pickup: 'Pickup',
  hatchback: 'Hatchback',
  coupe: 'Coupé',
  convertible: 'Convertible',
  utilitario: 'Utilitario',
  minivan: 'Minivan',
  furgon: 'Furgón',
  blanco: 'Blanco',
  negro: 'Negro',
  gris: 'Gris',
  plateado: 'Plateado',
  rojo: 'Rojo',
  azul: 'Azul',
  verde: 'Verde',
  bebe: 'Bebé',
  dorado: 'Dorado',
  naranja: 'Naranja',
};

export function labelOf(value: string): string {
  return LABELS[value] ?? value.charAt(0).toUpperCase() + value.slice(1);
}