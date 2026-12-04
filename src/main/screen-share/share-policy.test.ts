import { describe, expect, it } from 'vitest'
import {
  checkGrant,
  evaluateShareRequest,
  type DisplayMediaFacts,
  type ShareRequestFacts,
} from './share-policy'

const SITE = 'https://meet.example'

const FACTS: ShareRequestFacts = {
  isTab: true,
  topUrl: `${SITE}/room`,
  requestingUrl: `${SITE}/room`,
  requestingOrigin: `${SITE}/`,
  tabShown: true,
  windowFocused: true,
  pickerOpen: false,
  coolingDown: false,
}

describe('evaluateShareRequest', () => {
  it('asks for a shown tab of a focused window, naming the top-level origin', () => {
    expect(evaluateShareRequest(FACTS)).toEqual({ kind: 'ask', origin: SITE })
    // A same-origin frame asks in the same name.
    expect(evaluateShareRequest({ ...FACTS, requestingUrl: `${SITE}/frame` })).toEqual({
      kind: 'ask',
      origin: SITE,
    })
    // http on loopback is a secure context too.
    expect(
      evaluateShareRequest({
        ...FACTS,
        topUrl: 'http://127.0.0.1:8080/',
        requestingUrl: 'http://127.0.0.1:8080/',
        requestingOrigin: 'http://127.0.0.1:8080',
      }),
    ).toEqual({ kind: 'ask', origin: 'http://127.0.0.1:8080' })
  })

  it.each<[string, Partial<ShareRequestFacts>, string]>([
    ['not a tab (browser UI, overlay, hidden renderer)', { isTab: false }, 'not-a-tab'],
    [
      'an internal page',
      { topUrl: 'dainamo://settings/', requestingUrl: 'dainamo://settings/' },
      'insecure-origin',
    ],
    [
      'plain http',
      { topUrl: 'http://meet.example/', requestingUrl: 'http://meet.example/' },
      'insecure-origin',
    ],
    [
      'a file page',
      { topUrl: 'file:///tmp/a.html', requestingUrl: 'file:///tmp/a.html' },
      'insecure-origin',
    ],
    ['a cross-origin iframe', { requestingUrl: 'https://embed.example/x' }, 'cross-origin-frame'],
    ['a frame without a URL', { requestingUrl: '' }, 'cross-origin-frame'],
    ['a sandboxed frame at a same-origin URL', { requestingOrigin: 'null' }, 'cross-origin-frame'],
    ['a request without an origin', { requestingOrigin: undefined }, 'cross-origin-frame'],
    ['a background tab', { tabShown: false }, 'not-shown'],
    ['an unfocused window', { windowFocused: false }, 'window-not-focused'],
    ['a window already showing a picker', { pickerOpen: true }, 'busy'],
    ['a page cancelled a moment ago', { coolingDown: true }, 'cooling-down'],
  ])('refuses %s', (_name, change, reason) => {
    expect(evaluateShareRequest({ ...FACTS, ...change })).toEqual({ kind: 'deny', reason })
  })
})

describe('checkGrant', () => {
  const armed = { contentsId: 7, origin: SITE }
  const facts: DisplayMediaFacts = {
    contentsId: 7,
    frameUrl: `${SITE}/room`,
    frameOrigin: SITE,
    securityOrigin: `${SITE}/`,
    videoRequested: true,
    userGesture: true,
  }

  it('accepts the request the user answered', () => {
    expect(checkGrant(facts, armed)).toBeNull()
  })

  it.each<[string, Partial<DisplayMediaFacts>, string]>([
    ['a frame that is gone', { contentsId: undefined }, 'frame-gone'],
    ['another webContents', { contentsId: 8 }, 'other-contents'],
    ['a frame of another origin', { frameUrl: 'https://embed.example/' }, 'cross-origin-frame'],
    ['a sandboxed frame (opaque origin)', { frameOrigin: 'null' }, 'cross-origin-frame'],
    ['another security origin', { securityOrigin: 'https://embed.example' }, 'cross-origin-frame'],
    ['no video', { videoRequested: false }, 'no-video'],
    ['no user gesture', { userGesture: false }, 'no-user-gesture'],
  ])('refuses %s', (_name, change, reason) => {
    expect(checkGrant({ ...facts, ...change }, armed)).toBe(reason)
  })

  it('refuses a request nobody answered in the picker', () => {
    expect(checkGrant(facts, null)).toBe('not-armed')
  })
})
