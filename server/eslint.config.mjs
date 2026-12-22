// ESLint 9 flat config — strict quality gate for the SDC Workspace server.
// Runs in CI (GitHub Actions) to block broken code from being merged.
//
// Notes:
// - The package has no "type": "module", so this file is .mjs to allow ESM syntax.
// - Type-aware rules (recommendedTypeChecked) require parserOptions.projectService,
//   which picks the nearest tsconfig.json for each file.
// - Generated Prisma client, build output, migrations and one-off scripts are ignored.

import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default [
  // Files that are never linted.
  {
    ignores: [
      'dist/**',
      'src/generated/**',
      'prisma/migrations/**',
      'scripts/*.mjs',
      'eslint.config.*',
    ],
  },

  // Base JS lint rules.
  js.configs.recommended,

  // TypeScript with type-aware (type-checked) lint rules.
  ...tseslint.configs.recommendedTypeChecked,
  {
    files: ['**/*.ts'],
    languageOptions: {
      parserOptions: {
        projectService: {
          // vitest.config.ts lives outside the tsconfig "include" (it uses
          // runtime-only vitest options); lint it with the default project so
          // it stays covered without changing typecheck scope.
          allowDefaultProject: ['vitest.config.ts'],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // Any-typed code is not allowed; fix with proper types instead of disabling.
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },

  // Test files: supertest/vitest integration tests legitimately rely on dynamic
  // access (e.g. `body.someField` on parsed JSON), which trips the type-aware
  // "unsafe" rules. Semantics are unchanged; only type-strictness is relaxed
  // here. no-unused-vars / no-floating-promises stay strict everywhere.
  {
    files: ['src/tests/**'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
];
