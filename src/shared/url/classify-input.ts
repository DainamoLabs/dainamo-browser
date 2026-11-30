import { searchUrl } from '../search-engines'

/**
 * Maps address-bar text to a navigation (docs/architecture.md, "Navigation and input").
 * The address bar shows what Enter will do ("Go to …" / "Search …") using the same
 * function, so the heuristic is never applied silently.
 *
 * - `url`: an explicit scheme, `localhost[:port]`, an IPv4/IPv6 address, a single-label
 *   host with a port, or `host.tld` without spaces. Public hosts default to https://;
 *   local ones (localhost, IPs, `.local`, single labels) to http://.
 * - `search`: everything else, and anything starting with `?`.
 *
 * The result is not yet validated: callers check that a `url` may be opened
 * (`isOpenableUrl`) or handed to the OS (external schemes).
 */
export type ClassifiedInput =
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'search'; readonly url: string; readonly query: string }

/** Schemes recognised when typed explicitly; anything else (e.g. `foo:bar`) is not a URL. */
const KNOWN_SCHEMES = new Set([
  'http',
  'https',
  'dainamo',
  'about',
  'mailto',
  'tel',
  'sms',
  'facetime',
  'zoommtg',
  'msteams',
  'file',
  'javascript',
  'data',
  'blob',
  'view-source',
  'chrome',
  'devtools',
])

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/
const HOST_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/i
const TLD = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/i
const LOCAL_SUFFIXES = ['.local', '.localhost', '.internal', '.lan', '.home.arpa', '.test']

export function classifyInput(text: string, searchTemplate: string): ClassifiedInput | null {
  const input = text.trim()
  if (input === '') return null

  const search = (query: string): ClassifiedInput => ({
    kind: 'search',
    query,
    url: searchUrl(searchTemplate, query),
  })

  if (input.startsWith('?')) {
    const query = input.slice(1).trim()
    return query === '' ? null : search(query)
  }

  const explicit = explicitSchemeUrl(input)
  if (explicit !== null) return { kind: 'url', url: explicit }

  if (/\s/.test(input)) return search(input)

  const hostLike = hostLikeUrl(input)
  if (hostLike !== null) return { kind: 'url', url: hostLike }

  return search(input)
}

function explicitSchemeUrl(input: string): string | null {
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(input)
  const scheme = match?.[1]?.toLowerCase()
  if (scheme === undefined || !KNOWN_SCHEMES.has(scheme)) return null
  // "localhost:3000" and "example.com:8080" look like schemes; they are hosts.
  if ((scheme === 'http' || scheme === 'https') && !/^https?:\/\//i.test(input)) return null
  try {
    return new URL(input).href
  } catch {
    return null
  }
}

function hostLikeUrl(input: string): string | null {
  // Separate the authority from the path/query/fragment.
  const authorityEnd = input.search(/[/?#]/)
  const authority = authorityEnd === -1 ? input : input.slice(0, authorityEnd)
  if (authority === '' || authority.includes('@')) return null

  const { host, port } = splitHostPort(authority)
  if (host === null) return null
  if (port !== null && (!/^\d{1,5}$/.test(port) || Number(port) > 65_535)) return null

  const lower = host.toLowerCase()
  const isIpv6 = lower.startsWith('[')
  const isLocal =
    lower === 'localhost' ||
    LOCAL_SUFFIXES.some((suffix) => lower.endsWith(suffix)) ||
    IPV4.test(lower) ||
    isIpv6

  const labels = lower.split('.')
  const validLabels = !isIpv6 && labels.every((label) => HOST_LABEL.test(label))

  let scheme: 'http' | 'https'
  if (isLocal) {
    if (!isIpv6 && !IPV4.test(lower) && !validLabels) return null
    scheme = 'http'
  } else if (labels.length === 1) {
    // A single word is a search unless it carries a port ("intranet:8080").
    if (port === null || !validLabels) return null
    scheme = 'http'
  } else {
    const tld = labels[labels.length - 1] ?? ''
    if (!validLabels || !TLD.test(tld)) return null
    scheme = 'https'
  }

  try {
    return new URL(`${scheme}://${input}`).href
  } catch {
    return null
  }
}

function splitHostPort(authority: string): { host: string | null; port: string | null } {
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']')
    if (close === -1) return { host: null, port: null }
    const host = authority.slice(0, close + 1)
    const rest = authority.slice(close + 1)
    if (rest === '') return { host, port: null }
    return rest.startsWith(':') ? { host, port: rest.slice(1) } : { host: null, port: null }
  }
  const parts = authority.split(':')
  if (parts.length > 2) return { host: null, port: null }
  return { host: parts[0] ?? null, port: parts[1] ?? null }
}
