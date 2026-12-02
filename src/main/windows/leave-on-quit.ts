import type { Logger } from '../logging'

/** A window's tabs as quitting sees them (structurally `TabManager`, D-081). */
export interface LeaveConfirmer {
  readonly needsLeaveConfirmation: boolean
  confirmClose(): Promise<boolean>
  closeCancelled(): void
}

/** The parts of Electron's `app` this uses. */
export interface QuittingApp {
  on(event: 'before-quit', listener: (event: Electron.Event) => void): unknown
  off(event: 'before-quit', listener: (event: Electron.Event) => void): unknown
  quit(): void
}

export interface LeaveOnQuitOptions {
  readonly app: QuittingApp
  /** Every open window's tabs. */
  readonly windows: () => Iterable<LeaveConfirmer>
  /**
   * Saves the session without stopping later saves: called when a quit is held for the
   * user's answer, since the OS may end the process meanwhile (SIGTERM, logout).
   */
  readonly saveSession: () => void
  readonly log: Logger
  /** Runs `quit` in a later task (default `setImmediate`); tests pass their own. */
  readonly later?: (quit: () => void) => void
}

/** What windows and the OS hooks need from the quit flow. */
export interface LeaveOnQuit {
  /**
   * A quit the pages agreed to, or the OS ending the session, is under way: windows close
   * without asking their pages again.
   */
  readonly quitting: boolean
  /**
   * The OS is shutting down, restarting or logging the user out (`powerMonitor`
   * 'shutdown', a window's 'session-end'): nothing is asked, the session is saved and the
   * app quits.
   */
  systemEnding(): void
  dispose(): void
}

/** At most this many rounds of asking windows before quitting anyway. */
const MAX_ROUNDS = 20

/**
 * Asks pages before the app quits (D-081). Register before anything else that reacts to
 * `before-quit` (the session save skips a prevented quit): when a window has pages the
 * user acted on, the quit is held, the session saved (not frozen), and windows are asked
 * one at a time (`confirmClose`) until none needs asking (one the user acted on meanwhile
 * is asked too); then the app quits again from a later task. Stay in any window cancels
 * the quit, and windows asked before get their shown tab back. Pages cannot hold the quit:
 * each has a timeout; only the user's answer is waited for.
 */
export function installLeaveOnQuit({
  app,
  windows,
  saveSession,
  log,
  later = (quit) => setImmediate(quit),
}: LeaveOnQuitOptions): LeaveOnQuit {
  let quitting = false
  let asking = false

  const needing = () => [...windows()].filter((window) => window.needsLeaveConfirmation)

  const quitLater = () => {
    quitting = true
    // Not from this continuation: if everything settled within microtasks, quit() would
    // re-enter during the `before-quit` dispatch and be ignored (see lifecycle.ts).
    later(() => {
      app.quit()
    })
  }

  const ask = async () => {
    const confirmed: LeaveConfirmer[] = []
    // A window that failed to ask is not asked again in this quit.
    const failed = new Set<LeaveConfirmer>()
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const next = needing().find((window) => !failed.has(window))
      if (next === undefined) {
        quitLater()
        return
      }
      let leave: boolean
      try {
        leave = await next.confirmClose()
      } catch (error) {
        log.error('asking pages before quitting failed', { error })
        failed.add(next)
        leave = true
      }
      if (quitting) return
      if (!leave) {
        for (const done of confirmed) if (done !== next) done.closeCancelled()
        log.info('quitting was cancelled: the user stayed on a page')
        return
      }
      confirmed.push(next)
    }
    log.warn('pages kept needing confirmation: quitting anyway')
    quitLater()
  }

  const onBeforeQuit = (event: Electron.Event) => {
    if (quitting) return
    if (needing().length === 0) return
    event.preventDefault()
    saveSession()
    if (asking) return
    asking = true
    ask()
      .catch((error: unknown) => {
        log.error('quitting after asking pages failed', { error })
      })
      .finally(() => {
        asking = false
      })
  }

  app.on('before-quit', onBeforeQuit)
  return {
    get quitting() {
      return quitting
    },
    systemEnding() {
      if (quitting) return
      log.info('the system is ending the session: quitting without asking pages')
      saveSession()
      quitLater()
    },
    dispose() {
      app.off('before-quit', onBeforeQuit)
    },
  }
}
