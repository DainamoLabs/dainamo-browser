import { INTERNAL_SCHEME } from '../internal-url'

/**
 * The address bar's security indicator. Certificate errors are never bypassed, so a
 * committed https: page always had a valid certificate.
 */
export type PageSecurity = 'secure' | 'insecure' | 'internal' | 'none'

export function pageSecurityOf(url: string): PageSecurity {
  let protocol: string
  try {
    protocol = new URL(url).protocol
  } catch {
    return 'none'
  }
  switch (protocol) {
    case 'https:':
      return 'secure'
    case 'http:':
      return 'insecure'
    case `${INTERNAL_SCHEME}:`:
      return 'internal'
    default:
      return 'none'
  }
}
