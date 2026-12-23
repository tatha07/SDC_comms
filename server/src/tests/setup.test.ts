// Phase-1 setup guard. On a clean checkout `npm test` must work with no prior CI step:
// `test` → `test:prepare` is the ONLY thing that runs before vitest, so test:prepare
// must generate BOTH gitignored Prisma clients — the SQLite variant the test database
// uses AND the PostgreSQL product client that src/db.ts (and therefore every suite)
// imports unconditionally. This mirrors the generation-validation step of the CI
// server gate (docs/ci.md) and fails fast with an actionable message instead of a
// raw "cannot find module" error if that contract regresses.
import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const generatedRoot = path.resolve(__dirname, '..', 'generated');
// The generated clients are CommonJS packages (Prisma custom output); load them
// through createRequire so no bundler/ESM transform is involved.
const requireGenerated = createRequire(__filename);

describe('setup: generated Prisma clients', () => {
  it('test:prepare generated BOTH clients and each exports a constructable PrismaClient', () => {
    // PostgreSQL product client — imported unconditionally by src/db.ts.
    const pgIndex = path.join(generatedRoot, 'client', 'index.js');
    expect(existsSync(pgIndex), 'src/generated/client (PostgreSQL) is missing — run: npm --prefix server run generate:all').toBe(true);
    // SQLite demo/test client — used when SDC_USE_SQLITE=1 (this suite).
    const sqliteIndex = path.join(generatedRoot, 'client-test', 'index.js');
    expect(existsSync(sqliteIndex), 'src/generated/client-test (SQLite) is missing — run: npm --prefix server run generate:all').toBe(true);

    const pg = requireGenerated(pgIndex) as { PrismaClient?: unknown };
    const sqlite = requireGenerated(sqliteIndex) as { PrismaClient?: unknown };
    expect(typeof pg.PrismaClient, 'generated/client must export PrismaClient').toBe('function');
    expect(typeof sqlite.PrismaClient, 'generated/client-test must export PrismaClient').toBe('function');
  });
});
