import type { TabsSnapshot } from '@shared/ipc/contract'
import type { Logger } from '../logging'
import type { SavedWindow, SessionRepository } from '../storage/session-repository'
import type { SettingsService } from './settings'

/** Changes are saved at most this often (the saved state is current when the timer fires). */
export const SESSION_SAVE_DELAY_MS = 1_000

/**
 * What of a window's tab strip the saved session depends on: tab order, the active tab, each
 * tab's URL, title, pinned flag, group and back/forward availability (a history position
 * change), and the groups (D-064). Loading spinners, icons, audio and discarding do not
 * change it, so they schedule no save.
 */
export function sessionSignature(snapshot: TabsSnapshot): string {
  return JSON.stringify([
    snapshot.activeTabId,
    snapshot.tabs.map((tab) => [
      tab.id,
      tab.url,
      tab.title,
      tab.canGoBack,
      tab.canGoForward,
      tab.isPinned,
      tab.groupId,
    ]),
    snapshot.groups.map((group) => [group.id, group.name, group.color, group.collapsed]),
  ])
}

export interface SessionServiceOptions {
  readonly repository: SessionRepository
  readonly settings: Pick<SettingsService, 'get' | 'onChange'>
  /** Every open window's tabs, in window order (windows with nothing to keep left out). */
  readonly collect: () => SavedWindow[]
  readonly log: Logger
  readonly delayMs?: number
}

/**
 * Keeps the saved session current (docs/architecture.md, "Session restore"), only while
 * `startup.behavior` is `restore`: choosing "Open the New Tab page" deletes the saved session,
 * so no open-tab URLs stay in the profile for nothing (D-026).
 *
 * Saves are throttled: a change schedules one save `delayMs` later, which writes whatever is
 * open then, and only if it differs from the last save. A crash therefore loses at most the
 * last second. When the app quits, or its last window closes, the session is saved at once
 * and then frozen, so windows tearing down afterwards do not save an empty session over it.
 */
export interface SessionService {
  /** The windows to restore at startup: none unless the user chose to restore. */
  restorable(): Promise<SavedWindow[]>
  /** Something in the open tabs changed. */
  schedule(): void
  /** Saves now (if anything changed). Resolves when the write is done; never rejects. */
  flush(): Promise<void>
  /** Saves now and stops saving until `resume()`: the app quits or its last window closes. */
  freeze(): Promise<void>
  /** A window opened again after `freeze()` (macOS keeps running without windows). */
  resume(): void
  dispose(): void
}

export function createSessionService(options: SessionServiceOptions): SessionService {
  const { repository, settings, log } = options
  const delayMs = options.delayMs ?? SESSION_SAVE_DELAY_MS
  let timer: NodeJS.Timeout | undefined
  let frozen = false
  /** The last session written (as JSON), so unchanged state is not written again. */
  let lastSaved: string | null = null

  const enabled = () => settings.get('startup.behavior') === 'restore'

  const cancelTimer = () => {
    clearTimeout(timer)
    timer = undefined
  }

  const flush = (): Promise<void> => {
    cancelTimer()
    if (frozen || !enabled()) return Promise.resolve()
    let windows: SavedWindow[]
    try {
      windows = options.collect()
    } catch (error) {
      log.error('could not collect the session', { error })
      return Promise.resolve()
    }
    const json = JSON.stringify(windows)
    if (json === lastSaved) return Promise.resolve()
    // The write itself is synchronous (node:sqlite), so callers in before-quit or a window's
    // close event have saved by the time they return, before any window tears down.
    return repository.save(windows).then(
      () => {
        lastSaved = json
      },
      (error: unknown) => {
        log.error('could not save the session', { error })
      },
    )
  }

  const stopWatchingSettings = settings.onChange((key) => {
    if (key !== 'startup.behavior') return
    if (enabled()) {
      schedule()
      return
    }
    cancelTimer()
    lastSaved = null
    repository.clear().catch((error: unknown) => {
      log.error('could not delete the saved session', { error })
    })
  })

  function schedule(): void {
    if (frozen || timer !== undefined || !enabled()) return
    timer = setTimeout(() => {
      timer = undefined
      void flush()
    }, delayMs)
  }

  return {
    async restorable() {
      if (!enabled()) return []
      try {
        return await repository.load()
      } catch (error) {
        log.error('could not read the saved session; starting with a new tab', { error })
        return []
      }
    },
    schedule,
    flush,
    freeze() {
      // flush() writes synchronously before it returns; freezing right after (not after the
      // promise) means nothing that happens while windows close can schedule another save.
      const saved = flush()
      frozen = true
      return saved
    },
    resume() {
      frozen = false
    },
    dispose() {
      cancelTimer()
      frozen = true
      stopWatchingSettings()
    },
  }
}
