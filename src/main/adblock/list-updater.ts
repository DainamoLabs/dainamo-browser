import type { Logger } from '../logging'
import { currentEngineVersion, encodeEngineFile, type EngineMeta } from './engine-file'
import type { FilterEngineStore, LoadedEngine } from './engine-store'
import { checkList, MAX_LIST_BYTES, type FilterListSource } from './filter-lists'

/** One check a day at most, whatever its outcome (D-096). */
export const UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000

/** The first check after startup waits this long, so it never competes with the first pages. */
export const STARTUP_DELAY_MS = 60_000

/** Turning updates on checks this soon (if the last check is a day old). */
export const SWITCH_ON_DELAY_MS = 3_000

/** Longest one list download may take. */
export const DOWNLOAD_TIMEOUT_MS = 60_000

/** How the last check ended. */
export type UpdateOutcome = 'updated' | 'unchanged' | 'failed'

/** What the updater remembers across restarts (`<userData>/adblock/update-state.json`). */
export interface UpdateState {
  /** When a check last started, ms; null if never. */
  readonly lastCheckAt: number | null
  readonly lastOutcome: UpdateOutcome | null
}

export interface UpdateStateFile {
  read(): Promise<UpdateState>
  write(state: UpdateState): Promise<void>
}

/** Why a download failed (shown as such in Settings, never with server text). */
export class DownloadError extends Error {
  constructor(
    readonly reason: 'network' | 'status' | 'too-large' | 'invalid',
    message: string,
  ) {
    super(message)
  }
}

export interface ListUpdaterDeps {
  /** The lists, with the URLs to download them from. */
  readonly sources: readonly FilterListSource[]
  /** The `adblock.updateLists` setting. */
  readonly enabled: () => boolean
  /**
   * Downloads `url` as text, at most `maxBytes`; rejects with a `DownloadError`. Aborting
   * `signal` stops it.
   */
  readonly download: (url: string, maxBytes: number, signal: AbortSignal) => Promise<string>
  /**
   * Parses list texts into a serialized engine, off main (a utility process). Aborting
   * `signal` ends the parse.
   */
  readonly parse: (lists: readonly string[], signal: AbortSignal) => Promise<Uint8Array>
  readonly store: Pick<FilterEngineStore, 'current' | 'replace' | 'ready'>
  readonly state: UpdateStateFile
  /** e2e only: fewer rules make a list valid (the real minimum otherwise). */
  readonly minRules?: number
  readonly log: Logger
  readonly now?: () => number
  readonly setTimer?: (run: () => void, ms: number) => unknown
  readonly clearTimer?: (timer: unknown) => void
}

export interface ListUpdater {
  /** Schedules the next check by the setting and the last check. Call when the setting changes. */
  reschedule(reason: 'startup' | 'setting'): void
  /** The persisted state, as Settings shows it. */
  state(): UpdateState
  /** Whether a check is running now. */
  readonly running: boolean
  /** Runs one check now (tests); resolves with its outcome. */
  checkNow(): Promise<UpdateOutcome>
  dispose(): void
}

const sameLists = (
  loaded: LoadedEngine | null,
  versions: readonly { id: string; version: string }[],
) =>
  loaded !== null &&
  loaded.meta.source !== 'test' &&
  loaded.meta.lists.length === versions.length &&
  versions.every((list) =>
    loaded.meta.lists.some((have) => have.id === list.id && have.version === list.version),
  )

/**
 * Optional filter list updates (D-096): when the setting is on, at most once a day, the lists
 * are downloaded from their canonical https URLs (nothing else is sent: no cookies, no
 * identifiers), checked, parsed into an engine off main, stored in the profile with an atomic
 * rename and switched to. Never on startup's path: the first check waits a minute. A check
 * that fails keeps the current engine and waits for the next day.
 */
export function createListUpdater(deps: ListUpdaterDeps): ListUpdater {
  const { log } = deps
  const now = deps.now ?? Date.now
  const setTimer = deps.setTimer ?? ((run, ms) => setTimeout(run, ms))
  const clearTimer =
    deps.clearTimer ??
    ((timer) => {
      clearTimeout(timer as ReturnType<typeof setTimeout>)
    })
  let state: UpdateState = { lastCheckAt: null, lastOutcome: null }
  let loadedState: Promise<void> | null = null
  let timer: unknown = null
  let running: Promise<UpdateOutcome> | null = null
  let abort: AbortController | null = null
  let disposed = false

  const loadState = () =>
    (loadedState ??= deps.state.read().then(
      (read) => {
        state = read
      },
      (error: unknown) => {
        log.error('could not read the filter list update state', { error })
      },
    ))

  const check = async (signal: AbortSignal): Promise<UpdateOutcome> => {
    /** Read after each step: turning updates off aborts the signal meanwhile. */
    const cancelled = () => signal.aborted
    const startedAt = now()
    state = { ...state, lastCheckAt: startedAt }
    await deps.state.write(state)
    try {
      const texts: string[] = []
      const versions: { id: string; version: string }[] = []
      for (const source of deps.sources) {
        const text = await deps.download(source.url, MAX_LIST_BYTES, signal)
        const result = checkList(source, text, deps.minRules)
        if (!result.ok) throw new DownloadError('invalid', `${source.id}: ${result.reason}`)
        texts.push(text)
        versions.push({ id: source.id, version: result.version })
      }
      await deps.store.ready
      if (sameLists(deps.store.current(), versions)) {
        log.info('filter lists are up to date', { lists: versions.map((v) => v.version) })
        return 'unchanged'
      }
      if (cancelled()) throw new Error('filter list update cancelled')
      const meta: EngineMeta = {
        format: 1,
        engineVersion: currentEngineVersion(),
        source: 'downloaded',
        lists: versions,
        listsFetchedAt: startedAt,
      }
      const engine = await deps.parse(texts, signal)
      if (cancelled()) throw new Error('filter list update cancelled')
      await deps.store.replace(encodeEngineFile(meta, engine))
      log.info('filter lists updated', { lists: versions.map((v) => `${v.id} ${v.version}`) })
      return 'updated'
    } catch (error) {
      log.warn('filter list update failed; the current lists stay', {
        reason: error instanceof DownloadError ? error.reason : 'error',
        error,
      })
      return 'failed'
    }
  }

  const run = (): Promise<UpdateOutcome> => {
    if (running !== null) return running
    abort = new AbortController()
    const signal = abort.signal
    running = check(signal)
      .catch((error: unknown) => {
        log.error('filter list update failed', { error })
        return 'failed' as const
      })
      .then(async (outcome) => {
        // A cancelled check (updates turned off, quitting) did not fail.
        if (!signal.aborted) state = { ...state, lastOutcome: outcome }
        await deps.state.write(state).catch((error: unknown) => {
          log.error('could not save the filter list update state', { error })
        })
        return outcome
      })
      .finally(() => {
        running = null
        abort = null
        if (!disposed) schedule(STARTUP_DELAY_MS)
      })
    return running
  }

  /** Arms the timer for the next check: a day after the last one, `delay` from now at least. */
  const schedule = (delay: number) => {
    if (timer !== null) clearTimer(timer)
    timer = null
    if (disposed || !deps.enabled()) return
    const due = state.lastCheckAt === null ? 0 : state.lastCheckAt + UPDATE_INTERVAL_MS
    const wait = Math.max(delay, due - now())
    timer = setTimer(() => {
      timer = null
      if (!deps.enabled() || running !== null) return
      void run()
    }, wait)
  }

  return {
    reschedule(reason) {
      if (disposed) return
      // Read whatever the setting: Settings shows the last check even with updates off.
      const loaded = loadState()
      if (!deps.enabled()) {
        if (timer !== null) clearTimer(timer)
        timer = null
        abort?.abort()
        return
      }
      void loaded.then(() => {
        if (running === null) schedule(reason === 'startup' ? STARTUP_DELAY_MS : SWITCH_ON_DELAY_MS)
      })
    },
    state: () => state,
    get running() {
      return running !== null
    },
    async checkNow() {
      await loadState()
      return run()
    },
    dispose() {
      disposed = true
      if (timer !== null) clearTimer(timer)
      timer = null
      abort?.abort()
    },
  }
}
