/**
 * Letter tiles for pages without a stored favicon (history rows, bookmarks, new-tab
 * shortcuts).
 */

/** The first letter of the page's host (without `www.`), or null for IPs and odd hosts. */
export function initialOf(url: string): string | null {
  let host: string
  try {
    host = new URL(url).hostname
  } catch {
    return null
  }
  // IP addresses and hosts starting with a digit get a globe rather than a digit tile.
  const letter = /^\p{L}/u.exec(host.replace(/^www\./, ''))?.[0]
  return letter === undefined ? null : letter.toUpperCase()
}

/**
 * Tailwind classes of each tile tint, spelled out so the build keeps them. The same host
 * always gets the same tint.
 */
export const TINT_CLASSES = [
  'bg-tint-1/15 text-tint-1',
  'bg-tint-2/15 text-tint-2',
  'bg-tint-3/15 text-tint-3',
  'bg-tint-4/15 text-tint-4',
  'bg-tint-5/15 text-tint-5',
  'bg-tint-6/15 text-tint-6',
  'bg-tint-7/15 text-tint-7',
] as const

/** A stable index into TINT_CLASSES for the page's host. */
export function tintIndexOf(url: string): number {
  let key: string
  try {
    key = new URL(url).hostname.replace(/^www\./, '')
  } catch {
    key = url
  }
  let hash = 0
  for (const char of key) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0
  return hash % TINT_CLASSES.length
}
