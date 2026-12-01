import { describe, expect, it } from 'vitest'
import { evaluateAuthChallenge, type AuthChallenge } from './http-auth'

const SITE = 'https://intranet.example'

const challenge = (overrides: Partial<AuthChallenge>): AuthChallenge => ({
  requestUrl: `${SITE}/private`,
  isNavigation: false,
  isProxy: false,
  topLevelUrl: `${SITE}/`,
  pendingMainFrameUrl: null,
  ...overrides,
})

const action = (overrides: Partial<AuthChallenge>) =>
  evaluateAuthChallenge(challenge(overrides)).action

describe('which HTTP auth challenges may prompt', () => {
  it('prompts for the main frame navigation, from any page', () => {
    for (const topLevelUrl of ['dainamo://newtab/', 'https://other.example/', '', 'about:blank']) {
      expect(
        action({
          requestUrl: 'http://127.0.0.1:8080/auth',
          isNavigation: true,
          topLevelUrl,
          pendingMainFrameUrl: 'http://127.0.0.1:8080/auth',
        }),
      ).toBe('prompt')
    }
    // Shown once the 401 page commits, so the address bar names the site (D-046).
    expect(
      evaluateAuthChallenge(
        challenge({ isNavigation: true, pendingMainFrameUrl: `${SITE}/private` }),
      ),
    ).toEqual({ action: 'prompt', mainFrame: true })
  })

  it('prompts for same-origin subresources and frames', () => {
    expect(evaluateAuthChallenge(challenge({}))).toEqual({ action: 'prompt', mainFrame: false })
    expect(action({})).toBe('prompt')
    expect(action({ isNavigation: true })).toBe('prompt')
    // While the main frame navigates elsewhere, the shown page's own requests still count.
    expect(action({ pendingMainFrameUrl: 'https://next.example/' })).toBe('prompt')
  })

  it('cancels cross-origin subresources and frames without a prompt', () => {
    for (const requestUrl of [
      'https://evil.example/image.png',
      'http://intranet.example/private', // another scheme is another origin
      'https://intranet.example:8443/private', // so is another port
      'https://sub.intranet.example/private',
    ]) {
      expect(evaluateAuthChallenge(challenge({ requestUrl }))).toEqual({
        action: 'cancel',
        reason: 'cross-origin subresource or frame',
      })
      // A cross-origin iframe navigation is a navigation, but not the main frame's.
      expect(action({ requestUrl, isNavigation: true })).toBe('cancel')
      expect(action({ requestUrl, isNavigation: true, pendingMainFrameUrl: `${SITE}/next` })).toBe(
        'cancel',
      )
    }
  })

  it('does not take a subresource of the main frame target for the navigation itself', () => {
    expect(
      action({
        requestUrl: 'https://evil.example/image.png',
        isNavigation: false,
        pendingMainFrameUrl: 'https://evil.example/image.png',
      }),
    ).toBe('cancel')
  })

  it('never prompts for requests of internal or blank pages', () => {
    for (const topLevelUrl of ['dainamo://settings/', 'about:blank', '']) {
      expect(action({ topLevelUrl, requestUrl: 'https://intranet.example/x' })).toBe('cancel')
      expect(action({ topLevelUrl, isProxy: true })).toBe('cancel')
    }
  })

  it('prompts for proxy challenges of a web page, whichever origin the request has', () => {
    expect(action({ isProxy: true, requestUrl: 'https://cdn.example/lib.js' })).toBe('prompt')
  })

  it('cancels challenges for non-web requests', () => {
    for (const requestUrl of ['ftp://intranet.example/', 'dainamo://settings/', 'not a url']) {
      expect(action({ requestUrl, isNavigation: true, pendingMainFrameUrl: requestUrl })).toBe(
        'cancel',
      )
    }
  })
})
