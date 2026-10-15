import type { Tx } from '@dealerflow/db';

/**
 * Auditoria. Se escribe dentro de la misma transaccion que la operacion: si el
 * cambio hace rollback, el log tambien.
 *
 * Regla: se auditan los cambios con impacto (precio, estado, publicacion,
 * permisos, integraciones, planes). No se auditan las lecturas.
 */
export async function audit(
  tx: Tx,
  input: {
    tenantId: string | null;
    userId: string | null;
    action: string;
    entity: string;
    entityId?: string | null;
    before?: unknown;
    after?: unknown;
    ip?: string | null;
    userAgent?: string | null;
  },
): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log
       (tenant_id, user_id, action, entity, entity_id, before, after, ip, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      input.tenantId,
      input.userId,
      input.action,
      input.entity,
      input.entityId ?? null,
      input.before ? JSON.stringify(input.before) : null,
      input.after ? JSON.stringify(input.after) : null,
      input.ip ?? null,
      input.userAgent?.slice(0, 300) ?? null,
    ],
  );
}