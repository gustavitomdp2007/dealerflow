import { getEnv } from '@dealerflow/config';
import { closePool } from '@dealerflow/db';
import { buildApp } from './app.js';

const env = getEnv();
const app = await buildApp();

try {
  await app.listen({ port: env.API_PORT, host: '0.0.0.0' });
  app.log.info(`API escuchando en :${env.API_PORT}`);
} catch (error) {
  app.log.error({ err: error }, 'No se pudo arrancar la API');
  process.exit(1);
}

// --- Cierre ordenado -------------------------------------------------------
// Sin esto, un deploy deja conexiones colgadas y la migracion se traba.
let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info(`${signal} recibido, cerrando...`);

  const force = setTimeout(() => {
    app.log.error('Cierre forzado tras 10s');
    process.exit(1);
  }, 10_000);
  force.unref();

  try {
    await app.close();
    await closePool();
    app.log.info('Cierre limpio');
    process.exit(0);
  } catch (error) {
    app.log.error({ err: error }, 'Error en el cierre');
    process.exit(1);
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

process.on('unhandledRejection', (reason) => {
  app.log.error({ reason }, 'unhandledRejection');
});

process.on('uncaughtException', (error) => {
  app.log.fatal({ error }, 'uncaughtException');
  void shutdown('uncaughtException');
});