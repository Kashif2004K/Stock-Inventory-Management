import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../../..');

let envLoaded = false;

export function loadDotEnv() {
  if (envLoaded) return;
  dotenv.config({ path: path.join(repoRoot, '.env') });
  dotenv.config({ path: path.join(repoRoot, 'server', '.env'), override: true });
  envLoaded = true;
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  MONGODB_URI: z.string().trim().default(''),
  MONGODB_SERVER_SELECTION_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(120000)
    .default(10000),
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(1),
  CLIENT_ORIGIN: z.string().trim().min(1).default('http://localhost:5173')
});

/**
 * Parses and validates environment variables.
 * Throws a descriptive error on invalid configuration.
 */
export function parseEnv(rawEnv = process.env) {
  loadDotEnv();
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }

  const allowedOrigins = result.data.CLIENT_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return {
    ...result.data,
    allowedOrigins
  };
}

export const env = parseEnv();
