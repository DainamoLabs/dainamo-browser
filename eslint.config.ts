import { defineConfig } from 'eslint/config'
import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import type { Linter } from 'eslint'

const nodeBuiltins = [
  'node:*',
  'fs',
  'path',
  'os',
  'child_process',
  'crypto',
  'url',
  'http',
  'https',
]

const baseSyntaxRules = [
  { selector: 'ExportDefaultDeclaration', message: 'Use named exports (AGENTS.md).' },
  {
    selector: 'CatchClause[body.body.length=0]',
    message: 'Never swallow errors: log with context, rethrow, or surface them.',
  },
]

/** Import-boundary rules: see AGENTS.md "Architecture rules". */
const restrict = (groups: string[], message: string): Linter.RulesRecord => ({
  'no-restricted-imports': ['error', { patterns: [{ group: groups, message }] }],
})

export default defineConfig(
  {
    ignores: [
      'out/**',
      'dist/**',
      'release/**',
      'coverage/**',
      'node_modules/**',
      'test-results/**',
    ],
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      'no-restricted-syntax': ['error', ...baseSyntaxRules],
    },
  },
  // Standalone Node/Electron scripts written in plain JS: no type-aware linting.
  {
    files: ['scripts/**/*.mjs'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: globals.node },
  },
  // Config files must default-export.
  {
    files: ['*.config.ts'],
    rules: { 'no-restricted-syntax': ['error', ...baseSyntaxRules.slice(1)] },
  },
  // Environment-neutral layers.
  {
    files: ['src/shared/**/*.ts', 'src/core/**/*.ts'],
    rules: {
      ...restrict(
        ['electron', 'electron/*', 'react', 'react-dom', ...nodeBuiltins],
        'src/shared and src/core must stay free of Electron, Node and UI dependencies.',
      ),
      'no-restricted-globals': [
        'error',
        ...['window', 'document', 'navigator', 'location', 'localStorage', 'sessionStorage'].map(
          (name) => ({ name, message: 'Renderer-only global; not available in the main process.' }),
        ),
        ...['process', 'Buffer', '__dirname', 'require'].map((name) => ({
          name,
          message: 'Node-only global; not available in renderers.',
        })),
      ],
    },
  },
  { files: ['src/renderer/**/*.{ts,tsx}'], ...reactHooks.configs.flat.recommended },
  // Renderers: browser APIs only; talk to main through the preload bridge.
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
    rules: {
      ...restrict(
        ['electron', 'electron/*', ...nodeBuiltins, '**/main/**', '**/preload/**'],
        'Renderers may only reach the main process through the preload bridge (window.dainamo).',
      ),
      'no-restricted-syntax': [
        'error',
        ...baseSyntaxRules,
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: 'Untrusted strings must never be rendered as HTML (docs/security.md).',
        },
      ],
    },
  },
  // Sandboxed preloads: `electron` renderer modules only.
  {
    files: ['src/preload/**/*.ts'],
    rules: restrict(
      [...nodeBuiltins, '**/main/**', '**/renderer/**'],
      'Sandboxed preloads cannot use Node modules and must not import main or renderer code.',
    ),
  },
  {
    files: ['src/main/**/*.ts'],
    ignores: ['src/main/logging/**', 'src/main/**/*.test.ts'],
    rules: { 'no-console': 'error' },
  },
  {
    files: ['src/main/**/*.ts'],
    rules: restrict(
      ['**/renderer/**', '**/preload/**'],
      'The main process must not import renderer or preload code.',
    ),
  },
)
