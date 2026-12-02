import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { developmentCsp } from './src/shared/security/csp'
import { inlineWasmPlugin, sqliteWasmAlias } from './scripts/vite/sqlite-wasm'
import { bundledPackagesPlugin } from './scripts/vite/bundled-packages'
import { filterEnginePlugin } from './scripts/vite/filter-engine'

const root = import.meta.dirname

const DEV_SERVER_PORT = 5173

/**
 * Renderer adjustments for the dainamo:// protocol (docs/architecture.md, "Internal pages"):
 * - production builds use absolute `/assets/…` URLs, so pages work at any route depth
 *   (electron-vite forces a relative base, which breaks nested routes);
 * - the dev server injects a development CSP; production CSP is a response header set by
 *   the protocol handler.
 */
function dainamoRendererPlugin(): Plugin {
  return {
    name: 'dainamo:renderer',
    config: (_config, env) => (env.command === 'build' ? { base: '/' } : {}),
    transformIndexHtml: {
      order: 'post',
      handler: (html, ctx) => {
        if (ctx.server === undefined) return html
        const csp = developmentCsp(`http://localhost:${DEV_SERVER_PORT}`)
        return html.replace(
          '<meta charset="UTF-8" />',
          `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`,
        )
      },
    },
  }
}

const alias = {
  '@shared': resolve(root, 'src/shared'),
  '@core': resolve(root, 'src/core'),
}

export default defineConfig({
  main: {
    resolve: {
      alias: [
        ...Object.entries(alias).map(([find, replacement]) => ({ find, replacement })),
        // The import sandbox's bundle is built with main's (D-087, D-088).
        sqliteWasmAlias(root),
      ],
    },
    // The filter engine is built from the bundled lists into out/main/adblock (D-095).
    plugins: [inlineWasmPlugin(), bundledPackagesPlugin(), filterEnginePlugin(root)],
    build: {
      // Bundle zod and any other library into the main bundle, so the packaged app ships
      // no node_modules (D-036). scripts/verify-build.ts checks the result.
      externalizeDeps: false,
      rolldownOptions: {
        input: { index: resolve(root, 'src/main/index.ts') },
      },
    },
  },
  preload: {
    resolve: { alias },
    plugins: [bundledPackagesPlugin()],
    build: {
      // Sandboxed preloads cannot load ES modules or sibling chunks, so each preload must be
      // one self-contained CommonJS file. scripts/verify-build.mjs enforces this.
      isolatedEntries: true,
      externalizeDeps: false,
      rolldownOptions: {
        input: {
          chrome: resolve(root, 'src/preload/chrome.ts'),
          internal: resolve(root, 'src/preload/internal.ts'),
          suggestions: resolve(root, 'src/preload/suggestions.ts'),
          'import-sandbox': resolve(root, 'src/preload/import-sandbox.ts'),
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
    plugins: [react(), tailwindcss(), dainamoRendererPlugin(), bundledPackagesPlugin()],
    server: {
      port: DEV_SERVER_PORT,
      strictPort: true,
      // Internal pages run on dainamo:// origins, so the HMR client must be told where the
      // dev server's websocket is.
      ws: { protocol: 'ws', host: 'localhost', clientPort: DEV_SERVER_PORT },
    },
    build: {
      rolldownOptions: {
        input: {
          chrome: resolve(root, 'src/renderer/chrome/index.html'),
          internal: resolve(root, 'src/renderer/internal/index.html'),
          suggestions: resolve(root, 'src/renderer/suggestions/index.html'),
        },
      },
    },
  },
})
