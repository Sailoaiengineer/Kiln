// All runtime settings come from env so the same code runs in dev, tests and production.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const env = process.env;
export function loadConfig(overrides = {}) {
  return {
    port: Number(env.PORT ?? 8787),
    // Loopback by default: the dev 'process' sandbox must never be reachable from the network.
    host: env.HOST ?? (env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1'),
    dbPath: env.KILN_DB ?? 'kiln.db', // ':memory:' in tests
    dataDir: env.KILN_DATA ?? 'data', // run workspaces, uploaded assets
    publicUrl: env.KILN_PUBLIC_URL ?? 'http://localhost:5173',
    // 32-byte key (hex) for encrypting provider API keys at rest. Required in production.
    secretKey: env.KILN_SECRET_KEY ?? (env.NODE_ENV === 'production' ? null : devSecret(overrides.dataDir ?? env.KILN_DATA ?? 'data')),
    // 'process' has no filesystem/network isolation: dev and tests only, so production defaults to docker.
    sandbox: env.KILN_SANDBOX ?? (env.NODE_ENV === 'production' ? 'docker' : 'process'),
    github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET },
    google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET },
    ...overrides,
  };
}

// Dev only: generate once and keep it in the data dir so saved API keys survive restarts.
function devSecret(dir) {
  const f = join(dir, 'dev-secret.key');
  if (existsSync(f)) return readFileSync(f, 'utf8').trim();
  const k = randomBytes(32).toString('hex');
  mkdirSync(dir, { recursive: true });
  writeFileSync(f, k, { mode: 0o600 });
  return k;
}
