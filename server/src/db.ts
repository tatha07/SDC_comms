// Load .env (explicit path — never rely on dotenv's upward search) BEFORE instantiating
// the client: module import order is not guaranteed and a parent-dir .env must not win.
import { config as loadEnv } from 'dotenv';
import path from 'node:path';
loadEnv({ path: path.join(__dirname, '../.env') });

import { env } from './env';

// Both generated clients export an identical PrismaClient (the schemas only differ by
// provider). We pick which one to instantiate at runtime.
/* eslint-disable @typescript-eslint/no-var-requires */
const mod: { PrismaClient: new (opts?: Record<string, unknown>) => any } = env.useSqlite
  ? require('./generated/client-test')
  : require('./generated/client');

export const prisma = new mod.PrismaClient({
  log: env.nodeEnv === 'development' ? ['warn', 'error'] : ['error'],
});

export type PrismaClient = typeof prisma;
