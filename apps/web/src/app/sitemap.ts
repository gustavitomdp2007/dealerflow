import type { MetadataRoute } from 'next';
import { getSitemapVehicles, requireTenant } from '@/lib/catalog';

/**
 * Sitemap por tenant.
 *
 * Se genera desde el catalogo real, no desde una lista hardcodeada: si un auto
 * se despublica, desaparece del sitemap en el siguiente request. Es la
 * diferencia entre un sitemap que ayuda y uno que penaliza.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const tenant = await requireTenant();
  const host = (process.env['ROOT_DOMAIN'] ?? '').replace(/:\d+$/, '');
  const base = `https://${host || `${tenant.slug}.${host}`}`;

  const vehicles = await getSitemapVehicles(tenant.id);

  return [
    {
      url: base,
      lastModified: new Date(),
      changeFrequency: 'daily',
      priority: 1,
    },
    {
      url: `${base}/?brand=${encodeURIComponent('')}`.replace('brand=', 'catalogo'),
      lastModified: new Date(),
      changeFrequency: 'daily',
      priority: 0.8,
    },
    ...vehicles.map((vehicle) => ({
      url: `${base}/vehiculo/${vehicle.slug}`,
      lastModified: vehicle.updated_at,
      changeFrequency: 'weekly' as const,
      priority: 0.7,
    })),
  ];
}