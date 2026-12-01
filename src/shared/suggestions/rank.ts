import { addressHint, displayUrl, type HintEngine } from '../url/address-text'
import { classifyInput } from '../url/classify-input'
import { bookmarkUrlOf, historyUrlOf } from '../url/web-page-url'
import {
  classifyMatch,
  hostEndOf,
  matchRanges,
  parseSuggestionQuery,
  type MatchRange,
  type MatchTier,
  type SuggestionQuery,
} from './match'

/*
 * Ranking address-bar suggestions (docs/architecture.md, "Address-bar suggestions").
 * Everything here is pure: the main process gathers candidates (history, bookmarks, the
 * window's tabs) and turns the ranked rows into what the browser UI shows.
 */

/** Most rows the dropdown shows, the "what you typed" row included. */
export const MAX_SUGGESTIONS = 8

export const DAY_MS = 24 * 60 * 60 * 1000

/** What a row does when chosen. Main keeps these; the browser UI only sees row indexes. */
export type SuggestionAction =
  /** "What you typed": exactly what Enter does with the text (classified in main). */
  | { readonly kind: 'typed' }
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'search'; readonly query: string }
  | { readonly kind: 'tab'; readonly tabId: number }

/**
 * - `typed-url` / `typed-search`: what Enter does with the typed text;
 * - `search`: search for URL-like text instead of opening it;
 * - `history`, `bookmark`: open the page; `tab`: switch to the open tab.
 */
export const SUGGESTION_KINDS = [
  'typed-url',
  'typed-search',
  'search',
  'history',
  'bookmark',
  'tab',
] as const

export type SuggestionKind = (typeof SUGGESTION_KINDS)[number]

/** One dropdown row as the browser UI shows it (text only, never HTML). */
export interface SuggestionRow {
  readonly kind: SuggestionKind
  /** The main text: the page title, or what was typed. */
  readonly title: string
  /** The second text: the page's URL as the address bar shows it, or what Enter does. */
  readonly detail: string
  readonly titleMatches: readonly MatchRange[]
  readonly detailMatches: readonly MatchRange[]
  /** What the address bar shows while the row is highlighted. */
  readonly fill: string
  /** A history row the user can delete (Shift+Delete, the row's remove button). */
  readonly removable: boolean
  /** An open tab's icon (a data: URL the browser UI already has); null otherwise. */
  readonly favicon: string | null
}

export interface RankedSuggestion {
  readonly row: SuggestionRow
  readonly action: SuggestionAction
}

/** A page that may be suggested. Several candidates for one page are merged. */
export interface SuggestionCandidate {
  readonly source: 'history' | 'bookmark' | 'tab'
  readonly url: string
  readonly title: string
  /** History only. */
  readonly visitCount?: number
  readonly typedCount?: number
  readonly lastVisitAt?: number
  /** Tabs only. */
  readonly tabId?: number
  readonly favicon?: string | null
}

export interface RankInput {
  /** The address bar's text, as typed. */
  readonly text: string
  readonly candidates: readonly SuggestionCandidate[]
  readonly engine: HintEngine
  /**
   * The user is typing forward at the end of the text (not deleting, not composing), so the
   * best row may complete the text inline.
   */
  readonly allowInline: boolean
  readonly now: number
  readonly max?: number
}

export interface RankResult {
  readonly suggestions: readonly RankedSuggestion[]
  /**
   * The text with an inline completion (`git` → `github.com/`), which row 0 opens; null
   * when nothing is completed (row 0 is then what was typed).
   */
  readonly inline: string | null
}

/**
 * How recently and often a page was visited, Firefox-style: visits, with typed visits
 * counting four times, weighted by the age of the last visit.
 */
export function frecency(
  stats: { readonly visitCount: number; readonly typedCount: number; readonly lastVisitAt: number },
  now: number,
): number {
  const age = Math.max(0, now - stats.lastVisitAt)
  const weight =
    age < 4 * DAY_MS
      ? 100
      : age < 14 * DAY_MS
        ? 70
        : age < 31 * DAY_MS
          ? 50
          : age < 90 * DAY_MS
            ? 30
            : 10
  const visits = Math.min(Math.max(stats.visitCount, 0), 100)
  const typed = Math.min(Math.max(stats.typedCount, 0), 50)
  return weight * (visits + 3 * typed)
}

/** Worth about one recent typed visit: a page the user saved or has open. */
const BOOKMARK_BONUS = 300
const TAB_BONUS = 200

const TIER_WEIGHT: Readonly<Record<MatchTier, number>> = {
  'host-prefix': 4,
  'url-prefix': 3,
  word: 2,
  substring: 1,
}

/** One page, merged from every candidate for it. */
interface Page {
  readonly key: string
  url: string
  title: string
  visitCount: number
  typedCount: number
  lastVisitAt: number
  inHistory: boolean
  bookmarked: boolean
  tabId: number | null
  favicon: string | null
}

/** Pages are the same when their history keys are (credentials and fragment ignored). */
function dedupeKey(url: string): string {
  return historyUrlOf(url) ?? url
}

function mergeCandidates(candidates: readonly SuggestionCandidate[]): Page[] {
  const pages = new Map<string, Page>()
  for (const candidate of candidates) {
    const key = dedupeKey(candidate.url)
    const page =
      pages.get(key) ??
      ({
        key,
        url: candidate.url,
        title: '',
        visitCount: 0,
        typedCount: 0,
        lastVisitAt: 0,
        inHistory: false,
        bookmarked: false,
        tabId: null,
        favicon: null,
      } satisfies Page)
    pages.set(key, page)
    switch (candidate.source) {
      case 'history':
        page.inHistory = true
        page.visitCount = Math.max(page.visitCount, candidate.visitCount ?? 0)
        page.typedCount = Math.max(page.typedCount, candidate.typedCount ?? 0)
        page.lastVisitAt = Math.max(page.lastVisitAt, candidate.lastVisitAt ?? 0)
        if (page.title === '') page.title = candidate.title
        break
      case 'bookmark':
        page.bookmarked = true
        if (page.tabId === null) page.url = candidate.url
        if (candidate.title !== '' && page.tabId === null) page.title = candidate.title
        break
      case 'tab':
        if (candidate.tabId === undefined || page.tabId !== null) break
        page.tabId = candidate.tabId
        // What the row shows and puts in the bar: never the tab URL's credentials.
        page.url = bookmarkUrlOf(candidate.url) ?? candidate.url
        if (candidate.title !== '') page.title = candidate.title
        page.favicon = candidate.favicon ?? null
        break
    }
  }
  return [...pages.values()]
}

function scoreOf(page: Page, tier: MatchTier, now: number): number {
  const base = page.inHistory ? frecency(page, now) : 0
  const bonus = (page.bookmarked ? BOOKMARK_BONUS : 0) + (page.tabId !== null ? TAB_BONUS : 0)
  return TIER_WEIGHT[tier] * 1e9 + base + bonus
}

/** The text a row puts in the address bar: the URL, without `https://`. */
export function fillTextOf(url: string): string {
  return url.startsWith('https://') ? url.slice('https://'.length) : url
}

function pageRow(page: Page, query: SuggestionQuery): RankedSuggestion {
  const shown = displayUrl(page.url).text
  const title = page.title.trim() === '' ? shown : page.title
  const kind: SuggestionKind =
    page.tabId !== null ? 'tab' : page.bookmarked ? 'bookmark' : 'history'
  return {
    row: {
      kind,
      title,
      detail: title === shown ? '' : shown,
      titleMatches: matchRanges(title, query.terms),
      detailMatches: title === shown ? [] : matchRanges(shown, query.terms),
      fill: fillTextOf(page.url),
      removable: kind === 'history',
      favicon: kind === 'tab' ? page.favicon : null,
    },
    action:
      page.tabId !== null ? { kind: 'tab', tabId: page.tabId } : { kind: 'url', url: page.url },
  }
}

/** A page's host (with port), lowercased, or null if its URL does not parse. */
function hostOf(url: string): string | null {
  try {
    return new URL(url).host.toLowerCase()
  } catch {
    return null
  }
}

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/

/** Whether `host` (with an optional port) is an IP address literal. */
function isIpHost(host: string): boolean {
  return host.startsWith('[') || IPV4.test(host.replace(/:\d+$/, ''))
}

/**
 * The inline completion for the best page (D-042), or null. It completes the user's
 * one-word text, still inside a host, to the best page's host root (`git` → `github.com/`),
 * never into a path, and only when all of these hold:
 * - **the exact host wins:** no matching page has exactly the typed host (with or without
 *   `www.`), so `paypal.com` never turns into a longer host when paypal.com is known;
 * - **no labels after a dotted name:** text with a dot is never extended by more labels
 *   (`paypal.com` → `paypal.com.evil.io/` is refused even if that host was typed before);
 * - **not past another known host:** the completed host does not extend another matching
 *   host by labels (`paypal` is not completed to `paypal.com.evil.io/` when paypal.com is
 *   known);
 * - **IP addresses are typed in full:** only a port is completed after them
 *   (`192.168.1.1` never becomes `192.168.1.10/`);
 * - **confidence:** the completed host was typed in the address bar before or is
 *   bookmarked; visits through links (which pages can cause) do not count.
 */
function inlineCompletion(
  query: SuggestionQuery,
  ranked: readonly { readonly page: Page; readonly tier: MatchTier }[],
): { readonly text: string; readonly rootUrl: string; readonly host: string } | null {
  const best = ranked[0]
  const typedHost = query.typedHost
  if (best?.tier !== 'host-prefix' || typedHost === '') return null
  // The completion is appended to the text as typed: never after a space.
  if (query.raw !== query.raw.trim()) return null
  // The user's text must still be inside the host: no path, query or fragment yet.
  if (hostEndOf(typedHost) !== typedHost.length) return null

  // Every host (and its form without www.) of the pages the typed text starts.
  const known = new Set<string>()
  for (const { page, tier } of ranked) {
    if (tier !== 'host-prefix') continue
    const host = hostOf(page.url)
    if (host === null) continue
    known.add(host)
    if (host.startsWith('www.')) known.add(host.slice(4))
  }
  if (known.has(typedHost)) return null

  let parsed: URL
  try {
    parsed = new URL(best.page.url)
  } catch {
    return null
  }
  const host = parsed.host.toLowerCase()
  const forms = host.startsWith('www.') ? [host, host.slice(4)] : [host]
  const completedHost = forms.find((form) => form.startsWith(typedHost) && form !== typedHost)
  if (completedHost === undefined) return null
  const tail = completedHost.slice(typedHost.length)
  if (typedHost.includes('.') && tail.startsWith('.')) return null
  if (isIpHost(completedHost) && !tail.startsWith(':')) return null
  for (const other of known) {
    if (other.startsWith(typedHost) && completedHost.startsWith(`${other}.`)) return null
  }

  // Confidence: the host as a whole (every matching page on it).
  let typed = 0
  let bookmarked = false
  for (const { page, tier } of ranked) {
    if (tier !== 'host-prefix' || hostOf(page.url) !== host) continue
    typed += page.typedCount
    bookmarked ||= page.bookmarked
  }
  if (typed === 0 && !bookmarked) return null

  return { text: query.raw + tail + '/', rootUrl: `${parsed.protocol}//${parsed.host}/`, host }
}

/** The row for what was typed: exactly what Enter does (`addressHint` describes it). */
function typedRow(text: string, engine: HintEngine): RankedSuggestion | null {
  const classified = classifyInput(text, engine.template)
  if (classified === null) return null
  const hint = addressHint(text, engine) ?? ''
  return {
    row: {
      kind: classified.kind === 'search' ? 'typed-search' : 'typed-url',
      title: text.trim(),
      detail: hint,
      titleMatches: [],
      detailMatches: [],
      fill: text,
      removable: false,
      favicon: null,
    },
    action: { kind: 'typed' },
  }
}

/** For URL-like text: searching for it instead (the last row). */
function searchRow(text: string, engine: HintEngine): RankedSuggestion | null {
  const classified = classifyInput(text, engine.template)
  const query = text.trim()
  // Explicit schemes (https://…, mailto:…) are addresses, not searches.
  if (classified?.kind !== 'url' || /^[a-z][a-z0-9+.-]*:/i.test(query)) return null
  return {
    row: {
      kind: 'search',
      title: query,
      detail: `Search ${engine.name}`,
      titleMatches: [],
      detailMatches: [],
      fill: text,
      removable: false,
      favicon: null,
    },
    action: { kind: 'search', query },
  }
}

/**
 * Ranks suggestions for typed text. Rows, best first, at most `max`:
 * 1. the inline completion's site (only when `allowInline` and it is confident), then
 * 2. what was typed (always present, so Enter's default never changes), then
 * 3. pages: host matches above URL-prefix matches above word and substring matches,
 *    each by frecency (bookmarks and open tabs get a bonus), deduplicated by URL; an open
 *    tab becomes "switch to tab", and a page that is what was typed is left out;
 * 4. for URL-like text, a search for it.
 */
export function rankSuggestions(input: RankInput): RankResult {
  const max = Math.max(1, input.max ?? MAX_SUGGESTIONS)
  const typed = typedRow(input.text, input.engine)
  const query = parseSuggestionQuery(input.text)
  if (typed === null || query === null) return { suggestions: [], inline: null }

  const classified = classifyInput(input.text, input.engine.template)
  const typedKey = classified?.kind === 'url' ? dedupeKey(classified.url) : null

  const ranked = mergeCandidates(input.candidates)
    .flatMap((page) => {
      const tier = classifyMatch(query, page.url, page.title)
      return tier === null ? [] : [{ page, tier, score: scoreOf(page, tier, input.now) }]
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.page.url.length - b.page.url.length ||
        (a.page.url < b.page.url ? -1 : 1),
    )

  const rows: RankedSuggestion[] = []
  let inline: string | null = null
  const inlined = input.allowInline ? inlineCompletion(query, ranked) : null
  let skipKey: string | null = null
  if (inlined !== null) {
    const rootKey = dedupeKey(inlined.rootUrl)
    const root = ranked.find(({ page }) => page.key === rootKey && page.tabId === null)?.page
    const shown = displayUrl(inlined.rootUrl).text
    const title = root !== undefined && root.title.trim() !== '' ? root.title : shown
    rows.push({
      row: {
        kind: root?.bookmarked === true ? 'bookmark' : 'history',
        title,
        detail: title === shown ? '' : shown,
        titleMatches: matchRanges(title, query.terms),
        detailMatches: title === shown ? [] : matchRanges(shown, query.terms),
        fill: inlined.text,
        removable: false,
        favicon: null,
      },
      action: { kind: 'url', url: inlined.rootUrl },
    })
    inline = inlined.text
    skipKey = rootKey
  }
  rows.push(typed)

  for (const { page } of ranked) {
    if (rows.length >= max) break
    if (page.tabId === null && (page.key === skipKey || page.key === typedKey)) continue
    rows.push(pageRow(page, query))
  }
  const search = searchRow(input.text, input.engine)
  if (search !== null && rows.length < max) rows.push(search)
  return { suggestions: rows.slice(0, max), inline }
}

/** Whether the dropdown has anything beyond what the address bar's hint already says. */
export function hasPageSuggestions(rows: readonly { readonly kind: SuggestionKind }[]): boolean {
  return rows.some(
    (row) => row.kind !== 'typed-url' && row.kind !== 'typed-search' && row.kind !== 'search',
  )
}
