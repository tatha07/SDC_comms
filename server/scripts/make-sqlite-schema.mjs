#!/usr/bin/env node
/**
 * Derives prisma/schema.sqlite.prisma from prisma/schema.prisma for the test suite and
 * the sandbox preview. The product database is PostgreSQL; this variant exists so tests
 * and the zero-infra demo run without a Postgres server. The schema intentionally avoids
 * enums/JSON/array columns, so a provider swap is the only change needed.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, '..', 'prisma', 'schema.prisma');
const out = path.join(here, '..', 'prisma', 'schema.sqlite.prisma');

let schema = readFileSync(src, 'utf8');

if (/^\s*enum\s+\w+/m.test(schema)) {
  console.error('make-sqlite-schema: schema.prisma contains enum blocks — SQLite does not support them. Refactor to String columns.');
  process.exit(1);
}

schema = schema.replace('provider = "postgresql"', 'provider = "sqlite"')
  .replace('output   = "../src/generated/client"', 'output = "../src/generated/client-test"')
  .replace(/output\s*=\s*"..\/src\/generated\/client"/, 'output = "../src/generated/client-test"');

writeFileSync(out, schema);
console.log('make-sqlite-schema: wrote prisma/schema.sqlite.prisma (SQLite variant)');
