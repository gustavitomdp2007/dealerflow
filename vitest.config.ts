import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Postgres real de test: la RLS no se puede verificar con mocks.
    // Corre siempre en serie: comparten la misma base.
    fileParallelism: false,
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    include: ['test/**/*.test.ts'],
    globalSetup: ['./test/global-setup.ts'],
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'error',
    },
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});