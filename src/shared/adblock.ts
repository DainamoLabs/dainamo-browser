/**
 * Ad and tracker blocking (D15, D-095 to D-099): what main, the browser UI and the settings
 * page share. Pure; no Electron or Node.
 */

/**
 * The shield's state for a tab:
 * - `on`: requests the lists name are blocked on this page;
 * - `allowed`: the user allowed ads on this site ("Allow ads on this site");
 * - `off`: blocking is turned off in Settings;
 * - `unavailable`: not a web page (internal pages, the new-tab page, errors before a page).
 */
export const ADBLOCK_TAB_STATUSES = ['on', 'allowed', 'off', 'unavailable'] as const

export type AdblockTabStatus = (typeof ADBLOCK_TAB_STATUSES)[number]

/** Longest site (a host name, or a bracketed IPv6 literal) an exception may name. */
export const MAX_ADBLOCK_SITE_LENGTH = 255

/** Most sites with an exception the profile keeps (each one takes a click). */
export const MAX_ADBLOCK_EXCEPTIONS = 5000

const WEB_SCHEMES = new Set(['http:', 'https:', 'ws:', 'wss:'])

/**
 * The site an exception is kept for (D-097): the host name of an http(s) or ws(s) URL,
 * lowercase, without a trailing dot or port (so http and https, and every port, share it).
 * Null for anything else.
 */
export function adblockSiteOf(url: string): string | null {
  if (url.length > 8192) return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (!WEB_SCHEMES.has(parsed.protocol)) return null
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
  if (host === '' || host.length > MAX_ADBLOCK_SITE_LENGTH) return null
  return host
}

/** Whether `site` is exactly a site as `adblockSiteOf` makes them. */
export function isAdblockSite(site: string): boolean {
  if (site.length === 0 || site.length > MAX_ADBLOCK_SITE_LENGTH) return false
  if (/[\s/?#@:]/.test(site) && !(site.startsWith('[') && site.endsWith(']'))) return false
  return adblockSiteOf(`https://${site}/`) === site
}
