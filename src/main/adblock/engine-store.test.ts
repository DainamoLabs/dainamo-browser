import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FiltersEngine, Request } from '@ghostery/adblocker'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testLogger } from '../storage/testing'
import {
  buildEngine,
  currentEngineVersion,
  encodeEngineFile,
  type EngineMeta,
  type EngineSource,
} from './engine-file'
import { createFilterEngineStore, nodeEngineFiles, type LoadedEngine } from './engine-store'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dainamo-engine-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function engineFile(source: EngineSource, fetchedAt: number, rule: string): Uint8Array {
  const meta: EngineMeta = {
    format: 1,
    engineVersion: currentEngineVersion(),
    source,
    lists: [{ id: 'easylist', version: String(fetchedAt) }],
    listsFetchedAt: fetchedAt,
  }
  return encodeEngineFile(meta, buildEngine([rule]).serialize())
}

const blocks = (loaded: LoadedEngine | null, host: string) =>
  loaded?.engine.match(
    Request.fromRawDetails({
      url: `https://${host}/a.js`,
      sourceUrl: 'https://site.example/',
      type: 'script',
    }),
  ).match ?? false

const paths = () => ({
  bundledPath: join(dir, 'bundled.bin'),
  cachePath: join(dir, 'adblock', 'engine.bin'),
})

describe('filter engine store (D-095)', () => {
  it('loads the bundled engine when the profile has none', async () => {
    await writeFile(paths().bundledPath, engineFile('bundled', 100, '||bundled.example^'))
    const log = testLogger()
    const store = createFilterEngineStore({ ...paths(), log })
    expect(store.current()).toBeNull()
    await store.ready
    expect(store.current()?.meta.source).toBe('bundled')
    expect(blocks(store.current(), 'bundled.example')).toBe(true)
    expect(log.info).toHaveBeenCalledWith(
      'filter engine loaded',
      expect.objectContaining({ source: 'bundled', ms: expect.any(Number) as number }),
    )
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('prefers the newer lists: a download, or an app update that ships newer ones', async () => {
    const { bundledPath, cachePath } = paths()
    await writeFile(bundledPath, engineFile('bundled', 100, '||bundled.example^'))
    await nodeEngineFiles.mkdir(join(dir, 'adblock'))
    await writeFile(cachePath, engineFile('downloaded', 200, '||downloaded.example^'))
    const newer = createFilterEngineStore({ ...paths(), log: testLogger() })
    await newer.ready
    expect(newer.current()?.meta.source).toBe('downloaded')

    await writeFile(bundledPath, engineFile('bundled', 300, '||bundled.example^'))
    const updatedApp = createFilterEngineStore({ ...paths(), log: testLogger() })
    await updatedApp.ready
    expect(updatedApp.current()?.meta.source).toBe('bundled')
  })

  it('falls back to the other engine when the newest is damaged', async () => {
    const { bundledPath, cachePath } = paths()
    await writeFile(bundledPath, engineFile('bundled', 100, '||bundled.example^'))
    await nodeEngineFiles.mkdir(join(dir, 'adblock'))
    const damaged = engineFile('downloaded', 200, '||downloaded.example^')
    const at = damaged.length - 10
    damaged[at] = (damaged[at] ?? 0) ^ 0xff
    await writeFile(cachePath, damaged)
    const log = testLogger()
    const store = createFilterEngineStore({ ...paths(), log })
    await store.ready
    expect(store.current()?.meta.source).toBe('bundled')
    expect(log.warn).toHaveBeenCalledWith(
      'filter engine file could not be loaded',
      expect.objectContaining({ what: 'downloaded' }),
    )
  })

  it('blocks nothing, without failing, when no engine loads', async () => {
    await writeFile(paths().bundledPath, 'not an engine')
    const log = testLogger()
    const store = createFilterEngineStore({ ...paths(), log })
    await expect(store.ready).resolves.toBeUndefined()
    expect(store.current()).toBeNull()
    expect(log.error).toHaveBeenCalledWith(
      'no filter engine could be loaded; ads and trackers are not blocked',
    )
  })

  it('builds the e2e engine from test rules and never replaces it', async () => {
    const store = createFilterEngineStore({
      ...paths(),
      testRules: '||test.example^',
      log: testLogger(),
    })
    await store.ready
    expect(store.current()?.meta.source).toBe('test')
    expect(blocks(store.current(), 'test.example')).toBe(true)
    await expect(store.replace(engineFile('downloaded', 1, '||x.example^'))).rejects.toThrow()
  })

  it('replaces the engine atomically and notifies', async () => {
    await writeFile(paths().bundledPath, engineFile('bundled', 100, '||bundled.example^'))
    const store = createFilterEngineStore({ ...paths(), log: testLogger() })
    await store.ready
    const changed = vi.fn()
    store.onChange(changed)
    const next = await store.replace(engineFile('downloaded', 200, '||downloaded.example^'))
    expect(next.meta.source).toBe('downloaded')
    expect(blocks(store.current(), 'downloaded.example')).toBe(true)
    expect(changed).toHaveBeenCalledWith(next)
    expect(await readdir(join(dir, 'adblock'))).toEqual(['engine.bin'])
    // The next start loads the stored copy.
    const restarted = createFilterEngineStore({ ...paths(), log: testLogger() })
    await restarted.ready
    expect(restarted.current()?.meta.source).toBe('downloaded')
  })

  it('refuses a downloaded engine holding rules buildEngine would drop', async () => {
    await writeFile(paths().bundledPath, engineFile('bundled', 100, '||bundled.example^'))
    const log = testLogger()
    const store = createFilterEngineStore({ ...paths(), log })
    await store.ready
    const unsafe = encodeEngineFile(
      {
        format: 1,
        engineVersion: currentEngineVersion(),
        source: 'downloaded',
        lists: [{ id: 'easylist', version: '9' }],
        listsFetchedAt: 900,
      },
      FiltersEngine.parse('/(a+)+$/$script\nexample.com##a{} b{c:url(x)} d').serialize(),
    )
    await expect(store.replace(unsafe)).rejects.toThrow('unsafe rules')
    expect(store.current()?.meta.source).toBe('bundled')
    await expect(readFile(paths().cachePath)).rejects.toThrow()
  })

  it('keeps the current engine when a replacement is invalid or cannot be written', async () => {
    await writeFile(paths().bundledPath, engineFile('bundled', 100, '||bundled.example^'))
    const failing = {
      ...nodeEngineFiles,
      rename: vi.fn(() => Promise.reject(new Error('disk full'))),
    }
    const store = createFilterEngineStore({ ...paths(), files: failing, log: testLogger() })
    await store.ready
    await expect(store.replace(new TextEncoder().encode('junk'))).rejects.toThrow('not valid')
    await expect(store.replace(engineFile('downloaded', 200, '||d.example^'))).rejects.toThrow(
      'disk full',
    )
    expect(store.current()?.meta.source).toBe('bundled')
    // The partial file is removed.
    expect(await readdir(join(dir, 'adblock'))).toEqual([])
    await expect(readFile(paths().cachePath)).rejects.toThrow()
  })
})
