import { config as loadEnv } from 'dotenv';
import path from 'node:path';

// Explicit path: a stray parent-directory .env must never win over server/.env.
loadEnv({ path: path.join(__dirname, '../.env') });

/**
 * Insecure built-in development fallback for SESSION_SECRET. Development/test keep
 * booting with zero configuration (demo mode must stay one command); production
 * refuses to start with it (see validateProductionEnv below).
 */
export const DEV_SESSION_SECRET = 'dev-only-insecure-session-secret-change-me';

/** Lowercase + strip trailing slashes so origin comparisons are exact-match after normalization.
 * Trailing slashes are trimmed with a loop, not a regex: an unbounded `\/+$` pattern over a
 * user-supplied Origin header is flagged (and rightly so) as a potential super-linear scan. */
export function normalizeOrigin(origin: string): string {
  let normalized = origin.trim().toLowerCase();
  while (normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

/** CORS_ORIGINS is a comma-separated origin list; empty in dev unless explicitly set. */
export function parseCorsOrigins(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => normalizeOrigin(entry))
    .filter((entry) => entry.length > 0);
}

export interface ProductionEnvInput {
  nodeEnv: string;
  sessionSecret?: string;
  databaseUrl?: string;
  corsOrigins?: string;
}

/**
 * Placeholder-shaped SESSION_SECRETs that must never pass the production gate. The
 * old example file shipped `SESSION_SECRET=change-me-to-a-long-random-string` (33
 * chars) — long enough to satisfy the length rule, public in the repo, and an exact
 * copy-paste of it would have booted a forgeable-session production server. The
 * patterns are prefix/keyword heuristics; a real `openssl rand` value cannot match.
 */
const PLACEHOLDER_SECRET_PATTERNS: RegExp[] = [
  /^change[-_ ]?me/i,
  /^(placeholder|example|sample|dummy|test)/i,
  /^session[-_ ]?secret[.!?]?$/i,
  /^secret[.!?]?$/i,
  /password/i,
];

export function isPlaceholderSecret(secret: string): boolean {
  return PLACEHOLDER_SECRET_PATTERNS.some((p) => p.test(secret));
}

/**
 * Pure production configuration check (S1): collects EVERY violation and throws one
 * actionable Error listing each, so a misconfigured deployment fails fast at boot
 * instead of silently running forgeable sessions / a SQLite file as its product DB.
 * No-ops outside production — dev/test keep their zero-config defaults.
 */
export function validateProductionEnv(input: ProductionEnvInput): void {
  if (input.nodeEnv !== 'production') return;

  const violations: string[] = [];

  const secret = input.sessionSecret?.trim() ?? '';
  if (!secret) {
    violations.push(
      'SESSION_SECRET is not set. Generate a strong random value, e.g.: openssl rand -base64 48'
    );
  } else if (secret === DEV_SESSION_SECRET) {
    violations.push(
      'SESSION_SECRET still uses the built-in development default — anyone could forge session ' +
        'cookies. Generate a strong random value, e.g.: openssl rand -base64 48'
    );
  }
  if (secret && secret.length < 32) {
    // The message deliberately does NOT interpolate any property of the secret itself (not even
    // its length): anything derived from process.env is taint that reaches this clear-text log.
    violations.push(
      'SESSION_SECRET must be at least 32 characters to resist brute-forcing the cookie signature.'
    );
  }
  if (secret && secret.length >= 32 && isPlaceholderSecret(secret)) {
    // Same no-echo rule as above: report the shape of the problem, never the value.
    violations.push(
      'SESSION_SECRET looks like a public placeholder (change-me/example/…), not a generated ' +
        'random value — anyone who has read this repository could forge session cookies. ' +
        'Generate a real one, e.g.: openssl rand -base64 48'
    );
  }

  const databaseUrl = input.databaseUrl?.trim() ?? '';
  if (!databaseUrl) {
    violations.push('DATABASE_URL is not set. Production requires the PostgreSQL connection string.');
  } else if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
    // Never echo the URL value here — connection strings can embed credentials
    // (postgres://user:password@host) and this message is printed to clear text.
    violations.push(
      'DATABASE_URL must start with postgres:// or postgresql:// in production — ' +
        'file: SQLite URLs are demo/test only.'
    );
  }

  if (parseCorsOrigins(input.corsOrigins).length === 0) {
    violations.push(
      'CORS_ORIGINS is not set. Provide the comma-separated list of allowed browser origins, ' +
        'e.g. CORS_ORIGINS=https://workspace.example.com'
    );
  }

  if (violations.length > 0) {
    throw new Error(
      'Production environment validation failed — refusing to start:\n' +
        violations.map((v) => `  - ${v}`).join('\n')
    );
  }
}

// Thin module-level invocation: runs at import time (db.ts loads env before the Prisma
// client is constructed), exits with the actionable message instead of a raw stack.
// Dev/test never throw here — validateProductionEnv only checks production.
try {
  validateProductionEnv({
    nodeEnv: process.env.NODE_ENV ?? 'development',
    sessionSecret: process.env.SESSION_SECRET,
    databaseUrl: process.env.DATABASE_URL,
    corsOrigins: process.env.CORS_ORIGINS,
  });
} catch (e) {
  console.error(`\n✖ ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
}

function required(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing required env var: ${name}`);
  return v;
}

function intFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  const parsed = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 3000),
  // PostgreSQL connection in production/dev; file:... when running the SQLite demo/test client.
  databaseUrl: required('DATABASE_URL', 'file:./dev.db'),
  sessionSecret: required('SESSION_SECRET', DEV_SESSION_SECRET),
  appUrl: process.env.APP_URL ?? 'http://localhost:3000',
  // True when APP_URL was explicitly provided. Production socket origins only include
  // APP_URL when it was actually set — an unset APP_URL must NOT silently allowlist its
  // localhost development default in production.
  appUrlExplicit: process.env.APP_URL !== undefined,
  // Allowed cross-origin origins for the Socket.IO handshake (normalized: lowercase, no
  // trailing slash). REQUIRED in production (validated above); empty in dev unless set.
  corsOrigins: parseCorsOrigins(process.env.CORS_ORIGINS),
  // Trust exactly one reverse-proxy hop when enabled — without this, req.ip behind a proxy
  // is the proxy address (rate limiting would lump all users together).
  trustProxy: process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true',
  // Login brute-force protection (failed attempts per IP AND per email; see lib/rate-limit.ts).
  loginRateLimit: {
    max: intFromEnv('LOGIN_RATE_LIMIT_MAX', 10),
    windowMs: intFromEnv('LOGIN_RATE_LIMIT_WINDOW_MS', 900_000), // 15 minutes
  },
  smtp: {
    host: process.env.SMTP_HOST, // when absent, assignment emails are logged and skipped
    port: Number(process.env.SMTP_PORT ?? 587),
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    from: process.env.SMTP_FROM ?? 'SDC Workspace <no-reply@sdc.local>',
  },
  // Set to 1 to use the SQLite-generated client (src/generated/client-test).
  useSqlite: process.env.SDC_USE_SQLITE === '1',
};
