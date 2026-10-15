import PgBoss from 'pg-boss';
import { getEnv } from '@dealerflow/config';
import { closePool } from '@dealerflow/db';
import { QUEUES, QUEUE_OPTIONS, queueOptions } from '@dealerflow/core';

export function createBoss(): PgBoss {
  const env = getEnv();
  return new PgBoss({
    connectionString: env.DATABASE_URL,
    schema: 'pgboss',
    application_name: 'dealerflow-worker',
    monitorStateIntervalSeconds: 30,
  });
}

/**
 * Encola un job de forma segura desde cualquier parte del sistema. Los
 * reintentos y la dead letter los maneja pg-boss; acalo solo se normaliza.
 *
 * `singletonKey` evita que dos envios del mismo trabajo queden en vuelo a la
 * vez (por ejemplo, dos usuarios tocando "sincronizar" a la vez).
 */
export async function enqueue<T extends Record<string, unknown>>(
  boss: PgBoss,
  queue: string,
  payload: T,
  options: { singletonKey?: string; retryLimit?: number; startAfter?: Date } = {},
): Promise<string | null> {
  const defaults = queueOptions(queue);
  return boss.send(queue, payload, {
    retryLimit: options.retryLimit ?? defaults.retryLimit,
    retryDelay: defaults.retryDelay,
    expireInSeconds: defaults.expireInSeconds,
    ...(options.singletonKey ? { singletonKey: options.singletonKey } : {}),
    ...(options.startAfter ? { startAfter: options.startAfter } : {}),
  });
}

export { closePool, QUEUES, QUEUE_OPTIONS, queueOptions };