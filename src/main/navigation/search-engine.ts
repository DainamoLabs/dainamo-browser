import { DEFAULT_SEARCH_ENGINE, type SearchEngine } from '@shared/search-engines'

/** The address bar's search engine. M6 reads it from settings; until then the default. */
export function currentSearchEngine(): SearchEngine {
  return DEFAULT_SEARCH_ENGINE
}
