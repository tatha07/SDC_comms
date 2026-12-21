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
    sequential: true,
  },
});
