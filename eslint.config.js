import js from '@eslint/js';
import boundaries from 'eslint-plugin-boundaries';
import tseslint from 'typescript-eslint';
import layout from './tooling/multiline-layout.js';
import { createUiContractRules } from './packages/admin-ui/vendor/freebase-design-system/eslint-ui-contract.mjs';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/coverage/**',
      'packages/admin-ui/vendor/**',
      'packages/admin-ui/stylelint.config.mjs',
      'eslint.config.js',
    ],
  },
  js.configs.recommended,
  {
    files: ['packages/admin-ui/src/**/*.{ts,tsx}'],
    plugins: { layout: { rules: { 'multiline-items': layout } } },
    rules: { 'layout/multiline-items': 'error' },
  },
  ...tseslint.configs.strictTypeChecked,
  {
    files: [
      'vitest.config.ts',
      'packages/filters/src/**/*.ts',
      'packages/mcp/src/**/*.ts',
      'packages/realtime/src/**/*.ts',
      'packages/realtime-client/src/**/*.ts',
      'packages/server/src/**/*.ts',
      'testing/postgres/src/**/*.ts',
      'scripts/**/*.ts',
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.typecheck.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['packages/admin-ui/src/**/*.{ts,tsx}', 'packages/admin-ui/vite.config.ts'],
    plugins: {
      boundaries,
    },
    languageOptions: {
      parserOptions: {
        project: ['./packages/admin-ui/tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    settings: {
      'import/resolver': {
        typescript: {
          alwaysTryTypes: true,
          project: './packages/admin-ui/tsconfig.json',
        },
      },
      'boundaries/include': [
        'packages/admin-ui/src/components/**/*.{ts,tsx}',
        'packages/admin-ui/vendor/freebase-design-system/src/components/**/*.{ts,tsx}',
      ],
      'boundaries/elements': [
        {
          type: 'shell',
          mode: 'file',
          pattern: [
            'packages/admin-ui/src/components/shells/**/*',
            'packages/admin-ui/vendor/freebase-design-system/src/components/shells/**/*',
          ],
        },
        {
          type: 'container',
          mode: 'file',
          pattern: [
            'packages/admin-ui/src/components/containers/**/*',
            'packages/admin-ui/vendor/freebase-design-system/src/components/containers/**/*',
          ],
        },
        {
          type: 'widget',
          mode: 'file',
          pattern: [
            'packages/admin-ui/src/components/widgets/**/*',
            'packages/admin-ui/vendor/freebase-design-system/src/components/widgets/**/*',
          ],
        },
        {
          type: 'part',
          mode: 'file',
          pattern: [
            'packages/admin-ui/src/components/+(displays|inputs)/**/*',
            'packages/admin-ui/vendor/freebase-design-system/src/components/+(displays|inputs)/**/*',
          ],
        },
        {
          type: 'primitive',
          mode: 'file',
          pattern: [
            'packages/admin-ui/src/components/primitives/**/*',
            'packages/admin-ui/vendor/freebase-design-system/src/components/primitives/**/*',
          ],
        },
      ],
    },
    rules: {
      'boundaries/no-unknown': 'off',
      'boundaries/no-unknown-files': 'off',
      'boundaries/element-types': [
        'error',
        {
          default: 'disallow',
          rules: [
            {
              from: 'shell',
              allow: ['shell', 'container', 'widget', 'part', 'primitive'],
            },
            { from: 'container', allow: ['widget', 'part', 'primitive'] },
            { from: 'widget', allow: ['widget', 'part', 'primitive'] },
            { from: 'part', allow: ['part', 'primitive'] },
            { from: 'primitive', allow: ['primitive'] },
          ],
        },
      ],
      '@typescript-eslint/no-confusing-void-expression': 'off',
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksVoidReturn: { attributes: false } },
      ],
    },
  },
  {
    files: ['packages/admin-ui/src/**/*.tsx'],
    ignores: ['packages/admin-ui/src/components/primitives/**/*.tsx'],
    rules: {
      ...createUiContractRules('warn'),
    },
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/restrict-template-expressions': [
        'error',
        { allowNumber: true, allowBoolean: true },
      ],
    },
  },
);
