import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { resolveSession, sha256Hex } from '@dealerflow/core';
import { withSessionLookup, withTenant } from '@dealerflow/db';

/**
 * Panel minimo de la Fase 1: verifica la sesion en el servidor y muestra la
 * concesionaria, el rol y los tenants disponibles.
 *
 * Es un Server Component a proposito: la verificacion de sesion NO ocurre en el
 * navegador. Si no hay cookie valida, redirect. Nunca se manda informacion de
 * sesion al cliente salvo la minima necesaria.
 */
export default async function PanelPage(): Promise<React.ReactElement> {
  const store = await cookies();
  const raw = store.get('df_session')?.value;
  if (!raw) redirect('/login');

  const sessionId = sha256Hex(raw);

  const peek = await withSessionLookup(sessionId, async (tx) => {
    const r = await tx.query<{ user_id: string; tenant_id: string | null }>(
      `SELECT user_id, tenant_id FROM sessions
        WHERE id = $1 AND expires_at > now()`,
      [sessionId],
    );
    return r.rows[0] ?? null;
  });

  if (!peek) redirect('/login');

  const session = peek.tenant_id
    ? await withTenant(
        { tenantId: peek.tenant_id, userId: peek.user_id, sessionId },
        (tx) => resolveSession(tx, sessionId),
      )
    : null;

  if (!session) redirect('/login');

  return (
    <main>
      <h1>{session.tenant?.name ?? 'Panel de plataforma'}</h1>
      <p className="lead">
        Sesion de {session.user.email}
        {session.tenant ? ` · rol ${session.tenant.role}` : ' · administrador de plataforma'}
      </p>

      <div className="card">
        <h2 style={{ fontSize: '1rem', margin: '0 0 0.5rem' }}>Estado</h2>
        <ul style={{ color: 'var(--color-muted)', fontSize: '0.875rem', paddingLeft: '1.25rem' }}>
          <li>Tenant: {session.tenant?.slug ?? '(sesion global de plataforma)'}</li>
          <li>Theme version: {session.tenant?.themeVersion ?? '-'}</li>
          <li>Platform admin: {session.user.isPlatformAdmin ? 'si' : 'no'}</li>
          <li>Sesion expira: {session.expiresAt.toISOString()}</li>
        </ul>
      </div>

      <div className="card">
        <h2 style={{ fontSize: '1rem', margin: '0 0 0.5rem' }}>Proximas fases</h2>
        <p style={{ color: 'var(--color-muted)', fontSize: '0.875rem', margin: 0 }}>
          Catalogo y web publica (Fase 2), CRM (Fase 3), Mercado Libre (Fase 4).
        </p>
      </div>
    </main>
  );
}