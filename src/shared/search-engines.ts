/**
 * Search engine presets and custom templates. A template is an http(s) URL containing `%s`
 * exactly once, replaced by the URL-encoded query.
 */
export const SEARCH_ENGINE_IDS = ['duckduckgo', 'google', 'bing', 'brave'] as const

export type SearchEngineId = (typeof SEARCH_ENGINE_IDS)[number]

export interface SearchEngine {
  readonly id: SearchEngineId | 'custom'
  readonly name: string
  readonly template: string
}

export const SEARCH_ENGINES: Readonly<Record<SearchEngineId, SearchEngine>> = {
  duckduckgo: { id: 'duckduckgo', name: 'DuckDuckGo', template: 'https://duckduckgo.com/?q=%s' },
  google: { id: 'google', name: 'Google', template: 'https://www.google.com/search?q=%s' },
  bing: { id: 'bing', name: 'Bing', template: 'https://www.bing.com/search?q=%s' },
  brave: { id: 'brave', name: 'Brave Search', template: 'https://search.brave.com/search?q=%s' },
}

export const DEFAULT_SEARCH_ENGINE: SearchEngine = SEARCH_ENGINES.duckduckgo

export const QUERY_PLACEHOLDER = '%s'

/** Whether `template` is usable as a custom search engine. */
export function isValidSearchTemplate(template: string): boolean {
  if (template.length > 2048) return false
  if (template.split(QUERY_PLACEHOLDER).length !== 2) return false
  let parsed: URL
  try {
    parsed = new URL(template.replace(QUERY_PLACEHOLDER, 'test'))
  } catch {
    return false
  }
  return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname !== ''
}

/** The search URL for `query`. Throws for invalid templates. */
export function searchUrl(template: string, query: string): string {
  if (!isValidSearchTemplate(template)) throw new Error('invalid search template')
  return template.replace(QUERY_PLACEHOLDER, encodeURIComponent(query))
}
