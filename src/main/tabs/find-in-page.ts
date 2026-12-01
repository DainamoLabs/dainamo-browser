import type { FindState } from '@shared/ipc/contract'
import { MAX_FIND_QUERY_LENGTH, type FindDirection } from '@shared/find'

/** The parts of a webContents find in page uses (Electron's `findInPage` API). */
export interface FindTarget {
  findInPage(text: string, options: { findNext: boolean; forward?: boolean }): number
  stopFindInPage(action: 'clearSelection' | 'keepSelection'): void
}

/** Electron's `found-in-page` result. */
export interface FindResult {
  readonly requestId: number
  readonly activeMatchOrdinal: number
  readonly matches: number
  readonly finalUpdate: boolean
}

export interface FindInPageOptions {
  readonly target: FindTarget
  /** The state the browser UI sees changed (null: the bar is closed). */
  readonly onChange: (state: FindState | null) => void
}

/**
 * One tab's find in page (docs/architecture.md, "Find in page"). Main owns the state; the
 * browser UI's find bar renders it and sends intents.
 *
 * Electron 45's `findInPage` (observed, D-037): `findNext: false` is a follow-up request,
 * answered at once; with changed text it re-searches from the active match, with the same
 * text it moves to the next (or, with `forward: false`, previous) match. `findNext: true`
 * starts a new session whose result arrives 200–400 ms later. So every request here is a
 * follow-up, and a query equal to the current one is not sent again (it would move on).
 *
 * Results carry the id of the request they answer. Only results for the newest request are
 * used, so a late answer to an older query, or one arriving after the bar closed or the page
 * changed, is ignored. A new document ends the session (Chromium would otherwise re-run it on
 * the new page under the old request id): the bar stays open with its query, and its results
 * clear until the user searches again.
 */
export class FindInPage {
  private open = false
  private query = ''
  /** The request whose results are shown; null when none is outstanding or current. */
  private requestId: number | null = null
  private activeMatch = 0
  private matches = 0
  private status: FindState['status'] = 'idle'
  /** The last state reported, so unchanged states are not reported again. */
  private reported: FindState | null = null

  constructor(private readonly options: FindInPageOptions) {}

  get isOpen(): boolean {
    return this.open
  }

  /** The state the browser UI shows; null while the bar is closed. */
  get state(): FindState | null {
    return this.reported
  }

  /**
   * Opens the bar (Cmd/Ctrl+F). A query kept from an earlier search in this tab is searched
   * again. Nothing happens if the bar is already open.
   */
  openBar(): void {
    if (this.open) return
    this.open = true
    if (this.query !== '') this.search({ forward: true })
    this.report()
  }

  /** The find bar's text changed. An empty query clears the results and the highlights. */
  setQuery(text: string): void {
    const query = text.slice(0, MAX_FIND_QUERY_LENGTH)
    if (!this.open || query === this.query) return
    this.query = query
    if (query === '') this.endSession('clearSelection')
    else this.search({ forward: true })
    this.report()
  }

  /** Next or previous match (Enter, Shift+Enter, Cmd/Ctrl+G); opens the bar if closed. */
  step(direction: FindDirection): void {
    this.open = true
    if (this.query !== '') this.search({ forward: direction === 'next' })
    this.report()
  }

  /** Closes the bar. The active match stays selected, as in Chrome; the query is kept. */
  close(): void {
    if (!this.open) return
    this.open = false
    this.endSession('keepSelection')
    this.report()
  }

  /** A `found-in-page` result. Results for any request but the newest are stale. */
  onResult(result: FindResult): void {
    if (this.requestId === null || result.requestId !== this.requestId) return
    this.matches = Math.max(0, result.matches)
    if (result.activeMatchOrdinal > 0 || this.matches === 0) {
      this.activeMatch = Math.min(Math.max(0, result.activeMatchOrdinal), this.matches)
    }
    if (result.finalUpdate) this.status = 'done'
    this.report()
  }

  /**
   * A main-frame cross-document navigation started: its results do not apply to the next
   * document. The bar stays open (Chrome does the same) with its query.
   */
  onNewDocument(): void {
    this.endSession('clearSelection')
    this.report()
  }

  /** The page's renderer is gone: the bar closes (the crash panel replaces the page). */
  onPageGone(): void {
    this.open = false
    this.requestId = null
    this.resetResults()
    this.report()
  }

  private search({ forward }: { forward: boolean }): void {
    this.requestId = this.options.target.findInPage(this.query, { findNext: false, forward })
    this.status = 'searching'
  }

  /** Stops Chromium's find session (if one is running) and clears the results. */
  private endSession(action: 'clearSelection' | 'keepSelection'): void {
    if (this.requestId !== null || this.status !== 'idle') {
      this.options.target.stopFindInPage(action)
    }
    this.requestId = null
    this.resetResults()
  }

  private resetResults(): void {
    this.activeMatch = 0
    this.matches = 0
    this.status = 'idle'
  }

  private report(): void {
    const next: FindState | null = this.open
      ? {
          query: this.query,
          activeMatch: this.activeMatch,
          matches: this.matches,
          status: this.status,
        }
      : null
    const previous = this.reported
    if (
      next === previous ||
      (next !== null &&
        previous !== null &&
        next.query === previous.query &&
        next.activeMatch === previous.activeMatch &&
        next.matches === previous.matches &&
        next.status === previous.status)
    ) {
      return
    }
    this.reported = next
    this.options.onChange(next)
  }
}
