import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'eslint.config.*'] },
  {
    // js recommended + typescript-eslint recommended (tsc covers types,
    // so the non-type-checked preset is enough here)
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: {
      globals: globals.browser,
    },
  },
  {
    // react-hooks — the highest-value React rules (rules-of-hooks catches
    // hook-order violations, exhaustive-deps catches stale/missing effect
    // deps). eslint-plugin-react-hooks v7 bundles extra React-compiler
    // rules (set-state-in-effect, purity, refs, ...) in its "recommended"
    // presets; those flag this app's idiomatic fetch-in-effect and
    // reset-on-open patterns and need architectural work first, so this
    // gate sticks to the core recommended rules used by the official
    // Vite react-ts template. Adopting the compiler rules is a possible
    // future follow-up.
    files: ['**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    // react-refresh: warn only; the rule itself only scans files that can
    // contain JSX (.tsx here), so plain .ts files are skipped by the plugin
    files: ['**/*.{ts,tsx}'],
    plugins: {
      'react-refresh': reactRefresh,
    },
    rules: {
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true },
      ],
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      // TS already flags genuinely undefined identifiers at compile time;
      // the JS rule misfires on TS globals/types it cannot see.
      'no-undef': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'no-empty': 'error',
    },
  },
);
