import type { MetadataRoute } from 'next';
import { requireTenant } from '@/lib/catalog';

/**
 * robots.txt por tenant.
 *
 * El panel y la API nunca se indexan. Un dealer no quiere que su panel
 * administrativo aparezca en Google, y un crawler que llega ahi solo genera
 * ruido en el indice.
 */
export default async function robots(): Promise<MetadataRoute.Robots> {
  const tenant = await requireTenant();
  const host = (process.env['ROOT_DOMAIN'] ?? '').replace(/:\d+$/, '');

  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: ['/panel', '/api/', '/login', '/*?page=*&sort='],
      },
    ],
    sitemap: `https://${host}/sitemap.xml`,
    host: `https://${host}`,
  };
}