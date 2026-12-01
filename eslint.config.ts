import { defineConfig } from 'eslint/config'
import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import type { Linter } from 'eslint'
import { builtinModules } from 'node:module'

/** Every Node built-in (fs, events, stream, …), with and without the node: prefix. */
const nodeBuiltins = ['node:*', ...builtinModules.filter((name) => !name.startsWith('_'))]

const baseSyntaxRules = [
  { selector: 'ExportDefaultDeclaration', message: 'Use named exports (AGENTS.md).' },
  {
    selector: 'CatchClause[body.body.length=0]',
    message: 'Never swallow errors: log with context, rethrow, or surface them.',
  },
]

/**
 * Import-boundary rules: see AGENTS.md "Architecture rules". Plain module names are
 * matched exactly (plus their subpaths): gitignore-style patterns such as 'url' would also
 * match any path segment, e.g. '@shared/url/classify-input'.
 */
const restrict = (modules: string[], message: string): Linter.RulesRecord => {
  const exact = modules.filter((name) => !name.includes('*'))
  const wildcards = modules.filter((name) => name.includes('*'))
  return {
    'no-restricted-imports': [
      'error',
      {
        paths: exact.map((name) => ({ name, message })),
        // The schema rejects duplicates (e.g. 'electron' and 'electron/*').
        patterns: [
          { group: [...new Set([...wildcards, ...exact.map((name) => `${name}/*`)])], message },
        ],
      },
    ],
  }
}

export default defineConfig(
  {
    ignores: [
      'out/**',
      'dist/**',
      'release/**',
      'coverage/**',
      'node_modules/**',
      'test-results/**',
      // Local Claude Code state, incl. agent worktrees (whole repo copies with builds).
      '.claude/**',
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
        [
          'electron',
          'electron/*',
          'react',
          'react-dom',
          ...nodeBuiltins,
          '**/main/**',
          '**/preload/**',
          '**/renderer/**',
        ],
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
      [...nodeBuiltins, 'react', 'react-dom', '**/main/**', '**/renderer/**'],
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
  // The import sandbox (D-087) runs in an OS-sandboxed renderer: no Electron, no Node, and
  // nothing of main's that needs them (logging, app, IPC). scripts/verify-build.ts checks
  // the bundle itself.
  {
    files: ['src/main/import/sandbox/**/*.ts'],
    ignores: ['src/main/import/sandbox/**/*.test.ts', 'src/main/import/sandbox/**/*-testing.ts'],
    rules: {
      ...restrict(
        [
          'electron',
          'electron/*',
          ...nodeBuiltins,
          '**/renderer/**',
          '**/preload/**',
          '**/logging',
          '**/logging/**',
          '**/app/**',
          '**/ipc/**',
        ],
        'The import sandbox runs in a sandboxed renderer without Electron or Node (D-087).',
      ),
      'no-restricted-globals': [
        'error',
        ...['process', 'Buffer', '__dirname', '__filename', 'require', 'module'].map((name) => ({
          name,
          message: 'Node-only global; the import sandbox runs in a renderer (D-087).',
        })),
      ],
    },
  },
)
