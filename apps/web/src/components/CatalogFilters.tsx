import type { CatalogFilters as Filters, CatalogParams } from '@/lib/catalog';
import { labelOf } from './VehicleCard';

/**
 * Filtros del catalogo.
 *
 * Server Component que arma enlaces. Elegi enlaces y no checkboxes con JS por
 * dos razones:
 *  - Los filtros quedan en la URL: compartibles, indexables, y el boton
 *    "atras" del celular funciona.
 *  - Cero JavaScript en el camino de descubrimiento, que es el mas caro de
 *    carga en conexiones moviles (argentina).
 *
 * El `FormData` de un GET con `name="brand"` produce `?brand=toyota&brand=ford`,
 * que es justo lo que el backend espera.
 */
export function CatalogFilters({
  filters,
  params,
}: {
  filters: Filters;
  params: CatalogParams;
}): React.ReactElement {
  const hasAny =
    params.brand.length > 0 ||
    params.fuel.length > 0 ||
    params.transmission.length > 0 ||
    params.bodyType.length > 0 ||
    params.priceMin !== undefined ||
    params.priceMax !== undefined ||
    params.q;

  return (
    <aside className="filters" aria-label="Filtros">
      <form method="get" action="/">
        {hasAny ? (
          <a className="button ghost small" href="/">
            Limpiar filtros
          </a>
        ) : null}

        <FilterGroup title="Marca">
          {filters.brands.slice(0, 12).map((brand) => (
            <CheckFilter
              key={brand.value}
              name="brand"
              value={brand.value}
              count={brand.count}
              checked={params.brand.includes(brand.value)}
            />
          ))}
        </FilterGroup>

        {filters.fuels.length > 0 ? (
          <FilterGroup title="Combustible">
            {filters.fuels.map((fuel) => (
              <CheckFilter
                key={fuel.value}
                name="fuel"
                value={fuel.value}
                count={fuel.count}
                checked={params.fuel.includes(fuel.value)}
              />
            ))}
          </FilterGroup>
        ) : null}

        {filters.transmissions.length > 0 ? (
          <FilterGroup title="Transmision">
            {filters.transmissions.map((t) => (
              <CheckFilter
                key={t.value}
                name="transmission"
                value={t.value}
                count={t.count}
                checked={params.transmission.includes(t.value)}
              />
            ))}
          </FilterGroup>
        ) : null}

        {filters.bodyTypes.length > 0 ? (
          <FilterGroup title="Carroceria">
            {filters.bodyTypes.map((b) => (
              <CheckFilter
                key={b.value}
                name="bodyType"
                value={b.value}
                count={b.count}
                checked={params.bodyType.includes(b.value)}
              />
            ))}
          </FilterGroup>
        ) : null}

        {filters.price.max > 0 ? (
          <fieldset className="filter-block">
            <legend>Precio</legend>
            <div className="price-range">
              <label>
                Desde
                <input
                  type="number"
                  name="priceMin"
                  min={filters.price.min}
                  max={filters.price.max}
                  step={100000}
                  defaultValue={params.priceMin ?? ''}
                  placeholder={String(filters.price.min)}
                />
              </label>
              <label>
                Hasta
                <input
                  type="number"
                  name="priceMax"
                  min={filters.price.min}
                  max={filters.price.max}
                  step={100000}
                  defaultValue={params.priceMax ?? ''}
                  placeholder={String(filters.price.max)}
                />
              </label>
            </div>
          </fieldset>
        ) : null}

        {filters.years.length > 0 ? (
          <FilterGroup title="Anio">
            {filters.years.slice(0, 8).map((year) => (
              <CheckFilter
                key={year.value}
                name="yearMin"
                value={String(year.value)}
                count={year.count}
                checked={params.yearMin === year.value}
              />
            ))}
          </FilterGroup>
        ) : null}

        <input type="hidden" name="sort" value={params.sort} />

        <button type="submit" className="button primary full">
          Aplicar filtros
        </button>
      </form>
    </aside>
  );
}

function FilterGroup({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <fieldset className="filter-block">
      <legend>{title}</legend>
      <ul className="filter-list">{children}</ul>
    </fieldset>
  );
}

function CheckFilter({
  name,
  value,
  count,
  checked,
}: {
  name: string;
  value: string;
  count: number;
  checked: boolean;
}): React.ReactElement {
  return (
    <li>
      <label className="check">
        <input type="checkbox" name={name} value={value} defaultChecked={checked} />
        <span>{labelOf(value)}</span>
        <span className="count">{count}</span>
      </label>
    </li>
  );
}
