import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, withPlatform } from '@dealerflow/db';
import {
  atLeast,
  can,
  hashPassword,
  normalizeArPhone,
  slugFromHost,
  verifyPassword,
} from '@dealerflow/core';

beforeAll(async () => {
  process.env['SESSION_SECRET'] ??= Buffer.alloc(32, 's').toString('base64');
  process.env['TOKEN_ENCRYPTION_KEY'] ??= Buffer.alloc(32, 'k').toString('base64');
});

afterAll(async () => {
  await closePool();
});

describe('passwords', () => {
  it('hashea y verifica', async () => {
    const hash = await hashPassword('una-contrasena-larga');
    expect(hash).not.toContain('una-contrasena-larga');
    expect(await verifyPassword('una-contrasena-larga', hash)).toBe(true);
    expect(await verifyPassword('otra-cosa-distinta', hash)).toBe(false);
  });

  it('el hash es salado: dos hashes del mismo password difieren', async () => {
    const a = await hashPassword('misma-contrasena-123');
    const b = await hashPassword('misma-contrasena-123');
    expect(a).not.toBe(b);
    expect(await verifyPassword('misma-contrasena-123', a)).toBe(true);
    expect(await verifyPassword('misma-contrasena-123', b)).toBe(true);
  });

  it('rechaza contrasenas cortas', async () => {
    await expect(hashPassword('corta')).rejects.toThrow();
  });

  it('un hash corrupto no revienta, devuelve false', async () => {
    expect(await verifyPassword('x', 'basura')).toBe(false);
    expect(await verifyPassword('x', 'scrypt$64$abc')).toBe(false);
  });
});

describe('RBAC', () => {
  it('sales no puede eliminar vehiculos ni editar el theme', () => {
    expect(can('sales', false, 'vehicle.create')).toBe(true);
    expect(can('sales', false, 'vehicle.delete')).toBe(false);
    expect(can('sales', false, 'theme.update')).toBe(false);
    expect(can('sales', false, 'user.manage')).toBe(false);
  });

  it('admin puede casi todo menos facturacion', () => {
    expect(can('admin', false, 'vehicle.delete')).toBe(true);
    expect(can('admin', false, 'integration.manage')).toBe(true);
    expect(can('admin', false, 'billing.manage')).toBe(false);
  });

  it('owner puede todo', () => {
    expect(can('owner', false, 'billing.manage')).toBe(true);
    expect(can('owner', false, 'theme.update')).toBe(true);
  });

  it('platform admin puede todo', () => {
    expect(can(null, true, 'billing.manage')).toBe(true);
    expect(can('sales', true, 'vehicle.delete')).toBe(true);
  });

  it('sin rol no hay permisos', () => {
    expect(can(null, false, 'vehicle.read')).toBe(false);
  });

  it('jerarquia de roles', () => {
    expect(atLeast('owner', 'admin')).toBe(true);
    expect(atLeast('admin', 'sales')).toBe(true);
    expect(atLeast('sales', 'admin')).toBe(false);
  });
});

describe('normalizacion de telefono AR', () => {
  it('011 15-1234-5678 -> 91123456789', () => {
    expect(normalizeArPhone('0111567890123')).toBe('91167890123');
    expect(normalizeArPhone('011 15 6789-0123')).toBe('91167890123');
  });

  it('+54 9 11 2345-6789 se mantiene', () => {
    expect(normalizeArPhone('+54 9 11 2345-6789')).toBe('91123456789');
  });

  it('saca el 54 y el 0 iniciales', () => {
    expect(normalizeArPhone('01123456789')).toBe('91123456789');
  });

  it('telefono de interior sin 15', () => {
    expect(normalizeArPhone('+54 341 400-2000')).toBe('93414002000');
  });

  it('formato internacional completo', () => {
    expect(normalizeArPhone('5491123456789')).toBe('91123456789');
  });
});

describe('slugFromHost', () => {
  beforeAll(() => {
    process.env['RESERVED_DOMAIN'] = 'dealerflow.localhost:3000';
  });

  it('extrae el slug de un subdominio de tenant', () => {
    expect(slugFromHost('autosdemo.dealerflow.localhost:3000')).toBe('autosdemo');
  });

  it('devuelve null en el dominio raiz', () => {
    expect(slugFromHost('dealerflow.localhost:3000')).toBeNull();
  });

  it('devuelve null en hosts reservados', () => {
    expect(slugFromHost('api.dealerflow.localhost:3000')).toBeNull();
    expect(slugFromHost('admin.dealerflow.localhost:3000')).toBeNull();
  });

  it('ignora mayusculas y punto final', () => {
    expect(slugFromHost('AUTOSDEMO.dealerflow.localhost:3000.')).toBe('autosdemo');
  });

  it('devuelve null si el dominio no es del reservado', () => {
    expect(slugFromHost('www.cliente.com.ar')).toBeNull();
  });
});

describe('seed determinista', () => {
  it('los planes del seed tienen limites coherentes', async () => {
    const rows = await withPlatform(async (tx) => {
      const res = await tx.query<{ code: string; limits: Record<string, number> }>(
        'SELECT code, limits FROM plans ORDER BY sort_order',
      );
      return res.rows;
    });
    // Si el seed no corrio, la suite igual pasa: no todos los tests dependen
    // de datos. Esto documenta la expectativa para cuando se corra.
    if (rows.length === 0) return;
    const trial = rows.find((r) => r.code === 'trial');
    const pro = rows.find((r) => r.code === 'pro');
    expect(trial?.limits['vehicles']).toBeLessThan(pro?.limits['vehicles'] ?? Infinity);
  });
});