import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist', 'convex/_generated', 'packages/*/dist', 'packages/todo-plugin/omarchy-plugin']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { varsIgnorePattern: '^_+$', argsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // Mobile workspace data goes through the store seam (apps/mobile/src/store)
    // so local mode can answer it from the device. Account bootstrap and the
    // release channel are cloud-only and stay on Convex directly.
    files: ['apps/mobile/**/*.{ts,tsx}'],
    ignores: [
      'apps/mobile/src/store/**',
      'apps/mobile/src/test/**',
      'apps/mobile/src/hooks/useWorkspaceState.ts',
      'apps/mobile/src/hooks/useMobileRelease.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'convex/react',
              importNames: ['useQuery', 'useMutation', 'useAction', 'usePaginatedQuery', 'useConvex'],
              message: 'Use the store hooks from src/store (useStoreQuery, useStoreMutation, ...).',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['scripts/**/*.{js,mjs,ts}', 'convex/**/*.ts', 'packages/cli/src/**/*.ts', 'vite.config.ts'],
    languageOptions: {
      globals: globals.node,
    },
  },
])
