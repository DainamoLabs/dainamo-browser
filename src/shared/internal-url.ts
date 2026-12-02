/**
 * The privileged scheme for Dainamo's own pages (new tab, settings, history, …).
 * See docs/architecture.md "Internal pages".
 */
export const INTERNAL_SCHEME = 'dainamo'

/** Hosts that serve internal pages. Anything else on the scheme is rejected. */
export const INTERNAL_HOSTS = [
  'newtab',
  'settings',
  'history',
  'bookmarks',
  'downloads',
  'passwords',
] as const

export type InternalHost = (typeof INTERNAL_HOSTS)[number]

export const NEW_TAB_URL = internalUrl('newtab')

export function internalUrl(host: InternalHost, path = '/'): string {
  const normalized = path.startsWith('/') ? path : `/${path}`
  return `${INTERNAL_SCHEME}://${host}${normalized}`
}

export function isInternalHost(value: string): value is InternalHost {
  return (INTERNAL_HOSTS as readonly string[]).includes(value)
}

/**
 * Returns the internal host of `url` if it is a well-formed internal page URL, otherwise null.
 * Does not throw on malformed input.
 */
export function parseInternalUrl(url: string): InternalHost | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== `${INTERNAL_SCHEME}:`) return null
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return null
  // Chromium lowercases hosts of standard schemes; WHATWG URL keeps custom-scheme hosts as-is.
  const host = parsed.hostname.toLowerCase()
  return isInternalHost(host) ? host : null
}

/**
 * The internal pages a private window shows itself (D-050). Settings, history and bookmarks
 * are about the regular profile: a private window opens them in a regular window.
 */
export const PRIVATE_INTERNAL_HOSTS = ['newtab', 'downloads'] as const satisfies InternalHost[]

/** Whether a private window opens `url` itself: anything but the internal pages above. */
export function opensInPrivateWindow(url: string): boolean {
  const host = parseInternalUrl(url)
  return host === null || (PRIVATE_INTERNAL_HOSTS as readonly InternalHost[]).includes(host)
}
