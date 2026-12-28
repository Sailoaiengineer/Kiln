// All runtime settings come from env so the same code runs in dev, tests and production.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { availableParallelism } from 'node:os';

const env = process.env;
// Whole-number env value in [min, max]; an invalid value stops the server at boot instead of silently using a default.
const intEnv = (name, def, min, max) => {
  const raw = env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number from ${min} to ${max}, got "${raw}"`);
  return n;
};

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
    // Optional OCI runtime for code containers, e.g. runsc (gVisor) or sysbox-runc. Passed as docker --runtime.
    dockerRuntime: env.KILN_DOCKER_RUNTIME || undefined,
    sandbox: env.KILN_SANDBOX ?? (env.NODE_ENV === 'production' ? 'docker' : 'process'),
    // Local Ollama server for the AI module. Unset disables it. Only the server sets this, never a request.
    ollamaUrl: env.KILN_OLLAMA_URL || undefined,
    ollamaModels: env.KILN_OLLAMA_MODELS ?? '', // comma list; empty means ask <KILN_OLLAMA_URL>/api/tags
    github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET },
    google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET },
    // Verification and reset mail. Production defaults to Resend, because the console transport writes live links to the log.
    mail: {
      transport: env.KILN_MAIL_TRANSPORT || (env.NODE_ENV === 'production' ? 'resend' : 'console'),
      from: env.KILN_MAIL_FROM || 'Kiln <no-reply@localhost>',
      resendApiKey: env.KILN_RESEND_API_KEY ?? '',
      // Mails sent per second at most. Resend allows 2 a second unless the account has a higher limit.
      perSec: intEnv('KILN_MAIL_PER_SEC', 2, 1, 1000),
    },
    // Members per project, Owner included. Accepting an invite or adding a member past this cap is refused with 409. Integer 2..500.
    maxMembers: intEnv('KILN_MAX_MEMBERS', 50, 2, 500),
    // Programs (each its own container, one CPU) and terminals running at once on this server, for everyone together.
    // One more is refused with 503 until one ends. Defaults follow the CPU count; raise them on a separate runner host.
    maxRuns: intEnv('KILN_MAX_RUNS', availableParallelism() * 2, 1, 10_000),
    maxTerminals: intEnv('KILN_MAX_TERMINALS', availableParallelism() * 8, 1, 10_000),
    // Set KILN_TRUST_PROXY=1 only when exactly one reverse proxy that appends to X-Forwarded-For sits in front of Kiln.
    // Otherwise clients can send their own X-Forwarded-For and dodge the per-IP limits.
    trustProxy: env.KILN_TRUST_PROXY === '1' || env.KILN_TRUST_PROXY === 'true',
    rateLimit: {
      // Requests per minute per client IP on /api, for requests without a valid session.
      ipPerMin: intEnv('KILN_RATE_IP_PER_MIN', 600, 10, 1_000_000),
      // Requests per minute per signed-in user on /api. Keyed by user, so a shared NAT does not share this budget.
      userPerMin: intEnv('KILN_RATE_USER_PER_MIN', 600, 10, 1_000_000),
      // Mutating requests (POST, PUT, PATCH, DELETE) per minute per signed-in user.
      writesPerMin: intEnv('KILN_RATE_WRITES_PER_MIN', 240, 10, 1_000_000),
    },
    // Extension registry (Open VSX API). Empty turns off search and install by name; .vsix upload still works.
    openVsxUrl: (env.KILN_OPENVSX_URL ?? 'https://open-vsx.org').replace(/\/+$/, ''),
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
