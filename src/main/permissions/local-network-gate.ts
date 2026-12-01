import type { SitePermission } from '@shared/permissions'
import { addressSpaceOfIp, type AddressSpace } from '@shared/security/local-network'
import { originOf } from '@shared/url-origin'
import { urlForLog, type Logger } from '../logging'
import type { SitePermissionService } from '../services/site-permissions'
import type { PromptingTab } from './permission-handlers'
import {
  checksAddresses,
  evaluateLocalNetworkRequest,
  type AddressSpaceOf,
  type LocalNetworkBlockReason,
  type LocalNetworkVerdict,
} from './local-network-policy'
import {
  normalizeAddress,
  type HostLookup,
  type ProxyRoute,
  type TargetResolver,
} from './local-network-resolver'
import { createSpaceTable, type SpaceTable } from './local-network-spaces'

const LOCAL_NETWORK: readonly SitePermission[] = ['local-network']

/**
 * Electron's `did-frame-navigate`: a document committed in some frame of the tab (not fired
 * for same-document navigations). `httpResponseCode` is -1 for non-HTTP commits.
 */
export type FrameCommitListener = (event: unknown, url: string, httpResponseCode: number) => void

/** The parts of a tab's webContents the gate uses (structurally Electron's `WebContents`). */
export interface GateContents {
  readonly id: number
  /** The committed top-level URL. */
  getURL(): string
  isDestroyed(): boolean
  on(event: 'did-navigate' | 'destroyed', listener: () => void): unknown
  on(event: 'did-frame-navigate', listener: FrameCommitListener): unknown
  off(event: 'did-navigate' | 'destroyed', listener: () => void): unknown
  off(event: 'did-frame-navigate', listener: FrameCommitListener): unknown
}

/** What the gate reads of Electron's `onBeforeRequest` details. */
export interface GateRequest {
  readonly url: string
  readonly method: string
  readonly resourceType: string
  readonly initiatorOrigin?: string
  readonly webContents?: GateContents
}

/**
 * What the gate reads of Electron's `onHeadersReceived` details. `ip` (the address the
 * response came from) is there at runtime in Electron 45 although its typings leave it out
 * (observed, D-078); it is empty for WebSocket handshakes and absent for responses that never
 * touched the network (service workers).
 */
export interface GateResponse extends GateRequest {
  readonly ip?: string
}

export interface LocalNetworkGateDeps {
  readonly decisions: Pick<SitePermissionService, 'decision' | 'remember'>
  /** The tab whose webContents is `contentsId`; undefined for anything that is not a tab. */
  readonly tabOf: (contentsId: number) => Pick<PromptingTab, 'requestPermission'> | undefined
  /** Address classification; the default classifies by name and address literal. */
  readonly spaceOf?: AddressSpaceOf
  /**
   * Routes and resolves public host names (D-078). Without one, targets are judged by name
   * before sending (D-060) and every route counts as direct.
   */
  readonly resolver?: TargetResolver
  readonly log: Logger
}

export interface LocalNetworkGate {
  /** Decides a request; `done(true)` cancels it. May wait for a lookup or the user's answer. */
  check(request: GateRequest, done: (cancel: boolean) => void): void
  /**
   * Decides a response by the address it came from (D-078): a public name that connected to
   * a local address is gated like a local target (DNS rebinding). `done(true)` cancels it
   * before the page sees it.
   */
  checkResponse(response: GateResponse, done: (cancel: boolean) => void): void
  /** Cancels requests waiting for an answer and stops watching tabs. */
  dispose(): void
}

/** Most origins whose documents' address space a tab remembers. */
export const MAX_DOCUMENT_ORIGINS = 256

/** Most origins the session-wide table (for requests without a tab) remembers. */
export const MAX_SESSION_ORIGINS = 1024

/** Most document URLs a tab holds as verified local, waiting for their commit. */
export const MAX_VERIFIED_COMMITS = 32

/** What the gate remembers about a tab (prompt state reset when it navigates). */
interface DocumentState {
  /** Origins already asked about during this page load: never asked twice. */
  readonly asked: Set<string>
  /** A prompt from this gate is showing in the tab. */
  pending: boolean
  /** Block reasons already logged for this page load (a page can send thousands). */
  readonly logged: Set<LocalNetworkBlockReason>
  /**
   * Where documents of each origin with a public name came from in this tab (D-079). Public
   * is sticky for the tab's lifetime; local is lost (to public) as soon as any response of
   * the origin arrives from a public address, through a proxy or without an address, or a
   * document of it commits without its own response having come from a local address.
   */
  readonly spaces: SpaceTable
  /**
   * Document URLs (without fragment) whose own response came from a local address and was
   * let through: their commit keeps the origin local. Oldest dropped beyond the bound.
   */
  readonly verified: Set<string>
  readonly stop: () => void
}

const NETWORK_SCHEMES = ['http:', 'https:', 'ws:', 'wss:'] as const
const isNetworkUrl = (url: string) => NETWORK_SCHEMES.some((scheme) => url.startsWith(scheme))

const isDocument = (resourceType: string) =>
  resourceType === 'mainFrame' || resourceType === 'subFrame'

const isLocalSpace = (space: AddressSpace | undefined): space is 'local' | 'loopback' =>
  space === 'local' || space === 'loopback'

/** A URL without its fragment, as a document's response and its commit both name it. */
const withoutFragment = (url: string) => {
  const hash = url.indexOf('#')
  return hash === -1 ? url : url.slice(0, hash)
}

const isWebSocketUrl = (url: string) => url.startsWith('ws:') || url.startsWith('wss:')

const DIRECT: ProxyRoute = { direct: 'first', proxyHosts: [] }

type CheckedBy = 'name' | 'resolved address' | 'connected address'

/**
 * Local network access in a tabs' session (D-060, D-061, D-078, D-079): applies
 * `evaluateLocalNetworkRequest` to every http(s) and ws(s) request and asks in the tab when
 * the policy says so. At most one prompt per page load per origin: the request that raised
 * it waits for the answer (Allow lets it through, Block or dismissal cancels it), requests
 * made while it shows are cancelled, and once asked, the page is not asked again until it
 * navigates. Answers are remembered like other site permissions (D-032).
 *
 * Addresses (D-078): a request a public requester makes to a public host name is held until
 * the name is looked up (through the session's resolver, only when the request goes direct);
 * a local answer gates it like a local literal. Responses are checked again by the address
 * they actually came from, which a rebinding DNS cannot fake. Documents' addresses are
 * remembered per tab (D-079), so an intranet site under a public name is a local page.
 */
export function createLocalNetworkGate(deps: LocalNetworkGateDeps): LocalNetworkGate {
  const documents = new Map<number, DocumentState>()
  const waiting = new Set<(cancel: boolean) => void>()
  let disposed = false
  let loggedOutsideTabs = false

  /**
   * Origins' document spaces across the session's tabs, for requests no tab makes (a service
   * worker's): the same rules, so a worker an origin registered while it was public stays
   * public, and an intranet site's worker reaches its own origin (D-079).
   */
  const sessionSpaces = createSpaceTable(MAX_SESSION_ORIGINS)

  const documentOf = (contents: GateContents): DocumentState => {
    const existing = documents.get(contents.id)
    if (existing !== undefined) return existing
    const reset = () => {
      const current = documents.get(contents.id)
      if (current === undefined) return
      current.asked.clear()
      current.logged.clear()
    }
    // A document of a local origin that commits without its own response having come from a
    // local address (a service worker served it) may be anybody's: the origin turns public.
    // Error pages and other non-HTTP commits (-1) carry no site code.
    const committed: FrameCommitListener = (_event, url, httpResponseCode) => {
      const current = documents.get(contents.id)
      if (current === undefined || httpResponseCode <= 0) return
      if (!current.spaces.hasLocal() && !sessionSpaces.hasLocal()) return
      const origin = originOf(url)
      if (origin === null) return
      if (!isLocalSpace(current.spaces.get(origin)) && !isLocalSpace(sessionSpaces.get(origin))) {
        return
      }
      if (!current.verified.delete(withoutFragment(url))) {
        current.spaces.demote(origin)
        sessionSpaces.demote(origin)
      }
    }
    const destroyed = () => {
      documents.get(contents.id)?.stop()
    }
    contents.on('did-navigate', reset)
    contents.on('did-frame-navigate', committed)
    contents.on('destroyed', destroyed)
    const state: DocumentState = {
      asked: new Set(),
      pending: false,
      logged: new Set(),
      spaces: createSpaceTable(MAX_DOCUMENT_ORIGINS),
      verified: new Set(),
      stop: () => {
        documents.delete(contents.id)
        contents.off('did-navigate', reset)
        contents.off('did-frame-navigate', committed)
        contents.off('destroyed', destroyed)
      },
    }
    documents.set(contents.id, state)
    return state
  }

  /**
   * Remembers where a document (`url`) of `origin` came from in a tab (sticky public,
   * bounded); a local document is held as verified until it commits.
   */
  const recordDocument = (
    contents: GateContents,
    origin: string,
    url: string,
    space: AddressSpace,
  ) => {
    if (disposed || contents.isDestroyed()) return
    const state = documentOf(contents)
    if (state.spaces.get(origin) !== 'public' && space !== 'public') {
      const key = withoutFragment(url)
      state.verified.delete(key)
      state.verified.add(key)
      for (const oldest of state.verified) {
        if (state.verified.size <= MAX_VERIFIED_COMMITS) break
        state.verified.delete(oldest)
      }
    }
    state.spaces.record(origin, space)
    sessionSpaces.record(origin, space)
  }

  /**
   * A response of an origin whose documents counted as local came from a public address,
   * through a proxy, or without an address (a service worker): code from elsewhere may now
   * run in those documents, so the origin is public in this tab from now on (D-079).
   * WebSocket handshakes carry no address and deliver no code: they do not count.
   */
  const demote = (state: DocumentState | undefined, url: string, resourceType: string) => {
    if (resourceType === 'webSocket') return
    const tabHasLocal = state?.spaces.hasLocal() === true
    if (!tabHasLocal && !sessionSpaces.hasLocal()) return
    const origin = originOf(url)
    if (origin === null) return
    state?.spaces.demote(origin)
    sessionSpaces.demote(origin)
  }

  const logBlocked = (
    request: GateRequest,
    reason: LocalNetworkBlockReason,
    document: DocumentState | undefined,
    by: CheckedBy,
  ) => {
    if (document === undefined) {
      if (loggedOutsideTabs) return
      loggedOutsideTabs = true
    } else {
      if (document.logged.has(reason)) return
      document.logged.add(reason)
    }
    deps.log.info('blocked a local network request', {
      reason,
      by,
      url: urlForLog(request.url),
      resourceType: request.resourceType,
      initiator:
        request.initiatorOrigin === undefined ? undefined : originOf(request.initiatorOrigin),
    })
  }

  const liveContents = (request: GateRequest) =>
    request.webContents !== undefined && !request.webContents.isDestroyed()
      ? request.webContents
      : undefined

  /** The policy for a request, with what is known about addresses. */
  const evaluator = (request: GateRequest) => {
    const contents = liveContents(request)
    // A tab's requests use the tab's table; requests no tab makes, the session's.
    const spaces = contents === undefined ? sessionSpaces : documents.get(contents.id)?.spaces
    const base = {
      url: request.url,
      method: request.method,
      resourceType: request.resourceType,
      initiatorOrigin: request.initiatorOrigin,
      topUrl: contents?.getURL(),
    }
    const requesterOf = spaces === undefined ? undefined : (origin: string) => spaces.get(origin)
    return (target?: AddressSpace): LocalNetworkVerdict =>
      evaluateLocalNetworkRequest(
        base,
        (origin) => deps.decisions.decision(origin, 'local-network'),
        deps.spaceOf,
        {
          ...(target !== undefined && { target }),
          ...(requesterOf !== undefined && { requesterOf }),
        },
      )
  }

  /** Holds `done` until `work` settles, then `then`; `dispose()` cancels it meanwhile. */
  const hold = <T>(
    done: (cancel: boolean) => void,
    work: Promise<T>,
    then: (value: T, done: (cancel: boolean) => void) => void,
  ) => {
    waiting.add(done)
    work.then(
      (value) => {
        if (!waiting.delete(done)) return
        then(value, done)
      },
      (error: unknown) => {
        deps.log.error('local network address lookup failed; request cancelled', { error })
        if (waiting.delete(done)) done(true)
      },
    )
  }

  /** `then` with the URL's proxy route (at once when remembered; direct without a resolver). */
  const withRoute = (
    url: string,
    done: (cancel: boolean) => void,
    then: (route: ProxyRoute, done: (cancel: boolean) => void) => void,
  ) => {
    const resolver = deps.resolver
    if (resolver === undefined) {
      then(DIRECT, done)
      return
    }
    const known = resolver.cachedRoute(url)
    if (known !== undefined) then(known, done)
    else hold(done, resolver.route(url), then)
  }

  /**
   * The target's space from a lookup. No answer in time counts as local (fail closed). A name
   * that does not resolve counts as local for WebSockets, which get no connected-address
   * check; for http(s) the load's own lookup fails the same way, or, if the answer changed,
   * the connected-address check sees where it went.
   */
  const lookedUpSpace = (lookup: HostLookup, url: string): AddressSpace => {
    if (lookup.kind === 'resolved') return lookup.space
    if (lookup.kind === 'timeout') return 'local'
    return isWebSocketUrl(url) ? 'local' : 'public'
  }

  /** Carries out a verdict: lets the request through, cancels it, or asks in the tab. */
  const apply = (
    request: GateRequest,
    verdict: LocalNetworkVerdict,
    by: CheckedBy,
    done: (cancel: boolean) => void,
  ) => {
    if (verdict.kind === 'allow') {
      done(false)
      return
    }
    const contents = liveContents(request)
    const tab = contents === undefined ? undefined : deps.tabOf(contents.id)
    const document = contents === undefined || tab === undefined ? undefined : documentOf(contents)
    if (verdict.kind === 'block') {
      logBlocked(request, verdict.reason, document, by)
      done(true)
      return
    }
    if (disposed || tab === undefined || document === undefined) {
      logBlocked(request, 'no-tab', document, by)
      done(true)
      return
    }
    // One prompt per page load and origin; nothing gets through while one is showing.
    if (document.pending || document.asked.has(verdict.origin)) {
      done(true)
      return
    }
    document.asked.add(verdict.origin)
    document.pending = true
    waiting.add(done)
    const settle = (cancel: boolean) => {
      document.pending = false
      if (!waiting.delete(done)) return
      done(cancel)
    }
    tab.requestPermission(verdict.origin, LOCAL_NETWORK).then(
      (answer) => {
        if (answer === 'busy') {
          // Another prompt (geolocation, …) was showing: this origin was never asked, so a
          // later request may ask once that one is answered.
          document.asked.delete(verdict.origin)
          settle(true)
          return
        }
        if (answer !== 'dismissed') {
          deps.decisions.remember(verdict.origin, LOCAL_NETWORK, answer).catch((error: unknown) => {
            deps.log.error('a local network decision was not stored', { answer, error })
          })
        }
        settle(answer !== 'allow')
      },
      (error: unknown) => {
        deps.log.error('local network prompt failed', { error })
        settle(true)
      },
    )
  }

  return {
    check(request, done) {
      if (disposed) {
        done(true)
        return
      }
      const evaluate = evaluator(request)
      const verdict = evaluate()
      // Only a public name can hide a local address, and only a requester that would be
      // gated for a local target needs to know (no lookup for allowed sites, local pages,
      // browser navigations or top-level GETs to other sites).
      if (
        verdict.kind !== 'allow' ||
        !checksAddresses(request.url) ||
        evaluate('local').kind === 'allow'
      ) {
        apply(request, verdict, 'name', done)
        return
      }
      withRoute(request.url, done, (route, afterRoute) => {
        // Through a proxy first, the proxy resolves the name: looking it up here would send a
        // query the load never makes (a DNS leak past the proxy).
        if (route.direct !== 'first' || deps.resolver === undefined) {
          afterRoute(false)
          return
        }
        let host: string
        try {
          host = new URL(request.url).hostname
        } catch {
          afterRoute(false)
          return
        }
        hold(afterRoute, deps.resolver.lookUp(host), (lookup, settle) => {
          const space = lookedUpSpace(lookup, request.url)
          if (space === 'public') {
            settle(false)
            return
          }
          // Evaluated again: the user may have answered another prompt meanwhile.
          apply(request, evaluator(request)(space), 'resolved address', settle)
        })
      })
    },

    checkResponse(response, done) {
      if (disposed) {
        done(true)
        return
      }
      if (!isNetworkUrl(response.url)) {
        done(false)
        return
      }
      const contents = liveContents(response)
      const state = contents === undefined ? undefined : documents.get(contents.id)
      const ip = response.ip === undefined || response.ip === '' ? undefined : response.ip
      const connected = ip === undefined ? undefined : addressSpaceOfIp(ip)
      // No address (service worker, WebSocket) or a public one: a local origin loses its status.
      if (connected === undefined || connected === 'public') {
        demote(state, response.url, response.resourceType)
      }
      if (connected === undefined || ip === undefined) {
        done(false)
        return
      }
      // The common case: a public address, not a document (nothing to remember).
      if (connected === 'public' && !isDocument(response.resourceType)) {
        done(false)
        return
      }
      // Literals and local names were judged exactly before the request was sent.
      if (!checksAddresses(response.url)) {
        done(false)
        return
      }
      const origin = originOf(response.url)
      const recorded =
        contents !== undefined && origin !== null && isDocument(response.resourceType)
          ? { contents, origin }
          : undefined
      if (connected === 'public') {
        if (recorded !== undefined) {
          recordDocument(recorded.contents, recorded.origin, response.url, 'public')
        }
        done(false)
        return
      }
      const gated = evaluator(response)('local').kind !== 'allow'
      const wasLocal =
        origin !== null &&
        (isLocalSpace(state?.spaces.get(origin)) || isLocalSpace(sessionSpaces.get(origin)))
      if (!gated && recorded === undefined && !wasLocal) {
        done(false)
        return
      }
      // Only the route is needed here (never a lookup of the site's name).
      withRoute(response.url, done, (route, afterRoute) => {
        const judge = (viaProxy: boolean, settle: (cancel: boolean) => void) => {
          if (viaProxy) {
            // `ip` is the proxy's address: where the response came from is unknown.
            demote(state, response.url, response.resourceType)
            settle(false)
            return
          }
          const verdict: LocalNetworkVerdict = gated
            ? evaluator(response)(connected)
            : { kind: 'allow' }
          apply(response, verdict, 'connected address', (cancel) => {
            if (!cancel && recorded !== undefined) {
              recordDocument(recorded.contents, recorded.origin, response.url, connected)
            }
            settle(cancel)
          })
        }
        if (route.direct === 'never') {
          judge(true, afterRoute)
          return
        }
        if (route.proxyHosts.length === 0 || deps.resolver === undefined) {
          judge(false, afterRoute)
          return
        }
        // Direct is possible but so is a proxy: the proxies' addresses tell them apart.
        hold(afterRoute, deps.resolver.proxyAddresses(route), (addresses, settle) => {
          judge(addresses.has(normalizeAddress(ip)), settle)
        })
      })
    },

    dispose() {
      disposed = true
      for (const done of waiting) done(true)
      waiting.clear()
      for (const state of [...documents.values()]) state.stop()
      deps.resolver?.clear()
    },
  }
}
