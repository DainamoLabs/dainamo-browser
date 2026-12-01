/**
 * Find in page (docs/architecture.md, "Find in page"). The main process owns each tab's find
 * state; the browser UI's find bar renders it and sends intents.
 */

/** Longest query the find bar sends and main accepts. */
export const MAX_FIND_QUERY_LENGTH = 1000

/**
 * - `idle`: nothing searched (empty query, or a new document cleared the results)
 * - `searching`: a search was sent and its final result has not arrived yet
 * - `done`: `activeMatch` of `matches` is current (`matches` 0 means no results)
 */
export const FIND_STATUSES = ['idle', 'searching', 'done'] as const

export type FindStatus = (typeof FIND_STATUSES)[number]

export const FIND_DIRECTIONS = ['next', 'previous'] as const

export type FindDirection = (typeof FIND_DIRECTIONS)[number]

/** What the find bar shows next to its input: "3/12", "No results", or nothing. */
export function findCountText(find: {
  readonly status: FindStatus
  readonly activeMatch: number
  readonly matches: number
}): string {
  if (find.status !== 'done') return ''
  if (find.matches === 0) return 'No results'
  return `${find.activeMatch}/${find.matches}`
}
