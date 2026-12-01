import { describe, expect, it, vi } from 'vitest'
import { testLogger } from '../storage/testing'
import {
  createTargetResolver,
  mostLocalSpace,
  normalizeAddress,
  parseProxyRules,
  type ResolverSession,
  type TargetResolverDeps,
} from './local-network-resolver'

/** A session whose proxy and DNS answers the test sets (and may change). */
function fakeSession(initial: Readonly<Record<string, readonly string[]>> = {}) {
  const answers = new Map(Object.entries(initial))
  const proxyRules = { value: 'DIRECT' }
  const session = {
    resolveProxy: vi.fn<ResolverSession['resolveProxy']>(() => Promise.resolve(proxyRules.value)),
    resolveHost: vi.fn((host: string) => {
      const addresses = answers.get(host)
      return addresses === undefined
        ? Promise.reject(new Error('net::ERR_NAME_NOT_RESOLVED'))
        : Promise.resolve({ endpoints: addresses.map((address) => ({ address })) })
    }),
  } satisfies ResolverSession
  return { session, proxyRules, answers }
}

function setup(
  answers: Readonly<Record<string, readonly string[]>> = {},
  options: Partial<TargetResolverDeps> = {},
) {
  const clock = { now: 1_000 }
  const fake = fakeSession(answers)
  const resolver = createTargetResolver({
    session: fake.session,
    log: testLogger(),
    now: () => clock.now,
    ...options,
  })
  return { resolver, clock, ...fake }
}

describe('mostLocalSpace', () => {
  it('takes the most local of a host’s addresses', () => {
    expect(mostLocalSpace([])).toBe('public')
    expect(mostLocalSpace(['93.184.215.14', '2606:4700::1'])).toBe('public')
    expect(mostLocalSpace(['93.184.215.14', '192.168.1.1'])).toBe('local')
    expect(mostLocalSpace(['10.0.0.1', '127.0.0.1', '8.8.8.8'])).toBe('loopback')
  })
})

describe('parseProxyRules', () => {
  it('reads where a direct connection comes in the list, and the proxy hosts', () => {
    expect(parseProxyRules('DIRECT')).toEqual({ direct: 'first', proxyHosts: [] })
    expect(parseProxyRules('')).toEqual({ direct: 'first', proxyHosts: [] })
    expect(parseProxyRules('direct; PROXY p.corp:1')).toEqual({
      direct: 'first',
      proxyHosts: ['p.corp'],
    })
    expect(parseProxyRules('PROXY Proxy.corp:8080; DIRECT')).toEqual({
      direct: 'fallback',
      proxyHosts: ['proxy.corp'],
    })
    expect(parseProxyRules('SOCKS5 127.0.0.1:9050')).toEqual({
      direct: 'never',
      proxyHosts: ['127.0.0.1'],
    })
    expect(parseProxyRules('HTTPS [::1]:443;PROXY 10.0.0.3:3128')).toEqual({
      direct: 'never',
      proxyHosts: ['::1', '10.0.0.3'],
    })
  })
})

describe('normalizeAddress', () => {
  it('compares addresses without brackets, case or zone', () => {
    expect(normalizeAddress('[FE80::1%en0]')).toBe('fe80::1')
    expect(normalizeAddress(' 10.0.0.3 ')).toBe('10.0.0.3')
  })
})

describe('createTargetResolver', () => {
  it('looks a name up through the session every time: no answer cache of its own', async () => {
    const { resolver, session, answers } = setup({ 'evil.example': ['203.0.113.9'] })
    expect(await resolver.lookUp('evil.example')).toEqual({ kind: 'resolved', space: 'public' })
    // The DNS answer changes (rebinding with a zero TTL): the next lookup sees it.
    answers.set('evil.example', ['127.0.0.1'])
    expect(await resolver.lookUp('evil.example')).toEqual({ kind: 'resolved', space: 'loopback' })
    expect(await resolver.lookUp('EVIL.example.')).toEqual({ kind: 'resolved', space: 'loopback' })
    expect(session.resolveHost).toHaveBeenCalledTimes(3)
    expect(session.resolveHost).toHaveBeenLastCalledWith('evil.example')
  })

  it('reports names that do not resolve, and lookups that take too long', async () => {
    vi.useFakeTimers()
    try {
      const { resolver, session } = setup({}, { timeoutMs: 100 })
      expect(await resolver.lookUp('missing.example')).toEqual({ kind: 'failed' })
      session.resolveHost.mockReturnValueOnce(new Promise(() => undefined))
      const pending = resolver.lookUp('slow.example')
      await vi.advanceTimersByTimeAsync(100)
      expect(await pending).toEqual({ kind: 'timeout' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('remembers proxy routes per origin briefly, sharing concurrent lookups', async () => {
    const { resolver, session, clock, proxyRules } = setup({}, { routeTtlMs: 10_000 })
    proxyRules.value = 'PROXY proxy.corp:8080; DIRECT'
    expect(resolver.cachedRoute('https://a.example/x')).toBeUndefined()
    const [first, second] = await Promise.all([
      resolver.route('https://a.example/1'),
      resolver.route('https://a.example/2'),
    ])
    expect(first).toEqual({ direct: 'fallback', proxyHosts: ['proxy.corp'] })
    expect(second).toBe(first)
    expect(session.resolveProxy).toHaveBeenCalledTimes(1)
    expect(session.resolveProxy).toHaveBeenCalledWith('https://a.example/')
    clock.now += 9_999
    expect(resolver.cachedRoute('https://a.example/y')).toEqual(first)
    clock.now += 1
    expect(resolver.cachedRoute('https://a.example/y')).toBeUndefined()
    // WebSockets are routed like their http(s) counterparts.
    await resolver.route('wss://chat.example/socket')
    expect(session.resolveProxy).toHaveBeenLastCalledWith('https://chat.example/')
  })

  it('treats an unknown route as direct (addresses are then checked), without remembering it', async () => {
    const { resolver, session } = setup()
    session.resolveProxy.mockRejectedValueOnce(new Error('proxy resolution failed'))
    expect(await resolver.route('https://a.example/')).toEqual({ direct: 'first', proxyHosts: [] })
    expect(resolver.cachedRoute('https://a.example/')).toBeUndefined()
  })

  it('keeps at most maxRoutes origins, dropping the least recently used', async () => {
    const { resolver } = setup({}, { maxRoutes: 2 })
    await resolver.route('https://a.example/')
    await resolver.route('https://b.example/')
    expect(resolver.cachedRoute('https://a.example/')).toBeDefined()
    await resolver.route('https://c.example/')
    expect(resolver.cachedRoute('https://a.example/')).toBeDefined()
    expect(resolver.cachedRoute('https://b.example/')).toBeUndefined()
    expect(resolver.cachedRoute('https://c.example/')).toBeDefined()
  })

  it('forgets routes on clear(), including answers still on their way', async () => {
    const { resolver } = setup()
    await resolver.route('https://a.example/')
    const pending = resolver.route('https://b.example/')
    resolver.clear()
    await pending
    expect(resolver.cachedRoute('https://a.example/')).toBeUndefined()
    expect(resolver.cachedRoute('https://b.example/')).toBeUndefined()
  })

  it('collects the proxies’ addresses: literals as they are, names resolved', async () => {
    const { resolver } = setup({ 'proxy.corp': ['10.0.0.3', 'FD00::3'] })
    const addresses = await resolver.proxyAddresses({
      direct: 'fallback',
      proxyHosts: ['proxy.corp', '127.0.0.1', '::1', 'gone.corp'],
    })
    expect([...addresses].sort()).toEqual(['10.0.0.3', '127.0.0.1', '::1', 'fd00::3'])
  })

  it('reports a public first answer for the e2e rebinding hosts only', async () => {
    const { resolver, session } = setup(
      { 'rebound.test': ['127.0.0.1'], 'other.test': ['127.0.0.1'] },
      { rebindingHostsForTests: new Set(['rebound.test']) },
    )
    expect(await resolver.lookUp('rebound.test')).toEqual({ kind: 'resolved', space: 'public' })
    expect(await resolver.lookUp('other.test')).toEqual({ kind: 'resolved', space: 'loopback' })
    expect(session.resolveHost).toHaveBeenCalledTimes(1)
  })
})
