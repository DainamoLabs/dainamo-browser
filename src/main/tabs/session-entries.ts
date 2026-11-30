import { isOpenableUrl } from '@shared/security/openable-url'
import { historyUrlOf } from '@shared/url/web-page-url'

/**
 * What the browser keeps of a tab's back/forward list for session restore and "reopen
 * closed tab" (docs/architecture.md, "Session restore"). Electron's `pageState` (scroll
 * position, form contents) is never kept: it can hold what the user typed into forms (D-026).
 */
export interface SessionEntry {
  readonly url: string
  readonly title: string
}

export interface SessionTab {
  /** Oldest first; never empty. */
  readonly entries: readonly SessionEntry[]
  /** The current entry. */
  readonly index: number
}

/** Entries kept per tab, around the current one. */
export const MAX_SESSION_ENTRIES = 50
/** Longer URLs are dropped (the IPC and history URL limit). */
export const MAX_SESSION_URL_LENGTH = 8192
export const MAX_SESSION_TITLE_LENGTH = 1024

/**
 * The form of `url` a session may keep: web pages without credentials, about:blank and
 * internal pages (`isOpenableUrl`). Null for everything else (data:, file:, javascript:,
 * blob:, chrome-error:, over-long URLs), which is never written to the profile or restored.
 */
export function sessionUrlOf(url: string): string | null {
  if (url.length > MAX_SESSION_URL_LENGTH || !isOpenableUrl(url)) return null
  if (!/^https?:/i.test(url)) return url
  const parsed = new URL(url)
  if (parsed.username === '' && parsed.password === '') return url
  parsed.username = ''
  parsed.password = ''
  return parsed.href
}

/**
 * Sanitises a back/forward list for storage or restore: drops entries `sessionUrlOf` refuses,
 * strips credentials, bounds titles, and keeps at most MAX_SESSION_ENTRIES around the current
 * entry. If the current entry itself is dropped, the nearest kept one before it (else after
 * it) becomes current. Null when nothing is left.
 */
export function sanitizeSessionTab(
  entries: readonly { readonly url: string; readonly title: string }[],
  index: number,
): SessionTab | null {
  const kept: SessionEntry[] = []
  let current = -1
  entries.forEach((entry, position) => {
    const url = sessionUrlOf(entry.url)
    if (url === null) return
    if (position <= index || current === -1) current = kept.length
    kept.push({ url, title: entry.title.slice(0, MAX_SESSION_TITLE_LENGTH) })
  })
  if (kept.length === 0) return null
  // `current` is the last kept entry at or before `index`, or the first one after it.
  if (kept.length <= MAX_SESSION_ENTRIES) return { entries: kept, index: current }
  const start = Math.max(
    0,
    Math.min(current - Math.floor(MAX_SESSION_ENTRIES / 2), kept.length - MAX_SESSION_ENTRIES),
  )
  return { entries: kept.slice(start, start + MAX_SESSION_ENTRIES), index: current - start }
}

/** The current entry of a sanitised tab. */
export function currentEntry(tab: SessionTab): SessionEntry {
  const entry = tab.entries[tab.index]
  // sanitizeSessionTab never returns an index outside its entries.
  if (entry === undefined) throw new Error('session tab index out of range')
  return entry
}

/**
 * Pages the user deleted from browsing history: everything, or these history URLs
 * (`historyUrlOf` form). Back/forward lists drop their entries too (D-029).
 */
export type HistoryRemoval =
  { readonly all: true } | { readonly all: false; readonly urls: ReadonlySet<string> }

/** Whether the entry at `url` is one of the deleted pages (internal pages never are). */
export function isRemovedEntry(url: string, removed: HistoryRemoval): boolean {
  if (removed.all) return true
  const key = historyUrlOf(url)
  return key !== null && removed.urls.has(key)
}

/**
 * `tab` without the entries of deleted pages, except its current one (the page the tab
 * shows stays, as in an open tab). Null if the current entry itself was deleted and
 * `keepCurrent` is false (a closed tab whose page is gone is not worth reopening).
 */
export function withoutRemovedEntries(
  tab: SessionTab,
  removed: HistoryRemoval,
  keepCurrent = true,
): SessionTab | null {
  const current = currentEntry(tab)
  if (!keepCurrent && isRemovedEntry(current.url, removed)) return null
  const kept: SessionEntry[] = []
  let index = 0
  tab.entries.forEach((entry, i) => {
    if (i === tab.index) index = kept.length
    else if (isRemovedEntry(entry.url, removed)) return
    kept.push(entry)
  })
  return { entries: kept, index }
}
