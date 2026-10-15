/**
 * Formateo compartido. Vive aparte de los componentes para que un Server
 * Component y un Client Component usen exactamente la misma logica.
 */

export function formatArs(amount: number): string {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatKm(km: number | null): string {
  if (km === null) return '—';
  return `${km.toLocaleString('es-AR')} km`;
}

export function formatDate(value: Date | string | null): string {
  if (!value) return '—';
  const date = typeof value === 'string' ? new Date(value) : value;
  return new Intl.DateTimeFormat('es-AR', { dateStyle: 'medium' }).format(date);
}

/** Objeto namespace para no ensuciar los imports de los componentes. */
export const parse = { formatArs, formatKm, formatDate };