import { MAX_HISTORY_URL_LENGTH } from '@shared/history'
import { historyUrlOf } from '@shared/url/web-page-url'
import type { VisitRecorder } from '../services/history'

/**
 * How a main-frame commit arrived: a new document, or a same-document URL change that added
 * a session-history entry (pushState, fragment) or replaced the current one (replaceState).
 */
export type CommitKind = 'document' | 'push' | 'replace'

/** How much history one tab may write (docs/architecture.md, "History and bookmarks"). */
export interface VisitLimits {
  /** A pushed URL this soon after the previous same-document change replaces its visit. */
  readonly coalesceMs: number
  /** New visits per window; beyond it, a commit replaces the tab's last visit. */
  readonly budgets: readonly { readonly visits: number; readonly windowMs: number }[]
}

export const VISIT_LIMITS: VisitLimits = {
  coalesceMs: 3_000,
  budgets: [
    { visits: 60, windowMs: 60_000 },
    { visits: 600, windowMs: 60 * 60_000 },
  ],
}

/**
 * Turns one tab's main-frame commits into history visits, so a page cannot fill the
 * profile (D-022): only http(s) URLs of at most 8192 characters; replaceState updates the
 * visit of the entry it replaces; a burst of pushState changes leaves one visit; and past
 * the tab's budget each commit replaces its previous visit instead of adding one. Normal
 * browsing stays well inside the budget.
 */
export class VisitTracker {
  /** History URL of the document this tab last recorded (null: not recordable). */
  private recordedUrl: string | null = null
  private recordedTitle = ''
  /** The tab's most recent visit id; chained so writes happen in commit order. */
  private lastVisit: Promise<number | null> = Promise.resolve(null)
  /** When this tab last committed a same-document change (for coalescing pushes). */
  private lastSameDocumentAt = Number.NEGATIVE_INFINITY
  /** Times of the visits this tab added (not replaced), for the budgets. */
  private added: number[] = []

  constructor(
    private readonly recorder: VisitRecorder,
    private readonly now: () => number = Date.now,
    private readonly limits: VisitLimits = VISIT_LIMITS,
  ) {}

  /**
   * A main-frame commit of `url`; `title` is the page's title if already known. `typed`: the
   * document was loaded from the address bar (counted for suggestions, also when the commit
   * replaces the tab's last visit).
   */
  commit(url: string, kind: CommitKind, title: string, typed = false): void {
    const key = historyUrlOf(url)
    if (key === null || key.length > MAX_HISTORY_URL_LENGTH) {
      this.recordedUrl = null
      return
    }
    // A fragment-only change is the same page (and does not delay coalescing).
    if (kind !== 'document' && key === this.recordedUrl) return

    const now = this.now()
    const previousSameDocumentAt = this.lastSameDocumentAt
    this.lastSameDocumentAt = kind === 'document' ? Number.NEGATIVE_INFINITY : now

    const follows = this.recordedUrl !== null
    const coalesce =
      follows &&
      (kind === 'replace' ||
        (kind === 'push' && now - previousSameDocumentAt < this.limits.coalesceMs))
    const replace = coalesce || !this.withinBudget(now)
    this.recordedUrl = key
    this.recordedTitle = title
    if (replace) {
      this.lastVisit = this.lastVisit.then((id) =>
        id === null
          ? this.recorder.recordVisit(key, title, typed)
          : this.recorder.replaceVisit(id, key, title, typed),
      )
    } else {
      this.added.push(now)
      this.lastVisit = this.lastVisit.then(() => this.recorder.recordVisit(key, title, typed))
    }
  }

  /** The current page set its title. */
  title(title: string): void {
    if (this.recordedUrl === null || title === this.recordedTitle) return
    this.recordedTitle = title
    const url = this.recordedUrl
    // After the visit is written, so the title lands on the page's row.
    void this.lastVisit.then(() => {
      this.recorder.recordTitle(url, title)
    })
  }

  /** An error page (or other unrecorded document) replaced the recorded one. */
  reset(): void {
    this.recordedUrl = null
  }

  private withinBudget(now: number): boolean {
    const longest = Math.max(...this.limits.budgets.map((budget) => budget.windowMs))
    this.added = this.added.filter((at) => now - at < longest)
    return this.limits.budgets.every(
      ({ visits, windowMs }) => this.added.filter((at) => now - at < windowMs).length < visits,
    )
  }
}
