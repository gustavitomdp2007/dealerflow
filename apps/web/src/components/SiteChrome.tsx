import type { SiteProfile } from '@/lib/catalog';

export interface HeaderTenant {
  name: string;
  slug: string;
}

/**
 * Header del sitio del tenant.
 *
 * El logo y los colores salen del theme y del perfil del negocio: no hay un
 * unico header para todos los clientes, hay el mismo componente con datos
 * distintos. Eso es lo que hace que dos concesionarias se vean distintas sin
 * forks.
 */
export function SiteHeader({
  tenant,
  profile,
}: {
  tenant: HeaderTenant;
  profile: SiteProfile;
}): React.ReactElement {
  return (
    <header className="site-header">
      <div className="container header-inner">
        <a className="brand" href="/">
          {profile.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={profile.logoUrl} alt={`${tenant.name} — inicio`} height={40} />
          ) : (
            <span>{tenant.name}</span>
          )}
        </a>

        <nav aria-label="Principal">
          <ul>
            <li>
              <a href="/#catalogo">Stock</a>
            </li>
            {profile.socials.some((s) => s.network === 'instagram') ? (
              <li>
                <a href="/#contacto">Contacto</a>
              </li>
            ) : (
              <li>
                <a href="/#contacto">Contacto</a>
              </li>
            )}
          </ul>
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter({
  tenant,
  profile,
}: {
  tenant: HeaderTenant;
  profile: SiteProfile;
}): React.ReactElement {
  return (
    <footer className="site-footer" id="contacto">
      <div className="container footer-grid">
        <section>
          <h2>{tenant.name}</h2>
          {profile.address ? (
            <address>
              {profile.address}
              {profile.city ? `, ${profile.city}` : ''}
              {profile.province ? `, ${profile.province}` : ''}
            </address>
          ) : null}
          {profile.phone ? <p>{profile.phone}</p> : null}
          {profile.email ? <p>{profile.email}</p> : null}
        </section>

        {profile.socials.length > 0 ? (
          <section>
            <h3>Redes</h3>
            <ul className="socials">
              {profile.socials.map((social) => (
                <li key={social.url}>
                  <a href={social.url} rel="noopener noreferrer nofollow" target="_blank">
                    {social.handle ?? social.network}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>

      <div className="container legal">
        <p>
          © {new Date().getFullYear()} {tenant.name}. Todos los derechos reservados.
        </p>
        <p className="muted small">
          Los precios y la disponibilidad pueden variar sin previo aviso. Consultá antes de
          reservar.
        </p>
      </div>
    </footer>
  );
}

/**
 * Boton flotante de WhatsApp.
 *
 * El mensaje llega precargado con el contexto. Convierte mucho mas que un
 * boton generico: el vendedor ya sabe de que auto le escriben.
 */
export function WhatsAppButton({
  profile,
  vehicle,
}: {
  profile: SiteProfile;
  vehicle?: { title: string; price: number | null; slug: string };
}): React.ReactElement | null {
  if (!profile.whatsapp) return null;

  const phone = profile.whatsapp.replace(/\D/g, '');
  const message = vehicle
    ? `Hola! Me interesa el ${vehicle.title}${vehicle.price ? ` ($${vehicle.price.toLocaleString('es-AR')})` : ''}. ` +
      `Lo vi en ${typeof window === 'undefined' ? 'la web' : window.location.host}`
    : 'Hola! Quiero consultar por un auto que vi en la web.';

  return (
    <a
      className="whatsapp-float"
      href={`https://wa.me/${phone}?text=${encodeURIComponent(message)}`}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Consultar por WhatsApp"
    >
      <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" fill="currentColor">
        <path d="M12.04 2c-5.5 0-9.96 4.46-9.96 9.96 0 1.76.46 3.48 1.34 5L2 22l5.17-1.35a9.94 9.94 0 0 0 4.87 1.24h.01c5.5 0 9.96-4.46 9.96-9.96S17.54 2 12.04 2Zm5.8 14.13c-.24.68-1.4 1.3-1.94 1.35-.5.05-.98.24-3.3-.69-2.78-1.1-4.54-3.95-4.68-4.13-.14-.19-1.12-1.49-1.12-2.84s.71-2.02.96-2.3c.25-.27.55-.34.73-.34l.53.01c.17 0 .4-.07.62.47.24.57.8 1.96.87 2.1.07.14.12.3.02.49-.1.19-.15.3-.29.46l-.43.5c-.14.14-.29.3-.12.58.17.29.75 1.23 1.6 1.99 1.1.98 2.03 1.28 2.31 1.42.29.14.45.12.62-.07.17-.19.71-.83.9-1.11.19-.29.38-.24.63-.14.25.09 1.62.76 1.9.9.29.14.48.21.55.33.07.12.07.68-.17 1.36Z" />
      </svg>
    </a>
  );
}