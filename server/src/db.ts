// Load .env (explicit path — never rely on dotenv's upward search) BEFORE instantiating
// the client: module import order is not guaranteed and a parent-dir .env must not win.
// (The generated PrismaClient only resolves DATABASE_URL when it is constructed, which
// happens below, after loadEnv has already run.)
import { config as loadEnv } from 'dotenv';
import path from 'node:path';
loadEnv({ path: path.join(__dirname, '../.env') });

import { existsSync } from 'node:fs';
import { env } from './env';

// The two generated clients (PostgreSQL product + SQLite demo/test variant) live in
// src/generated/, which is GITIGNORED — a clean checkout has neither, yet both are
// imported below. The check must run BEFORE they are loaded: a static `import` is
// hoisted above every statement by the TypeScript→CommonJS transform, but a lazy
// require() (below) keeps this guard first in the emitted code. Without it a fresh
// clone dies with a raw MODULE_NOT_FOUND stack; with it the developer gets the
// actionable message printed here instead.
const serverRoot = path.join(__dirname, '..');
function assertGeneratedClient(dirName: 'client' | 'client-test'): void {
  const dir = path.join(__dirname, 'generated', dirName);
  if (!existsSync(dir)) {
    console.error(
      `\n✖ Generated Prisma client not found: ${path.relative(serverRoot, dir)}\n` +
        `  The Prisma clients are gitignored and must be generated before the server can run.\n` +
        `  Fix:  npm --prefix server run generate:all\n` +
        `  (running a dist/ build? rebuild afterwards with:  npm --prefix server run build)\n`
    );
    process.exit(1);
  }
}
assertGeneratedClient('client');
assertGeneratedClient('client-test');

// Type-only import of the product client: erased at runtime (so it cannot load the
// client before the guard above ran), but keeps `PrismaClient` usable as the TYPE
// annotation below — identical to what the previous static value import provided.
import type { PrismaClient } from './generated/client';

// Both generated clients export the same runtime PrismaClient (the schemas only differ
// by provider). We instantiate the one matching the environment and type the result
// with the product (PostgreSQL) client so every caller gets a fully-typed client.
// The `as unknown as` cast below is the one place bridging the two generated types:
// their TS declarations are nominally incompatible ($transaction isolation levels are
// provider-specific) even though the runtime API is identical, so a direct assignment
// cannot typecheck.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy load: has to run after assertGeneratedClient above
const { PrismaClient: PgPrismaClient } = require('./generated/client') as typeof import('./generated/client');
// eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy load: has to run after assertGeneratedClient above
const { PrismaClient: SqlitePrismaClient } = require('./generated/client-test') as typeof import(
  './generated/client-test'
);

const logLevels: Array<'warn' | 'error'> = env.nodeEnv === 'development' ? ['warn', 'error'] : ['error'];

export const prisma: PrismaClient = env.useSqlite
  ? (new SqlitePrismaClient({ log: logLevels }) as unknown as PrismaClient)
  : new PgPrismaClient({ log: logLevels });
