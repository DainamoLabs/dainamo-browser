import { parseInternalUrl } from '../internal-url'

/**
 * URLs the browser itself may load into a tab (new tabs, address bar, session restore):
 * web pages, blank pages and known internal pages. Never file:, javascript:, data: or other
 * local or privileged schemes.
 */
export function isOpenableUrl(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  switch (parsed.protocol) {
    case 'http:':
    case 'https:':
      return parsed.hostname !== ''
    case 'about:':
      return url === 'about:blank'
    default:
      return parseInternalUrl(url) !== null
  }
}
