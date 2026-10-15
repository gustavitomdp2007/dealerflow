import type { MembershipRole } from '@dealerflow/db';

/**
 * RBAC.
 *
 * Dos niveles:
 *  - Platform admin: global, vive en `users.is_platform_admin`. No es un rol de
 *    tenant: no aparece en memberships.
 *  - Rol de tenant: owner > admin > sales, en `memberships.role`.
 *
 * La sesion del usuario lleva SIEMPRE el rol del tenant con el que se esta
 * operando. Cambiar de tenant = cambiar de sesion (endpoint `switch`), nunca
 * un parametro en la request. Asi no hay forma de que un token de tenant A
 * termine leyendo tenant B.
 */

export const ROLES = ['owner', 'admin', 'sales'] as const;
export type Role = MembershipRole;

export const PERMISSIONS = [
  'vehicle.read',
  'vehicle.create',
  'vehicle.update',
  'vehicle.delete',
  'vehicle.publish',
  'media.upload',
  'content.read',
  'content.write',
  'theme.read',
  'theme.update',
  'lead.read',
  'lead.create',
  'lead.update',
  'lead.assign',
  'lead.delete',
  'user.read',
  'user.invite',
  'user.manage',
  'integration.read',
  'integration.manage',
  'billing.read',
  'billing.manage',
  'tenant.read',
  'tenant.update',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * Matriz rol -> permisos.
 *
 * Decisiones:
 *  - `sales` NO puede borrar vehiculos ni editar el theme: el vendedor carga
 *    stock y trabaja leads, no toca la identidad del sitio.
 *  - `sales` no puede邀请 (invitar) ni administrar usuarios.
 *  - `sales` ve todos los leads del tenant (en una concesionaria chica eso es
 *    lo util). Si mas adelante hace falta reparto por vendedor, se filtra por
 *    `assigned_to` sin cambiar el modelo de permisos.
 */
const MATRIX: Record<Role, readonly Permission[]> = {
  sales: [
    'vehicle.read',
    'vehicle.create',
    'vehicle.update',
    'media.upload',
    'content.read',
    'lead.read',
    'lead.create',
    'lead.update',
    'lead.read',
    'theme.read',
    'integration.read',
    'tenant.read',
  ],
  admin: [
    'vehicle.read',
    'vehicle.create',
    'vehicle.update',
    'vehicle.delete',
    'vehicle.publish',
    'media.upload',
    'content.read',
    'content.write',
    'theme.read',
    'theme.update',
    'lead.read',
    'lead.create',
    'lead.update',
    'lead.assign',
    'lead.delete',
    'user.read',
    'user.invite',
    'user.manage',
    'integration.read',
    'integration.manage',
    'billing.read',
    'tenant.read',
    'tenant.update',
  ],
  owner: [
    'vehicle.read',
    'vehicle.create',
    'vehicle.update',
    'vehicle.delete',
    'vehicle.publish',
    'media.upload',
    'content.read',
    'content.write',
    'theme.read',
    'theme.update',
    'lead.read',
    'lead.create',
    'lead.update',
    'lead.assign',
    'lead.delete',
    'user.read',
    'user.invite',
    'user.manage',
    'integration.read',
    'integration.manage',
    'billing.read',
    'billing.manage',
    'tenant.read',
    'tenant.update',
  ],
};

const PLATFORM_PERMISSIONS: readonly Permission[] = [
  'vehicle.read',
  'vehicle.create',
  'vehicle.update',
  'vehicle.delete',
  'vehicle.publish',
  'media.upload',
  'content.read',
  'content.write',
  'theme.read',
  'theme.update',
  'lead.read',
  'lead.create',
  'lead.update',
  'lead.assign',
  'lead.delete',
  'user.read',
  'user.invite',
  'user.manage',
  'integration.read',
  'integration.manage',
  'billing.read',
  'billing.manage',
  'tenant.read',
  'tenant.update',
];

export function permissionsFor(role: Role | null, isPlatformAdmin: boolean): Set<Permission> {
  if (isPlatformAdmin) return new Set(PLATFORM_PERMISSIONS);
  if (!role) return new Set();
  return new Set(MATRIX[role]);
}

export function can(
  role: Role | null,
  isPlatformAdmin: boolean,
  permission: Permission,
): boolean {
  return permissionsFor(role, isPlatformAdmin).has(permission);
}

/** Jerarquia: useful para "admin puede hacer lo de sales". */
const RANK: Record<Role, number> = { sales: 1, admin: 2, owner: 3 };

export function atLeast(role: Role | null, minimum: Role): boolean {
  if (!role) return false;
  return RANK[role] >= RANK[minimum];
}

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}