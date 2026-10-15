/**
 * Entrypoint del seed de desarrollo.
 *
 *   pnpm db:seed
 *
 * Crea planes, un platform admin y dos concesionarias de ejemplo con usuarios y
 * roles. Es idempotente: se puede correr varias veces sin duplicar.
 */
import { closePool } from '@dealerflow/db';

const { seed } = await import('./seed-runner.js');

seed()
  .then(async () => {
    await closePool();
    process.exit(0);
  })
  .catch(async (error: unknown) => {
    console.error('✗ Seed fallo:', error instanceof Error ? error.message : error);
    await closePool();
    process.exit(1);
  });