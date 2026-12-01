import { addressSpaceOfIp, type AddressSpace } from '@shared/security/local-network'
import { originOf } from '@shared/url-origin'
import type { Logger } from '../logging'

/**
 * Network facts for the local network gate (D-078): how a request is routed (directly or
 * through a proxy, `session.resolveProxy`) and where a host name resolves
 * (`session.resolveHost`, the session's own host resolver and Chromium's host cache).
 *
 * Host names are **never cached here**: every lookup goes to `resolveHost`, so an answer is
 * reused only as long as Chromium's host cache keeps it (the DNS TTL; a TTL-0 rebinding name
 * is looked up again each time). Only proxy routes are cached, briefly, and dropped when the
 * network may have changed (`clear()`).
 */

/** How a URL's requests are routed, from `session.resolveProxy`. */
export interface ProxyRoute {
  /**
   * `first`: a direct connection is the first choice (or the route is unknown, which counts
   * as direct: addresses are checked). `fallback`: direct only after the proxies fail.
   * `never`: always through a proxy.
   */
  readonly direct: 'first' | 'fallback' | 'never'
  /** The proxy servers' hosts (names or address literals, without brackets), in order. */
  readonly proxyHosts: readonly string[]
}

/** A host name lookup's outcome. */
export type HostLookup =
  | { readonly kind: 'resolved'; readonly space: AddressSpace }
  /** The name did not resolve (NXDOMAIN and the like). */
  | { readonly kind: 'failed' }
  /** No answer within the time limit. */
  | { readonly kind: 'timeout' }

/** The parts of Electron's `Session` the resolver uses. */
export interface ResolverSession {
  resolveProxy(url: string): Promise<string>
  resolveHost(
    host: string,
  ): Promise<{ readonly endpoints: readonly { readonly address: string }[] }>
}

export interface TargetResolverDeps {
  readonly session: ResolverSession
  readonly log: Logger
  readonly now?: () => number
  /** How long a proxy route is reused. Short: proxy settings and networks change. */
  readonly routeTtlMs?: number
  /** Most origins whose route is remembered (least recently used are dropped). */
  readonly maxRoutes?: number
  /** A lookup taking longer than this gives up (`timeout`, or a direct route). */
  readonly timeoutMs?: number
  /**
   * Test only (`testRebindingHosts`): host names whose lookup reports a public address, as a
   * rebinding DNS server's first answer would.
   */
  readonly rebindingHostsForTests?: ReadonlySet<string>
}

export interface TargetResolver {
  /** A remembered route for the URL's origin, if still fresh. */
  cachedRoute(url: string): ProxyRoute | undefined
  /** The route for the URL's origin (one lookup per origin at a time). */
  route(url: string): Promise<ProxyRoute>
  /** Looks a host name up now, through the session's resolver. */
  lookUp(host: string): Promise<HostLookup>
  /** The proxies' addresses (literals as they are, names resolved), normalised. */
  proxyAddresses(route: ProxyRoute): Promise<ReadonlySet<string>>
  /** Forgets remembered routes (the network or its proxy settings may have changed). */
  clear(): void
}

export const ROUTE_TTL_MS = 10_000
export const MAX_ROUTES = 512
export const RESOLUTION_TIMEOUT_MS = 10_000

/** A documentation address (TEST-NET-3), public to `addressSpaceOfIp`. */
const TEST_PUBLIC_ADDRESS = '203.0.113.7'

const DIRECT_ROUTE: ProxyRoute = { direct: 'first', proxyHosts: [] }

const SPACE_RANK: Readonly<Record<AddressSpace, number>> = { public: 0, local: 1, loopback: 2 }

/** The most local of a host's addresses: one local answer is enough to reach the network. */
export function mostLocalSpace(addresses: readonly string[]): AddressSpace {
  let worst: AddressSpace = 'public'
  for (const address of addresses) {
    const space = addressSpaceOfIp(address)
    if (SPACE_RANK[space] > SPACE_RANK[worst]) worst = space
  }
  return worst
}

/** An IP address as compared between `resolveHost` answers and `webRequest`'s `ip`. */
export function normalizeAddress(address: string): string {
  let text = address.trim().toLowerCase()
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1)
  const zone = text.indexOf('%')
  return zone === -1 ? text : text.slice(0, zone)
}

/**
 * Reads `session.resolveProxy`'s answer (PAC syntax: `DIRECT`, `PROXY host:port`,
 * `HTTPS …`, `SOCKS5 …`, separated by `;`).
 */
export function parseProxyRules(rules: string): ProxyRoute {
  const proxyHosts: string[] = []
  let directAt = -1
  const entries = rules
    .split(';')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
  entries.forEach((entry, index) => {
    const [kind = '', server = ''] = entry.split(/\s+/)
    if (kind.toUpperCase() === 'DIRECT') {
      if (directAt === -1) directAt = index
      return
    }
    const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(server)
    const host = bracketed?.[1] ?? server.replace(/:\d+$/, '')
    if (host !== '') proxyHosts.push(host.toLowerCase())
  })
  if (entries.length === 0 || directAt === 0) return { direct: 'first', proxyHosts }
  return { direct: directAt === -1 ? 'never' : 'fallback', proxyHosts }
}

/** Proxy lookups use http(s) URLs; WebSockets are proxied like their http(s) counterparts. */
const proxyLookupUrl = (origin: string): string => `${origin.replace(/^ws(s?):/, 'http$1:')}/`

interface Entry {
  readonly route: ProxyRoute
  readonly expires: number
}

export function createTargetResolver(deps: TargetResolverDeps): TargetResolver {
  const now = deps.now ?? Date.now
  const ttl = deps.routeTtlMs ?? ROUTE_TTL_MS
  const maxRoutes = deps.maxRoutes ?? MAX_ROUTES
  const timeoutMs = deps.timeoutMs ?? RESOLUTION_TIMEOUT_MS
  const routes = new Map<string, Entry>()
  const inFlight = new Map<string, Promise<ProxyRoute>>()
  let generation = 0

  const fresh = (origin: string): ProxyRoute | undefined => {
    const entry = routes.get(origin)
    if (entry === undefined) return undefined
    if (entry.expires <= now()) {
      routes.delete(origin)
      return undefined
    }
    // Most recently used last, so the bound drops the least recently used.
    routes.delete(origin)
    routes.set(origin, entry)
    return entry.route
  }

  const remember = (origin: string, route: ProxyRoute) => {
    routes.delete(origin)
    routes.set(origin, { route, expires: now() + ttl })
    while (routes.size > maxRoutes) {
      const oldest = routes.keys().next()
      if (oldest.done === true) break
      routes.delete(oldest.value)
    }
  }

  /** `promise`, or `undefined` once `timeoutMs` passed. */
  const withTimeout = <T>(promise: Promise<T>): Promise<T | undefined> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        resolve(undefined)
      }, timeoutMs)
    })
    return Promise.race([promise, timeout]).finally(() => {
      clearTimeout(timer)
    })
  }

  const lookUp = async (host: string): Promise<HostLookup> => {
    if (deps.rebindingHostsForTests?.has(host) === true) {
      return { kind: 'resolved', space: mostLocalSpace([TEST_PUBLIC_ADDRESS]) }
    }
    try {
      const resolved = await withTimeout(deps.session.resolveHost(host))
      if (resolved === undefined) return { kind: 'timeout' }
      const space = mostLocalSpace(resolved.endpoints.map((endpoint) => endpoint.address))
      return { kind: 'resolved', space }
    } catch (error) {
      deps.log.debug('a host name did not resolve for a local network check', {
        error: error instanceof Error ? error.message : String(error),
      })
      return { kind: 'failed' }
    }
  }

  return {
    cachedRoute(url) {
      const origin = originOf(url)
      return origin === null ? DIRECT_ROUTE : fresh(origin)
    },

    route(url) {
      const origin = originOf(url)
      if (origin === null) return Promise.resolve(DIRECT_ROUTE)
      const known = fresh(origin)
      if (known !== undefined) return Promise.resolve(known)
      const running = inFlight.get(origin)
      if (running !== undefined) return running
      const started = generation
      const lookup: Promise<ProxyRoute> = withTimeout(
        deps.session.resolveProxy(proxyLookupUrl(origin)),
      ).then(
        (rules) => {
          if (inFlight.get(origin) === lookup) inFlight.delete(origin)
          // Unknown (slow) route: counts as direct, so addresses are checked; not remembered.
          if (rules === undefined) return DIRECT_ROUTE
          const route = parseProxyRules(rules)
          // Answers that arrive after `clear()` are used once, not remembered.
          if (started === generation) remember(origin, route)
          return route
        },
        (error: unknown) => {
          if (inFlight.get(origin) === lookup) inFlight.delete(origin)
          deps.log.warn('could not resolve the proxy for a local network check', { error })
          return DIRECT_ROUTE
        },
      )
      inFlight.set(origin, lookup)
      return lookup
    },

    lookUp(host) {
      return lookUp(host.toLowerCase().replace(/\.+$/, ''))
    },

    async proxyAddresses(route) {
      const addresses = new Set<string>()
      await Promise.all(
        route.proxyHosts.map(async (host) => {
          if (/^[\d.]+$/.test(host) || host.includes(':')) {
            addresses.add(normalizeAddress(host))
            return
          }
          try {
            const resolved = await withTimeout(deps.session.resolveHost(host))
            for (const endpoint of resolved?.endpoints ?? []) {
              addresses.add(normalizeAddress(endpoint.address))
            }
          } catch (error) {
            deps.log.debug('a proxy host did not resolve', {
              error: error instanceof Error ? error.message : String(error),
            })
          }
        }),
      )
      return addresses
    },

    clear() {
      generation += 1
      routes.clear()
      inFlight.clear()
    },
  }
}
