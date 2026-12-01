import { describe, expect, it } from 'vitest'
import { packageOfModule } from './bundled-packages'

describe('packageOfModule (D-088)', () => {
  it.each([
    ['/repo/node_modules/react/cjs/react.production.js', 'react'],
    ['/repo/node_modules/@sqlite.org/sqlite-wasm/dist/index.mjs', '@sqlite.org/sqlite-wasm'],
    [
      '/repo/node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm?inline',
      '@sqlite.org/sqlite-wasm',
    ],
    // The innermost package: a dependency nested inside another.
    ['/repo/node_modules/react-dom/node_modules/scheduler/index.js', 'scheduler'],
    ['C:\\repo\\node_modules\\zod\\index.js', 'zod'],
    ['\0/repo/node_modules/zustand/esm/index.mjs', 'zustand'],
    ['/repo/src/main/index.ts', null],
    ['\0vite/modulepreload-polyfill.js', null],
  ])('%s gives %s', (id, name) => {
    expect(packageOfModule(id)).toBe(name)
  })
})
