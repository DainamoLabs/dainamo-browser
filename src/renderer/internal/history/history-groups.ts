import type { HistoryEntry } from '@shared/ipc/contract'

/** One line of the history list: a visit, or consecutive visits to the same page. */
export interface HistoryRow {
  /** The newest visit's id. */
  readonly key: number
  /**
   * The loaded visits the row stands for. Deleting the row deletes these and any older
   * back-to-back visits not loaded yet (main finds them from `key` and `dayStart`).
   */
  readonly visitIds: readonly number[]
  /** Start of the row's local calendar day: the run never reaches further back. */
  readonly dayStart: number
  readonly url: string
  readonly title: string
  /** The newest visit's time. */
  readonly visitedAt: number
}

export interface HistoryDay {
  /** Local calendar day, `YYYY-MM-DD`. */
  readonly key: string
  /** "Today", "Yesterday" or the formatted date. */
  readonly label: string
  readonly rows: readonly HistoryRow[]
}

function dayKey(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * Groups newest-first visits by local calendar day. Back-to-back visits to the same page
 * (reloads, returning to it) collapse into one row; visits separated by other pages stay
 * separate, because they are separate moments of browsing.
 */
export function groupHistoryByDay(
  entries: readonly HistoryEntry[],
  now: Date,
  formatDay: (date: Date) => string,
): HistoryDay[] {
  const today = dayKey(now)
  const yesterday = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
  const days: { key: string; label: string; rows: HistoryRow[] }[] = []

  for (const entry of entries) {
    const date = new Date(entry.visitedAt)
    const key = dayKey(date)
    let day = days.at(-1)
    if (day?.key !== key) {
      const label = key === today ? 'Today' : key === yesterday ? 'Yesterday' : formatDay(date)
      day = { key, label, rows: [] }
      days.push(day)
    }
    const previous = day.rows.at(-1)
    if (previous?.url === entry.url) {
      day.rows[day.rows.length - 1] = {
        ...previous,
        visitIds: [...previous.visitIds, entry.id],
      }
    } else {
      day.rows.push({
        key: entry.id,
        visitIds: [entry.id],
        url: entry.url,
        title: entry.title,
        visitedAt: entry.visitedAt,
        dayStart: new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(),
      })
    }
  }
  return days
}

/** Text for a history row's host column: the host without `www.`, or the URL. */
export function hostLabel(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '')
  } catch {
    return url
  }
}
