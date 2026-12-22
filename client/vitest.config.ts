import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Component-test config (kept separate from the build config in vite.config.ts).
// jsdom environment + the React plugin for JSX transforms; globals on so
// @testing-library/react auto-cleanup registers its afterEach hook.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['src/test/setup.ts'],
    css: false,
  },
});
