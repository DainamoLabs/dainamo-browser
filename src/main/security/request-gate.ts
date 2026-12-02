import type { Session } from 'electron'
import { INTERNAL_SCHEME } from '@shared/internal-url'
import type {
  BlockableRequest,
  BlockedCountResponse,
  SessionBlocker,
} from '../adblock/request-blocker'
import type { Logger } from '../logging'
import type { GateRequest, GateResponse, LocalNetworkGate } from '../permissions/local-network-gate'
import {
  checkInternalRequest,
  type InternalRequestDetails,
} from '../protocols/internal-request-gate'

/** The schemes whose requests the local network gate decides. */
const NETWORK_SCHEMES = ['http:', 'https:', 'ws:', 'wss:'] as const

export interface RequestGateDeps {
  readonly localNetwork: LocalNetworkGate
  /**
   * Ad and tracker blocking (D-095): asked before the local network gate, so a blocked
   * request costs no host name lookup and never prompts. Absent: nothing is blocked by lists.
   */
  readonly adblock?: Pick<SessionBlocker, 'check' | 'responseStarted'>
  readonly log: Logger
}

/** The request as the gates read it (structurally Electron's onBeforeRequest details). */
export type GatedRequest = InternalRequestDetails & GateRequest & BlockableRequest

/** The response as the gates read it (structurally Electron's onHeadersReceived details). */
export type GatedResponse = GateResponse & {
  readonly statusCode?: number
  readonly webContents?: BlockedCountResponse['webContents']
}

/**
 * Decides one request of a tabs' session: `dainamo://` requests by the internal request gate
 * (only internal pages load internal resources); http(s) and ws(s) first by the ad and
 * tracker blocker (D-095; a blocked request is cancelled there), then by the local network
 * gate (D-060); anything else is let through. `respond(true)` cancels the request; the
 * blocker may answer after the engine's first load, and the local network gate after the
 * user answers a prompt. A blocker that throws blocks nothing: the request goes on to the
 * local network gate (blocking ads is not a security boundary). Any other gate that throws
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
    const checkLocalNetwork = () => {
      try {
        deps.localNetwork.check(request, respond)
      } catch (error) {
        deps.log.error('request gate failed; request cancelled', { error })
        respond(true)
      }
    }
    if (deps.adblock === undefined) {
      checkLocalNetwork()
      return
    }
    let decided = false
    const afterBlocker = (block: boolean) => {
      if (decided) return
      decided = true
      if (block) respond(true)
      else checkLocalNetwork()
    }
    try {
      deps.adblock.check(request, afterBlocker)
    } catch (error) {
      deps.log.error('ad blocking failed; the request goes on unblocked', { error })
      afterBlocker(false)
    }
  } catch (error) {
    deps.log.error('request gate failed; request cancelled', { error })
    respond(true)
  }
}

/**
 * Decides one response of a tabs' session by the address it came from (the local network
 * gate's connected-address check, D-078). `respond(true)` cancels it before the page sees
 * it; a throwing gate cancels it.
 */
export function gateResponse(
  response: GatedResponse,
  deps: RequestGateDeps,
  respond: (cancel: boolean) => void,
): void {
  // The blocker only counts with it (D-099); it never decides the response.
  try {
    const { resourceType, statusCode, webContents } = response
    if (statusCode !== undefined) {
      deps.adblock?.responseStarted({
        resourceType,
        statusCode,
        ...(webContents !== undefined && { webContents }),
      })
    }
  } catch (error) {
    deps.log.error('ad blocking could not follow a response', { error })
  }
  try {
    deps.localNetwork.checkResponse(response, respond)
  } catch (error) {
    deps.log.error('response gate failed; response cancelled', { error })
    respond(true)
  }
}

/**
 * Installs the session's one `webRequest.onBeforeRequest` listener (Electron keeps only one
 * per session, so both gates share it) and its one `onHeadersReceived` listener (the local
 * network gate's connected-address check, D-078). Returns a function that removes them and
 * cancels requests still waiting for a local network answer.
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
  target.webRequest.onHeadersReceived((details, callback) => {
    let answered = false
    // `ip` is present at runtime although Electron 45's typings leave it out (observed).
    const { ip } = details as typeof details & { readonly ip?: unknown }
    const response: GatedResponse = {
      ...details,
      ...(typeof ip === 'string' && { ip }),
    }
    gateResponse(response, deps, (cancel) => {
      if (answered) return
      answered = true
      // Headers are left as they are; only cancelling is used.
      callback(cancel ? { cancel: true } : {})
    })
  })
  return () => {
    target.webRequest.onBeforeRequest(null)
    target.webRequest.onHeadersReceived(null)
    deps.localNetwork.dispose()
  }
}
