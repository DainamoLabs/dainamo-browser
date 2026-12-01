import { describe, expect, it } from 'vitest'
import type { PermissionDecision } from '@shared/permissions'
import {
  addressSpaceWith,
  checksAddresses,
  evaluateLocalNetworkRequest,
  testPublicOrigins,
  testRebindingHosts,
  type AddressFacts,
  type LocalNetworkRequest,
} from './local-network-policy'

const SITE = 'https://site.example'

const request = (overrides: Partial<LocalNetworkRequest> = {}): LocalNetworkRequest => ({
  url: 'http://192.168.1.1/admin',
  method: 'GET',
  resourceType: 'xhr',
  initiatorOrigin: SITE,
  topUrl: `${SITE}/page`,
  ...overrides,
})

const decide = (
  overrides: Partial<LocalNetworkRequest> = {},
  stored: Readonly<Record<string, PermissionDecision>> = {},
) => evaluateLocalNetworkRequest(request(overrides), (origin) => stored[origin])

describe('evaluateLocalNetworkRequest', () => {
  it('asks the top-level site when a public page reaches the local network', () => {
    for (const resourceType of [
      'xhr',
      'image',
      'script',
      'stylesheet',
      'font',
      'media',
      'subFrame',
      'webSocket',
      'ping',
      'object',
      'other',
    ]) {
      expect(decide({ resourceType }), resourceType).toEqual({ kind: 'prompt', origin: SITE })
    }
    for (const url of [
      'http://127.0.0.1:8080/',
      'http://localhost:3000/api',
      'http://[::1]/',
      'http://0.0.0.0:9000/',
      'http://printer.local/',
      'http://router/',
      'ws://10.0.0.2:8081/socket',
      'https://[fd00::1]/',
    ]) {
      expect(decide({ url }), url).toEqual({ kind: 'prompt', origin: SITE })
    }
  })

  it('follows the remembered answer', () => {
    expect(decide({}, { [SITE]: 'allow' })).toEqual({ kind: 'allow' })
    expect(decide({}, { [SITE]: 'block' })).toEqual({ kind: 'block', reason: 'blocked' })
    // Another site's answer does not count.
    expect(decide({}, { 'https://other.example': 'allow' })).toEqual({
      kind: 'prompt',
      origin: SITE,
    })
  })

  it('lets public targets through without looking at the requester', () => {
    for (const url of ['https://cdn.example/x.js', 'https://8.8.8.8/', 'wss://chat.example/']) {
      expect(decide({ url }, { [SITE]: 'block' }), url).toEqual({ kind: 'allow' })
    }
  })

  it('lets local and internal pages reach the local network', () => {
    expect(
      decide({ initiatorOrigin: 'http://192.168.1.1', topUrl: 'http://192.168.1.1/' }),
    ).toEqual({ kind: 'allow' })
    expect(
      decide({ initiatorOrigin: 'http://localhost:5173', topUrl: 'http://localhost:5173/' }),
    ).toEqual({ kind: 'allow' })
    expect(decide({ initiatorOrigin: 'dainamo://newtab', topUrl: 'dainamo://newtab/' })).toEqual({
      kind: 'allow',
    })
    // A local frame the user allowed into a public page loads its own resources.
    expect(decide({ initiatorOrigin: 'http://192.168.1.1' })).toEqual({ kind: 'allow' })
  })

  it('lets requests the browser starts itself through', () => {
    expect(decide({ initiatorOrigin: undefined, resourceType: 'mainFrame' })).toEqual({
      kind: 'allow',
    })
    expect(decide({ initiatorOrigin: undefined, topUrl: undefined })).toEqual({ kind: 'allow' })
  })

  it('allows top-level GET navigations, but not posts, from public pages', () => {
    expect(decide({ resourceType: 'mainFrame' })).toEqual({ kind: 'allow' })
    expect(decide({ resourceType: 'mainFrame', method: 'HEAD' })).toEqual({ kind: 'allow' })
    expect(decide({ resourceType: 'mainFrame', method: 'POST' })).toEqual({
      kind: 'block',
      reason: 'navigation',
    })
    expect(decide({ resourceType: 'mainFrame', method: 'POST' }, { [SITE]: 'allow' })).toEqual({
      kind: 'allow',
    })
  })

  it('gates redirects into the local network by who started the request', () => {
    // A public page's fetch that a server redirects to the router: the initiator is kept.
    expect(decide({ url: 'http://192.168.1.1/redirected' })).toEqual({
      kind: 'prompt',
      origin: SITE,
    })
  })

  it('refuses cross-origin frames and opaque requesters without a prompt', () => {
    expect(decide({ initiatorOrigin: 'https://ads.example' })).toEqual({
      kind: 'block',
      reason: 'cross-origin-frame',
    })
    expect(decide({ initiatorOrigin: 'https://ads.example' }, { [SITE]: 'allow' })).toEqual({
      kind: 'block',
      reason: 'cross-origin-frame',
    })
    expect(decide({ initiatorOrigin: 'null' })).toEqual({
      kind: 'block',
      reason: 'cross-origin-frame',
    })
    // A public frame inside a local page probing the network.
    expect(
      decide({ initiatorOrigin: 'https://ads.example', topUrl: 'http://192.168.1.1/' }),
    ).toEqual({ kind: 'block', reason: 'cross-origin-frame' })
  })

  it('never lets an opaque requester borrow a local page’s address space', () => {
    // A third-party frame on a local development server can create a sandboxed, srcdoc or
    // data: frame whose requests carry the opaque initiator "null".
    for (const topUrl of [
      'http://localhost:3000/',
      'http://192.168.1.1/',
      'file:///Users/me/page.html',
      'dainamo://newtab/',
    ]) {
      expect(decide({ initiatorOrigin: 'null', topUrl }), topUrl).toEqual({
        kind: 'block',
        reason: 'cross-origin-frame',
      })
      expect(decide({ initiatorOrigin: 'null', topUrl }, { [SITE]: 'allow' }), topUrl).toEqual({
        kind: 'block',
        reason: 'cross-origin-frame',
      })
    }
    // Other extension origins are not the PDF viewer.
    expect(
      decide({
        initiatorOrigin: 'chrome-extension://abcdefghijklmnop',
        topUrl: 'http://localhost/',
      }),
    ).toEqual({ kind: 'block', reason: 'cross-origin-frame' })
  })

  it('treats the PDF viewer as the tab’s top-level page', () => {
    const viewer = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai'
    // The PDF viewer loading a local PDF the user opened.
    expect(decide({ initiatorOrigin: viewer, topUrl: 'http://192.168.1.1/manual.pdf' })).toEqual({
      kind: 'allow',
    })
    expect(decide({ initiatorOrigin: viewer, topUrl: 'file:///Users/me/manual.pdf' })).toEqual({
      kind: 'allow',
    })
    expect(decide({ initiatorOrigin: viewer, topUrl: 'dainamo://newtab/' })).toEqual({
      kind: 'allow',
    })
    // On a public site it is not that site's own frame, so it cannot ask.
    expect(decide({ initiatorOrigin: viewer })).toEqual({
      kind: 'block',
      reason: 'cross-origin-frame',
    })
  })

  it('lets local files reach the local network, as Chromium’s LNA does', () => {
    for (const url of ['http://localhost:3000/api', 'http://192.168.1.1/', 'ws://127.0.0.1:9/']) {
      expect(
        decide({ url, initiatorOrigin: 'file://', topUrl: 'file:///Users/me/index.html' }),
        url,
      ).toEqual({ kind: 'allow' })
    }
    // A public frame inside a local file is still gated.
    expect(
      decide({ initiatorOrigin: 'https://ads.example', topUrl: 'file:///Users/me/index.html' }),
    ).toEqual({ kind: 'block', reason: 'cross-origin-frame' })
  })

  it('never asks for plain-http sites', () => {
    expect(
      decide({ initiatorOrigin: 'http://site.example', topUrl: 'http://site.example/' }),
    ).toEqual({ kind: 'block', reason: 'insecure-origin' })
  })

  it('answers requests without a tab (service workers) from a stored allow only', () => {
    expect(decide({ topUrl: undefined })).toEqual({ kind: 'block', reason: 'no-tab' })
    expect(decide({ topUrl: undefined }, { [SITE]: 'allow' })).toEqual({ kind: 'allow' })
    expect(decide({ topUrl: undefined, initiatorOrigin: 'null' })).toEqual({
      kind: 'block',
      reason: 'no-tab',
    })
  })

  it('classifies fixture origins named as public by the e2e override', () => {
    const fixture = 'http://127.0.0.1:4100'
    const spaceOf = addressSpaceWith(new Set([fixture]))
    const verdict = evaluateLocalNetworkRequest(
      request({
        url: 'http://127.0.0.1:4200/data',
        initiatorOrigin: fixture,
        topUrl: `${fixture}/page`,
      }),
      () => undefined,
      spaceOf,
    )
    expect(verdict).toEqual({ kind: 'prompt', origin: fixture })
    // Only that exact origin: another port on the same host stays loopback.
    expect(spaceOf('http://127.0.0.1:4200/')).toBe('loopback')
    expect(spaceOf(`${fixture}/x`)).toBe('public')
  })
})

describe('testPublicOrigins', () => {
  it('reads exact http(s) origins in unpackaged builds only', () => {
    const env = {
      DAINAMO_E2E_PUBLIC_ORIGINS: 'http://127.0.0.1:4100, https://a.test:8443,dainamo://ui',
    }
    expect([...testPublicOrigins(env, false)]).toEqual([
      'http://127.0.0.1:4100',
      'https://a.test:8443',
    ])
    expect(testPublicOrigins(env, true).size).toBe(0)
    expect(testPublicOrigins({}, false).size).toBe(0)
  })

  it('refuses anything that is not exactly an origin, and long lists', () => {
    const env = {
      DAINAMO_E2E_PUBLIC_ORIGINS: 'http://127.0.0.1:4100/path,http://user@127.0.0.1,not a url',
    }
    expect(testPublicOrigins(env, false).size).toBe(0)
    const many = Array.from({ length: 20 }, (_, i) => `http://127.0.0.1:${4000 + i}`).join(',')
    expect(testPublicOrigins({ DAINAMO_E2E_PUBLIC_ORIGINS: many }, false).size).toBe(8)
    expect(testPublicOrigins({ DAINAMO_E2E_PUBLIC_ORIGINS: 'x'.repeat(3000) }, false).size).toBe(0)
  })
})

describe('evaluateLocalNetworkRequest with addresses (D-078)', () => {
  const PRINTER = 'http://printer.example/status'
  const withFacts = (
    overrides: Partial<LocalNetworkRequest>,
    facts: AddressFacts,
    stored: Readonly<Record<string, PermissionDecision>> = {},
  ) => evaluateLocalNetworkRequest(request(overrides), (origin) => stored[origin], undefined, facts)

  it('gates a public name that resolves or connects to a local address like a local literal', () => {
    expect(withFacts({ url: PRINTER }, {})).toEqual({ kind: 'allow' })
    expect(withFacts({ url: PRINTER }, { target: 'local' })).toEqual({
      kind: 'prompt',
      origin: SITE,
    })
    expect(withFacts({ url: PRINTER }, { target: 'loopback' }, { [SITE]: 'block' })).toEqual({
      kind: 'block',
      reason: 'blocked',
    })
    expect(withFacts({ url: PRINTER }, { target: 'local' }, { [SITE]: 'allow' })).toEqual({
      kind: 'allow',
    })
    // The same requester rules: a third-party frame is refused, plain http cannot ask.
    expect(
      withFacts({ url: PRINTER, initiatorOrigin: 'https://ads.example' }, { target: 'local' }),
    ).toEqual({ kind: 'block', reason: 'cross-origin-frame' })
    expect(
      withFacts(
        { url: PRINTER, initiatorOrigin: 'http://site.example', topUrl: 'http://site.example/' },
        { target: 'local' },
      ),
    ).toEqual({ kind: 'block', reason: 'insecure-origin' })
  })

  it('never makes a local name public because of what it resolved to', () => {
    expect(withFacts({ url: 'http://router.local/' }, { target: 'public' })).toEqual({
      kind: 'prompt',
      origin: SITE,
    })
  })

  it('treats a requester whose documents came from a local address as a local page', () => {
    const intranet = 'https://wiki.corp.example'
    const facts: AddressFacts = {
      target: 'local',
      requesterOf: (origin) => (origin === intranet ? 'local' : undefined),
    }
    expect(
      withFacts({ url: PRINTER, initiatorOrigin: intranet, topUrl: `${intranet}/` }, facts),
    ).toEqual({ kind: 'allow' })
    // Its own frames' requests too, and literal local targets.
    expect(
      withFacts(
        { url: 'http://10.0.0.8/', initiatorOrigin: intranet, topUrl: 'https://portal.example/' },
        facts,
      ),
    ).toEqual({ kind: 'allow' })
    // A recorded public origin is not.
    expect(withFacts({ url: PRINTER }, { target: 'local', requesterOf: () => 'public' })).toEqual({
      kind: 'prompt',
      origin: SITE,
    })
    // An opaque requester never borrows anything.
    expect(withFacts({ url: PRINTER, initiatorOrigin: 'null' }, facts)).toEqual({
      kind: 'block',
      reason: 'cross-origin-frame',
    })
  })

  it('refuses a public page’s top-level navigation to its own origin on a local address', () => {
    const own = { url: `${SITE}/next`, resourceType: 'mainFrame' }
    expect(withFacts(own, {})).toEqual({ kind: 'allow' })
    // DNS rebinding: the site's name now points at the local network.
    expect(withFacts(own, { target: 'loopback' })).toEqual({ kind: 'block', reason: 'navigation' })
    expect(withFacts(own, { target: 'loopback' }, { [SITE]: 'allow' })).toEqual({ kind: 'allow' })
    // A link to another site that is on the local network (an intranet host) still loads.
    expect(
      withFacts(
        { url: 'https://wiki.corp.example/', resourceType: 'mainFrame' },
        { target: 'local' },
      ),
    ).toEqual({ kind: 'allow' })
  })
})

describe('checksAddresses', () => {
  it('is true only for host names that are public by name', () => {
    expect(checksAddresses('https://example.com/')).toBe(true)
    expect(checksAddresses('ws://rebind.test:8080/socket')).toBe(true)
    for (const url of [
      'http://127.0.0.1:4100/',
      'http://8.8.8.8/',
      'http://[2606:4700::1]/',
      'http://localhost:3000/',
      'http://printer.local/',
      'http://router/',
      'not a url',
      'about:blank',
    ]) {
      expect(checksAddresses(url)).toBe(false)
    }
  })
})

describe('testRebindingHosts', () => {
  it('reads host names in unpackaged builds only', () => {
    const env = { DAINAMO_E2E_REBINDING_HOSTS: 'Rebound.test, bad name,localhost,a.test' }
    expect([...testRebindingHosts(env, false)]).toEqual(['rebound.test', 'a.test'])
    expect(testRebindingHosts(env, true).size).toBe(0)
    expect(testRebindingHosts({}, false).size).toBe(0)
    const many = Array.from({ length: 20 }, (_, i) => `h${i}.test`).join(',')
    expect(testRebindingHosts({ DAINAMO_E2E_REBINDING_HOSTS: many }, false).size).toBe(8)
  })
})
