import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/tests/**/*.test.ts'],
    env: {
      SDC_USE_SQLITE: '1',
      DATABASE_URL: 'file:./test.db',
      SESSION_SECRET: 'test-session-secret',
      APP_URL: 'http://localhost:3000',
    },
    hookTimeout: 30000,
    testTimeout: 30000,
    // All test files share one SQLite database, and every file's beforeAll
    // resets + reseeds it. Running files in parallel means one worker's
    // resetDb() deletes rows another worker just created (SQLite FK
    // violations, flaky 500s), so files must run one at a time.
    fileParallelism: false,
  },
});
