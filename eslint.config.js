// ESLint flat config; Prettier owns formatting, eslint-config-prettier
// disables stylistic rules here.
const js = require('@eslint/js');
const globals = require('globals');
const prettier = require('eslint-config-prettier');
const tseslint = require('typescript-eslint');

module.exports = [
  {
    ignores: ['data/**', '.review_state/**', '.run_state/**', '.claude/skills/impeccable/**'],
  },
  js.configs.recommended,
  {
    // Any CommonJS .js file, repo-wide: scripts/, tools/, root config
    // files, and anything added later. No narrower glob, so a file placed
    // outside today's known locations still gets Node globals instead of
    // failing on environment rather than on code.
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-console': 'off',
    },
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: { ...globals.node } },
  },
  {
    // Layers Vitest globals on top of the CommonJS/module block above,
    // which still matches these same files and supplies Node globals.
    files: ['tests/**/*.{js,mjs,cjs}'],
    languageOptions: {
      globals: {
        describe: 'readonly',
        it: 'readonly',
        test: 'readonly',
        expect: 'readonly',
        beforeEach: 'readonly',
        afterEach: 'readonly',
        beforeAll: 'readonly',
        afterAll: 'readonly',
        vi: 'readonly',
      },
    },
  },
  // TypeScript lint for the Worker and its tests. tsc checks the types in `npm test`.
  ...tseslint.configs.recommended.map((config) => ({ ...config, files: ['**/*.ts'] })),
  {
    files: ['**/*.ts'],
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // The food log is the owner's health data and never reaches an outside service (REPO-RULES.md,
    // Private data), so the log code cannot fetch, open a socket, import dynamically or import the lookup clients.
    files: ['src/log/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'The food log never calls out.' },
        { name: 'WebSocket', message: 'The food log never calls out.' },
        { name: 'EventSource', message: 'The food log never calls out.' },
        // Bars globalThis.WebSocket, self.fetch, Reflect.get(globalThis, ...) and the like at once.
        {
          name: 'globalThis',
          message: 'The food log never reaches for globals lint cannot check.',
        },
        { name: 'self', message: 'The food log never reaches for globals lint cannot check.' },
      ],
      'no-restricted-properties': [
        'error',
        { property: 'fetch', message: 'The food log never calls out.' },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: 'ImportExpression', message: 'The food log imports only what lint can check.' },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '**/food/usda*',
                '**/food/open-food-facts*',
                '**/food/tools*',
                'cloudflare:sockets',
                'node:net',
                'node:tls',
                'node:http',
                'node:https',
                'node:http2',
                'node:dgram',
                'net',
                'tls',
                'http',
                'https',
                'http2',
                'dgram',
              ],
              message: 'The food log never calls out or uses a lookup client.',
            },
            {
              group: ['**/food/nutrients*'],
              importNames: ['requestJson'],
              message: 'The food log never calls out.',
            },
          ],
        },
      ],
    },
  },
  prettier,
];
