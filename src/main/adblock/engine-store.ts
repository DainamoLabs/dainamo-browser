import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { FiltersEngine } from '@ghostery/adblocker'
import type { Logger } from '../logging'
import {
  buildEngine,
  decodeEngineFile,
  engineIsSafe,
  MAX_ENGINE_FILE_BYTES,
  type EngineMeta,
} from './engine-file'

/** The filter engine in use, and where it came from. */
export interface LoadedEngine {
  readonly engine: FiltersEngine
  readonly meta: EngineMeta
}

/**
 * The filter engine (D-095): the bundled one built into the app, or the one the last list
 * update stored in the profile, whichever has the newer lists. Loading reads and
 * deserializes a file (a few milliseconds); parsing lists never happens here, except for the
 * e2e tests' few rules.
 */
export interface FilterEngineStore {
  /** The engine in use; null until the first load ends, or if no engine could be loaded. */
  current(): LoadedEngine | null
  /** Resolves when the first load has ended (with or without an engine). Never rejects. */
  readonly ready: Promise<void>
  /**
   * Checks an engine file (it must decode and deserialize), stores it in the profile with an
   * atomic rename and switches to it. Rejects, keeping the current engine, if it is invalid
   * or cannot be written.
   */
  replace(file: Uint8Array): Promise<LoadedEngine>
  /** `listener` hears each switch to another engine. Returns the function removing it. */
  onChange(listener: (loaded: LoadedEngine) => void): () => void
}

export interface EngineFiles {
  readFile(path: string): Promise<Uint8Array>
  writeFile(path: string, data: Uint8Array): Promise<void>
  rename(from: string, to: string): Promise<void>
  remove(path: string): Promise<void>
  mkdir(path: string): Promise<void>
}

export const nodeEngineFiles: EngineFiles = {
  readFile: (path) => readFile(path),
  writeFile: (path, data) => writeFile(path, data),
  rename: (from, to) => rename(from, to),
  remove: (path) => rm(path, { force: true }),
  mkdir: async (path) => {
    await mkdir(path, { recursive: true })
  },
}

export interface EngineStoreDeps {
  /** The engine built at build time (out/main/adblock/engine.bin, in app.asar). */
  readonly bundledPath: string
  /** The profile's copy from the last list update (`<userData>/adblock/engine.bin`). */
  readonly cachePath: string
  /**
   * e2e only (`DAINAMO_E2E_FILTER_RULES`, unpackaged builds): the engine is parsed from
   * these rules instead, and nothing is read from or written to the profile.
   */
  readonly testRules?: string
  readonly files?: EngineFiles
  readonly log: Logger
  readonly now?: () => number
}

type DecodedFile = NonNullable<ReturnType<typeof decodeEngineFile>>

/** Splits an engine file; null (logged) if it is damaged or of another engine version. */
function decode(file: Uint8Array, what: string, log: Logger): DecodedFile | null {
  const decoded = decodeEngineFile(file)
  if (decoded === null) {
    log.warn('filter engine file is not usable (damaged, or another engine version)', { what })
  }
  return decoded
}

/** Deserializes a decoded engine file (its checksum is verified); null (logged) if it fails. */
function deserialize(decoded: DecodedFile, what: string, log: Logger): LoadedEngine | null {
  try {
    return { engine: FiltersEngine.deserialize(decoded.engine), meta: decoded.meta }
  } catch (error) {
    log.warn('filter engine file could not be loaded', { what, error })
    return null
  }
}

const isMissing = (error: unknown) =>
  typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT'

export function createFilterEngineStore(deps: EngineStoreDeps): FilterEngineStore {
  const files = deps.files ?? nodeEngineFiles
  const { log } = deps
  const now = deps.now ?? Date.now
  let loaded: LoadedEngine | null = null
  const listeners = new Set<(loaded: LoadedEngine) => void>()

  const read = async (path: string, what: string): Promise<Uint8Array | null> => {
    try {
      const file = await files.readFile(path)
      if (file.length > MAX_ENGINE_FILE_BYTES) {
        log.warn('filter engine file is too large', { what, bytes: file.length })
        return null
      }
      return file
    } catch (error) {
      if (isMissing(error)) return null
      log.error('could not read a filter engine file', { what, error })
      return null
    }
  }

  const load = async (): Promise<void> => {
    const started = performance.now()
    if (deps.testRules !== undefined) {
      loaded = {
        engine: buildEngine([deps.testRules]),
        meta: {
          format: 1,
          engineVersion: 0,
          source: 'test',
          lists: [{ id: 'test', version: '1' }],
          listsFetchedAt: now(),
        },
      }
      log.info('filter engine loaded', { source: 'test' })
      return
    }
    const [cached, bundled] = await Promise.all([
      read(deps.cachePath, 'downloaded'),
      read(deps.bundledPath, 'bundled'),
    ])
    const candidates = [
      { what: 'downloaded', file: cached },
      { what: 'bundled', file: bundled },
    ].flatMap(({ what, file }) => {
      const decoded = file === null ? null : decode(file, what, log)
      return decoded === null ? [] : [{ what, decoded }]
    })
    // An app update may ship newer lists than the last download. Only the newest engine is
    // deserialized; the other one only if that fails.
    candidates.sort((a, b) => b.decoded.meta.listsFetchedAt - a.decoded.meta.listsFetchedAt)
    for (const { what, decoded } of candidates) {
      loaded = deserialize(decoded, what, log)
      if (loaded !== null) break
    }
    if (loaded === null) {
      log.error('no filter engine could be loaded; ads and trackers are not blocked')
      return
    }
    log.info('filter engine loaded', {
      source: loaded.meta.source,
      lists: loaded.meta.lists.map(({ id, version }) => `${id} ${version}`).join(', '),
      ms: Math.round(performance.now() - started),
    })
  }

  const ready = load().catch((error: unknown) => {
    log.error('loading the filter engine failed; ads and trackers are not blocked', { error })
  })

  return {
    current: () => loaded,
    ready,

    async replace(file) {
      if (deps.testRules !== undefined) throw new Error('the test engine is not replaced')
      const decoded = decode(file, 'update', log)
      const next = decoded === null ? null : deserialize(decoded, 'update', log)
      if (next === null) throw new Error('the new filter engine is not valid')
      // The parser process built it; main checks its rules itself (D-096, D-098).
      if (!engineIsSafe(next.engine)) {
        log.warn('a new filter engine holds rules Dainamo does not load; it is not used')
        throw new Error('the new filter engine holds unsafe rules')
      }
      const temporary = `${deps.cachePath}.${String(process.pid)}.tmp`
      await files.mkdir(dirname(deps.cachePath))
      try {
        await files.writeFile(temporary, file)
        await files.rename(temporary, deps.cachePath)
      } catch (error) {
        await files.remove(temporary).catch((cleanupError: unknown) => {
          log.warn('could not remove a partial filter engine file', { error: cleanupError })
        })
        throw error
      }
      loaded = next
      for (const listener of [...listeners]) listener(next)
      return next
    },

    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
