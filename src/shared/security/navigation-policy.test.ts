import { describe, expect, it } from 'vitest'
import {
  evaluateNavigation,
  evaluateRedirect,
  isExternalSchemeUrl,
  isPdfViewerUrl,
  PDF_VIEWER_ORIGIN,
} from './navigation-policy'

const web = 'https://example.com/page'
const internal = 'dainamo://newtab/'

const nav = (sourceUrl: string, targetUrl: string, isMainFrame = true) =>
  evaluateNavigation({ sourceUrl, targetUrl, isMainFrame }).action

describe('evaluateNavigation', () => {
  it('allows ordinary web navigation in any frame', () => {
    expect(nav(web, 'https://other.example/')).toBe('allow')
    expect(nav(web, 'http://localhost:3000/', false)).toBe('allow')
    expect(nav(internal, 'https://github.com/')).toBe('allow')
    expect(nav('', 'https://example.com/')).toBe('allow')
  })

  describe('internal pages', () => {
    it('blocks web content from navigating to internal pages', () => {
      expect(nav(web, 'dainamo://settings/')).toBe('deny')
      expect(nav('', 'dainamo://settings/')).toBe('deny')
      expect(nav('about:blank', 'dainamo://settings/')).toBe('deny')
    })

    it('blocks internal pages in subframes, even from internal pages', () => {
      expect(nav(web, 'dainamo://newtab/', false)).toBe('deny')
      expect(nav(internal, 'dainamo://settings/', false)).toBe('deny')
    })

    it('lets internal pages link to each other', () => {
      expect(nav(internal, 'dainamo://settings/search')).toBe('allow')
      expect(nav('dainamo://history/', 'dainamo://bookmarks/')).toBe('allow')
    })

    it('rejects unknown internal hosts and the browser UI host', () => {
      expect(nav(internal, 'dainamo://ui/')).toBe('deny')
      expect(nav(internal, 'dainamo://evil/')).toBe('deny')
    })
  })

  it.each([
    'file:///etc/passwd',
    'javascript:alert(1)',
    'chrome://settings',
    'devtools://devtools/bundled/inspector.html',
    'view-source:https://example.com',
    'blob:https://example.com/uuid',
    'filesystem:https://example.com/temporary/x',
    'chrome-extension://abc/page.html',
  ])('denies %s from web content and internal pages', (target) => {
    expect(nav(web, target)).toBe('deny')
    expect(nav(internal, target)).toBe('deny')
    expect(nav(web, target, false)).toBe('deny')
  })

  describe('the built-in PDF viewer (D-047)', () => {
    const viewer = `${PDF_VIEWER_ORIGIN}/index.html`
    const stream = `${PDF_VIEWER_ORIGIN}/517f9f92-0fd5-44d0-a677-da7dc852845f`

    it('lets the viewer load the document into its own subframe', () => {
      expect(nav(viewer, stream, false)).toBe('allow')
    })

    it('never lets anything else reach the viewer or another extension', () => {
      // Web and internal pages, unknown initiators, in any frame.
      for (const source of [web, internal, '', 'about:blank']) {
        expect(nav(source, stream, false)).toBe('deny')
        expect(nav(source, viewer, false)).toBe('deny')
        expect(nav(source, viewer)).toBe('deny')
      }
      // The viewer itself may not make a tab's main frame an extension page.
      expect(nav(viewer, stream)).toBe('deny')
      // Nor reach another extension, or the viewer from a look-alike origin.
      expect(nav(viewer, 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/x', false)).toBe(
        'deny',
      )
      expect(nav('chrome-extension://abcdefghijklmnopabcdefghijklmnop/x', stream, false)).toBe(
        'deny',
      )
      expect(nav(`${PDF_VIEWER_ORIGIN}.evil.example/x`, stream, false)).toBe('deny')
    })

    it('recognises viewer URLs', () => {
      expect(isPdfViewerUrl(viewer)).toBe(true)
      expect(isPdfViewerUrl('chrome-extension://abcdefghijklmnopabcdefghijklmnop/')).toBe(false)
      expect(isPdfViewerUrl('https://mhjfbmdgcfjbbpaeojofohoefgiehjai/')).toBe(false)
    })
  })

  it('handles about: and data: like Chromium', () => {
    expect(nav(web, 'about:blank')).toBe('allow')
    expect(nav(web, 'about:srcdoc', false)).toBe('allow')
    expect(nav(web, 'about:config')).toBe('deny')
    expect(nav(web, 'data:text/html,<h1>x</h1>')).toBe('deny')
    expect(nav(web, 'data:text/html,<h1>x</h1>', false)).toBe('allow')
  })

  it('routes known external protocols to the OS only from the main frame', () => {
    expect(
      evaluateNavigation({ sourceUrl: web, targetUrl: 'mailto:a@b.c', isMainFrame: true }),
    ).toEqual({ action: 'external', url: 'mailto:a@b.c' })
    expect(nav(web, 'mailto:a@b.c', false)).toBe('deny')
    expect(nav(web, 'unknown-app://do-something')).toBe('deny')
  })

  it('denies unparseable targets', () => {
    expect(nav(web, 'not a url')).toBe('deny')
    expect(nav(web, '')).toBe('deny')
  })
})

describe('evaluateRedirect', () => {
  it('only allows redirects to web URLs', () => {
    expect(evaluateRedirect('https://example.com/').action).toBe('allow')
    expect(evaluateRedirect('http://example.com/').action).toBe('allow')
    expect(evaluateRedirect('dainamo://settings/').action).toBe('deny')
    expect(evaluateRedirect('file:///etc/passwd').action).toBe('deny')
    expect(evaluateRedirect('data:text/html,x').action).toBe('deny')
    expect(evaluateRedirect('garbage').action).toBe('deny')
  })
})

describe('isExternalSchemeUrl', () => {
  it('accepts only allowlisted external schemes', () => {
    expect(isExternalSchemeUrl('mailto:a@b.example')).toBe(true)
    expect(isExternalSchemeUrl('tel:+123')).toBe(true)
    expect(isExternalSchemeUrl('https://example.com')).toBe(false)
    expect(isExternalSchemeUrl('file:///x')).toBe(false)
    expect(isExternalSchemeUrl('steam://run/1')).toBe(false)
    expect(isExternalSchemeUrl('nonsense')).toBe(false)
  })
})
