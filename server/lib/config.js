// All runtime settings come from env so the same code runs in dev, tests and production.
import { randomBytes } from 'node:crypto';

const env = process.env;
export function loadConfig(overrides = {}) {
  return {
    port: Number(env.PORT ?? 8787),
    dbPath: env.KILN_DB ?? 'kiln.db', // ':memory:' in tests
    dataDir: env.KILN_DATA ?? 'data', // run workspaces, uploaded assets
    publicUrl: env.KILN_PUBLIC_URL ?? 'http://localhost:5173',
    // 32-byte key (hex) for encrypting provider API keys at rest. Required in production.
    secretKey: env.KILN_SECRET_KEY ?? (env.NODE_ENV === 'production' ? null : randomBytes(32).toString('hex')),
    sandbox: env.KILN_SANDBOX ?? 'process', // 'docker' in production, 'process' is dev-only
    github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET },
    google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET },
    ...overrides,
  };
}
