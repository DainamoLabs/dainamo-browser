/**
 * Chromium net error codes (net/base/net_error_list.h) mapped to the error panel's copy.
 * Certificate errors (-200 to -299) are never bypassable (docs/security.md, "TLS").
 */
export type LoadErrorKind =
  'offline' | 'not-found' | 'unreachable' | 'certificate' | 'tls' | 'blocked' | 'other'

export interface LoadErrorInfo {
  readonly kind: LoadErrorKind
  readonly title: string
  readonly detail: string
}

const ERR = {
  BLOCKED_BY_CLIENT: -20,
  NETWORK_CHANGED: -21,
  BLOCKED_BY_RESPONSE: -27,
  CONNECTION_CLOSED: -100,
  CONNECTION_RESET: -101,
  CONNECTION_REFUSED: -102,
  CONNECTION_ABORTED: -103,
  CONNECTION_FAILED: -104,
  NAME_NOT_RESOLVED: -105,
  INTERNET_DISCONNECTED: -106,
  SSL_PROTOCOL_ERROR: -107,
  SSL_CLIENT_AUTH_CERT_NEEDED: -110,
  SSL_VERSION_OR_CIPHER_MISMATCH: -113,
  BAD_SSL_CLIENT_AUTH_CERT: -117,
  ADDRESS_UNREACHABLE: -109,
  CONNECTION_TIMED_OUT: -118,
  NAME_RESOLUTION_FAILED: -137,
  TIMED_OUT: -7,
  TOO_MANY_REDIRECTS: -310,
  EMPTY_RESPONSE: -324,
  UNSAFE_REDIRECT: -311,
  UNKNOWN_URL_SCHEME: -302,
  UNSAFE_PORT: -312,
  INVALID_URL: -300,
} as const

/** The server's certificate was rejected (net error range -200 to -299). */
export function isCertificateError(code: number): boolean {
  return code <= -200 && code > -300
}

export function describeLoadError(code: number, host: string): LoadErrorInfo {
  const site = host === '' ? 'This site' : host
  if (isCertificateError(code)) {
    return {
      kind: 'certificate',
      title: 'Your connection isn’t private',
      detail: `${site} didn’t prove its identity with a valid certificate, so Dainamo stopped loading it. Someone could be trying to intercept your connection.`,
    }
  }
  switch (code) {
    case ERR.SSL_PROTOCOL_ERROR:
    case ERR.SSL_VERSION_OR_CIPHER_MISMATCH:
      return {
        kind: 'tls',
        title: 'This site can’t provide a secure connection',
        detail: `${site} sent a response Dainamo couldn’t use for a secure connection.`,
      }
    case ERR.SSL_CLIENT_AUTH_CERT_NEEDED:
    case ERR.BAD_SSL_CLIENT_AUTH_CERT:
      return {
        kind: 'tls',
        title: 'This site needs a client certificate',
        detail: `${site} asked for a personal certificate. Dainamo doesn’t send client certificates yet.`,
      }
    case ERR.INTERNET_DISCONNECTED:
    case ERR.NETWORK_CHANGED:
      return {
        kind: 'offline',
        title: 'You’re offline',
        detail: 'Check your network connection, then try again.',
      }
    case ERR.NAME_NOT_RESOLVED:
    case ERR.NAME_RESOLUTION_FAILED:
      return {
        kind: 'not-found',
        title: 'This site can’t be found',
        detail: `The address of ${site} couldn’t be found. Check the spelling.`,
      }
    case ERR.CONNECTION_REFUSED:
    case ERR.CONNECTION_RESET:
    case ERR.CONNECTION_CLOSED:
    case ERR.CONNECTION_ABORTED:
    case ERR.CONNECTION_FAILED:
    case ERR.ADDRESS_UNREACHABLE:
    case ERR.CONNECTION_TIMED_OUT:
    case ERR.TIMED_OUT:
    case ERR.EMPTY_RESPONSE:
      return {
        kind: 'unreachable',
        title: 'This site can’t be reached',
        detail: `${site} didn’t respond or refused the connection.`,
      }
    case ERR.TOO_MANY_REDIRECTS:
      return {
        kind: 'other',
        title: 'This page isn’t working',
        detail: `${site} redirected too many times.`,
      }
    case ERR.UNSAFE_PORT:
      return {
        kind: 'blocked',
        title: 'This address is blocked',
        detail: `Browsers don’t connect to this port, because it is used by other services.`,
      }
    case ERR.BLOCKED_BY_CLIENT:
    case ERR.BLOCKED_BY_RESPONSE:
    case ERR.UNSAFE_REDIRECT:
    case ERR.UNKNOWN_URL_SCHEME:
    case ERR.INVALID_URL:
      return {
        kind: 'blocked',
        title: 'This page was blocked',
        detail: 'Dainamo or the site prevented this page from loading.',
      }
    default:
      return {
        kind: 'other',
        title: 'This page couldn’t load',
        detail: `Something went wrong while loading ${site}.`,
      }
  }
}
