import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import { inlineWasmPlugin, sqliteWasmAlias } from './scripts/vite/sqlite-wasm.ts'

const root = import.meta.dirname

export default defineConfig({
  plugins: [inlineWasmPlugin()],
  resolve: {
    alias: [
      { find: '@shared', replacement: resolve(root, 'src/shared') },
      { find: '@core', replacement: resolve(root, 'src/core') },
      // The import sandbox's tests run the same SQLite build as the sandbox (D-088).
      sqliteWasmAlias(root),
    ],
  },
  test: {
    include: ['src/**/*.test.ts', 'tests/unit/**/*.test.ts', 'scripts/**/*.test.ts'],
    environment: 'node',
  },
})
