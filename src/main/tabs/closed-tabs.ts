import { withoutRemovedEntries, type HistoryRemoval } from './session-entries'
import type { ClosedTab } from './tab-manager'

/** Closed tabs kept for "reopen closed tab". */
export const MAX_CLOSED_TABS = 25

/**
 * The tabs closed in this run of the app, most recent last (docs/architecture.md, "Session
 * restore"). One stack for the whole app, not per window: closing a window's last tab closes
 * the window (D-015), and Cmd/Ctrl+Shift+T must still bring that tab back (D-026). Kept in
 * memory only, already sanitised (no credentials, no data:/file: entries).
 */
export interface ClosedTabStack {
  push(tab: ClosedTab): void
  /** The most recently closed tab, removed from the stack; undefined if there is none. */
  pop(): ClosedTab | undefined
  readonly size: number
  /**
   * Pages were deleted from browsing history: their entries go, and so do closed tabs that
   * showed one of them (all of them when all history was deleted).
   */
  forget(removed: HistoryRemoval): void
}

export function createClosedTabStack(limit = MAX_CLOSED_TABS): ClosedTabStack {
  const tabs: ClosedTab[] = []
  return {
    push(tab) {
      tabs.push(tab)
      if (tabs.length > limit) tabs.splice(0, tabs.length - limit)
    },
    pop: () => tabs.pop(),
    get size() {
      return tabs.length
    },
    forget(removed) {
      const kept = tabs.flatMap((tab) => {
        const left = withoutRemovedEntries(tab, removed, false)
        return left === null ? [] : [{ ...tab, ...left }]
      })
      tabs.splice(0, tabs.length, ...kept)
    },
  }
}
