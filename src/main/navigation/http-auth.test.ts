import type { AuthInfo, AuthenticationResponseDetails, Event, WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { testLogger } from '../storage/testing'
import { authRequestOf, createLoginHandler, type AuthTab } from './http-auth'

const SITE = 'http://127.0.0.1:8080'

const fakeTab = (overrides: Partial<AuthTab> = {}) => {
  const challengeAuth = vi.fn<AuthTab['challengeAuth']>()
  const tab: AuthTab = {
    id: 3,
    topLevelUrl: `${SITE}/`,
    pendingMainFrameUrl: null,
    challengeAuth,
    ...overrides,
  }
  return { tab, challengeAuth }
}

const server = (realm = 'Intranet'): AuthInfo => ({
  isProxy: false,
  scheme: 'basic',
  host: '127.0.0.1',
  port: 8080,
  realm,
})

const challenge = (
  url: string,
  isRequestForNavigation = false,
  firstAuthAttempt = true,
): AuthenticationResponseDetails => ({
  url,
  pid: 0,
  isRequestForNavigation,
  firstAuthAttempt,
})

const run = (
  tab: AuthTab | undefined,
  details: AuthenticationResponseDetails,
  authInfo: AuthInfo,
  contentsId: number | null = 7,
) => {
  const handler = createLoginHandler({
    tabOf: (id) => (id === 7 ? tab : undefined),
    log: testLogger(),
  })
  const event = { preventDefault: vi.fn() }
  const respond = vi.fn()
  const contents =
    contentsId === null
      ? null
      : ({
          id: contentsId,
          session: { isPersistent: () => true },
        } as unknown as WebContents)
  handler(event as unknown as Event, contents, details, authInfo, respond)
  return { event, respond }
}

describe('the login handler', () => {
  it('prompts in the tab for its main-frame navigation', () => {
    const { tab, challengeAuth } = fakeTab({
      topLevelUrl: 'dainamo://newtab/',
      pendingMainFrameUrl: `${SITE}/auth`,
    })
    const { event, respond } = run(tab, challenge(`${SITE}/auth`, true, false), server())
    expect(event.preventDefault).toHaveBeenCalled()
    expect(challengeAuth).toHaveBeenCalledWith({
      url: `${SITE}/auth`,
      mainFrame: true,
      content: { kind: 'server', origin: SITE, realm: 'Intranet', retry: true, insecure: false },
      respond,
    })
    // The tab decides when to answer.
    expect(respond).not.toHaveBeenCalled()
  })

  it('prompts in the tab for a same-origin subresource', () => {
    const { tab, challengeAuth } = fakeTab()
    run(tab, challenge(`${SITE}/data.json`), server())
    const [call] = challengeAuth.mock.calls
    expect(call?.[0]).toMatchObject({ mainFrame: false, content: { retry: false } })
  })

  it('cancels a cross-origin subresource challenge without a prompt', () => {
    const { tab, challengeAuth } = fakeTab()
    const { event, respond } = run(tab, challenge('http://localhost:8080/img.png'), server())
    expect(event.preventDefault).toHaveBeenCalled()
    expect(challengeAuth).not.toHaveBeenCalled()
    expect(respond).toHaveBeenCalledWith()
  })

  it('cancels challenges outside tabs: the browser UI, unknown and missing webContents', () => {
    for (const contentsId of [8, null]) {
      const { event, respond } = run(
        undefined,
        challenge(`${SITE}/auth`, true),
        server(),
        contentsId,
      )
      expect(event.preventDefault).toHaveBeenCalled()
      expect(respond).toHaveBeenCalledWith()
    }
  })

  it('cancels requests of an internal page', () => {
    const { tab, challengeAuth } = fakeTab({ topLevelUrl: 'dainamo://settings/' })
    const { respond } = run(tab, challenge(`${SITE}/x`), server())
    expect(challengeAuth).not.toHaveBeenCalled()
    expect(respond).toHaveBeenCalledWith()
  })
})

describe('what the sign-in prompt shows', () => {
  it('names a proxy by host and port', () => {
    expect(
      authRequestOf('https://example.com/', {
        isProxy: true,
        scheme: 'basic',
        host: 'proxy.corp',
        port: 3128,
        realm: 'Corp',
      }),
    ).toEqual({
      kind: 'proxy',
      origin: 'proxy.corp:3128',
      realm: 'Corp',
      retry: false,
      insecure: false,
    })
    expect(
      authRequestOf('https://example.com/', { ...server(), isProxy: true, host: '::1', port: 8 }),
    ).toMatchObject({ origin: '[::1]:8' })
  })

  it('cleans and bounds the realm, which is untrusted server text', () => {
    const { realm } = authRequestOf(
      `${SITE}/`,
      server(`Bank‮evil\u0000 \n\t login ${'x'.repeat(500)}`),
    )
    expect(realm.startsWith('Bankevil login xxx')).toBe(true)
    expect(Array.from(realm)).toHaveLength(100)
    expect(realm.endsWith('…')).toBe(true)
    expect(authRequestOf(`${SITE}/a?b#c`, server('')).origin).toBe(SITE)
  })

  it('warns about plain http, except on loopback hosts', () => {
    expect(authRequestOf('http://intranet.example/x', server()).insecure).toBe(true)
    expect(authRequestOf('https://intranet.example/x', server()).insecure).toBe(false)
    for (const url of ['http://127.0.0.1:8080/', 'http://localhost/', 'http://[::1]:8/']) {
      expect(authRequestOf(url, server()).insecure).toBe(false)
    }
  })

  it('says when the server refused what was sent', () => {
    expect(authRequestOf(`${SITE}/`, server(), true).retry).toBe(true)
    expect(authRequestOf(`${SITE}/`, server()).retry).toBe(false)
  })
})
