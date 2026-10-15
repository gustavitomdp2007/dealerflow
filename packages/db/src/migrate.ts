import { runMigrations } from './client.js';

runMigrations()
  .then(() => {
    console.log('\n✓ Migraciones aplicadas.');
    process.exit(0);
  })
  .catch((error: unknown) => {
    console.error('\n✗ Error en migraciones:', error instanceof Error ? error.message : error);
    process.exit(1);
  });