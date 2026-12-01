import type { Session } from 'electron'
import { INTERNAL_SCHEME } from '@shared/internal-url'
import type { Logger } from '../logging'
import type { GateRequest, LocalNetworkGate } from '../permissions/local-network-gate'
import {
  checkInternalRequest,
  type InternalRequestDetails,
} from '../protocols/internal-request-gate'

/** The schemes whose requests the local network gate decides. */
const NETWORK_SCHEMES = ['http:', 'https:', 'ws:', 'wss:'] as const

export interface RequestGateDeps {
  readonly localNetwork: LocalNetworkGate
  readonly log: Logger
}

/** The request as both gates read it (structurally Electron's onBeforeRequest details). */
export type GatedRequest = InternalRequestDetails & GateRequest

/**
 * Decides one request of a tabs' session: `dainamo://` requests by the internal request gate
 * (only internal pages load internal resources), http(s) and ws(s) by the local network
 * gate (D-060), anything else is let through. `respond(true)` cancels the request; the local
 * network gate may call it later, after the user answers a prompt. A gate that throws
 * cancels the request.
 */
export function gateRequest(
  request: GatedRequest,
  deps: RequestGateDeps,
  respond: (cancel: boolean) => void,
): void {
  try {
    if (request.url.startsWith(`${INTERNAL_SCHEME}:`)) {
      respond(!checkInternalRequest(request, deps.log))
      return
    }
    if (!NETWORK_SCHEMES.some((scheme) => request.url.startsWith(scheme))) {
      respond(false)
      return
    }
    deps.localNetwork.check(request, respond)
  } catch (error) {
    deps.log.error('request gate failed; request cancelled', { error })
    respond(true)
  }
}

/**
 * Installs the session's one `webRequest.onBeforeRequest` listener (Electron keeps only one
 * per session, so both gates share it). Returns a function that removes it and cancels
 * requests still waiting for a local network answer.
 */
export function installRequestGate(target: Session, deps: RequestGateDeps): () => void {
  target.webRequest.onBeforeRequest((details, callback) => {
    let answered = false
    gateRequest(details, deps, (cancel) => {
      if (answered) return
      answered = true
      callback(cancel ? { cancel: true } : {})
    })
  })
  return () => {
    target.webRequest.onBeforeRequest(null)
    deps.localNetwork.dispose()
  }
}
