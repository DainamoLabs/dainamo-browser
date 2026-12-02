import { isPermissionOrigin } from './permissions'

/**
 * The built-in password manager (D17, D-104 to D-109): limits and the origin rule shared by
 * main, the browser UI and dainamo://passwords. Pure, Electron-free.
 */

/** Longest user name stored, filled or accepted over IPC. */
export const MAX_LOGIN_USERNAME_LENGTH = 1024
/** Longest password stored, filled or accepted over IPC (as the HTTP sign-in prompt). */
export const MAX_LOGIN_PASSWORD_LENGTH = 4096
/** Longest origin (`https://` + a 253-character host + `:65535`). */
export const MAX_LOGIN_ORIGIN_LENGTH = 300
/** Saved logins at most; saving beyond it is refused (Chrome has no limit; a bound keeps lists cheap). */
export const MAX_SAVED_LOGINS = 10_000
/** Sites on the "Never saved" list at most. */
export const MAX_NEVER_SAVED_SITES = 2_000
/** Search text on dainamo://passwords. */
export const MAX_LOGIN_SEARCH_LENGTH = 300

/**
 * The origin a login belongs to: `scheme://host[:port]` of an http(s) URL, as Chromium
 * serializes it (lowercase, IDN hosts in punycode, default ports dropped), or null for
 * anything else (other schemes, URLs with credentials, unparsable input). Logins are matched
 * by this exact origin: never by site, subdomain or another scheme or port (D-106).
 */
export function loginOriginOf(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
  if (parsed.hostname === '' || parsed.username !== '' || parsed.password !== '') return null
  const origin = parsed.origin
  return origin.length > MAX_LOGIN_ORIGIN_LENGTH ? null : origin
}

/** Whether `value` is exactly a login origin (what `loginOriginOf` returns for it). */
export function isLoginOrigin(value: string): boolean {
  return value.length <= MAX_LOGIN_ORIGIN_LENGTH && loginOriginOf(value) === value
}

/**
 * Whether a login for `origin` would travel unencrypted: plain http other than loopback
 * (which browsers treat as a secure context). Such logins are saved and filled only on
 * their own http origin, with a "Not secure" warning (D-106).
 */
export function isInsecureLoginOrigin(origin: string): boolean {
  return !isPermissionOrigin(origin)
}

/** How the browser UI shows an origin's host without its scheme: `https://a.example` → `a.example`. */
export function loginHostOf(origin: string): string {
  const scheme = origin.indexOf('://')
  return scheme === -1 ? origin : origin.slice(scheme + 3)
}
