// Load .env (explicit path — never rely on dotenv's upward search) BEFORE instantiating
// the client: module import order is not guaranteed and a parent-dir .env must not win.
// (The generated PrismaClient only resolves DATABASE_URL when it is constructed, which
// happens below, after loadEnv has already run.)
import { config as loadEnv } from 'dotenv';
import path from 'node:path';
loadEnv({ path: path.join(__dirname, '../.env') });

import { env } from './env';

// Both generated clients export the same runtime PrismaClient (the schemas only differ
// by provider). We instantiate the one matching the environment and type the result
// with the product (PostgreSQL) client so every caller gets a fully-typed client.
// The `as unknown as` cast below is the one place bridging the two generated types:
// their TS declarations are nominally incompatible ($transaction isolation levels are
// provider-specific) even though the runtime API is identical, so a direct assignment
// cannot typecheck.
import { PrismaClient } from './generated/client';
import { PrismaClient as SqlitePrismaClient } from './generated/client-test';

const logLevels: Array<'warn' | 'error'> = env.nodeEnv === 'development' ? ['warn', 'error'] : ['error'];

export const prisma: PrismaClient = env.useSqlite
  ? (new SqlitePrismaClient({ log: logLevels }) as unknown as PrismaClient)
  : new PrismaClient({ log: logLevels });
