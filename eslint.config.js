import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['node_modules/', '.orca/', 'dist/', 'scripts/orca-types/'] },

  // Shared: the recommended rules, tuned to the codebase's terse style.
  js.configs.recommended,
  {
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      // `while (true)` loops with explicit breaks are deliberate here.
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      // Flags `let x = ''` defaults that are overwritten in a try block; noise for this code.
      'no-useless-assignment': 'off'
    }
  },

  // Worker: TypeScript run by Orca's trusted worker (Node, type stripping).
  {
    files: ['src/**/*.ts'],
    extends: [tseslint.configs.recommended],
    languageOptions: { globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      // Type-only imports must be marked so they vanish when the .ts is loaded without a compiler.
      '@typescript-eslint/consistent-type-imports': 'error'
    }
  },
  {
    // Fixture strings such as 'C:\repo\a.ts' hold "\r" and "\a" escapes. The assertions compare
    // the same literals, so the tests are consistent; fixing the fixtures is left to the authors.
    files: ['src/worker.test.ts'],
    rules: { 'no-useless-escape': 'off' }
  },

  // Panel: plain browser ES modules.
  {
    files: ['panel/**/*.js'],
    languageOptions: {
      sourceType: 'module',
      globals: { ...globals.browser }
    }
  },

  // Tooling: Node scripts and the CI test shim.
  {
    files: ['scripts/**/*.{js,mjs}', 'test/**/*.{js,mjs}', '*.config.js'],
    languageOptions: {
      sourceType: 'module',
      globals: { ...globals.node }
    }
  }
)
