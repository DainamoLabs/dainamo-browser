/**
 * Serialized origin (`scheme://host[:port]`) of a URL, or null if it cannot be parsed.
 *
 * WHATWG `URL.origin` is the opaque `"null"` for custom schemes such as `dainamo:`, so it
 * cannot be used to compare internal-page origins. Hosts are lowercased to match Chromium's
 * canonicalization of standard schemes.
 */
export function originOf(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.host === '') return null
  return `${parsed.protocol}//${parsed.host.toLowerCase()}`
}
