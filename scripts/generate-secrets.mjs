#!/usr/bin/env node
/**
 * Genera SESSION_SECRET y TOKEN_ENCRYPTION_KEY (32 bytes cada uno, base64).
 *
 *   node scripts/generate-secrets.mjs
 */
import { randomBytes } from 'node:crypto';

const session = randomBytes(32).toString('base64');
const token = randomBytes(32).toString('base64');

console.log(`
Pegalo en tu .env:

SESSION_SECRET=${session}
TOKEN_ENCRYPTION_KEY=${token}

Guardalos en el gestor de secretos del deploy. Rotar TOKEN_ENCRYPTION_KEY
requiere re-cifrar las filas de oauth_tokens (Fase 4).
`);