#!/usr/bin/env node
/**
 * Copies the generated Prisma clients (src/generated → dist/generated) after `tsc`.
 * Replaces the previous build step `cp -r src/generated dist/generated` — `cp` is a
 * POSIX utility and is not available on Windows. This uses only Node's built-in
 * fs.cp (recursive), so `npm run build` behaves identically on every platform.
 *
 * The destination is recreated from scratch on every build so stale generated files
 * from an earlier build can never leak into dist/ (the old `cp -r` call would even
 * nest a second `generated/` inside `dist/generated` on rebuilds).
 */
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, '..', 'src', 'generated');
const dest = path.join(here, '..', 'dist', 'generated');

if (!existsSync(src)) {
  console.error(
    'copy-generated: src/generated is missing — the Prisma clients are gitignored.\n' +
      'Generate them first with:  npm run generate:all'
  );
  process.exit(1);
}

rmSync(dest, { recursive: true, force: true });
mkdirSync(path.dirname(dest), { recursive: true });
cpSync(src, dest, { recursive: true });
console.log('copy-generated: copied src/generated → dist/generated');
