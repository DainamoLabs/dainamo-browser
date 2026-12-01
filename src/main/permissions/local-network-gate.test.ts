import { describe, expect, it, vi } from 'vitest'
import type { PermissionDecision, SitePermission } from '@shared/permissions'
import { testLogger } from '../storage/testing'
import type { PermissionAnswer } from '../tabs/tab'
import type { AddressSpace } from '@shared/security/local-network'
import {
  createLocalNetworkGate,
  MAX_DOCUMENT_ORIGINS,
  type GateContents,
  type GateRequest,
  type GateResponse,
  type FrameCommitListener,
} from './local-network-gate'
import type { HostLookup, ProxyRoute, TargetResolver } from './local-network-resolver'

const SITE = 'https://site.example'

/** A tab's webContents whose committed URL and listeners the test controls. */
function fakeContents(id: number, url = `${SITE}/page`) {
  const navigate = new Set<() => void>()
  const destroyed = new Set<() => void>()
  const commits = new Set<FrameCommitListener>()
  type Event = 'did-navigate' | 'destroyed' | 'did-frame-navigate'
  type Listener = () => void
  const plain = (event: Event) => (event === 'did-navigate' ? navigate : destroyed)
  let current = url
  let isDestroyed = false
  // One implementation for GateContents' overloads.
  const contents = {
    id,
    getURL: () => current,
    isDestroyed: () => isDestroyed,
    on: (event: Event, listener: Listener | FrameCommitListener) =>
      event === 'did-frame-navigate'
        ? commits.add(listener)
        : plain(event).add(listener as Listener),
    off: (event: Event, listener: Listener | FrameCommitListener) =>
      event === 'did-frame-navigate'
        ? commits.delete(listener)
        : plain(event).delete(listener as Listener),
  } as unknown as GateContents
  return {
    contents,
    /** A document commits in some frame of the tab (`did-frame-navigate`). */
    commit(to: string, httpResponseCode = 200) {
      for (const listener of [...commits]) listener({}, to, httpResponseCode)
    },
    /** The top-level page commits `to`. */
    navigate(to: string) {
      current = to
      for (const listener of [...commits]) listener({}, to, 200)
      for (const listener of [...navigate]) listener()
    },
    destroy() {
      isDestroyed = true
      for (const listener of [...destroyed]) listener()
    },
    /** Listeners the gate keeps on this webContents, of every kind. */
    listeners: () => navigate.size + destroyed.size + commits.size,
  }
}

/** A tab whose prompts the test answers. */
function fakeTab() {
  const prompts: { origin: string; permissions: readonly SitePermission[] }[] = []
  const answers: ((answer: PermissionAnswer) => void)[] = []
  return {
    prompts,
    answer(answer: PermissionAnswer) {
      answers.shift()?.(answer)
    },
    tab: {
      requestPermission(origin: string, permissions: readonly SitePermission[]) {
        prompts.push({ origin, permissions })
        return new Promise<PermissionAnswer>((resolve) => answers.push(resolve))
      },
    },
  }
}

function setup() {
  const stored = new Map<string, PermissionDecision>()
  const remember = vi.fn((origin: string, _p: readonly SitePermission[], d: PermissionDecision) => {
    stored.set(origin, d)
    return Promise.resolve()
  })
  const page = fakeContents(1)
  const prompting = fakeTab()
  const gate = createLocalNetworkGate({
    decisions: {
      decision: (origin, permission) =>
        permission === 'local-network' ? stored.get(origin) : undefined,
      remember,
    },
    tabOf: (id) => (id === 1 ? prompting.tab : undefined),
    log: testLogger(),
  })
  /** Electron leaves out `initiatorOrigin` and `webContents` when there is none. */
  const check = (overrides: { [K in keyof GateRequest]?: GateRequest[K] | undefined } = {}) => {
    const done = vi.fn<(cancel: boolean) => void>()
    const request = {
      url: 'http://192.168.1.1/admin',
      method: 'GET',
      resourceType: 'xhr',
      initiatorOrigin: SITE,
      webContents: page.contents,
      ...overrides,
    } as GateRequest
    gate.check(request, done)
    return done
  }
  return { gate, check, page, prompting, stored, remember }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('createLocalNetworkGate', () => {
  it('holds the request that asked until the user allows it, and remembers the answer', async () => {
    const { check, prompting, remember } = setup()
    const first = check()
    expect(first).not.toHaveBeenCalled()
    expect(prompting.prompts).toEqual([{ origin: SITE, permissions: ['local-network'] }])
    prompting.answer('allow')
    await flush()
    expect(first).toHaveBeenCalledWith(false)
    expect(remember).toHaveBeenCalledWith(SITE, ['local-network'], 'allow')
    // Allowed from now on, without asking.
    const later = check({ url: 'http://10.0.0.5/' })
    expect(later).toHaveBeenCalledWith(false)
    expect(prompting.prompts).toHaveLength(1)
  })

  it('cancels requests while the prompt shows, and the waiting one on Block', async () => {
    const { check, prompting, remember } = setup()
    const first = check()
    const during = check({ url: 'http://127.0.0.1:8080/' })
    expect(during).toHaveBeenCalledWith(true)
    prompting.answer('block')
    await flush()
    expect(first).toHaveBeenCalledWith(true)
    expect(remember).toHaveBeenCalledWith(SITE, ['local-network'], 'block')
    expect(check()).toHaveBeenCalledWith(true)
    expect(prompting.prompts).toHaveLength(1)
  })

  it('asks once per page load: a dismissed prompt is not shown again until the page navigates', async () => {
    const { check, prompting, page, remember } = setup()
    const first = check()
    prompting.answer('dismissed')
    await flush()
    expect(first).toHaveBeenCalledWith(true)
    expect(remember).not.toHaveBeenCalled()
    expect(check()).toHaveBeenCalledWith(true)
    expect(prompting.prompts).toHaveLength(1)
    page.navigate(`${SITE}/next`)
    check()
    expect(prompting.prompts).toHaveLength(2)
  })

  it('never prompts outside tabs', () => {
    const { check, prompting } = setup()
    const other = fakeContents(2)
    expect(check({ webContents: other.contents })).toHaveBeenCalledWith(true)
    expect(check({ webContents: undefined })).toHaveBeenCalledWith(true)
    expect(prompting.prompts).toHaveLength(0)
  })

  it('lets allowed requests through at once', () => {
    const { check, prompting } = setup()
    expect(check({ url: 'https://cdn.example/x.js' })).toHaveBeenCalledWith(false)
    expect(check({ resourceType: 'mainFrame', initiatorOrigin: undefined })).toHaveBeenCalledWith(
      false,
    )
    expect(prompting.prompts).toHaveLength(0)
  })

  it('cancels waiting requests and stops watching tabs when disposed', async () => {
    const { gate, check, page, prompting } = setup()
    const waiting = check()
    expect(page.listeners()).toBe(3)
    gate.dispose()
    expect(waiting).toHaveBeenCalledWith(true)
    expect(page.listeners()).toBe(0)
    // A late answer does not call back twice.
    prompting.answer('allow')
    await flush()
    expect(waiting).toHaveBeenCalledTimes(1)
  })

  it('forgets a tab, and removes its listeners, when its webContents is destroyed', () => {
    const { check, page } = setup()
    check()
    expect(page.listeners()).toBe(3)
    page.destroy()
    expect(page.listeners()).toBe(0)
  })

  it('asks again later when another prompt was showing (busy), without remembering', async () => {
    const { check, prompting, remember } = setup()
    const first = check()
    // A geolocation prompt is showing: the tab never shows this one.
    prompting.answer('busy')
    await flush()
    expect(first).toHaveBeenCalledWith(true)
    expect(remember).not.toHaveBeenCalled()
    // Once that prompt is gone, the same page load may ask.
    const second = check()
    expect(prompting.prompts).toHaveLength(2)
    prompting.answer('allow')
    await flush()
    expect(second).toHaveBeenCalledWith(false)
  })
})

/** A resolver whose routes the test sets and whose lookups it answers one by one. */
function fakeResolver() {
  const routes = new Map<string, ProxyRoute>()
  const proxyAddresses = new Set<string>()
  const pending = new Map<string, ((lookup: HostLookup) => void)[]>()
  const resolver = {
    cachedRoute: vi.fn((): ProxyRoute | undefined => undefined),
    route: vi.fn((url: string) =>
      Promise.resolve<ProxyRoute>(
        routes.get(new URL(url).hostname) ?? { direct: 'first', proxyHosts: [] },
      ),
    ),
    lookUp: vi.fn(
      (host: string) =>
        new Promise<HostLookup>((resolve) => {
          pending.set(host, [...(pending.get(host) ?? []), resolve])
        }),
    ),
    proxyAddresses: vi.fn(() => Promise.resolve(proxyAddresses)),
    clear: vi.fn(),
  } satisfies TargetResolver
  return {
    resolver,
    routes,
    proxyAddresses,
    /** Answers the oldest pending lookup of `host`. */
    answer(host: string, answer: AddressSpace | HostLookup) {
      const queue = pending.get(host) ?? []
      const next = queue.shift()
      if (next === undefined) throw new Error(`no lookup of ${host} is pending`)
      next(typeof answer === 'string' ? { kind: 'resolved', space: answer } : answer)
    },
  }
}

function setupWithAddresses() {
  const stored = new Map<string, PermissionDecision>()
  const page = fakeContents(1)
  const prompting = fakeTab()
  const dns = fakeResolver()
  const gate = createLocalNetworkGate({
    decisions: {
      decision: (origin, permission) =>
        permission === 'local-network' ? stored.get(origin) : undefined,
      remember: (origin, _permissions, decision) => {
        stored.set(origin, decision)
        return Promise.resolve()
      },
    },
    tabOf: (id) => (id === 1 ? prompting.tab : undefined),
    resolver: dns.resolver,
    log: testLogger(),
  })
  const base = {
    url: 'http://printer.example/status',
    method: 'GET',
    resourceType: 'xhr',
    initiatorOrigin: SITE,
    webContents: page.contents,
  }
  type Overrides = { [K in keyof GateResponse]?: GateResponse[K] | undefined }
  const check = (overrides: Overrides = {}) => {
    const done = vi.fn<(cancel: boolean) => void>()
    gate.check({ ...base, ...overrides } as GateRequest, done)
    return done
  }
  const respond = (overrides: Overrides = {}) => {
    const done = vi.fn<(cancel: boolean) => void>()
    gate.checkResponse({ ...base, ...overrides } as GateResponse, done)
    return done
  }
  return { gate, check, respond, page, prompting, stored, dns }
}

describe('createLocalNetworkGate: resolved addresses (D-078)', () => {
  it('holds a public name until it is looked up, and gates a local answer like a literal', async () => {
    const { check, prompting, dns } = setupWithAddresses()
    const first = check()
    await flush()
    expect(first).not.toHaveBeenCalled()
    expect(prompting.prompts).toHaveLength(0)
    dns.answer('printer.example', 'local')
    await flush()
    expect(prompting.prompts).toEqual([{ origin: SITE, permissions: ['local-network'] }])
    expect(first).not.toHaveBeenCalled()
    prompting.answer('allow')
    await flush()
    expect(first).toHaveBeenCalledWith(false)
    // Allowed now: no further lookups or prompts.
    dns.resolver.lookUp.mockClear()
    expect(check({ url: 'http://other.example/' })).toHaveBeenCalledWith(false)
    expect(dns.resolver.lookUp).not.toHaveBeenCalled()
  })

  it('looks the name up for every gated request: the DNS answer may change any time', async () => {
    const { check, dns, prompting } = setupWithAddresses()
    const first = check({ url: 'https://cdn.example/app.js' })
    await flush()
    dns.answer('cdn.example', 'public')
    await flush()
    expect(first).toHaveBeenCalledWith(false)
    const second = check({ url: 'https://cdn.example/app.css' })
    await flush()
    expect(second).not.toHaveBeenCalled()
    dns.answer('cdn.example', 'public')
    await flush()
    expect(second).toHaveBeenCalledWith(false)
    expect(dns.resolver.lookUp).toHaveBeenCalledTimes(2)
    expect(prompting.prompts).toHaveLength(0)
  })

  it('catches a WebSocket whose name rebinds between two connections', async () => {
    const { check, dns, prompting } = setupWithAddresses()
    const url = 'ws://evil.example:4455/socket'
    const first = check({ url, resourceType: 'webSocket' })
    await flush()
    dns.answer('evil.example', 'public')
    await flush()
    expect(first).toHaveBeenCalledWith(false)
    // The name now points at this machine: the second socket is gated before it connects.
    const second = check({ url, resourceType: 'webSocket' })
    await flush()
    dns.answer('evil.example', 'loopback')
    await flush()
    expect(second).not.toHaveBeenCalled()
    expect(prompting.prompts).toHaveLength(1)
    prompting.answer('block')
    await flush()
    expect(second).toHaveBeenCalledWith(true)
  })

  it('counts a lookup that times out as local, and a failed one as local for WebSockets only', async () => {
    const { check, dns, prompting, stored } = setupWithAddresses()
    stored.set(SITE, 'block')
    const slow = check({ url: 'https://slow.example/' })
    await flush()
    dns.answer('slow.example', { kind: 'timeout' })
    await flush()
    expect(slow).toHaveBeenCalledWith(true)
    const socket = check({ url: 'wss://gone.example/', resourceType: 'webSocket' })
    await flush()
    dns.answer('gone.example', { kind: 'failed' })
    await flush()
    expect(socket).toHaveBeenCalledWith(true)
    // http(s): the load fails the same way, or the connected address shows where it went.
    const fetch = check({ url: 'https://gone.example/' })
    await flush()
    dns.answer('gone.example', { kind: 'failed' })
    await flush()
    expect(fetch).toHaveBeenCalledWith(false)
    expect(prompting.prompts).toHaveLength(0)
  })

  it('looks nothing up when the answer cannot matter', () => {
    const { check, dns, stored } = setupWithAddresses()
    // Browser-initiated loads, top-level GETs to other sites, literals and local names.
    expect(check({ initiatorOrigin: undefined })).toHaveBeenCalledWith(false)
    expect(
      check({ resourceType: 'mainFrame', url: 'https://other.example/' }),
    ).toHaveBeenCalledWith(false)
    expect(check({ url: 'https://8.8.8.8/' })).toHaveBeenCalledWith(false)
    // A local page.
    expect(
      check({ initiatorOrigin: 'http://192.168.1.10', url: 'https://cdn.example/' }),
    ).toHaveBeenCalledWith(false)
    // A site the user allowed.
    stored.set(SITE, 'allow')
    expect(check({ url: 'https://cdn.example/' })).toHaveBeenCalledWith(false)
    expect(dns.resolver.route).not.toHaveBeenCalled()
    expect(dns.resolver.lookUp).not.toHaveBeenCalled()
  })

  it('never looks up a name that goes through a proxy first (no DNS leak)', async () => {
    const { check, dns } = setupWithAddresses()
    dns.routes.set('printer.example', { direct: 'fallback', proxyHosts: ['proxy.corp'] })
    dns.routes.set('other.example', { direct: 'never', proxyHosts: ['proxy.corp'] })
    const fallback = check()
    const never = check({ url: 'https://other.example/' })
    await flush()
    expect(fallback).toHaveBeenCalledWith(false)
    expect(never).toHaveBeenCalledWith(false)
    expect(dns.resolver.lookUp).not.toHaveBeenCalled()
  })

  it('cancels requests waiting for a lookup when disposed', async () => {
    const { gate, check, dns } = setupWithAddresses()
    const waiting = check()
    await flush()
    gate.dispose()
    expect(waiting).toHaveBeenCalledWith(true)
    dns.answer('printer.example', 'local')
    await flush()
    expect(waiting).toHaveBeenCalledTimes(1)
    expect(dns.resolver.clear).toHaveBeenCalled()
  })
})

describe('createLocalNetworkGate: connected addresses (D-078)', () => {
  it('gates a response that came from a local address although its name looked public', async () => {
    const { respond, dns, prompting } = setupWithAddresses()
    const url = 'https://rebound.example/secret'
    const response = respond({ url, ip: '127.0.0.1' })
    await flush()
    expect(response).not.toHaveBeenCalled()
    expect(prompting.prompts).toEqual([{ origin: SITE, permissions: ['local-network'] }])
    prompting.answer('block')
    await flush()
    expect(response).toHaveBeenCalledWith(true)
    // Remembered: the next one is refused at once. Only the route was asked, never the name.
    const again = respond({ url, ip: '127.0.0.1' })
    await flush()
    expect(again).toHaveBeenCalledWith(true)
    expect(dns.resolver.lookUp).not.toHaveBeenCalled()
  })

  it('lets the response through after Allow', async () => {
    const { respond, prompting } = setupWithAddresses()
    const response = respond({ url: 'https://rebound.example/', ip: '::1' })
    await flush()
    prompting.answer('allow')
    await flush()
    expect(response).toHaveBeenCalledWith(false)
  })

  it('passes public addresses, literals and responses without an address at once', () => {
    const { respond, dns } = setupWithAddresses()
    expect(respond({ url: 'https://cdn.example/', ip: '93.184.215.14' })).toHaveBeenCalledWith(
      false,
    )
    expect(respond({ url: 'https://cdn.example/', ip: '' })).toHaveBeenCalledWith(false)
    expect(respond({ url: 'https://cdn.example/', ip: undefined })).toHaveBeenCalledWith(false)
    // Literals were judged exactly before they were sent.
    expect(respond({ url: 'http://127.0.0.1:8080/', ip: '127.0.0.1' })).toHaveBeenCalledWith(false)
    expect(respond({ url: 'dainamo://settings/', ip: '127.0.0.1' })).toHaveBeenCalledWith(false)
    expect(dns.resolver.route).not.toHaveBeenCalled()
  })

  it('tells proxied responses from direct ones by the proxies’ addresses', async () => {
    const { respond, dns, prompting } = setupWithAddresses()
    // Always proxied: `ip` is the proxy's.
    dns.routes.set('always.example', { direct: 'never', proxyHosts: ['proxy.corp'] })
    const always = respond({ url: 'https://always.example/', ip: '10.0.0.3' })
    // A proxy with a direct fallback: came through the proxy (its address).
    dns.routes.set('either.example', { direct: 'fallback', proxyHosts: ['proxy.corp'] })
    dns.proxyAddresses.add('10.0.0.3')
    const viaProxy = respond({ url: 'https://either.example/', ip: '10.0.0.3' })
    await flush()
    expect(always).toHaveBeenCalledWith(false)
    expect(viaProxy).toHaveBeenCalledWith(false)
    expect(prompting.prompts).toHaveLength(0)
    // ... or went direct, to a local address: gated.
    const direct = respond({ url: 'https://either.example/', ip: '127.0.0.1' })
    await flush()
    expect(direct).not.toHaveBeenCalled()
    expect(prompting.prompts).toHaveLength(1)
  })
})

describe('createLocalNetworkGate: where documents came from (D-079)', () => {
  const INTRANET = 'https://wiki.corp.example'

  /** A document of the intranet origin arrives from a LAN address and commits in a frame. */
  const loadIntranet = async (setup: ReturnType<typeof setupWithAddresses>, path = '/') => {
    const document = setup.respond({
      url: `${INTRANET}${path}`,
      resourceType: 'subFrame',
      initiatorOrigin: undefined,
      ip: '10.1.2.3',
    })
    await flush()
    expect(document).toHaveBeenCalledWith(false)
    setup.page.commit(`${INTRANET}${path}#top`)
  }

  /**
   * A request from the intranet origin (a frame: the tab's page is another site) to a local
   * literal: let through when the origin counts as local, refused when public.
   */
  const intranetReachesLan = (setup: ReturnType<typeof setupWithAddresses>) =>
    setup.check({ url: 'http://192.168.1.1/', initiatorOrigin: INTRANET })

  it('treats an intranet site under a public name as a local page', async () => {
    const setup = setupWithAddresses()
    await loadIntranet(setup)
    expect(setup.check({ url: `${INTRANET}/api`, initiatorOrigin: INTRANET })).toHaveBeenCalledWith(
      false,
    )
    expect(intranetReachesLan(setup)).toHaveBeenCalledWith(false)
    const own = setup.respond({ url: `${INTRANET}/api`, initiatorOrigin: INTRANET, ip: '10.1.2.3' })
    await flush()
    expect(own).toHaveBeenCalledWith(false)
    // Its next documents, verified by their own responses, keep it local.
    await loadIntranet(setup, '/next')
    expect(intranetReachesLan(setup)).toHaveBeenCalledWith(false)
    expect(setup.prompting.prompts).toHaveLength(0)
  })

  it('makes the origin public when one of its responses comes from a public address', async () => {
    const setup = setupWithAddresses()
    await loadIntranet(setup)
    // The name rebinds back to the attacker: a script from a public address.
    setup.respond({
      url: `${INTRANET}/app.js`,
      resourceType: 'script',
      initiatorOrigin: INTRANET,
      ip: '203.0.113.9',
    })
    expect(intranetReachesLan(setup)).toHaveBeenCalledWith(true)
    // Sticky: a later local document does not bring it back.
    const again = setup.respond({
      url: `${INTRANET}/`,
      resourceType: 'mainFrame',
      initiatorOrigin: undefined,
      ip: '10.1.2.3',
    })
    await flush()
    expect(again).toHaveBeenCalledWith(false)
    expect(intranetReachesLan(setup)).toHaveBeenCalledWith(true)
  })

  it('makes the origin public when one of its responses has no address (a service worker)', async () => {
    const setup = setupWithAddresses()
    await loadIntranet(setup)
    // A WebSocket handshake has none either, and delivers no code: it does not count.
    setup.respond({ url: 'wss://wiki.corp.example/live', resourceType: 'webSocket', ip: '' })
    expect(intranetReachesLan(setup)).toHaveBeenCalledWith(false)
    setup.respond({ url: `${INTRANET}/app.js`, resourceType: 'script', ip: undefined })
    expect(intranetReachesLan(setup)).toHaveBeenCalledWith(true)
  })

  it('makes the origin public when one of its responses came through a proxy', async () => {
    const setup = setupWithAddresses()
    await loadIntranet(setup)
    setup.dns.routes.set('wiki.corp.example', { direct: 'never', proxyHosts: ['10.0.0.3'] })
    setup.respond({ url: `${INTRANET}/app.js`, resourceType: 'script', ip: '10.0.0.3' })
    await flush()
    expect(intranetReachesLan(setup)).toHaveBeenCalledWith(true)
  })

  it('makes the origin public when a document of it commits that no local response verified', async () => {
    const setup = setupWithAddresses()
    await loadIntranet(setup)
    // A service worker answers a navigation to the same origin: no response reaches the gate.
    setup.page.commit(`${INTRANET}/app/`)
    expect(intranetReachesLan(setup)).toHaveBeenCalledWith(true)
  })

  it('lets the site’s service worker (no tab) reach its own origin by the session’s records', async () => {
    const setup = setupWithAddresses()
    // The worker's own requests come without a webContents.
    const workerFetch = () =>
      setup.check({ url: `${INTRANET}/sw.js`, initiatorOrigin: INTRANET, webContents: undefined })
    // Before any document of the origin was seen: by name, so a public worker is refused.
    const before = workerFetch()
    await flush()
    setup.dns.answer('wiki.corp.example', 'local')
    await flush()
    expect(before).toHaveBeenCalledWith(true)
    await loadIntranet(setup)
    expect(workerFetch()).toHaveBeenCalledWith(false)
    // A document of the origin that no local response verified (a worker served it) commits:
    // the origin is public for its workers too.
    setup.page.commit(`${INTRANET}/served/`)
    const after = workerFetch()
    await flush()
    setup.dns.answer('wiki.corp.example', 'local')
    await flush()
    expect(after).toHaveBeenCalledWith(true)
  })

  it('keeps a worker public when a document of its origin ever came from a public address', async () => {
    const setup = setupWithAddresses()
    // Registered while the name pointed at the attacker; later rebound to a LAN address.
    setup.respond({ url: `${INTRANET}/`, resourceType: 'subFrame', ip: '203.0.113.9' })
    const other = fakeContents(2)
    const local = setup.respond({
      url: `${INTRANET}/`,
      resourceType: 'mainFrame',
      initiatorOrigin: undefined,
      webContents: other.contents,
      ip: '10.1.2.3',
    })
    await flush()
    expect(local).toHaveBeenCalledWith(false)
    const worker = setup.check({
      url: 'http://192.168.1.1/',
      initiatorOrigin: INTRANET,
      webContents: undefined,
    })
    expect(worker).toHaveBeenCalledWith(true)
  })

  it('ignores error pages and other non-HTTP commits, and consumes each verification once', async () => {
    const setup = setupWithAddresses()
    await loadIntranet(setup, '/a')
    setup.page.commit(`${INTRANET}/broken`, -1)
    expect(intranetReachesLan(setup)).toHaveBeenCalledWith(false)
    // The verification of /a was used by its commit: committing /a again unverified counts.
    setup.page.commit(`${INTRANET}/a`)
    expect(intranetReachesLan(setup)).toHaveBeenCalledWith(true)
  })

  it('keeps an origin public once a document of it came from a public address (sticky)', async () => {
    const { check, respond, prompting } = setupWithAddresses()
    const evil = 'https://evil.example'
    // The attacker's frame, served from a public address.
    respond({ url: `${evil}/`, resourceType: 'subFrame', ip: '203.0.113.9' })
    // Later a document of the same origin comes from loopback (allowed: a top-level GET from
    // another site, which never committed, say a download). The frame must stay gated.
    const later = respond({
      url: `${evil}/x`,
      resourceType: 'mainFrame',
      initiatorOrigin: 'https://other.example',
      ip: '127.0.0.1',
    })
    await flush()
    expect(later).toHaveBeenCalledWith(false)
    expect(check({ url: 'http://127.0.0.1:9000/', initiatorOrigin: evil })).toHaveBeenCalledWith(
      true,
    )
    expect(prompting.prompts).toHaveLength(0)
  })

  it('never lets a full table drop a public origin, nor take a new local one', async () => {
    const { respond, check } = setupWithAddresses()
    for (let i = 0; i < MAX_DOCUMENT_ORIGINS; i += 1) {
      respond({ url: `https://site${i}.example/`, resourceType: 'subFrame', ip: '203.0.113.1' })
    }
    // A local document of a new origin (opened by the user) is not remembered when full.
    const late = respond({
      url: 'https://late.example/',
      resourceType: 'mainFrame',
      initiatorOrigin: undefined,
      ip: '10.0.0.1',
    })
    await flush()
    expect(late).toHaveBeenCalledWith(false)
    for (const origin of ['https://late.example', 'https://site0.example']) {
      expect(check({ url: 'http://10.0.0.2/', initiatorOrigin: origin })).toHaveBeenCalledWith(true)
    }
  })
})
