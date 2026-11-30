import { INTERNAL_SCHEME, parseInternalUrl } from '../internal-url'
import { isExternalSchemeUrl } from '../security/navigation-policy'
import { isOpenableUrl } from '../security/openable-url'
import { classifyInput } from './classify-input'

/*
 * Text the browser shows for URLs and typed input: the address bar's display and hint, and
 * the new-tab page's Enter hint, which describe what the main process will do with input.
 */

/** A URL formatted for the address bar, with the span to emphasise (the host), if any. */
export interface DisplayUrl {
  readonly text: string
  readonly host: { readonly start: number; readonly end: number } | null
}

/** The search engine fields the address-bar hint needs. */
export interface HintEngine {
  readonly name: string
  readonly template: string
}

export const ADDRESS_ERROR_MESSAGE = 'This address can’t be opened'

const EMPTY: DisplayUrl = { text: '', host: null }

/** Pages whose address bar is empty (shows the placeholder): no URL, about:blank, new tab. */
export function isBlankPageUrl(url: string): boolean {
  const trimmed = url.trim()
  // about:blank is shown literally: a page-written popup must not pass for a new tab.
  return trimmed === '' || parseInternalUrl(trimmed) === 'newtab'
}

/**
 * Formats a committed URL for the unfocused address bar:
 * - http(s): the scheme is dropped (the security indicator shows it), as is a lone `/` path.
 *   Credentials are never shown, so `https://bank.com@evil.example` reads as `evil.example`.
 *   Hosts stay in their ASCII (punycode) form.
 * - internal pages: `dainamo://settings`, plus any further path, query or hash.
 * - anything else is shown verbatim.
 */
export function displayUrl(url: string): DisplayUrl {
  if (isBlankPageUrl(url)) return EMPTY
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { text: url, host: null }
  }

  const isWeb = parsed.protocol === 'http:' || parsed.protocol === 'https:'
  const isInternal = parsed.protocol === `${INTERNAL_SCHEME}:`
  if ((!isWeb && !isInternal) || parsed.host === '') return { text: url, host: null }

  const prefix = isInternal ? `${INTERNAL_SCHEME}://` : ''
  const host = isInternal ? parsed.host.toLowerCase() : parsed.host
  const bareRoot = parsed.pathname === '/' && parsed.search === '' && parsed.hash === ''
  const rest = (bareRoot ? '' : parsed.pathname) + parsed.search + parsed.hash
  return {
    text: prefix + host + rest,
    host: { start: prefix.length, end: prefix.length + host.length },
  }
}

/** The host (with port) of a URL, or '' when it has none or can't be parsed. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

/**
 * What pressing Enter will do with `text`, or null when it would do nothing (or the search
 * engine isn't known yet). Mirrors the main process's classification of address-bar input
 * (and of the new-tab page's Web input, which is classified the same way).
 */
export function addressHint(text: string, engine: HintEngine | null): string | null {
  if (engine === null) return null
  const classified = classifyInput(text, engine.template)
  if (classified === null) return null
  if (classified.kind === 'search') return `Search ${engine.name}`

  const { url } = classified
  if (isExternalSchemeUrl(url))
    return `Open ${url.slice(0, url.indexOf(':') + 1)} link in another app`
  if (!isOpenableUrl(url)) return ADDRESS_ERROR_MESSAGE
  if (url === 'about:blank') return 'Go to about:blank'
  const target = displayUrl(url)
  return target.host === null ? 'Go to page' : `Go to ${target.text.slice(0, target.host.end)}`
}
