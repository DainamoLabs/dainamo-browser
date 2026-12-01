// Build support for the import sandbox's SQLite (D-088), shared by electron.vite.config.ts
// and vitest.config.ts so the unit tests run the same SQLite build as the sandbox.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Alias, Plugin } from 'vite'

/**
 * The import sandbox runs SQLite's WebAssembly build in a renderer. Main's build resolves
 * packages for Node, which would pick the package's Node build: point the bare name at its
 * browser build instead (the `sqlite3.wasm` export resolves as usual). `root` is the
 * repository (bundled config files do not keep their own location).
 */
export function sqliteWasmAlias(root: string): Alias {
  return {
    find: /^@sqlite\.org\/sqlite-wasm$/,
    replacement: join(root, 'node_modules', '@sqlite.org', 'sqlite-wasm', 'dist', 'index.mjs'),
  }
}

/**
 * `import url from './x.wasm?inline'`: the file as a base64 `data:` URL inside the bundle.
 * Vite does this for browser builds only; the sandbox's bundle is built with main's, and it
 * must fetch nothing at run time.
 */
export function inlineWasmPlugin(): Plugin {
  return {
    name: 'dainamo:inline-wasm',
    enforce: 'pre',
    load(id) {
      if (!id.endsWith('.wasm?inline')) return null
      const bytes = readFileSync(id.slice(0, -'?inline'.length))
      return `export default ${JSON.stringify(`data:application/wasm;base64,${bytes.toString('base64')}`)}`
    },
  }
}
