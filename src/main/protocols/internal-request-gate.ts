import { INTERNAL_SCHEME } from '@shared/internal-url'
import type { Logger } from '../logging'
import { urlForLog } from '../logging'

export interface InternalRequest {
  readonly resourceType: string
  /** URL of the frame that issued the request; undefined if unknown or already gone. */
  readonly frameUrl: string | undefined
}

/**
 * Who may load dainamo:// resources in the tabs' session.
 *
 * The protocol handler cannot tell who is asking (no Origin or Sec-Fetch headers reach it),
 * and Chromium does not enforce Cross-Origin-Resource-Policy for custom schemes, so without
 * this gate any website could embed internal resources: fingerprinting the build today,
 * probing history-derived endpoints later, and reaching the dev-server proxy in development.
 *
 * - Top-level documents are allowed here; whether a tab may navigate to them is decided by
 *   the navigation policy (web content cannot) and by browser-initiated `loadURL`.
 * - Every other request must come from a frame that is itself an internal page.
 * - Internal pages are never framed.
 */
export function isInternalRequestAllowed(request: InternalRequest): boolean {
  if (request.resourceType === 'mainFrame') return true
  if (request.resourceType === 'subFrame') return false
  return request.frameUrl?.startsWith(`${INTERNAL_SCHEME}://`) ?? false
}

/** What the gate reads of Electron's `onBeforeRequest` details. */
export interface InternalRequestDetails {
  readonly url: string
  readonly resourceType: string
  readonly frame?: { readonly url: string } | null
}

/**
 * Applies `isInternalRequestAllowed` to a `dainamo://` request in a tabs' session (installed
 * by `installRequestGate`, which owns the session's only `onBeforeRequest` listener).
 */
export function checkInternalRequest(details: InternalRequestDetails, log: Logger): boolean {
  let frameUrl: string | undefined
  try {
    frameUrl = details.frame?.url
  } catch (error) {
    // Accessing a disposed frame throws; an unknown requester is never trusted.
    log.debug('requesting frame unavailable', error)
  }
  const allowed = isInternalRequestAllowed({ resourceType: details.resourceType, frameUrl })
  if (!allowed) {
    log.warn('blocked internal resource request', {
      url: urlForLog(details.url),
      resourceType: details.resourceType,
      frame: frameUrl === undefined ? undefined : urlForLog(frameUrl),
    })
  }
  return allowed
}
