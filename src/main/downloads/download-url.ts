/** Stored download URLs are cut to this; longer ones keep only their origin. */
export const MAX_DOWNLOAD_URL_LENGTH = 8192

/**
 * The form of a download's URL kept in the downloads list: http(s) without credentials
 * (Chromium hands them over), the scheme alone for data: URLs (which hold the whole file) and
 * other non-web schemes, blob: URLs as they are. Over-long URLs keep only their origin.
 */
export function downloadUrlOf(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return ''
  }
  switch (parsed.protocol) {
    case 'http:':
    case 'https:': {
      parsed.username = ''
      parsed.password = ''
      return parsed.href.length <= MAX_DOWNLOAD_URL_LENGTH ? parsed.href : `${parsed.origin}/`
    }
    case 'blob:':
      return url.length <= MAX_DOWNLOAD_URL_LENGTH ? url : 'blob:'
    default:
      return parsed.protocol
  }
}
