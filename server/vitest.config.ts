import { defineConfig } from 'vitest/config';

// Provider-agnostic test env. The suite defaults to the self-contained SQLite test
// database (file:./test.db — force-pushed by `npm test` → `test:prepare`) and only
// switches to PostgreSQL when the runner EXPLICITLY opts out of SQLite mode by setting
// SDC_USE_SQLITE to anything other than '1':
//
//   default / SQLite:      unset SDC_USE_SQLITE (or '1')  -> SDC_USE_SQLITE=1, file:./test.db
//   PostgreSQL (CI job):   SDC_USE_SQLITE=0 DATABASE_URL=postgresql://… npm run test:pg
//
// DATABASE_URL is honored ONLY in that explicit non-SQLite mode. A pre-set
// process.env.DATABASE_URL must NOT hijack the default run: `npm test` must stay
// deterministic (always the throwaway test.db) even when the shell or runner exports a
// DATABASE_URL pointing at a developer/production database — this exact hazard was
// observed locally (an ambient DATABASE_URL broke the suite under naive `??` passthrough).
// src/env.ts maps SDC_USE_SQLITE==='1' to the sqlite client variant and anything else to
// the PostgreSQL product client (src/db.ts), so the same suite exercises both providers.
const sqliteMode = process.env.SDC_USE_SQLITE === undefined || process.env.SDC_USE_SQLITE === '1';
const providerEnv = sqliteMode
  ? { SDC_USE_SQLITE: '1', DATABASE_URL: 'file:./test.db' }
  : {
      SDC_USE_SQLITE: String(process.env.SDC_USE_SQLITE),
      DATABASE_URL: process.env.DATABASE_URL ?? 'file:./test.db',
    };

export default defineConfig({
  test: {
    include: ['src/tests/**/*.test.ts'],
    env: {
      ...providerEnv,
      SESSION_SECRET: 'test-session-secret',
      APP_URL: 'http://localhost:3000',
    },
    hookTimeout: 30000,
    testTimeout: 30000,
    // All test files share ONE database (SQLite file or the CI PostgreSQL schema), and
    // every file's beforeAll resets + reseeds it. Running files in parallel means one
    // worker's resetDb() deletes rows another worker just created (FK violations, flaky
    // 500s), so files must run one at a time on both providers.
    fileParallelism: false,
  },
});
