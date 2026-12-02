import { describe, expect, it } from 'vitest'
import type { AsarFile } from './asar'
import { checkArchive, REQUIRED_FILES } from './archive-rules'

const file = (path: string, unpacked = false): AsarFile => ({ path, size: 1, unpacked })
const manifest = { main: './out/main/index.js' }
const good = [
  ...REQUIRED_FILES.map((path) => file(path)),
  file('out/main/chunks/import-sandbox-0123abcd.js'),
  file('out/main/chunks/filter-parser-4567ef89.js'),
  file('out/renderer/assets/chrome-abc.js'),
  file('node_modules/zod/package.json'),
  file('node_modules/zod/index.js'),
  file('node_modules/zod/src/index.ts'),
]
const allowed = new Set(['zod'])

describe('checkArchive', () => {
  it('accepts the build output, package.json and production dependencies', () => {
    expect(checkArchive(good, allowed, manifest)).toEqual([])
  })

  it.each([
    'src/main/index.ts',
    'tests/e2e/smoke.spec.ts',
    'docs/security.md',
    'scripts/verify-build.ts',
    'resources/brand/dainamo-logo.svg',
    'electron-builder.config.ts',
    'out/main/index.js.map',
    'out/renderer/assets/chrome-abc.js.map',
    'out/main/leftover.ts',
    'node_modules/zod/index.js.map',
  ])('rejects %s', (path) => {
    expect(checkArchive([...good, file(path)], allowed, manifest)).toEqual([
      `app.asar must not contain ${path}`,
    ])
  })

  it('requires the import sandbox script inside the archive', () => {
    const without = good.filter((entry) => !entry.path.includes('chunks/import-sandbox'))
    expect(checkArchive(without, allowed, manifest)).toEqual([
      'app.asar lacks the import sandbox (out/main/chunks/import-sandbox-*.js)',
    ])
  })

  it('requires the filter list parser and the bundled filter engine (D-095)', () => {
    const without = good.filter(
      (entry) => !entry.path.includes('chunks/filter-parser') && !entry.path.endsWith('engine.bin'),
    )
    expect(checkArchive(without, allowed, manifest)).toEqual([
      'app.asar lacks out/main/adblock/engine.bin',
      'app.asar lacks the filter list parser (out/main/chunks/filter-parser-*.js)',
    ])
  })

  it('rejects development packages, scoped ones included', () => {
    const failures = checkArchive(
      [...good, file('node_modules/electron/index.js'), file('node_modules/@electron/fuses/x.js')],
      allowed,
      manifest,
    )
    expect(failures).toEqual([
      'app.asar must not contain node_modules/electron (not a production dependency)',
      'app.asar must not contain node_modules/@electron/fuses (not a production dependency)',
    ])
  })

  it('reports missing entry points and production dependencies', () => {
    const files = good.filter(
      (f) => f.path !== 'out/preload/internal.cjs' && !f.path.startsWith('node_modules/zod'),
    )
    expect(checkArchive(files, allowed, { main: 'src/main/index.ts' })).toEqual([
      'app.asar lacks out/preload/internal.cjs',
      'package.json main is src/main/index.ts',
      'app.asar lacks the production dependency zod',
    ])
  })

  it('allows only sqlite-vec outside the archive', () => {
    const vec = file('node_modules/sqlite-vec-darwin-arm64/vec0.dylib', true)
    const withVec = new Set([...allowed, 'sqlite-vec-darwin-arm64'])
    const vecManifest = file('node_modules/sqlite-vec-darwin-arm64/package.json')
    expect(checkArchive([...good, vecManifest, vec], withVec, manifest)).toEqual([])
    expect(checkArchive([...good, file('out/main/index2.js', true)], allowed, manifest)).toEqual([
      'out/main/index2.js is outside app.asar',
    ])
  })
})
