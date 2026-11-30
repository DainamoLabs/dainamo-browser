/** Time ranges offered by "Clear browsing history". */
export const HISTORY_CLEAR_RANGES = [
  'last-hour',
  'last-day',
  'last-week',
  'last-4-weeks',
  'all',
] as const

export type HistoryClearRange = (typeof HISTORY_CLEAR_RANGES)[number]

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

const RANGE_MS: Readonly<Record<Exclude<HistoryClearRange, 'all'>, number>> = {
  'last-hour': HOUR_MS,
  'last-day': DAY_MS,
  'last-week': 7 * DAY_MS,
  'last-4-weeks': 28 * DAY_MS,
}

export const HISTORY_CLEAR_RANGE_LABELS: Readonly<Record<HistoryClearRange, string>> = {
  'last-hour': 'Last hour',
  'last-day': 'Last 24 hours',
  'last-week': 'Last 7 days',
  'last-4-weeks': 'Last 4 weeks',
  all: 'All time',
}

/** The earliest visit time (ms since epoch) a range clears, or null for all time. */
export function clearRangeStart(range: HistoryClearRange, now: number): number | null {
  return range === 'all' ? null : now - RANGE_MS[range]
}

/** Most entries one history query returns. */
export const MAX_HISTORY_PAGE = 500

/**
 * Longer URLs are never recorded. The same as the IPC limit for URLs, so every stored URL
 * can be opened again, and it bounds what a page can write per visit.
 */
export const MAX_HISTORY_URL_LENGTH = 8192

/** Visits older than this are deleted at startup (Chrome's default, D-022). */
export const HISTORY_RETENTION_MS = 90 * DAY_MS
