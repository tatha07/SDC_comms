import { config as loadEnv } from 'dotenv';
import path from 'node:path';

// Explicit path: a stray parent-directory .env must never win over server/.env.
loadEnv({ path: path.join(__dirname, '../.env') });

function required(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing required env var: ${name}`);
  return v;
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 3000),
  // PostgreSQL connection in production/dev; file:... when running the SQLite demo/test client.
  databaseUrl: required('DATABASE_URL', 'file:./dev.db'),
  sessionSecret: required('SESSION_SECRET', 'dev-only-insecure-session-secret-change-me'),
  appUrl: process.env.APP_URL ?? 'http://localhost:3000',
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
