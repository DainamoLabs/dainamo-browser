import type { TabState } from '@shared/ipc/contract'
import type { SearchEngine } from '@shared/search-engines'
import { parseSuggestionQuery } from '@shared/suggestions/match'
import {
  rankSuggestions,
  type RankResult,
  type SuggestionCandidate,
} from '@shared/suggestions/rank'
import type { BookmarkService } from '../services/bookmarks'
import type { HistoryService } from '../services/history'

/** Most rows each source contributes before ranking. */
export const CANDIDATES_PER_SOURCE = 40

export interface SuggestionSources {
  readonly history: Pick<HistoryService, 'suggestionCandidates'>
  readonly bookmarks: Pick<BookmarkService, 'search'>
  readonly engine: () => SearchEngine
  readonly now?: () => number
}

export interface SuggestionContext {
  /** The window's tabs ("switch to tab" candidates). */
  readonly tabs: readonly TabState[]
  /** The tab whose address bar asks: never suggested as a tab to switch to. */
  readonly currentTabId: number
  readonly allowInline: boolean
}

export type SuggestionProvider = (text: string, context: SuggestionContext) => Promise<RankResult>

function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

/**
 * Gathers candidates for typed text from local sources only (history, bookmarks, the
 * window's open tabs; nothing goes over the network) and ranks them
 * (docs/architecture.md, "Address-bar suggestions"). Every lookup is bounded.
 */
export function createSuggestionProvider(sources: SuggestionSources): SuggestionProvider {
  const now = sources.now ?? Date.now
  return async (text, { tabs, currentTabId, allowInline }) => {
    const query = parseSuggestionQuery(text)
    if (query === null) return { suggestions: [], inline: null }
    // The longest word narrows the scans the most; ranking checks every word.
    const term = query.terms.reduce<string | null>(
      (longest, word) => (longest === null || word.length > longest.length ? word : longest),
      null,
    )
    const [history, bookmarks] = await Promise.all([
      sources.history.suggestionCandidates({
        prefixes: query.prefixes,
        term,
        limit: CANDIDATES_PER_SOURCE,
      }),
      term === null ? [] : sources.bookmarks.search(term, CANDIDATES_PER_SOURCE),
    ])
    const candidates: SuggestionCandidate[] = [
      ...history.map((page) => ({ source: 'history' as const, ...page })),
      ...bookmarks.map(({ url, title }) => ({ source: 'bookmark' as const, url, title })),
      ...tabs
        .filter((tab) => tab.id !== currentTabId && tab.error === null && isWebUrl(tab.url))
        .map((tab) => ({
          source: 'tab' as const,
          url: tab.url,
          title: tab.title,
          tabId: tab.id,
          favicon: tab.favicon,
        })),
    ]
    const engine = sources.engine()
    return rankSuggestions({
      text,
      candidates,
      engine: { name: engine.name, template: engine.template },
      allowInline,
      now: now(),
    })
  }
}
