import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const root = import.meta.dirname

/**
 * Production CSP for bundled UI pages (docs/security.md). Directives that only work as
 * response headers (frame-ancestors) are added by the dainamo:// protocol handler in M1.
 */
export const PRODUCTION_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

function productionCspPlugin(): Plugin {
  return {
    name: 'dainamo:production-csp',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: (html) =>
        html.replace(
          '<meta charset="UTF-8" />',
          `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${PRODUCTION_CSP}" />`,
        ),
    },
  }
}

const alias = {
  '@shared': resolve(root, 'src/shared'),
  '@core': resolve(root, 'src/core'),
}

export default defineConfig({
  main: {
    resolve: { alias },
    build: {
      rolldownOptions: {
        input: { index: resolve(root, 'src/main/index.ts') },
      },
    },
  },
  preload: {
    resolve: { alias },
    build: {
      // Sandboxed preloads cannot load ES modules or sibling chunks, so each preload must be
      // one self-contained CommonJS file. scripts/verify-build.mjs enforces this.
      isolatedEntries: true,
      externalizeDeps: false,
      rolldownOptions: {
        input: {
          chrome: resolve(root, 'src/preload/chrome.ts'),
          internal: resolve(root, 'src/preload/internal.ts'),
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },
  renderer: {
    root: resolve(root, 'src/renderer'),
    resolve: { alias },
    plugins: [react(), tailwindcss(), productionCspPlugin()],
    build: {
      rolldownOptions: {
        input: {
          chrome: resolve(root, 'src/renderer/chrome/index.html'),
          internal: resolve(root, 'src/renderer/internal/index.html'),
        },
      },
    },
  },
})
