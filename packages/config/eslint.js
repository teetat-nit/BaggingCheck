// Shared ESLint flat-config presets. Rules here enforce spec ground rule 2 (strict TS, no
// unjustified `any`): `no-explicit-any` is an error, so any exception needs an inline
// `eslint-disable-next-line` with a reason comment that reviewers can see.
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export const baseConfig = [
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
      },
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      eqeqeq: ['error', 'always'],
      'no-console': 'error',
    },
  },
  {
    // Plain JS config files are not part of any TS project.
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    ...tseslint.configs.disableTypeChecked,
  },
  prettier,
];

/** @param {string[]} files */
export const reactConfig = (files) => [
  {
    files,
    languageOptions: { globals: globals.browser },
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },
];

/** @param {string[]} files */
export const nestConfig = (files) => [
  {
    files,
    languageOptions: { globals: globals.node },
    rules: {
      // NestJS DI needs runtime class references for constructor injection, so type-only
      // imports of injectables would break emitDecoratorMetadata.
      '@typescript-eslint/consistent-type-imports': 'off',
      // Nest modules are decorated empty classes by design.
      '@typescript-eslint/no-extraneous-class': 'off',
      // Nest/Swagger DTOs are classes for metadata only; handlers return plain objects of
      // that shape by convention (no instance behaviour is relied on).
      '@typescript-eslint/no-unsafe-class-instance-assignment': 'off',
    },
  },
];

/** Tests may assert presence with `!` after an explicit expectation or a known fixture. */
export const testConfig = (files) => [
  {
    files,
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
];

/** Plain Node scripts (.mjs) outside any TS project. */
export const nodeScriptConfig = (files) => [
  {
    files,
    languageOptions: { globals: globals.node },
  },
];
